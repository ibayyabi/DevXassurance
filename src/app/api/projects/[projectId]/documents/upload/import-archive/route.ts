import { createHash } from "node:crypto";

import JSZip from "jszip";
import { NextResponse, type NextRequest } from "next/server";

import {
  isProcessableEvidenceFile,
  isSupportedEvidenceFile,
  maxEvidenceFileSizeBytes,
  normalizedMimeType,
} from "@/features/documents/lib/file-types";
import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import { hasEvidenceSignature, inspectZipDirectory, isSafeArchiveMemberPath, markDuplicateContent, maxArchiveMembers, maxExpandedArchiveBytes, readZipMember, verifyZipMemberChecksum } from "@/features/documents/lib/zip-safety";
import { archiveSizePreflight } from "@/features/documents/lib/archive-size";
import { latestActiveParseJob } from "@/features/documents/lib/job-state";
import { callRpc, query, queryOne } from "@/lib/db/pool";
import { deleteObject, getObject, putObject, DEFAULT_BUCKET } from "@/lib/storage/minio";

type MemberOutcome = {
  index: number;
  identity: string;
  displayPath: string;
  status: "accepted" | "rejected" | "failed";
  reason?: string;
  duplicateWarning?: string;
  documentId?: string;
  jobId?: string;
  processingStatus?: string;
  size?: number;
  contentHash?: string;
  cleanupStoragePath?: string;
  cleanupError?: string;
};
type ArchiveManifest = {
  fingerprint: string;
  members: MemberOutcome[];
  cleanupPaths?: string[];
  status?: string;
  cleanupError?: string;
  completedStoragePath?: string;
};

type SubmissionRow = {
  id?: string;
  batch_id?: string | null;
  archive_name?: string | null;
  archive_storage_path?: string | null;
  archive_manifest?: unknown;
};

