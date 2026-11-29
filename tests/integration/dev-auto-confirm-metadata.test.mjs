import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function load(relativePath, dependencies) {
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

function createWorkerHarness({
  fileName,
  title = fileName,
  existingConfirmed = { confirmed_evidence_role: null, confirmed_reporting_period: null },
  workerResult,
}) {
  // Positional params of the dev auto-confirm UPDATE (confirmed_evidence_role,
  // confirmed_reporting_period, confirmed_at, document_id, project_id) mapped
  // back to the patch shape the old Supabase-based assertions used.
  const documentUpdates = [];
  const jobRow = { id: "job-1", project_id: "proj-1", document_id: "doc-1" };
  const documentRow = {
    id: "doc-1",
    project_id: "proj-1",
    title,
    file_name: fileName,
    storage_bucket: "project-evidence",
    storage_path: `proj-1/${fileName}`,
    document_type_hint: null,
    document_date_hint: null,
    reporting_period_hint: null,
    workstream_hint: null,
  };
  const pool = {
    async query() {
      return [];
    },
    async queryOne(sql, params) {
      if (sql.includes("update public.documents")) {
        documentUpdates.push({
          confirmed_evidence_role: params[0],
          confirmed_reporting_period: params[1],
          confirmed_at: params[2],
          documentId: params[3],
          projectId: params[4],
        });
        return { id: "doc-1" };
      }
      if (sql.includes("from public.ai_jobs")) return jobRow;
      if (sql.includes("confirmed_evidence_role")) return { ...existingConfirmed };
      if (sql.includes("from public.documents")) return documentRow;
      throw new Error(`Unexpected queryOne: ${sql}`);
    },
    async callRpc() {
      return null;
    },
  };

  const route = load("src/app/api/workers/parse-document/route.ts", {
    "next/server": {
      NextResponse: {
        json(body, init) {
          return new Response(JSON.stringify(body), { status: init?.status ?? 200 });
        },
      },
    },
    "@/lib/db/pool": pool,
    "@/lib/storage/minio": {
      async getObject(key, bucket) {
        assert.equal(key, `proj-1/${fileName}`);
        assert.equal(bucket, "project-evidence");
        return { body: Buffer.alloc(8), info: { contentType: "application/octet-stream", contentLength: 8 } };
      },
    },
    "@/features/documents/lib/lease-heartbeat": {
      createLeaseHeartbeat: () => ({ owns: () => true, lost: () => false, stop: () => {}, ownershipSignal: new AbortController().signal }),
    },
    "@/features/documents/lib/document-write-retry": {
      isTransientDocumentWriteFailure: () => false,
      retryDocumentWrite: async (fn) => fn(),
    },
    "../../../../../worker/src/jobs/process-document": {
      processDocumentJob: async () => ({
        status: "completed",
        processing_status: "completed",
        processing_error: null,
        chunks: [],
        facts: [],
        summary: { summary_text: "- ok", confidence: 0.9, quality_warning: null },
        summary_sources: [],
        health_snapshots: [],
        alerts: [],
        actions: [],
        cost_observations: [],
        source_content_hash: "a".repeat(64),
        parser_version: "document-parser/26",
        assurance_observation_contract_version: "pmo-assurance-observations/1",
        assurance_observations: { milestones: [], progress: [], risk_snapshots: [], risk_register_statements: [] },
        assurance_observation_coverage: [],
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.9,
          classification_reason: "test",
        },
        anomalies: [],
        parserMetadata: {},
        ...workerResult,
      }),
    },
    "../../../../../worker/src/services/document-extraction": {
      documentSuggestionUpdateFields: (value) => value,
    },
  });

  async function invoke() {
    const res = await route.POST(new Request("http://localhost/api/workers/parse-document", {
      method: "POST",
      headers: { "content-type": "application/json", "x-xass-worker-secret": "sec" },
      body: JSON.stringify({ job_id: "job-1", claim_token: "tok-1", project_id: "proj-1", document_id: "doc-1" }),
    }));
    assert.equal(res.status, 200);
    return documentUpdates;
  }

  return { invoke };
}

