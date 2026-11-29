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
import { callRpc } from "@/lib/db/pool";
import {
  createPresignedPutUrl,
  deleteObject,
  DEFAULT_BUCKET,
} from "@/lib/storage/minio";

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

  const { user, membership } = await requireProjectMembership(projectId);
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
  const contentType = mimeType || "application/octet-stream";

  let prepared: PreparedRecord | undefined;
  try {
    if (extension === ".zip") {
      prepared = await callRpc<PreparedRecord>(
        "prepare_archive_upload",
        [
          projectId,
          submissionId,
          fileName,
          storagePath,
          requestedAttemptId,
        ],
        { actorId: user.id },
      );
    } else {
      prepared = await callRpc<PreparedRecord>(
        "prepare_document_upload",
        [
          projectId,
          submissionId,
          requestedDocumentId,
          storagePath,
          requestedAttemptId ?? uploadId,
          fileName,
          fileName,
          fileSize,
          contentType,
          documentTypeHint ?? "unknown",
          documentTypeHint,
          documentDateHint,
          reportingPeriodHint,
          workstreamHint,
        ],
        { actorId: user.id },
      );
    }
  } catch (error) {
    return prepareErrorResponse(error instanceof Error ? error.message : String(error));
  }
  if (!prepared?.attempt_id) {
    return prepareErrorResponse("");
  }

  // The row lock that swapped the attempt's storage path proves this object
  // was the attempt's previous candidate; a retry cannot leave it canonical
  // for any other document, so it is safe to discard.
  if (
    prepared.previous_storage_path &&
    prepared.previous_storage_path !== storagePath &&
    prepared.previous_storage_path.startsWith(`${projectId}/`)
  ) {
    await deleteObject(prepared.previous_storage_path, DEFAULT_BUCKET);
  }

  // The browser uploads straight to MinIO with a presigned PUT (default 15
  // minutes), signed against MINIO_PUBLIC_ENDPOINT.
  try {
    const uploadUrl = await createPresignedPutUrl(storagePath, contentType);
    return NextResponse.json({
      documentId: prepared.document_id ?? undefined,
      submissionId: prepared.submission_id ?? submissionId,
      attemptId: prepared.attempt_id,
      storagePath,
      uploadUrl,
      contentType,
    });
  } catch {
    return NextResponse.json(
      { message: "Could not authorize the evidence upload. Try again." },
      { status: 500 },
    );
  }
}

function prepareErrorResponse(message: string) {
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