const SUBMISSION_COLUMNS = "archive_name, archive_storage_path, archive_manifest";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    return NextResponse.json({ message: "Your project role cannot upload evidence documents." }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid archive import request." }, { status: 400 });
  }
  let storagePath = typeof body.storagePath === "string" ? body.storagePath : "";
  let archiveName = typeof body.fileName === "string" ? body.fileName.trim() : "";
  let submissionId = typeof body.submissionId === "string" ? body.submissionId : "";
  let fileSize = Number(body.fileSize);
  const retryMemberIdentity = typeof body.retryMemberIdentity === "string" ? body.retryMemberIdentity : null;
  if (body.cleanupOnly === true && submissionId) {
    const cleanupSubmission = await queryOne<SubmissionRow>(
      `select ${SUBMISSION_COLUMNS}
         from public.document_upload_submissions
        where id = $1::uuid and project_id = $2::uuid and created_by = $3::uuid
        limit 1`,
      [submissionId, projectId, user.id],
    );
    if (!cleanupSubmission) return NextResponse.json({ message: "Evidence submission was not found in this project." }, { status: 404 });
    const cleanupManifest = parseManifest(cleanupSubmission.archive_manifest);
    if (cleanupManifest?.status === "complete") {
      return NextResponse.json({ ok: true, status: "complete", submissionId });
    }
    const cleanupPath = cleanupSubmission.archive_storage_path;
    if (
      !cleanupManifest ||
      cleanupManifest.status !== "cleanup_pending" ||
      cleanupManifest.members.some((member) => member.status === "failed") ||
      typeof cleanupPath !== "string" ||
      !cleanupPath.startsWith(`${projectId}/`)
    ) {
      return NextResponse.json({ message: "There is no terminal archive cleanup to retry." }, { status: 409 });
    }
    const claim = await claimArchive(user.id, {
      projectId,
      submissionId,
      storagePath: cleanupPath,
      fingerprint: cleanupManifest.fingerprint,
      retryMemberIdentity: null,
    });
    if (!claim.ok) return claim.error;
    const cleaned = await discardArchive(
      user.id,
      projectId,
      submissionId,
      cleanupPath,
      claim.manifest,
      claim.attemptToken,
    );
    if (!cleaned) {
      return NextResponse.json({
        message: claim.manifest.cleanupError ?? "Archive cleanup is still pending. Retry cleanup.",
        cleanupPending: true,
      }, { status: 503 });
    }
    return NextResponse.json({ ok: true, status: "complete", submissionId });
  }
  if (retryMemberIdentity) {
    if (!submissionId) return NextResponse.json({ message: "Evidence submission is required for retry." }, { status: 400 });
    const retrySubmission = await queryOne<SubmissionRow>(
      `select ${SUBMISSION_COLUMNS}
         from public.document_upload_submissions
        where id = $1::uuid and project_id = $2::uuid and created_by = $3::uuid
        limit 1`,
      [submissionId, projectId, user.id],
    );
    const retryManifest = parseManifest(retrySubmission?.archive_manifest);
    if (!retrySubmission) return NextResponse.json({ message: "Evidence submission was not found in this project." }, { status: 404 });
    if (
      !retryManifest ||
      retryManifest.status !== "retry_required" ||
      !retryManifest.members.some((member) => member.identity === retryMemberIdentity && member.status === "failed") ||
      typeof retrySubmission.archive_storage_path !== "string" ||
      !retrySubmission.archive_storage_path.startsWith(`${projectId}/`)
    ) {
      return NextResponse.json({ message: "This archive member is not available for retry." }, { status: 409 });
    }
    storagePath = retrySubmission.archive_storage_path;
    archiveName = retrySubmission.archive_name ?? "archive.zip";
  }
  if (
    !archiveName.toLowerCase().endsWith(".zip") ||
    (!retryMemberIdentity && (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > maxEvidenceFileSizeBytes)) ||
    !storagePath.startsWith(`${projectId}/`) ||
    !submissionId
  ) {
    return NextResponse.json({ message: "Invalid archive import request." }, { status: 400 });
  }
  const submission = await queryOne<SubmissionRow>(
    `select id, batch_id, archive_name, archive_storage_path, archive_manifest
       from public.document_upload_submissions
      where id = $1::uuid and project_id = $2::uuid and created_by = $3::uuid
      limit 1`,
    [submissionId, projectId, user.id],
  );
  if (!submission) return NextResponse.json({ message: "Evidence submission was not found in this project." }, { status: 404 });
  const previous = parseManifest(submission.archive_manifest);
  if (previous?.status === "complete" && previous.completedStoragePath === storagePath) {
    return NextResponse.json({ ok: true, manifest: previous, submissionId });
  }
  if (submission.archive_storage_path !== storagePath) {
    return lostOwnershipResponse(submissionId);
  }

  let archiveBytes: Buffer;
  try {
    const stored = await getObject(storagePath, DEFAULT_BUCKET);
    const storedSize = stored.info.contentLength ?? 0;
    const sizeStatus = archiveSizePreflight(storedSize, fileSize, maxEvidenceFileSizeBytes, Boolean(retryMemberIdentity));
    if (sizeStatus !== "ok") {
      return NextResponse.json({
        message: sizeStatus === "too_large"
          ? `Archive exceeds the ${Math.round(maxEvidenceFileSizeBytes / 1024 / 1024)} MB upload limit.`
          : "The uploaded archive could not be verified. Retry the upload.",
      }, { status: sizeStatus === "too_large" ? 413 : 409 });
    }
    archiveBytes = stored.body;
  } catch {
    return NextResponse.json({ message: "The uploaded archive could not be verified. Retry the upload." }, { status: 409 });
  }
  fileSize = archiveBytes.byteLength;
  const fingerprint = createHash("sha256").update(archiveBytes).digest("hex");
  if (previous && previous.fingerprint !== fingerprint) {
    // The stored archive is not the one this manifest describes. Retire the
    // previous lineage onto its own submission in one transaction before any
    // import work, so a losing request cannot split the history.
    let replacement: string | null | undefined;
    try {
      replacement = await callRpc<string | null>(
        "replace_archive_submission",
        [
          projectId,
          submissionId,
          storagePath,
          previous.fingerprint,
          archiveName,
          storagePath,
        ],
        { actorId: user.id },
      );
    } catch (error) {
      return archiveClaimError(error instanceof Error ? error.message : String(error), submissionId);
    }
    if (!replacement) {
      return archiveClaimError("", submissionId);
    }
    submissionId = String(replacement);
  }

  const claim = await claimArchive(user.id, {
    projectId,
    submissionId,
    storagePath,
    fingerprint,
    retryMemberIdentity,
  });
  if (!claim.ok) return claim.error;
  const manifest: ArchiveManifest = claim.manifest;
  const attemptToken = claim.attemptToken;

  let zip: JSZip;
  try {
    inspectZipDirectory(archiveBytes);
    zip = await JSZip.loadAsync(archiveBytes);
  } catch (error) {
    const reason = error instanceof Error && error.message === "zip-limit"
      ? `Archive exceeds the ${maxArchiveMembers}-member or ${Math.round(maxExpandedArchiveBytes / 1024 / 1024)} MiB expanded-size limit.`
      : error instanceof Error && error.message === "encrypted-or-zip64"
        ? "Encrypted or ZIP64 archives are not supported."
        : "Archive is corrupt or uses an unsupported ZIP format.";
    const rejected = [{ index: 0, identity: "0:archive", displayPath: archiveName, status: "rejected" as const, reason }];
    const rejectedManifest: ArchiveManifest = {
      fingerprint,
      members: rejected,
      cleanupPaths: manifest.cleanupPaths ?? [],
      status: "cleanup_pending",
      cleanupError: "Archive validation is complete; temporary Storage cleanup is pending.",
    };
    const cleaned = await discardArchive(user.id, projectId, submissionId, storagePath, rejectedManifest, attemptToken);
    if (!cleaned) return NextResponse.json({ message: rejectedManifest.cleanupError, manifest: rejectedManifest, cleanupPending: true, submissionId }, { status: 503 });
    return NextResponse.json({ ok: true, manifest: rejected, submissionId });
  }

  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  const seen = new Set<string>();
  let expandedBytes = manifest.members
    .filter((member) => member.status === "accepted")
    .reduce((total, member) => total + (member.size ?? 0), 0);
  const seenContentHashes = new Set(
    manifest.members
      .filter((member) => member.status === "accepted" && member.contentHash)
      .map((member) => member.contentHash!),
  );
  for (const [index, entry] of entries.entries()) {
    const originalName = entry.unsafeOriginalName ?? entry.name;
    const normalizedName = originalName.replaceAll("\\", "/");
    const identity = `${index}:${normalizedName}`;
    const fileName = normalizedName.split("/").at(-1) ?? normalizedName;
    const nameKey = fileName.toLocaleLowerCase("en-US");
    if (retryMemberIdentity && identity !== retryMemberIdentity) continue;
    const previousMember = manifest.members.find((member) => member.identity === identity && member.status !== "failed");
    if (previousMember) {
      seen.add(nameKey);
      if (previousMember.contentHash) {
        seenContentHashes.add(previousMember.contentHash);
      } else if (previousMember.status === "accepted") {
        const bytes = await readZipMember(entry, maxEvidenceFileSizeBytes, maxEvidenceFileSizeBytes);
        const expectedChecksum = (entry as JSZip.JSZipObject & { _data?: { crc32?: number } })._data?.crc32;
        if (typeof expectedChecksum !== "number") throw new Error("member-corrupt");
        verifyZipMemberChecksum(bytes, expectedChecksum);
        previousMember.contentHash = createHash("sha256").update(bytes).digest("hex");
        seenContentHashes.add(previousMember.contentHash);
      }
      continue;
    }

    const duplicate = seen.has(nameKey);
    seen.add(nameKey);
    const segments = normalizedName.split("/");
    let reason: string | undefined;
    if (!isSafeArchiveMemberPath(normalizedName)) {
      reason = "Archive path is absolute or traverses outside the archive.";
    } else {
      const permissions = typeof entry.unixPermissions === "string" ? Number.parseInt(entry.unixPermissions, 8) : entry.unixPermissions ?? 0;
      if ((permissions & 0o170000) === 0o120000) reason = "Symbolic links are not imported.";
    }
    if (!reason && segments.at(-1)?.toLowerCase().endsWith(".zip")) reason = "Nested archives are not imported.";
    const memberMimeType = normalizedMimeType(new File([], normalizedName));
    if (!reason && !isSupportedEvidenceFile(new File([], normalizedName, { type: memberMimeType }))) {
      reason = "File format is not supported for evidence intake.";
    }
    if (reason) {
      setMember(manifest, { index, identity, displayPath: sanitizeDisplayPath(normalizedName), status: "rejected", reason });
      if (!(await saveManifest(user.id, projectId, submissionId, attemptToken, manifest))) {
        return lostOwnershipResponse(submissionId);
      }
      continue;
    }
    const knownDocument = await queryOne<{ id: string; processing_status: string; file_size: number }>(
      `select id, processing_status, file_size
         from public.documents
        where project_id = $1::uuid and submission_id = $2::uuid and archive_member_identity = $3
        limit 1`,
      [projectId, submissionId, identity],
    );
    if (knownDocument) {
      const bytes = await readZipMember(entry, maxEvidenceFileSizeBytes, maxEvidenceFileSizeBytes);
      const expectedChecksum = (entry as JSZip.JSZipObject & { _data?: { crc32?: number } })._data?.crc32;
      if (typeof expectedChecksum !== "number") throw new Error("member-corrupt");
      verifyZipMemberChecksum(bytes, expectedChecksum);
      const contentHash = createHash("sha256").update(bytes).digest("hex");
      const duplicateContent = markDuplicateContent(contentHash, seenContentHashes);
      const knownJobs = await query<{ id: string; status: string; created_at: string }>(
        `select id, status, created_at::text as created_at
           from public.ai_jobs
          where project_id = $1::uuid and document_id = $2::uuid
            and job_type = 'parse_document'
            and status in ('queued', 'processing')
          order by created_at desc
          limit 1`,
        [projectId, knownDocument.id],
      );
      expandedBytes += knownDocument.file_size;
      const knownJob = latestActiveParseJob(knownJobs);
      setMember(manifest, {
        index,
        identity,
        displayPath: sanitizeDisplayPath(normalizedName),
        status: "accepted",
        documentId: knownDocument.id,
        jobId: knownJob?.id,
        processingStatus: knownDocument.processing_status,
        size: knownDocument.file_size,
        contentHash,
        ...((duplicate || duplicateContent) ? {
          duplicateWarning: duplicateContent
            ? "Same content as another archive member."
            : "Same filename as another archive member.",
        } : {}),
      });
      if (!(await saveManifest(user.id, projectId, submissionId, attemptToken, manifest))) {
        return lostOwnershipResponse(submissionId);
      }
      continue;
    }
    let memberStoragePath: string | null = null;
    try {
      const remaining = maxExpandedArchiveBytes - expandedBytes;
      const bytes = await readZipMember(entry, Math.min(maxEvidenceFileSizeBytes, remaining), maxEvidenceFileSizeBytes);
      const expectedChecksum = (entry as JSZip.JSZipObject & { _data?: { crc32?: number } })._data?.crc32;
      if (typeof expectedChecksum !== "number") throw new Error("member-corrupt");
      verifyZipMemberChecksum(bytes, expectedChecksum);
      if (!hasEvidenceSignature(bytes, normalizedName) || !(await hasValidOfficePackage(bytes, normalizedName))) {
        setMember(manifest, {
          index,
          identity,
          displayPath: sanitizeDisplayPath(normalizedName),
          status: "rejected",
          reason: "File content does not match a supported evidence format.",
        });
        if (!(await saveManifest(user.id, projectId, submissionId, attemptToken, manifest))) {
          return lostOwnershipResponse(submissionId);
        }
        continue;
      }
      expandedBytes += bytes.byteLength;
      const contentHash = createHash("sha256").update(bytes).digest("hex");
      const duplicateContent = markDuplicateContent(contentHash, seenContentHashes);
      const memberName = normalizedName.split("/").filter(Boolean).join("/");
      const safeName = sanitizeStorageName(memberName);
      memberStoragePath = `${projectId}/${crypto.randomUUID()}-${safeName}`;
      // Server-side upload keeps the storage_objects registry in sync.
      await putObject(memberStoragePath, bytes, memberMimeType, DEFAULT_BUCKET);

      const duplicateFile = await queryOne<{ id: string }>(
        `select id from public.documents where project_id = $1::uuid and file_name = $2 limit 1`,
        [projectId, fileName],
      );
      const processable = isProcessableEvidenceFile(new File([], fileName, { type: memberMimeType }));
      const memberRecord = await callRpc<{ document_id?: string | null; job_id?: string | null; queued?: boolean; created?: boolean } | undefined>(
        "create_document_with_job",
        [
          projectId,
          submissionId,
          identity,
          fileName,
          fileName,
          bytes.byteLength,
          memberMimeType,
          memberStoragePath,
          "unknown",
          null,
          processable,
          "zip_import",
          { archive_name: archiveName, archive_member: memberName },
          contentHash,
        ],
        { actorId: user.id },
      );
      if (!memberRecord?.document_id) throw new Error("document-create-failed");
      // The RPC may have lost the race for this submission/member identity to
      // a concurrent candidate with a different Storage path. It returns the
      // canonical document; only our own losing candidate path is removed, and
      // only after proving no document row references it.
      const canonical = await queryOne<{ id: string; storage_path: string; processing_status: string; file_size: number }>(
        `select id, storage_path, processing_status, file_size
           from public.documents
          where id = $1::uuid and project_id = $2::uuid
          limit 1`,
        [memberRecord.document_id, projectId],
      );
      if (!canonical) throw new Error("document-create-failed");
      if (canonical.storage_path !== memberStoragePath) {
        const discarded = await discardOwnedCandidate(projectId, memberStoragePath);
        if (!discarded.removed) {
          manifest.cleanupPaths = [...new Set([...(manifest.cleanupPaths ?? []), memberStoragePath])];
          manifest.cleanupError = "A superseded duplicate member object could not be removed; cleanup will retry.";
        }
      }
      const jobId = memberRecord.job_id ? String(memberRecord.job_id) : undefined;
      const processingStatus = canonical.processing_status;
      const resultReason = processable && !memberRecord.queued ? "Imported; analysis could not be queued." : undefined;
      setMember(manifest, {
        index,
        identity,
        displayPath: sanitizeDisplayPath(normalizedName),
        status: "accepted",
        ...(!processable ? { reason: "Retained as reference evidence; this format was not analyzed." } : {}),
        size: canonical.file_size ?? bytes.byteLength,
        documentId: canonical.id,
        jobId,
        processingStatus,
        contentHash,
        ...((duplicate || duplicateContent || duplicateFile) ? {
          duplicateWarning: [
            duplicate ? "Same filename as another archive member." : "",
            duplicateContent ? "Same content as another archive member." : "",
            duplicateFile ? "Same filename already exists in the project." : "",
          ].filter(Boolean).join(" "),
        } : {}),
        ...(resultReason ? { reason: resultReason } : {}),
      });
    } catch (error) {
      const memberError = error instanceof Error ? error.message : "";
      let cleanupError: string | undefined;
      if (memberStoragePath) {
        const discarded = await discardOwnedCandidate(projectId, memberStoragePath);
        if (discarded.referenced) {
          // The canonical row already points at this object; never delete it.
        } else if (!discarded.removed) {
          manifest.cleanupPaths = [...new Set([...(manifest.cleanupPaths ?? []), memberStoragePath])];
          manifest.cleanupError = "A temporary extracted member could not be removed; cleanup will retry.";
          cleanupError = manifest.cleanupError;
        } else {
          manifest.cleanupPaths = (manifest.cleanupPaths ?? []).filter((path) => path !== memberStoragePath);
        }
      }
      const reason = memberError === "member-size-limit"
        ? `Member exceeds ${Math.round(maxEvidenceFileSizeBytes / 1024 / 1024)} MiB.`
        : memberError === "expanded-size-limit"
          ? `Archive expansion exceeds ${Math.round(maxExpandedArchiveBytes / 1024 / 1024)} MiB.`
          : memberError === "member-corrupt"
            ? "Member contents are corrupt; checksum validation failed."
            : "Member import failed. Retry the archive to continue without duplicating completed members.";
      setMember(manifest, {
        index,
        identity,
        displayPath: sanitizeDisplayPath(normalizedName),
        status: memberError === "member-corrupt" ? "rejected" : "failed",
        reason,
        ...(cleanupError ? { cleanupStoragePath: memberStoragePath!, cleanupError } : {}),
      });
    }

    if (!(await saveManifest(user.id, projectId, submissionId, attemptToken, manifest))) {
      return lostOwnershipResponse(submissionId);
    }
  }

  const hasFailures = manifest.members.some((member) => member.status === "failed");
  manifest.status = hasFailures ? "retry_required" : "cleanup_pending";
  if (!hasFailures) manifest.cleanupError = "Archive results are saved; temporary Storage cleanup is pending.";
  if (hasFailures && !(await saveManifest(user.id, projectId, submissionId, attemptToken, manifest, true))) {
    return lostOwnershipResponse(submissionId);
  }
  if (!hasFailures) {
    const cleaned = await discardArchive(user.id, projectId, submissionId, storagePath, manifest, attemptToken);
    if (!cleaned) {
      return NextResponse.json({
        message: manifest.cleanupError ?? "Archive cleanup is pending. Retry cleanup.",
        manifest,
        cleanupPending: true,
        retryAvailable: true,
        submissionId,
      }, { status: 503 });
    }
  }
  return NextResponse.json({ ok: true, manifest, retryAvailable: hasFailures, submissionId });
}

