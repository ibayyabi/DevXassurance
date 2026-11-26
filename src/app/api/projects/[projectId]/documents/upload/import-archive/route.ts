import { createHash } from "node:crypto";

import JSZip from "jszip";
import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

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

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  const { supabase, user, membership } = await requireProjectMembership(projectId);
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
    const { data: cleanupSubmission } = await supabase
      .from("document_upload_submissions")
      .select("archive_name, archive_storage_path, archive_manifest")
      .eq("id", submissionId)
      .eq("project_id", projectId)
      .eq("created_by", user.id)
      .maybeSingle();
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
    const claim = await claimArchive(supabase, {
      projectId,
      submissionId,
      storagePath: cleanupPath,
      fingerprint: cleanupManifest.fingerprint,
      retryMemberIdentity: null,
    });
    if (!claim.ok) return claim.error;
    const cleaned = await discardArchive(
      supabase,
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
    const { data: retrySubmission } = await supabase
      .from("document_upload_submissions")
      .select("archive_name, archive_storage_path, archive_manifest")
      .eq("id", submissionId)
      .eq("project_id", projectId)
      .eq("created_by", user.id)
      .maybeSingle();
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
  const { data: submission } = await supabase
    .from("document_upload_submissions")
    .select("id, batch_id, archive_storage_path, archive_manifest")
    .eq("id", submissionId)
    .eq("project_id", projectId)
    .eq("created_by", user.id)
    .maybeSingle();
  if (!submission) return NextResponse.json({ message: "Evidence submission was not found in this project." }, { status: 404 });
  const previous = parseManifest(submission.archive_manifest);
  if (previous?.status === "complete" && previous.completedStoragePath === storagePath) {
    return NextResponse.json({ ok: true, manifest: previous, submissionId });
  }
  if (submission.archive_storage_path !== storagePath) {
    return lostOwnershipResponse(submissionId);
  }

  const pathParts = storagePath.split("/");
  const objectName = pathParts.pop();
  const { data: storedObjects, error: listError } = await supabase.storage
    .from("project-evidence")
    .list(pathParts.join("/"), { search: objectName, limit: 100 });
  const storedArchive = storedObjects?.find((object) => object.name === objectName);
  const storedSize = Number(storedArchive?.metadata?.size);
  const sizeStatus = archiveSizePreflight(storedSize, fileSize, maxEvidenceFileSizeBytes, Boolean(retryMemberIdentity));
  if (listError || !storedArchive || sizeStatus !== "ok") {
    return NextResponse.json({
      message: sizeStatus === "too_large"
        ? `Archive exceeds the ${Math.round(maxEvidenceFileSizeBytes / 1024 / 1024)} MB upload limit.`
        : "The uploaded archive could not be verified. Retry the upload.",
    }, { status: sizeStatus === "too_large" ? 413 : 409 });
  }
  const { data: archive, error: downloadError } = await supabase.storage
    .from("project-evidence")
    .download(storagePath);
  if (downloadError || !archive || archive.size !== storedSize) {
    return NextResponse.json({ message: "The uploaded archive could not be verified. Retry the upload." }, { status: 409 });
  }
  fileSize = storedSize;
  const archiveBytes = Buffer.from(await archive.arrayBuffer());
  const fingerprint = createHash("sha256").update(archiveBytes).digest("hex");
  if (previous && previous.fingerprint !== fingerprint) {
    // The stored archive is not the one this manifest describes. Retire the
    // previous lineage onto its own submission in one transaction before any
    // import work, so a losing request cannot split the history.
    const { data: replacement, error: replacementError } = await supabase.rpc("replace_archive_submission", {
      p_project_id: projectId,
      p_submission_id: submissionId,
      p_expected_storage_path: storagePath,
      p_expected_fingerprint: previous.fingerprint,
      p_archive_name: archiveName,
      p_new_storage_path: storagePath,
    });
    if (replacementError || !replacement) {
      return archiveClaimError(replacementError?.message ?? "", submissionId);
    }
    submissionId = String(replacement);
  }

  const claim = await claimArchive(supabase, {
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
    const cleaned = await discardArchive(supabase, projectId, submissionId, storagePath, rejectedManifest, attemptToken);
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
      if (!(await saveManifest(supabase, projectId, submissionId, attemptToken, manifest))) {
        return lostOwnershipResponse(submissionId);
      }
      continue;
    }
    const { data: knownDocument } = await supabase
      .from("documents")
      .select("id, processing_status, file_size")
      .eq("project_id", projectId)
      .eq("submission_id", submissionId)
      .eq("archive_member_identity", identity)
      .maybeSingle();
    if (knownDocument) {
      const bytes = await readZipMember(entry, maxEvidenceFileSizeBytes, maxEvidenceFileSizeBytes);
      const expectedChecksum = (entry as JSZip.JSZipObject & { _data?: { crc32?: number } })._data?.crc32;
      if (typeof expectedChecksum !== "number") throw new Error("member-corrupt");
      verifyZipMemberChecksum(bytes, expectedChecksum);
      const contentHash = createHash("sha256").update(bytes).digest("hex");
      const duplicateContent = markDuplicateContent(contentHash, seenContentHashes);
      const { data: knownJobs } = await supabase
        .from("ai_jobs")
        .select("id, status, created_at")
        .eq("project_id", projectId)
        .eq("document_id", knownDocument.id)
        .eq("job_type", "parse_document")
        .in("status", ["queued", "processing"])
        .order("created_at", { ascending: false })
        .limit(1);
      expandedBytes += knownDocument.file_size;
      const knownJob = latestActiveParseJob(knownJobs ?? []);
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
      if (!(await saveManifest(supabase, projectId, submissionId, attemptToken, manifest))) {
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
        if (!(await saveManifest(supabase, projectId, submissionId, attemptToken, manifest))) {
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
      const { error: uploadError } = await supabase.storage
        .from("project-evidence")
        .upload(memberStoragePath, bytes, { contentType: memberMimeType, upsert: false });
      if (uploadError) throw new Error("storage-upload-failed");

      const { data: duplicateFile } = await supabase
        .from("documents")
        .select("id")
        .eq("project_id", projectId)
        .eq("file_name", fileName)
        .limit(1)
        .maybeSingle();
      const processable = isProcessableEvidenceFile(new File([], fileName, { type: memberMimeType }));
      const { data: memberRecord, error: memberError } = await supabase.rpc(
        "create_document_with_job",
        {
          p_project_id: projectId,
          p_submission_id: submissionId,
          p_archive_member_identity: identity,
          p_title: fileName,
          p_file_name: fileName,
          p_file_size: bytes.byteLength,
          p_mime_type: memberMimeType,
          p_storage_path: memberStoragePath,
          p_document_type: "unknown",
          p_document_date: null,
          p_process_automatically: processable,
          p_job_source: "zip_import",
          p_job_metadata: { archive_name: archiveName, archive_member: memberName },
          p_content_hash: contentHash,
        },
      );
      if (memberError || !memberRecord) throw new Error("document-create-failed");
      const memberPair = Array.isArray(memberRecord) ? memberRecord[0] : memberRecord;
      if (!memberPair?.document_id) throw new Error("document-create-failed");
      // The RPC may have lost the race for this submission/member identity to
      // a concurrent candidate with a different Storage path. It returns the
      // canonical document; only our own losing candidate path is removed, and
      // only after proving no document row references it.
      const { data: canonical } = await supabase
        .from("documents")
        .select("id, storage_path, processing_status, file_size")
        .eq("id", memberPair.document_id)
        .eq("project_id", projectId)
        .maybeSingle();
      if (!canonical) throw new Error("document-create-failed");
      if (canonical.storage_path !== memberStoragePath) {
        const discarded = await discardOwnedCandidate(supabase, projectId, memberStoragePath);
        if (!discarded.removed) {
          manifest.cleanupPaths = [...new Set([...(manifest.cleanupPaths ?? []), memberStoragePath])];
          manifest.cleanupError = "A superseded duplicate member object could not be removed; cleanup will retry.";
        }
      }
      const jobId = memberPair.job_id ? String(memberPair.job_id) : undefined;
      const processingStatus = canonical.processing_status;
      const resultReason = processable && !memberPair.queued ? "Imported; analysis could not be queued." : undefined;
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
        const discarded = await discardOwnedCandidate(supabase, projectId, memberStoragePath);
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

    if (!(await saveManifest(supabase, projectId, submissionId, attemptToken, manifest))) {
      return lostOwnershipResponse(submissionId);
    }
  }

  const hasFailures = manifest.members.some((member) => member.status === "failed");
  manifest.status = hasFailures ? "retry_required" : "cleanup_pending";
  if (!hasFailures) manifest.cleanupError = "Archive results are saved; temporary Storage cleanup is pending.";
  if (hasFailures && !(await saveManifest(supabase, projectId, submissionId, attemptToken, manifest, true))) {
    return lostOwnershipResponse(submissionId);
  }
  if (!hasFailures) {
    const cleaned = await discardArchive(supabase, projectId, submissionId, storagePath, manifest, attemptToken);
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
  supabase: SupabaseClient,
  input: {
    projectId: string;
    submissionId: string;
    storagePath: string;
    fingerprint: string;
    retryMemberIdentity: string | null;
  },
): Promise<{ ok: true; attemptToken: string; manifest: ArchiveManifest } | { ok: false; error: NextResponse }> {
  const { data, error } = await supabase.rpc("claim_archive_import", {
    p_project_id: input.projectId,
    p_submission_id: input.submissionId,
    p_storage_path: input.storagePath,
    p_fingerprint: input.fingerprint,
    p_retry_member_identity: input.retryMemberIdentity,
  });
  if (error) return { ok: false, error: archiveClaimError(error.message ?? "", input.submissionId) };
  const record = (Array.isArray(data) ? data[0] : data) as { attempt_token?: string; manifest?: unknown } | undefined;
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
  supabase: SupabaseClient,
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
  if (!(await saveManifest(supabase, projectId, submissionId, attemptToken, manifest))) {
    manifest.cleanupError = "Cleanup is pending, but its ownership could not be confirmed. Retry cleanup.";
    return false;
  }
  const { data: owners, error: lookupError } = await supabase.from("documents")
    .select("storage_path")
    .eq("project_id", projectId)
    .in("storage_path", paths);
  const canonicalPaths = new Set(owners?.map((owner) => owner.storage_path));
  const unreferencedPaths = paths.filter((path) => !canonicalPaths.has(path));
  const removal = !lookupError && unreferencedPaths.length
    ? await supabase.storage.from("project-evidence").remove(unreferencedPaths)
    : null;
  if (lookupError || removal?.error) {
    manifest.cleanupError = "Archive results are saved, but temporary Storage cleanup failed. Retry cleanup.";
    await saveManifest(supabase, projectId, submissionId, attemptToken, manifest, true);
    return false;
  }
  manifest.status = "complete";
  manifest.cleanupPaths = [];
  manifest.cleanupError = undefined;
  const { data, error } = await supabase.rpc("complete_archive_cleanup", {
    p_project_id: projectId,
    p_submission_id: submissionId,
    p_attempt_token: attemptToken,
    p_manifest: { ...manifest, status: "complete", cleanupPaths: [], cleanupError: null },
  });
  if (error || data !== true) {
    manifest.status = "cleanup_pending";
    manifest.cleanupError = "Temporary Storage objects were removed, but the submission could not be cleared. Retry cleanup.";
    await saveManifest(supabase, projectId, submissionId, attemptToken, manifest, true);
    return false;
  }
  return true;
}

// A candidate object is owned by this request only while no document row
// references it. Anything already canonical is left alone.
async function discardOwnedCandidate(supabase: SupabaseClient, projectId: string, storagePath: string) {
  const { data: owner, error: lookupError } = await supabase
    .from("documents")
    .select("id")
    .eq("project_id", projectId)
    .eq("storage_path", storagePath)
    .maybeSingle();
  if (owner) return { removed: false, referenced: true };
  if (lookupError) return { removed: false, referenced: false };
  const { error } = await supabase.storage.from("project-evidence").remove([storagePath]);
  return { removed: !error, referenced: false };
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
  supabase: SupabaseClient,
  projectId: string,
  submissionId: string,
  attemptToken: string,
  manifest: ArchiveManifest,
  releaseClaim = false,
) {
  const { data, error } = await supabase.rpc("save_archive_manifest", {
    p_project_id: projectId,
    p_submission_id: submissionId,
    p_attempt_token: attemptToken,
    p_manifest: manifest,
    p_release_claim: releaseClaim,
  });
  return !error && data === true;
}

function sanitizeDisplayPath(name: string) {
  return name.replaceAll("\\", "/").split("/").filter((part) => part && part !== "." && part !== "..").join("/");
}

function sanitizeStorageName(name: string) {
  return sanitizeDisplayPath(name).replace(/[^a-zA-Z0-9._/-]/g, "-").replaceAll("/", "-");
}
