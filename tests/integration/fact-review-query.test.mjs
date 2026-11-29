import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const code = ts.transpileModule(readFileSync("src/features/documents/lib/queries.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function setup({ fail = false, orphan = false } = {}) {
  const statements = [];
  const documentRow = {
    id: "doc-1", project_id: "project-1", title: "Costs", file_name: "Costs.xlsx",
    content_hash: null, file_size: 1, mime_type: "text/csv", document_type: "unknown",
    document_type_hint: null, suggested_document_type: null, confirmed_document_type: null,
    processing_status: "failed", processing_error: null, document_date: null,
    document_date_hint: null, suggested_document_date: null, created_at: "2026-01-01T00:00:00.000Z",
    submission_id: null, submission_batch_id: null, evidence_role: null,
    suggested_evidence_role: null, confirmed_evidence_role: null, classification_confidence: null,
    classification_reason: null, detected_reporting_period: null, reporting_period_hint: null,
    confirmed_document_date: null, confirmed_reporting_period: null, workstream_hint: null,
    suggested_workstream: null, workstream: null, confirmed_workstream: null,
    confirmed_by: null, confirmed_at: null,
  };
  const factRows = Array.from({ length: 501 }, (_, index) => ({
    id: `fact-${index}`, fact_type: "risk", extracted_text: "Source wording", original_value: "Original",
    edited_value: null, confidence: 0.8, confirmation_state: "ai_extracted",
    extraction_run_document_id: orphan && index === 0 ? null : "doc-1",
  }));
  const linkRows = Array.from({ length: 501 }, (_, index) => ({
    extracted_fact_id: `fact-${index}`, id: `link-${index}`, document_id: "doc-1",
    document_chunk_id: "chunk-1", excerpt: "Exact source", confidence: 0.8,
    document_title: "Costs.xlsx", page_number: null, section_label: null,
    parser_metadata: { sourceLocation: { kind: "xlsx", sheetName: "Costs", rowStart: 2, rowEnd: 8, cellRangeStart: "A2", cellRangeEnd: "G8" } },
  })).filter((row) => row.extracted_fact_id !== "fact-0");
  const query = async (sql, params) => {
    if (fail && /from public\.extracted_facts/.test(sql)) throw new Error("Read failed");
    assert.equal(params[0], "project-1");
    statements.push({ sql, params });
    if (/from public\.documents d/.test(sql)) return [documentRow];
    if (/from public\.extracted_facts f/.test(sql)) return factRows;
    if (/from public\.evidence_links l/.test(sql)) return linkRows;
    if (/from public\.document_summaries\b/.test(sql) || /from public\.document_upload_submissions/.test(sql) ||
        /from public\.document_chunks/.test(sql)) return [];
    throw new Error(`Unexpected query: ${sql}`);
  };
  const exports = {};
  new Function("require", "exports", code)((name) => {
    if (name.includes("projects/lib/queries")) return { requireProjectMembership: async () => ({ user: { id: "user-1" }, membership: { role: "admin" } }) };
    if (name.includes("metadata")) return { resolveDocumentMetadata: () => ({}) };
    if (name.includes("job-diagnostics")) return { fetchJobDiagnostics: async () => new Map() };
    if (name.includes("db/pool")) return { query };
    throw new Error(`Unexpected dependency ${name}`);
  }, exports);
  return { get: exports.getDocumentIntelligence, statements };
}

test("Evidence loads every fact page, beyond the previous 20-row cap, and maps precise locations", async () => {
  const { get, statements } = setup();
  const result = await get("project-1");
  assert.equal(result.facts.length, 501);
  const factRead = statements.find((statement) => /from public\.extracted_facts f/.test(statement.sql));
  assert.ok(factRead, "facts are read through the pool");
  assert.ok(!/\blimit\b/i.test(factRead.sql), "fact loading is not capped by pagination");
  const linkRead = statements.find((statement) => /from public\.evidence_links l/.test(statement.sql));
  assert.ok(linkRead, "evidence links are read through the pool");
  assert.match(linkRead.sql, /parser_metadata/, "the citation query carries precise chunk locations");
  assert.equal(result.facts[500].evidenceLinks[0].location, "Costs, Rows 2–8, A2–G8");
  assert.equal(result.facts[0].documentId, "doc-1");
  assert.equal(result.facts[0].documentTitle, "Costs.xlsx");
  assert.equal(result.facts[0].documentProcessingStatus, "failed");
  assert.deepEqual(result.facts[0].evidenceLinks, []);
  assert.equal(result.documents.reduce((n, doc) => n + result.facts.filter(fact => fact.documentId === doc.id).length, 0), result.facts.length);
});

test("unattributable facts produce an explicit error rather than divergent totals", async () => {
  await assert.rejects(setup({ orphan: true }).get("project-1"), /cannot be attributed/);
});

test("a failed fact page cannot silently appear as an empty extraction", async () => {
  await assert.rejects(setup({ fail: true }).get("project-1"), /Read failed/);
});