async function claimArchive(
  actorId: string,
  input: {
    projectId: string;
    submissionId: string;
    storagePath: string;
    fingerprint: string;
    retryMemberIdentity: string | null;
  },
): Promise<{ ok: true; attemptToken: string; manifest: ArchiveManifest } | { ok: false; error: NextResponse }> {
  let record: { attempt_token?: string; manifest?: unknown } | undefined;
  try {
    record = await callRpc<{ attempt_token?: string; manifest?: unknown } | undefined>(
      "claim_archive_import",
      [
        input.projectId,
        input.submissionId,
        input.storagePath,
        input.fingerprint,
        input.retryMemberIdentity,
      ],
      { actorId },
    );
  } catch (error) {
    return { ok: false, error: archiveClaimError(error instanceof Error ? error.message : String(error), input.submissionId) };
  }
  const manifest = parseManifest(record?.manifest);
  if (!record?.attempt_token || !manifest) {
    return { ok: false, error: archiveClaimError("", input.submissionId) };
  }
  return { ok: true, attemptToken: record.attempt_token, manifest };
}

function archiveClaimError(message: string, submissionId: string) {
  const status = /not found/i.test(message)
    ? 404
    : /already in progress|no longer current|changed after|already started|not available for retry/i.test(message)
      ? 409
      : 500;
  return NextResponse.json(
    { message: status === 500 ? "Could not start archive processing. Retry the import." : message, submissionId },
    { status },
  );
}

