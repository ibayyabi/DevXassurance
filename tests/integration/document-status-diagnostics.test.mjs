// Ticket 07: project-scoped, role-gated job diagnostics and truthful status
// messaging. Pure fixtures; no database, no network.
//
// node --test tests/integration/document-status-diagnostics.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function loadESM(relativePath) {
  const code = ts.transpileModule(
    readFileSync(path.join(repoRoot, relativePath), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

function loadCjs(relativePath, dependencies) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(
    readFileSync(path.join(repoRoot, relativePath), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  new Function("require", "module", "exports", code)((id) => {
    if (!(id in dependencies)) throw new Error(`Unexpected import ${id}`);
    return dependencies[id];
  }, loaded, loaded.exports);
  return loaded.exports;
}

const status = await loadESM("src/features/documents/lib/processing-status.ts");

// job-diagnostics reads through the pg pool: the mock object stays mutable so
// each test can script the rows or failures of the single diagnostics query.
const poolMock = {};
const jobDiagnosticsSource = readFileSync(
  path.join(repoRoot, "src/features/documents/lib/job-diagnostics.ts"),
  "utf8",
);
const { mapJobDiagnostic, fetchJobDiagnostics } = loadCjs(
  "src/features/documents/lib/job-diagnostics.ts",
  { "@/lib/db/pool": poolMock },
);

test("every processing state has a distinct label, cause, and action", () => {
  const states = ["uploaded", "queued", "processing", "needs_review", "completed", "failed", "cancelled"];
  const labels = states.map((state) => status.processingLabel(state));
  assert.deepEqual([...new Set(labels)].length, states.length, "labels must be distinct");
  for (const state of states) {
    assert.ok(status.processingCause(state), `${state} states its cause`);
    assert.ok(status.processingAction(state), `${state} states its action`);
  }
  // The five ticket statuses never collapse into one another.
  const five = ["queued", "processing", "failed", "needs_review", "completed"].map(status.processingLabel);
  assert.equal(new Set(five).size, 5);
  assert.match(status.processingCause("processing"), /tidak memastikan lease masih aktif/i);
  assert.match(status.processingCause("failed"), /tidak membuktikan penyebab historis/i);
});

test("queue and processing guidance uses diagnostic evidence without assuming recovery", () => {
  const quota = {
    status: "queued",
    errorCode: "llm_provider_transient_failure",
    errorMessage: "The configured AI provider returned HTTP 429.",
    retryPending: true,
    leaseActive: false,
    leaseExpired: false,
    leaseUnknown: false,
  };
  assert.match(status.processingAction("queued"), /worker memeriksa antrean/i);
  assert.match(status.processingCause("queued", quota), /HTTP 429/);
  assert.match(status.processingAction("queued", quota), /pulihkan kuota/i);
  assert.match(status.processingAction("failed", quota), /jangan mulai ulang manual/i);
  assert.match(status.processingAction("queued", { errorMessage: "HTTP 429" }), /backoff tidak dapat dipastikan/i);
  const expired = {
    status: "processing",
    errorCode: null,
    errorMessage: null,
    retryPending: false,
    leaseActive: false,
    leaseExpired: true,
    leaseUnknown: false,
  };
  assert.match(status.processingCause("processing", expired), /tidak memastikan pekerja telah berhenti/i);
  assert.match(status.processingAction("processing", expired), /Antrekan ulang attempt kedaluwarsa/);
  assert.match(status.processingAction("processing", { ...expired, attemptCount: 3, maxAttempts: 3 }), /batas percobaan tercapai.*job gagal/i);
  assert.match(status.processingAction("failed", expired), /status dokumen tidak cocok/);
});

test("completed never implies full assurance coverage; needs_review is not a failure", () => {
  assert.match(status.processingCause("completed"), /bukan dari status ini|coverage/);
  assert.match(status.processingStateDescriptions.needs_review, /bukan kegagalan/);
  assert.match(status.processingAction("needs_review"), /kesenjangan bukti/);
});

test("completed processing does not imply there were no warnings", () => {
  assert.doesNotMatch(status.processingStateDescriptions.completed, /tanpa peringatan/i);
});

test("deferred quota groups describe checkpoint reuse, not evidence absence", () => {
  assert.match(status.processingAction("failed"), /dipakai ulang/);
  assert.match(status.processingAction("failed"), /429/);
  assert.doesNotMatch(status.processingAction("failed"), /tidak ada evidence|absent/i);
});

test("job diagnostics classify lease activity, backoff, and attempts", () => {
  const now = new Date("2026-11-05T10:00:00Z");
  const active = mapJobDiagnostic({
    id: "job-1",
    document_id: "doc-1",
    status: "processing",
    error_code: null,
    error_message: null,
    attempt_count: 2,
    max_attempts: 3,
    lease_expires_at: "2026-11-05T10:04:00Z",
    available_at: null,
    claimed_at: "2026-11-05T09:55:00Z",
  }, now);
  assert.equal(active.leaseActive, true);
  assert.equal(active.leaseExpired, false);
  assert.equal(active.retryPending, false);

  const stale = mapJobDiagnostic({
    id: "job-1",
    document_id: "doc-1",
    status: "processing",
    error_code: null,
    error_message: null,
    attempt_count: 2,
    max_attempts: 3,
    lease_expires_at: "2026-11-05T09:44:00Z",
    available_at: null,
    claimed_at: "2026-11-05T09:30:00Z",
  }, now);
  assert.equal(stale.leaseActive, false);
  assert.equal(stale.leaseExpired, true, "an expired lease marks recoverable work, not data loss");

  const unknown = mapJobDiagnostic({
    id: "job-1",
    document_id: "doc-1",
    status: "processing",
    error_code: null,
    error_message: null,
    attempt_count: 2,
    max_attempts: 3,
    lease_expires_at: null,
    available_at: null,
    claimed_at: null,
  }, now);
  assert.equal(unknown.leaseExpired, false, "missing lease data is not proof of expiry");
  assert.equal(unknown.leaseUnknown, true);

  const backoff = mapJobDiagnostic({
    id: "job-2",
    document_id: "doc-2",
    status: "queued",
    error_code: "llm_provider_transient_failure",
    error_message: "The configured AI provider returned HTTP 429.",
    attempt_count: 1,
    max_attempts: 3,
    lease_expires_at: null,
    available_at: "2026-11-05T10:05:00Z",
    claimed_at: null,
  }, now);
  assert.equal(backoff.retryPending, true, "a future available_at is a pending backoff, not a failure");
  assert.equal(backoff.errorCode, "llm_provider_transient_failure");
});

test("diagnostic reads stay project-scoped and never expose service-role access", async () => {
  // The diagnostics module may depend only on the pg pool: loading it with
  // that single dependency proves no Supabase service-role access remains.
  assert.doesNotMatch(jobDiagnosticsSource, /supabase/i);
  const reads = [];
  poolMock.query = async (sql, params) => {
    reads.push({ sql, params });
    return [];
  };
  const diagnostics = await fetchJobDiagnostics("project-a", ["doc-1", "doc-2"]);
  assert.deepEqual([...diagnostics.keys()], []);
  assert.equal(reads.length, 1);
  const read = reads[0];
  assert.match(read.sql, /from public\.ai_jobs/);
  assert.match(read.sql, /job_type = 'parse_document'/);
  assert.match(read.sql, /project_id = \$1::uuid/);
  assert.match(read.sql, /document_id = any\(\$2::uuid\[\]\)/);
  assert.match(read.sql, /order by created_at asc, id asc/,
    "stable ordering keeps the latest job per document");
  assert.deepEqual(read.params, ["project-a", ["doc-1", "doc-2"]]);
});

test("a diagnostics read error degrades to no diagnostics instead of failing the page", async () => {
  poolMock.query = async () => {
    throw new Error("permission denied");
  };
  const diagnostics = await fetchJobDiagnostics("project-a", ["doc-1"]);
  assert.equal(diagnostics, null, "read failures stay distinguishable from a successful empty result");
});

test("a rejected diagnostics query is reported as unavailable", async () => {
  poolMock.query = () => Promise.reject(new Error("connection failed"));
  const diagnostics = await fetchJobDiagnostics("project-a", ["doc-1"]);
  assert.equal(diagnostics, null);
});

test("empty document lists skip the diagnostics query entirely", async () => {
  let queried = false;
  poolMock.query = async () => {
    queried = true;
    return [];
  };
  const diagnostics = await fetchJobDiagnostics("project-a", []);
  assert.deepEqual([...diagnostics.keys()], []);
  assert.equal(queried, false);
});

test("latest job per document wins when several parse jobs exist", async () => {
  const rows = [
    { id: "job-1", document_id: "doc-1", status: "failed", error_code: "retry_limit_exceeded", error_message: null, attempt_count: 3, max_attempts: 3, lease_expires_at: null, available_at: null, claimed_at: null },
    { id: "job-2", document_id: "doc-1", status: "processing", error_code: null, error_message: null, attempt_count: 1, max_attempts: 3, lease_expires_at: "2099-01-01T00:00:00Z", available_at: null, claimed_at: null },
  ];
  poolMock.query = async () => rows;
  const diagnostics = await fetchJobDiagnostics("project-a", ["doc-1"]);
  assert.equal(diagnostics.get("doc-1").jobId, "job-2");
});

test("one unbounded ordered read keeps the latest job per document across hundreds of jobs", async () => {
  // The paginated Supabase scan was replaced by a single ordered query: it
  // must not silently truncate, so even hundreds of jobs (more than the old
  // page size) resolve to the newest job per document.
  const totalRows = 800;
  const rows = Array.from({ length: totalRows }, (_, index) => ({
    id: `job-${index}`,
    // The newest rows carry doc-1's latest job; earlier rows hold stale ones.
    document_id: index < totalRows - 300 ? "doc-0" : "doc-1",
    status: index === totalRows - 1 ? "queued" : "failed",
    error_code: null,
    error_message: null,
    attempt_count: 1,
    max_attempts: 3,
    lease_expires_at: null,
    available_at: null,
    claimed_at: null,
  }));
  const reads = [];
  poolMock.query = async (sql) => {
    reads.push(sql);
    return rows;
  };
  const diagnostics = await fetchJobDiagnostics("project-a", ["doc-0", "doc-1"]);
  assert.equal(reads.length, 1, "one scoped read replaces the old paginated scan");
  assert.doesNotMatch(reads[0], /\blimit\b/i, "the read must not truncate jobs away");
  // The last row (highest created_at) wins for doc-1 despite 300+ earlier jobs.
  assert.equal(diagnostics.get("doc-1").jobId, `job-${totalRows - 1}`);
  assert.equal(diagnostics.get("doc-1").status, "queued");
});
