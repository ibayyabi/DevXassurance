import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
const js = ts.transpileModule(readFileSync("src/features/documents/lib/upload-batch.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const {
  planSubmissionRows,
  groupUploadBatches,
  normalizeArchiveMemberResults,
  classifySameNameVersions,
  classifyIncomingFileVersion,
} = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
test("archive outcomes normalize full manifests and corrupt-package rejection arrays", () => {
  const accepted = [{ index: 0, displayPath: "reports/safe.txt", status: "accepted" }];
  const rejected = [{ index: 0, displayPath: "broken.zip", status: "rejected", reason: "Archive is corrupt." }];
  assert.deepEqual(normalizeArchiveMemberResults({ status: "complete", members: accepted }), accepted);
  assert.deepEqual(normalizeArchiveMemberResults(rejected), rejected);
});
test("malformed archive outcomes are rejected instead of presented as empty success", () => {
  assert.equal(normalizeArchiveMemberResults(null), null);
  assert.equal(normalizeArchiveMemberResults({ message: "Archive is corrupt." }), null);
  assert.equal(normalizeArchiveMemberResults({ members: "invalid" }), null);
  assert.equal(normalizeArchiveMemberResults({ members: [{ status: "accepted" }] }), null);
});
test("two ZIPs get independent rows while ordinary files share one batch row", () => {
  const files = ["a.zip", "b.zip", "notes.txt"];
  assert.deepEqual(planSubmissionRows(files), { needsRegularBatch: true, needsZipRow: [true, true, false] });
});
test("an identical name and size is always a new attempt, never a retry match", () => {
  // The planner only ever sees names and sizes; there is no candidate matching
  // left, so a deliberate re-upload of the same ZIP starts its own submission.
  assert.deepEqual(planSubmissionRows(["a.zip", "a.zip"]), { needsRegularBatch: false, needsZipRow: [true, true] });
  assert.deepEqual(planSubmissionRows(["a.txt", "a.txt"]), { needsRegularBatch: true, needsZipRow: [false, false] });
});
test("reloaded batch summary groups ordinary files and archive subsubmissions by shared batch ID", () => {
  const groups = groupUploadBatches(
    [{ id: "ordinary-row", batchId: "batch-7", archiveName: null }, { id: "zip-row", batchId: "batch-7", archiveName: "bundle.zip" }],
    [{ id: "doc-a", submissionBatchId: "batch-7", fileName: "notes.txt" }, { id: "member-b", submissionBatchId: "batch-7", fileName: "inside.csv" }],
  );
  assert.deepEqual(groups.map((group) => [group.batchId, group.submissions.length, group.documents.map((doc) => doc.fileName)]), [
    ["batch-7", 2, ["notes.txt", "inside.csv"]],
  ]);
});

test("same-filename documents classify initial, updated content, and identical content versions", () => {
  const existing = [
    { id: "d1", fileName: "Weekly.xlsx", contentHash: "hash-oct-01", createdAt: "2026-10-01T00:00:00Z" },
    { id: "d2", fileName: "weekly.xlsx", contentHash: "hash-oct-15", createdAt: "2026-10-15T00:00:00Z" },
    { id: "d3", fileName: "Weekly.xlsx", contentHash: "hash-oct-15", createdAt: "2026-10-16T00:00:00Z" },
    { id: "d4", fileName: "Unique.xlsx", contentHash: "hash-unique", createdAt: "2026-10-02T00:00:00Z" },
  ];
  const versions = classifySameNameVersions(existing);
  assert.deepEqual(versions.get("d1"), { versionNumber: 1, totalVersions: 3, contentRelation: "initial" });
  assert.deepEqual(versions.get("d2"), { versionNumber: 2, totalVersions: 3, contentRelation: "updated_content" });
  assert.deepEqual(versions.get("d3"), { versionNumber: 3, totalVersions: 3, contentRelation: "identical_content" });
  assert.equal(versions.get("d4"), undefined);

  assert.deepEqual(classifyIncomingFileVersion("Other.xlsx", "hash-x", existing), {
    sameNameCount: 0,
    contentRelation: "new_name",
  });
  assert.deepEqual(classifyIncomingFileVersion("Weekly.xlsx", "hash-oct-22", existing), {
    sameNameCount: 3,
    contentRelation: "updated_content",
  });
  assert.deepEqual(classifyIncomingFileVersion("Weekly.xlsx", "hash-oct-01", existing), {
    sameNameCount: 3,
    contentRelation: "identical_content",
  });
});