test("dev auto-confirm does nothing when XASS_DEV_AUTO_CONFIRM_METADATA is unset", async (t) => {
  const prevSecret = process.env.XASS_WORKER_SECRET;
  const prevDev = process.env.XASS_DEV_AUTO_CONFIRM_METADATA;
  process.env.XASS_WORKER_SECRET = "sec";
  delete process.env.XASS_DEV_AUTO_CONFIRM_METADATA;
  t.after(() => {
    if (prevSecret === undefined) delete process.env.XASS_WORKER_SECRET;
    else process.env.XASS_WORKER_SECRET = prevSecret;
    if (prevDev === undefined) delete process.env.XASS_DEV_AUTO_CONFIRM_METADATA;
    else process.env.XASS_DEV_AUTO_CONFIRM_METADATA = prevDev;
  });

  const { invoke } = createWorkerHarness({
    fileName: "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx",
    workerResult: { parserMetadata: { reportingCutoffs: [{ dateIso: "2026-10-09" }] } },
  });
  const updates = await invoke();
  assert.equal(updates.length, 0);
});

test("dev auto-confirm assigns current+cut-off, baseline anchor, supporting MoM, and preserves human confirmations", async (t) => {
  const prevSecret = process.env.XASS_WORKER_SECRET;
  const prevDev = process.env.XASS_DEV_AUTO_CONFIRM_METADATA;
  process.env.XASS_WORKER_SECRET = "sec";
  process.env.XASS_DEV_AUTO_CONFIRM_METADATA = "1";
  t.after(() => {
    if (prevSecret === undefined) delete process.env.XASS_WORKER_SECRET;
    else process.env.XASS_WORKER_SECRET = prevSecret;
    if (prevDev === undefined) delete process.env.XASS_DEV_AUTO_CONFIRM_METADATA;
    else process.env.XASS_DEV_AUTO_CONFIRM_METADATA = prevDev;
  });

  const weeklyUpdates = await createWorkerHarness({
    fileName: "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx",
    workerResult: { parserMetadata: { reportingCutoffs: [{ dateIso: "2026-10-09" }] } },
  }).invoke();
  assert.equal(weeklyUpdates.length, 1);
  assert.equal(weeklyUpdates[0].confirmed_evidence_role, "current");
  assert.equal(weeklyUpdates[0].confirmed_reporting_period, "2026-10-09");
  assert.ok(weeklyUpdates[0].confirmed_at);
  assert.equal(weeklyUpdates[0].documentId, "doc-1");
  assert.equal(weeklyUpdates[0].projectId, "proj-1");

  const baselineUpdates = await createWorkerHarness({
    fileName: "KEGIATAN SMART BUILDING.xlsx",
    workerResult: {
      document_suggestions: { suggested_document_type: "baseline_schedule", suggested_evidence_role: "baseline", detected_reporting_period: null },
      parserMetadata: {},
    },
  }).invoke();
  assert.equal(baselineUpdates.length, 1);
  assert.equal(baselineUpdates[0].confirmed_evidence_role, "baseline");
  assert.equal(baselineUpdates[0].confirmed_reporting_period, `${new Date().getUTCFullYear()}-01-01`);

  const momUpdates = await createWorkerHarness({
    fileName: "MoM_2026-10-16_Diskusi_Teknis.docx",
    workerResult: {
      document_suggestions: { suggested_document_type: "meeting_notes", suggested_evidence_role: "supporting", detected_reporting_period: null, suggested_document_date: null },
      parserMetadata: {},
    },
  }).invoke();
  assert.equal(momUpdates.length, 1);
  assert.equal(momUpdates[0].confirmed_evidence_role, "supporting");
  assert.equal(momUpdates[0].confirmed_reporting_period, "2026-10-16");

  const alreadyConfirmedUpdates = await createWorkerHarness({
    fileName: "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx",
    existingConfirmed: { confirmed_evidence_role: "baseline", confirmed_reporting_period: "2026-09-18" },
    workerResult: { parserMetadata: { reportingCutoffs: [{ dateIso: "2026-10-09" }] } },
  }).invoke();
  assert.equal(alreadyConfirmedUpdates.length, 0);
});