function lostOwnershipResponse(submissionId: string) {
  return NextResponse.json(
    {
      message: "This archive import was superseded by another request. Refresh the archive status and retry.",
      submissionId,
    },
    { status: 409 },
  );
}

async function discardArchive(
  actorId: string,
  projectId: string,
  submissionId: string,
  storagePath: string,
  manifest: ArchiveManifest,
  attemptToken: string,
) {
  const paths = [...new Set([storagePath, ...(manifest.cleanupPaths ?? [])]
    .filter((path) => path.startsWith(`${projectId}/`)))];
  manifest.status = "cleanup_pending";
  manifest.cleanupError ??= "Archive results are saved; temporary Storage cleanup is pending.";
  if (!(await saveManifest(actorId, projectId, submissionId, attemptToken, manifest))) {
    manifest.cleanupError = "Cleanup is pending, but its ownership could not be confirmed. Retry cleanup.";
    return false;
  }
  const owners = await query<{ storage_path: string }>(
    `select storage_path from public.documents
      where project_id = $1::uuid and storage_path = any($2::text[])`,
    [projectId, paths],
  );
  const canonicalPaths = new Set(owners.map((owner) => owner.storage_path));
  const unreferencedPaths = paths.filter((path) => !canonicalPaths.has(path));
  try {
    for (const path of unreferencedPaths) {
      await deleteObject(path, DEFAULT_BUCKET);
    }
  } catch {
    manifest.cleanupError = "Archive results are saved, but temporary Storage cleanup failed. Retry cleanup.";
    await saveManifest(actorId, projectId, submissionId, attemptToken, manifest, true);
    return false;
  }
  manifest.status = "complete";
  manifest.cleanupPaths = [];
  manifest.cleanupError = undefined;
  let completed: unknown;
  try {
    completed = await callRpc<unknown>(
      "complete_archive_cleanup",
      [
        projectId,
        submissionId,
        attemptToken,
        { ...manifest, status: "complete", cleanupPaths: [], cleanupError: null },
      ],
      { actorId },
    );
  } catch {
    completed = undefined;
  }
  if (completed !== true) {
    manifest.status = "cleanup_pending";
    manifest.cleanupError = "Temporary Storage objects were removed, but the submission could not be cleared. Retry cleanup.";
    await saveManifest(actorId, projectId, submissionId, attemptToken, manifest, true);
    return false;
  }
  return true;
}

