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
import { callRpc, queryOne } from "@/lib/db/pool";
import {
  deleteObject,
  getObject,
  registerStorageObject,
  signalStorageObjectChanged,
  DEFAULT_BUCKET,
} from "@/lib/storage/minio";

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

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    return NextResponse.json(
      { ok: false, message: "Your project role cannot upload evidence documents." },
      { status: 403 },
    );
  }

  // Verify the browser actually stored the object: download it once and check
  // its size, then hash the exact bytes for the content-addressed identity.
  let stored: Awaited<ReturnType<typeof getObject>>;
  try {
    stored = await getObject(storagePath, DEFAULT_BUCKET);
  } catch {
    return NextResponse.json(
      { ok: false, message: "The uploaded file could not be verified in Storage. Retry the upload." },
      { status: 409 },
    );
  }
  const storedFileSize = stored.info.contentLength ?? 0;
  // The browser uploaded this object through a presigned PUT, so the server
  // never saw the bytes until now: register it (storage.objects replacement).
  await registerStorageObject(DEFAULT_BUCKET, storagePath, storedFileSize, stored.info.contentType);
  if (!Number.isSafeInteger(storedFileSize) || storedFileSize <= 0) {
    return NextResponse.json(
      { ok: false, message: "The uploaded file size could not be verified in Storage. Retry the upload." },
      { status: 409 },
    );
  }
  if (storedFileSize > maxEvidenceFileSizeBytes) {
    let cleanupOk = true;
    try {
      await deleteObject(storagePath, DEFAULT_BUCKET);
    } catch {
      cleanupOk = false;
    }
    return NextResponse.json(
      {
        ok: false,
        message: cleanupOk
          ? `This file exceeds the ${Math.round(maxEvidenceFileSizeBytes / 1024 / 1024)} MiB limit and was removed.`
          : `This file exceeds the ${Math.round(maxEvidenceFileSizeBytes / 1024 / 1024)} MiB limit. The oversized upload could not be removed; retry cleanup.`,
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
  const contentHash = createHash("sha256").update(stored.body).digest("hex");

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
    const submission = await queryOne<{ id: string; project_id: string }>(
      "select id, project_id from public.document_upload_submissions where id = $1::uuid and project_id = $2::uuid limit 1",
      [submissionId, projectId],
    );
    if (!submissionMatchesProject(submissionId, submission?.id, projectId, submission?.project_id)) {
      return NextResponse.json({ ok: false, message: "Evidence submission was not found in this project." }, { status: 404 });
    }
  }

  // One transaction owns the identity write, the status transition, and the
  // parse job. Overlapping finalize calls can neither regress the document to
  // 'uploaded' nor leave a deduplicated job with a stuck document state.
  let finalized: FinalizeRecord | undefined;
  try {
    finalized = await callRpc<FinalizeRecord>(
      "finalize_document_upload",
      [
        projectId,
        submissionId,
        storagePath,
        fileName,
        fileSize,
        mimeType,
        contentHash,
        title,
        documentTypeHint ?? "unknown",
        documentTypeHint,
        documentDate,
        reportingPeriod,
        workstream,
        canProcessAutomatically,
        "upload",
        canProcessAutomatically
          ? null
          : "File stored as reference evidence. Automated analysis supports PDF, TXT, CSV, DOCX, XLSX, PPTX, and image files.",
        attemptId,
      ],
      { actorId: user.id },
    );
  } catch (error) {
    return finalizeErrorResponse(error instanceof Error ? error.message : String(error));
  }
  if (!finalized?.document_id) {
    return NextResponse.json(
      { ok: false, message: "The uploaded file is stored, but its evidence record could not be finalized. Retry completion." },
      { status: 500 },
    );
  }
  // An overwrite replaced an existing document's bytes; the old storage.objects
  // trigger replacement invalidates dependent assurance results for it. New
  // documents signal their own assessment enqueue inside the RPC.
  if (finalized.created === false) {
    await signalStorageObjectChanged(projectId, finalized.document_id);
  }

  return NextResponse.json({
    ok: true,
    documentId: finalized.document_id,
    processingStatus: finalized.job_id ? "queued" : "needs_review",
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
