import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import {
  parseDocumentTypeHint,
  parseOptionalDate,
  parseOptionalReportingPeriod,
  parseOptionalWorkstream,
} from "@/features/documents/lib/metadata";
import { documentTypes } from "@/features/documents/lib/constants";
import {
  isProcessableEvidenceFile,
  maxEvidenceFileSizeBytes,
  supportedEvidenceExtensions,
  supportedEvidenceMimeTypes,
} from "@/features/documents/lib/file-types";
import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import { submissionMatchesProject } from "@/features/documents/lib/submission-scope";

type FinalizeRecord = {
  document_id: string;
  job_id: string | null;
  queued: boolean;
  processing_status: string;
  created: boolean;
};

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid upload completion request." }, { status: 400 });
  }

  const storagePath = typeof body.storagePath === "string" ? body.storagePath : "";
  const fileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
  const fileSize = Number(body.fileSize);
  const mimeType = typeof body.mimeType === "string" ? body.mimeType : "application/octet-stream";
  const pathRemainder = storagePath.startsWith(`${projectId}/`)
    ? storagePath.slice(projectId.length + 1)
    : "";
  if (
    !fileName ||
    !Number.isSafeInteger(fileSize) ||
    fileSize <= 0 ||
    !/^[0-9a-f-]{36}-[a-zA-Z0-9._-]+$/i.test(pathRemainder)
  ) {
    return NextResponse.json({ ok: false, message: "Invalid upload completion request." }, { status: 400 });
  }
  const extension = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();
  if (
    !supportedEvidenceExtensions.includes(extension as (typeof supportedEvidenceExtensions)[number]) &&
    !supportedEvidenceMimeTypes.includes(mimeType as (typeof supportedEvidenceMimeTypes)[number])
  ) {
    return NextResponse.json({ ok: false, message: "This file type is not supported." }, { status: 415 });
  }

  const { supabase, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    return NextResponse.json(
      { ok: false, message: "Your project role cannot upload evidence documents." },
      { status: 403 },
    );
  }

  const { data: storedFiles, error: storageError } = await supabase.storage
    .from("project-evidence")
    .list(projectId, { search: pathRemainder, limit: 1 });
  const storedFile = storedFiles?.find((item) => item.name === pathRemainder);
  if (storageError || !storedFile) {
    return NextResponse.json(
      { ok: false, message: "The uploaded file could not be verified in Storage. Retry the upload." },
      { status: 409 },
    );
  }
  const storedFileSize = Number(storedFile.metadata?.size);
  if (!Number.isSafeInteger(storedFileSize) || storedFileSize <= 0) {
    return NextResponse.json(
      { ok: false, message: "The uploaded file size could not be verified in Storage. Retry the upload." },
      { status: 409 },
    );
  }
  if (storedFileSize > maxEvidenceFileSizeBytes) {
    const { error: cleanupError } = await supabase.storage.from("project-evidence").remove([storagePath]);
    return NextResponse.json(
      {
        ok: false,
        message: cleanupError
          ? `This file exceeds the ${Math.round(maxEvidenceFileSizeBytes / 1024 / 1024)} MiB limit. The oversized upload could not be removed; retry cleanup.`
          : `This file exceeds the ${Math.round(maxEvidenceFileSizeBytes / 1024 / 1024)} MiB limit and was removed.`,
      },
      { status: 413 },
    );
  }
  if (storedFileSize !== fileSize) {
    return NextResponse.json(
      { ok: false, message: "The uploaded file could not be verified in Storage. Retry the upload." },
      { status: 409 },
    );
  }
  const { data: storedBytes, error: storedBytesError } = await supabase.storage
    .from("project-evidence")
    .download(storagePath);
  if (storedBytesError || !storedBytes) {
    return NextResponse.json(
      { ok: false, message: "The uploaded file could not be verified in Storage. Retry the upload." },
      { status: 409 },
    );
  }
  const contentHash = createHash("sha256")
    .update(new Uint8Array(await storedBytes.arrayBuffer()))
    .digest("hex");

  const documentTypeHint = parseDocumentTypeHint(body.documentTypeHint, documentTypes);
  const documentDate = parseOptionalDate(body.documentDate);
  const reportingPeriod = parseOptionalReportingPeriod(body.reportingPeriod);
  const workstream = parseOptionalWorkstream(body.workstream);
  const title = (typeof body.title === "string" ? body.title.trim() : "") ||
    fileName.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() || fileName;
  const canProcessAutomatically = isProcessableEvidenceFile(new File([], fileName, { type: mimeType }));
  const submissionId = typeof body.submissionId === "string" ? body.submissionId : null;
  const attemptId = typeof body.attemptId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.attemptId)
    ? body.attemptId
    : null;
  if (submissionId) {
    const { data: submission, error: submissionError } = await supabase
      .from("document_upload_submissions")
      .select("id, project_id")
      .eq("id", submissionId)
      .eq("project_id", projectId)
      .maybeSingle();
    if (submissionError || !submissionMatchesProject(submissionId, submission?.id, projectId, submission?.project_id)) {
      return NextResponse.json({ ok: false, message: "Evidence submission was not found in this project." }, { status: 404 });
    }
  }

  // One transaction owns the identity write, the status transition, and the
  // parse job. Overlapping finalize calls can neither regress the document to
  // 'uploaded' nor leave a deduplicated job with a stuck document state.
  const { data: finalized, error: finalizeError } = await supabase.rpc("finalize_document_upload", {
    p_project_id: projectId,
    p_submission_id: submissionId,
    p_storage_path: storagePath,
    p_file_name: fileName,
    p_file_size: fileSize,
    p_mime_type: mimeType,
    p_content_hash: contentHash,
    p_title: title,
    p_document_type: documentTypeHint ?? "unknown",
    p_document_type_hint: documentTypeHint,
    p_document_date: documentDate,
    p_reporting_period: reportingPeriod,
    p_workstream: workstream,
    p_process_automatically: canProcessAutomatically,
    p_source: "upload",
    p_attempt_id: attemptId,
    p_process_error: canProcessAutomatically
      ? null
      : "File stored as reference evidence. Automated analysis supports PDF, TXT, CSV, DOCX, XLSX, PPTX, and image files.",
  });
  if (finalizeError) {
    return finalizeErrorResponse(finalizeError.message ?? "");
  }
  const record = (Array.isArray(finalized) ? finalized[0] : finalized) as FinalizeRecord | undefined;
  if (!record?.document_id) {
    return NextResponse.json(
      { ok: false, message: "The uploaded file is stored, but its evidence record could not be finalized. Retry completion." },
      { status: 500 },
    );
  }

  return NextResponse.json({
    ok: true,
    documentId: record.document_id,
    processingStatus: record.job_id ? "queued" : "needs_review",
  });
}

function finalizeErrorResponse(message: string) {
  const status = /submission is required/i.test(message)
    ? 400
    : /no longer current|already finalized with different content|does not belong/i.test(message)
      ? 409
      : /not authorized/i.test(message)
        ? 403
        : 500;
  return NextResponse.json(
    {
      ok: false,
      message: status === 500
        ? "The uploaded file is stored, but its evidence record could not be finalized. Retry completion."
        : message,
    },
    { status },
  );
}
