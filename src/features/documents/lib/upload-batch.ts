export type ArchiveMemberResult = {
  index: number;
  displayPath: string;
  status: "accepted" | "rejected" | "failed";
  reason?: string;
  duplicateWarning?: string;
};

export function normalizeArchiveMemberResults(value: unknown): ArchiveMemberResult[] | null {
  let members: unknown;
  if (Array.isArray(value)) {
    members = value;
  } else if (value && typeof value === "object" && "members" in value) {
    members = value.members;
  } else {
    return null;
  }
  if (!Array.isArray(members) || !members.every(isArchiveMemberResult)) return null;
  return members;
}

function isArchiveMemberResult(value: unknown): value is ArchiveMemberResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const member = value as Record<string, unknown>;
  return typeof member.index === "number" &&
    Number.isSafeInteger(member.index) &&
    typeof member.displayPath === "string" &&
    (member.status === "accepted" || member.status === "rejected" || member.status === "failed") &&
    (member.reason === undefined || typeof member.reason === "string") &&
    (member.duplicateWarning === undefined || typeof member.duplicateWarning === "string");
}

// A new selection is always a new attempt: neither the file name nor its byte
// size can identify a retry, so there is nothing to match here. Explicit
// retries reuse only the attempt the failed item already carries.
export function planSubmissionRows(fileNames: readonly string[]) {
  return {
    needsRegularBatch: fileNames.some((name) => !name.toLowerCase().endsWith(".zip")),
    needsZipRow: fileNames.map((name) => name.toLowerCase().endsWith(".zip")),
  };
}
export function groupUploadBatches<
  TSubmission extends { batchId: string },
  TDocument extends { submissionBatchId: string | null },
>(submissions: readonly TSubmission[], documents: readonly TDocument[]) {
  return [...new Set(submissions.map((submission) => submission.batchId))].map((batchId) => ({
    batchId,
    submissions: submissions.filter((submission) => submission.batchId === batchId),
    documents: documents.filter((document) => document.submissionBatchId === batchId),
  }));
}

export type DocumentVersionInfo = {
  versionNumber: number;
  totalVersions: number;
  contentRelation: "initial" | "updated_content" | "identical_content" | "unknown";
};

function normalizedFileNameKey(fileName: string) {
  return fileName.trim().toLocaleLowerCase("en-US");
}

export function classifySameNameVersions(
  documents: ReadonlyArray<{ id: string; fileName: string; contentHash?: string | null; createdAt: string }>,
): Map<string, DocumentVersionInfo> {
  const byName = new Map<string, Array<{ id: string; fileName: string; contentHash?: string | null; createdAt: string }>>();
  for (const doc of documents) {
    const key = normalizedFileNameKey(doc.fileName);
    if (!key) continue;
    const list = byName.get(key) ?? [];
    list.push(doc);
    byName.set(key, list);
  }
  const result = new Map<string, DocumentVersionInfo>();
  for (const group of byName.values()) {
    if (group.length <= 1) continue;
    const sorted = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    for (let index = 0; index < sorted.length; index += 1) {
      const doc = sorted[index];
      let contentRelation: DocumentVersionInfo["contentRelation"] = "initial";
      if (index > 0) {
        const priorHashes = sorted
          .slice(0, index)
          .map((item) => item.contentHash)
          .filter((hash): hash is string => Boolean(hash));
        if (doc.contentHash && priorHashes.includes(doc.contentHash)) {
          contentRelation = "identical_content";
        } else if (doc.contentHash && priorHashes.length > 0) {
          contentRelation = "updated_content";
        } else {
          contentRelation = "unknown";
        }
      }
      result.set(doc.id, {
        versionNumber: index + 1,
        totalVersions: sorted.length,
        contentRelation,
      });
    }
  }
  return result;
}

export function classifyIncomingFileVersion(
  fileName: string,
  contentHash: string | null,
  existing: ReadonlyArray<{ fileName: string; contentHash?: string | null }>,
): { sameNameCount: number; contentRelation: "new_name" | "updated_content" | "identical_content" | "unknown" } {
  const key = normalizedFileNameKey(fileName);
  const matches = existing.filter((doc) => normalizedFileNameKey(doc.fileName) === key);
  if (matches.length === 0) return { sameNameCount: 0, contentRelation: "new_name" };
  const priorHashes = matches
    .map((doc) => doc.contentHash)
    .filter((hash): hash is string => Boolean(hash));
  if (contentHash && priorHashes.includes(contentHash)) {
    return { sameNameCount: matches.length, contentRelation: "identical_content" };
  }
  if (contentHash && priorHashes.length > 0) {
    return { sameNameCount: matches.length, contentRelation: "updated_content" };
  }
  return { sameNameCount: matches.length, contentRelation: "unknown" };
}
