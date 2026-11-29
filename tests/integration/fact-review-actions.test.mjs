import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync("src/features/documents/actions/document-actions.ts", "utf8");
const code = ts.transpileModule(source.slice(source.indexOf("export async function updateExtractedFact("), source.indexOf("export async function generateDocumentSummary(")), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.replace("export ", "");

const retryCode = ts.transpileModule(
  source.slice(source.indexOf("export async function retryDocumentProcessing("), source.indexOf("export async function deleteDocument(")),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText.replace("export ", "");
function retrySetup({ role = "admin", documentStatus = "processing", latestJob = null } = {}) {
  const rpcCalls = [];
  const paths = [];
  const reads = [];
  const queryOne = async (sql) => {
    const table = /from public\.(\w+)/.exec(sql)?.[1];
    reads.push(table);
    if (table === "documents") return { processing_status: documentStatus };
    if (table === "ai_jobs") return latestJob;
    return null;
  };
  const callRpc = async (name, args) => {
    rpcCalls.push({ name, args });
    return null;
  };
  const action = new Function(
    "requireProjectMembership",
    "canManageProject",
    "revalidatePath",
    "queryOne",
    "callRpc",
    `${retryCode}; return retryDocumentProcessing;`,
  )(
    async () => ({ user: { id: "user-1" }, membership: { role } }),
    (value) => value === "admin",
    (path) => paths.push(path),
    queryOne,
    callRpc,
  );
  return { action, paths, reads, rpcCalls };
}
function retryForm(expectedExpiredJobId) {
  const data = new FormData();
  data.set("projectId", "project-1");
  data.set("documentId", "document-1");
  if (expectedExpiredJobId) data.set("expectedExpiredJobId", expectedExpiredJobId);
  return data;
}
function setup({ role = "admin", error = null, missing = false, reviewOwners = [], projectFacts = [] } = {}) {
  const writes = [];
  const statusWrites = [];
  const paths = [];
  let ownerRead = 0;
  const withTransaction = async (fn) => fn({
    async query(sql, params) {
      writes.push({ sql, params });
      if (error) throw new Error(error.message);
      const factIds = params.find(Array.isArray);
      return { rows: missing ? [] : factIds.map((id) => ({ id })) };
    },
  });
  const query = async (sql) => {
    if (/join public\.extraction_runs/.test(sql)) {
      return ownerRead++ === 0 ? reviewOwners : projectFacts;
    }
    return [];
  };
  const queryOne = async (sql, params) => {
    if (/update public\.documents/.test(sql)) {
      statusWrites.push({ sql, params });
      return { id: "doc-ready" };
    }
    return null;
  };
  const action = new Function(
    "requireProjectMembership",
    "canManageProject",
    "revalidatePath",
    "query",
    "queryOne",
    "withTransaction",
    `${code};return updateExtractedFact;`,
  )(
    async (id) => { assert.equal(id, "project-1"); return { user: { id: "user-1" }, membership: { role } }; },
    (value) => value === "admin", (path) => paths.push(path),
    query, queryOne, withTransaction,
  );
  return { action, writes, statusWrites, paths };
}
function form(intent, ids = ["fact-1"], value) {
  const data = new FormData();
  data.set("projectId", "project-1");
  data.set("intent", intent);
  ids.forEach((id) => data.append("factIds", id));
  if (value !== undefined) data.set("editedValue", value);
  return data;
}

test("accept/reject and accept-all persist project-scoped states without rewriting original values", async () => {
  for (const [intent, state] of [["accept", "user_confirmed"], ["reject", "user_rejected"]]) {
    const { action, writes, paths } = setup();
    await action(form(intent, ["fact-1", "fact-2", "fact-1"]));
    assert.equal(writes.length, 1);
    assert.match(writes[0].sql, /update public\.extracted_facts/);
    assert.match(writes[0].sql, /confirmation_state = \$1/);
    assert.ok(!/edited_value/.test(writes[0].sql), "accept/reject never touch the extracted value");
    assert.equal(writes[0].params[0], state);
    assert.deepEqual(writes[0].params[1], ["fact-1", "fact-2"]);
    assert.equal(writes[0].params[2], "project-1");
    assert.deepEqual(paths, ["/app/projects/project-1/documents"]);
  }
});
test("completes only documents whose extracted facts all have reviewer decisions", async () => {
  const { action, statusWrites, paths } = setup({
    reviewOwners: [
      { document_id: "doc-ready" },
      { document_id: "doc-pending" },
    ],
    projectFacts: [
      { document_id: "doc-ready", confirmation_state: "user_confirmed" },
      { document_id: "doc-ready", confirmation_state: "user_edited" },
      { document_id: "doc-ready", confirmation_state: "user_rejected" },
      { document_id: "doc-pending", confirmation_state: "user_confirmed" },
      { document_id: "doc-pending", confirmation_state: "ai_extracted" },
    ],
  });
  await action(form("accept", ["fact-ready", "fact-pending"]));
  assert.equal(statusWrites.length, 1);
  assert.match(statusWrites[0].sql, /processing_status = 'completed'/);
  assert.match(statusWrites[0].sql, /processing_status = 'needs_review'/);
  assert.equal(statusWrites[0].params[0], "project-1");
  assert.deepEqual(statusWrites[0].params[1], ["doc-ready"]);
  assert.deepEqual([...paths].sort(), ["/app/projects/project-1/documents", "/app/projects/project-1/assurance"].sort());
});

test("edit preserves original extraction and supports the previous factId contract", async () => {
  const { action, writes } = setup();
  const data = new FormData();
  data.set("projectId", "project-1"); data.set("factId", "fact-1"); data.set("editedValue", " Corrected wording ");
  await action(data);
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /edited_value = \$2/);
  assert.equal(writes[0].params[0], "user_edited");
  assert.equal(writes[0].params[1], "Corrected wording");
  assert.deepEqual(writes[0].params[2], ["fact-1"]);
  assert.equal(writes[0].params[3], "project-1");
});

test("invalid reviews, insufficient permission, database failures and missing facts never report success", async () => {
  for (const data of [form("other"), form("edit", ["fact-1"], " "), form("edit", ["fact-1", "fact-2"], "value"), form("accept", [])]) {
    const { action, writes } = setup();
    await assert.rejects(action(data), /valid fact review/); assert.equal(writes.length, 0);
  }
  const denied = setup({ role: "viewer" });
  await assert.rejects(denied.action(form("accept")), /permission/);
  assert.equal(denied.writes.length, 0);
  const { action: broken, paths } = setup({ error: { message: "Database unavailable" } });
  await assert.rejects(broken(form("accept")), /Database unavailable/);
  assert.equal(paths.length, 0);
  const { action: missing, paths: missingPaths } = setup({ missing: true });
  await assert.rejects(missing(form("accept")), /no longer available/);
  assert.equal(missingPaths.length, 0);
});

test("a manual retry requires the latest processing lease to be verifiably expired", async () => {
  const expired = retrySetup({
    latestJob: {
      id: "job-1",
      status: "processing",
      claim_token: "claim-1",
      lease_expires_at: "2000-01-01T00:00:00.000Z",
    },
  });
  await expired.action(retryForm("job-1"));
  assert.deepEqual(expired.rpcCalls, [{
    name: "retry_expired_document_job",
    args: ["project-1", "document-1", "job-1", "claim-1", "2000-01-01T00:00:00.000Z"],
  }]);

  for (const latestJob of [
    { id: "job-1", status: "processing", claim_token: "claim-1", lease_expires_at: "2999-01-01T00:00:00.000Z" },
    { id: "job-1", status: "processing", claim_token: "claim-1", lease_expires_at: null },
    { id: "job-1", status: "processing", claim_token: null, lease_expires_at: "2000-01-01T00:00:00.000Z" },
    { id: "new-job", status: "processing", claim_token: "claim-2", lease_expires_at: "2000-01-01T00:00:00.000Z" },
  ]) {
    const candidate = retrySetup({ latestJob });
    await assert.rejects(candidate.action(retryForm("job-1")), /verifiably expired/);
    assert.equal(candidate.rpcCalls.length, 0);
  }
});


test("expired-lease retries retain role authorization while failed retries remain available", async () => {
  const denied = retrySetup({
    role: "viewer",
    latestJob: {
      id: "job-1",
      status: "processing",
      claim_token: "claim-1",
      lease_expires_at: "2000-01-01T00:00:00.000Z",
    },
  });
  await assert.rejects(denied.action(retryForm("job-1")), /role cannot/);
  assert.equal(denied.rpcCalls.length, 0);
  assert.deepEqual(denied.reads, []);

  const failed = retrySetup({ documentStatus: "failed" });
  await failed.action(retryForm());
  assert.deepEqual(failed.rpcCalls, [{
    name: "retry_document_job",
    args: ["project-1", "document-1"],
  }]);
  assert.deepEqual(failed.reads, ["documents", "ai_jobs"]);
});

test("failed-document retry cannot cancel a live or still-queued latest job", async () => {
  for (const latestJob of [
    { id: "job-active", status: "processing", claim_token: "claim-1", lease_expires_at: "2999-01-01T00:00:00.000Z" },
    { id: "job-queued", status: "queued", claim_token: null, lease_expires_at: null },
  ]) {
    const candidate = retrySetup({ documentStatus: "failed", latestJob });
    await assert.rejects(candidate.action(retryForm()), /processing job|Only failed documents|statuses differ/);
    assert.equal(candidate.rpcCalls.length, 0);
  }

  const staleStatus = retrySetup({
    documentStatus: "failed",
    latestJob: {
      id: "job-expired",
      status: "processing",
      claim_token: "claim-1",
      lease_expires_at: "2000-01-01T00:00:00.000Z",
    },
  });
  await assert.rejects(staleStatus.action(retryForm("job-expired")), /statuses differ/);
  assert.equal(staleStatus.rpcCalls.length, 0);
});