// A candidate object is owned by this request only while no document row
// references it. Anything already canonical is left alone.
async function discardOwnedCandidate(projectId: string, storagePath: string) {
  const owner = await queryOne<{ id: string }>(
    `select id from public.documents
      where project_id = $1::uuid and storage_path = $2
      limit 1`,
    [projectId, storagePath],
  );
  if (owner) return { removed: false, referenced: true };
  try {
    await deleteObject(storagePath, DEFAULT_BUCKET);
    return { removed: true, referenced: false };
  } catch {
    return { removed: false, referenced: false };
  }
}

async function hasValidOfficePackage(bytes: Buffer, fileName: string) {
  const extension = fileName.toLowerCase().split(".").at(-1);
  const requiredEntry = extension === "docx"
    ? "word/document.xml"
    : extension === "xlsx"
      ? "xl/workbook.xml"
      : extension === "pptx"
        ? "ppt/presentation.xml"
        : null;
  if (!requiredEntry) return true;
  try {
    inspectZipDirectory(bytes);
    const archive = await JSZip.loadAsync(bytes);
    return Boolean(archive.file("[Content_Types].xml") && archive.file(requiredEntry));
  } catch {
    return false;
  }
}

function setMember(manifest: ArchiveManifest, member: MemberOutcome) {
  const index = manifest.members.findIndex((existing) => existing.index === member.index);
  if (index < 0) manifest.members.push(member);
  else manifest.members[index] = member;
}

