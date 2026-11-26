import { NextResponse, type NextRequest } from "next/server";

import {
  parseDocumentTypeHint,
  parseOptionalDate,
  parseOptionalReportingPeriod,
  parseOptionalWorkstream,
} from "@/features/documents/lib/metadata";
import { documentTypes } from "@/features/documents/lib/constants";
import {
  maxEvidenceFileSizeBytes,
  supportedEvidenceExtensions,
  supportedEvidenceMimeTypes,
} from "@/features/documents/lib/file-types";
import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";

type PreparedRecord = {
  document_id?: string | null;
  submission_id?: string | null;
  attempt_id: string;
  created?: boolean;
  previous_storage_path?: string | null;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid upload request." }, { status: 400 });
  }

  const fileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
  const fileSize = Number(body.fileSize);
  const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
  const submissionId = typeof body.submissionId === "string" ? body.submissionId : "";
  const requestedDocumentId = typeof body.documentId === "string" ? body.documentId : null;
  const requestedAttemptId = typeof body.attemptId === "string" && uuidPattern.test(body.attemptId)
    ? body.attemptId
    : null;
  const uploadId = !requestedDocumentId && !requestedAttemptId &&
    typeof body.uploadId === "string" && uuidPattern.test(body.uploadId)
    ? body.uploadId
    : null;
  const documentTypeHint = parseDocumentTypeHint(body.documentTypeHint, documentTypes);
  const documentDateHint = parseOptionalDate(body.documentDateHint);
  const reportingPeriodHint = parseOptionalReportingPeriod(body.reportingPeriodHint);
  const workstreamHint = parseOptionalWorkstream(body.workstreamHint);
  const extension = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();
  if (!fileName || !Number.isSafeInteger(fileSize) || fileSize <= 0) {
    return NextResponse.json({ message: "Choose a valid evidence file." }, { status: 400 });
  }
  if (fileSize > maxEvidenceFileSizeBytes) {
    return NextResponse.json(
      {
        message: `This file exceeds the ${Math.round(maxEvidenceFileSizeBytes / 1024 / 1024)} MiB limit. Choose a smaller file.`,
      },
      { status: 413 },
    );
  }
  if (
    !supportedEvidenceExtensions.includes(extension as (typeof supportedEvidenceExtensions)[number]) &&
    !supportedEvidenceMimeTypes.includes(mimeType as (typeof supportedEvidenceMimeTypes)[number])
  ) {
    return NextResponse.json({ message: "This file type is not supported." }, { status: 415 });
  }

  const { supabase, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    return NextResponse.json(
      { message: "Your project role cannot upload evidence documents." },
      { status: 403 },
    );
  }
  if (!submissionId) {
    return NextResponse.json({ message: "Start an evidence submission first." }, { status: 400 });
  }

  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "-").toLowerCase();
  const pathId = extension === ".zip" && !requestedAttemptId && uuidPattern.test(submissionId)
    ? submissionId
    : uploadId ?? crypto.randomUUID();
  const storagePath = `${projectId}/${pathId}-${safeName}`;
  const { data, error } = await supabase.storage
    .from("project-evidence")
    .createSignedUploadUrl(storagePath, { upsert: false });
  if (error || !data?.token) {
    return NextResponse.json(
      { message: "Could not authorize the evidence upload. Try again." },
      { status: 500 },
    );
  }

  let prepared: PreparedRecord | undefined;
  let prepareError: { message?: string } | null = null;
  if (extension === ".zip") {
    const { data: archivePrepared, error } = await supabase.rpc("prepare_archive_upload", {
      p_project_id: projectId,
      p_submission_id: submissionId,
      p_archive_name: fileName,
      p_storage_path: storagePath,
      p_attempt_id: requestedAttemptId,
    });
    prepared = Array.isArray(archivePrepared) ? archivePrepared[0] : archivePrepared ?? undefined;
    prepareError = error;
  } else {
    const { data: documentPrepared, error } = await supabase.rpc("prepare_document_upload", {
      p_project_id: projectId,
      p_submission_id: submissionId,
      p_document_id: requestedDocumentId,
      p_storage_path: storagePath,
      p_attempt_id: requestedAttemptId ?? uploadId,
      p_title: fileName,
      p_file_name: fileName,
      p_file_size: fileSize,
      p_mime_type: mimeType || "application/octet-stream",
      p_document_type: documentTypeHint ?? "unknown",
      p_document_type_hint: documentTypeHint,
      p_document_date: documentDateHint,
      p_reporting_period: reportingPeriodHint,
      p_workstream: workstreamHint,
    });
    prepared = Array.isArray(documentPrepared) ? documentPrepared[0] : documentPrepared ?? undefined;
    prepareError = error;
  }
  if (prepareError || !prepared?.attempt_id) {
    const message = prepareError?.message ?? "";
    const status = /not found/i.test(message)
      ? 404
      : /no longer current|already in use/i.test(message)
        ? 409
        : /not authorized/i.test(message)
          ? 403
          : 500;
    return NextResponse.json(
      {
        message: status === 500
          ? "Could not prepare this evidence file. Try again."
          : message,
      },
      { status },
    );
  }

  // The row lock that swapped the attempt's storage path proves this object
  // was the attempt's previous candidate; a retry cannot leave it canonical
  // for any other document, so it is safe to discard.
  if (
    prepared.previous_storage_path &&
    prepared.previous_storage_path !== storagePath &&
    prepared.previous_storage_path.startsWith(`${projectId}/`)
  ) {
    await supabase.storage.from("project-evidence").remove([prepared.previous_storage_path]);
  }

  const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!projectUrl) {
    return NextResponse.json(
      { message: "The evidence upload service is not configured." },
      { status: 503 },
    );
  }
  const storageUrl = new URL(projectUrl);
  if (
    storageUrl.hostname.endsWith(".supabase.co") &&
    !storageUrl.hostname.endsWith(".storage.supabase.co")
  ) {
    storageUrl.hostname = storageUrl.hostname.replace(/\.supabase\.co$/, ".storage.supabase.co");
  }

  return NextResponse.json({
    documentId: prepared.document_id ?? undefined,
    submissionId: prepared.submission_id ?? submissionId,
    attemptId: prepared.attempt_id,
    storagePath,
    token: data.token,
    endpoint: `${storageUrl.origin}/storage/v1/upload/resumable/sign`,
    contentType: mimeType || "application/octet-stream",
  });
}