function parseManifest(value: unknown): ArchiveManifest | null {
  if (!value || typeof value !== "object" || !("fingerprint" in value) || !("members" in value)) return null;
  const candidate = value as ArchiveManifest;
  return typeof candidate.fingerprint === "string" && Array.isArray(candidate.members)
    ? {
        ...candidate,
        cleanupPaths: Array.isArray(candidate.cleanupPaths)
          ? candidate.cleanupPaths.filter((path): path is string => typeof path === "string")
          : [],
      }
    : null;
}

async function saveManifest(
  actorId: string,
  projectId: string,
  submissionId: string,
  attemptToken: string,
  manifest: ArchiveManifest,
  releaseClaim = false,
) {
  try {
    return (await callRpc<boolean>(
      "save_archive_manifest",
      [
        projectId,
        submissionId,
        attemptToken,
        manifest,
        releaseClaim,
      ],
      { actorId },
    )) === true;
  } catch {
    return false;
  }
}

function sanitizeDisplayPath(name: string) {
  return name.replaceAll("\\", "/").split("/").filter((part) => part && part !== "." && part !== "..").join("/");
}

function sanitizeStorageName(name: string) {
  return sanitizeDisplayPath(name).replace(/[^a-zA-Z0-9._/-]/g, "-").replaceAll("/", "-");
}
