// Formula verification (/44): a cached formula result whose formula is pure
// self-contained arithmetic is recomputed from the row's own input cells —
// a match ends the freshness review requirement, a mismatch requires review
// with an explicit inconsistency message.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorkerModules } from "./helpers/worker-modules.mjs";
import { parsePromptSourceReferences } from "./helpers/prompt-references.mjs";

const { extractDocumentGroups } = await loadWorkerModules();
const DIM = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"];

function fixtureChunks({ cachedRaw }) {
  const rowLocation = { kind: "xlsx", sheetName: "Weekly", tableNumber: 0, rowStart: 12, rowEnd: 12, cellRangeStart: "A12", cellRangeEnd: "C12" };
  const cellAt = (column, rawValue) => ({ sheetName: "Weekly", tableNumber: 0, row: 12, cell: `${column}12`, label: null, rawValue, value: rawValue, dateIso: null, numberFormat: null });
  const rowText = `Progress: 25% | Input: 12 | Remaining: =B12*2 (stored cached result: ${cachedRaw}; freshness not established); formula cache: cached_value`;
  const chunks = [{
    chunkIndex: 0,
    chunkText: rowText,
    sectionLabel: "Weekly",
    sourceLocation: rowLocation,
    formulaCells: [{ sheetName: "Weekly", cellReference: "C12", formula: "=B12*2", formulaCacheStatus: "cached_value", formulaCacheType: null, formulaCacheRaw: cachedRaw, cacheProvenance: "stored_cached_result", rowStart: 12, rowEnd: 12 }],
    sourceReferences: [
      { sourceId: "c0s0", chunkIndex: 0, text: rowText, modelText: rowText, sourceLocation: rowLocation, rowCells: [cellAt("B", "12"), cellAt("C", cachedRaw)] },
      { sourceId: "c0s1", chunkIndex: 0, text: "Input: 12", modelText: "Input: 12", sourceLocation: { ...rowLocation, cellRangeStart: "B12", cellRangeEnd: "B12" }, cell: cellAt("B", "12") },
      { sourceId: "c0s2", chunkIndex: 0, text: rowText, modelText: rowText, sourceLocation: { ...rowLocation, cellRangeStart: "C12", cellRangeEnd: "C12" }, cell: cellAt("C", cachedRaw) },
    ],
  }];
  return { chunks, factSource: "c0s2", excerpt: rowText };
}

function modelResponse(value) {
  return new Response(JSON.stringify({ message: { content: JSON.stringify(value) } }), { status: 200 });
}

async function run(fixture, factValue) {
  const store = { rows: new Map(), async loadGroups() { return []; }, async saveGroup(row) { this.rows.set(row.groupKey, row); } };
  const result = await extractDocumentGroups(
    { jobId: "fv", projectId: "fv", documentId: "fv", fileName: "weekly.xlsx", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
    fixture.chunks,
    { parserVersion: "fv-1", warnings: [] },
    store,
  );
  return result;
}

const saved = globalThis.fetch;
async function withMock(fixture, factValue, run, { includeAlertsAndActions = false } = {}) {
  globalThis.fetch = async (_url, init = {}) => {
    const prompt = JSON.parse(String(init.body)).messages?.[1]?.content ?? "";
    const refs = parsePromptSourceReferences(prompt);
    if (prompt.startsWith("Create a concise")) return modelResponse({ summary_text: "- x", confidence: 0.5, source_indexes: [0] });
    if (prompt.startsWith("Classify")) return modelResponse({ document_suggestions: { suggested_document_type: "progress_report", suggested_evidence_role: "current", classification_confidence: 0.9, classification_reason: "x", source_id: refs[0]?.source_id }, quality_warning: null });
    return modelResponse({
      facts: [{ fact_type: "risk", extracted_text: `Remaining ${factValue}`, original_value: String(factValue), confidence: 0.9, source_id: fixture.factSource }],
      summary: { summary_text: "s", confidence: 0.8, quality_warning: null, sources: [{ source_id: fixture.factSource }] },
      health_snapshots: DIM.map((d) => ({ dimension: d, score: null, status: "insufficient_evidence", evidence_coverage: null, status_text: "n", source_summary: "n", snapshot_date: null, source_id: null })),
      alerts: includeAlertsAndActions
        ? [{ severity: "medium", impacted_area: "Cost", explanation: `Remaining ${factValue}`, evidence_count: 1, recommended_action: "Verify total", source_id: fixture.factSource }]
        : [],
      actions: includeAlertsAndActions
        ? [{ title: `Verify remaining ${factValue}`, owner_name: null, priority: "medium", status: "open", source_id: fixture.factSource }]
        : [],
      cost_observations: [],
      assurance_observations: { milestones: [], progress: [], risk_snapshots: [], risk_register_statements: [] },
      group_metadata_suggestions: { suggested_document_date: null, detected_reporting_period: null, suggested_workstream: null, source_id: null },
    });
  };
  try {
    process.env.XASS_LLM_PROVIDER = "ollama"; process.env.OLLAMA_BASE_URL = "http://fv.invalid"; process.env.OLLAMA_MODEL = "fv";
    return await run();
  } finally {
    globalThis.fetch = saved;
    delete process.env.XASS_LLM_PROVIDER; delete process.env.OLLAMA_BASE_URL; delete process.env.OLLAMA_MODEL;
  }
}

test("a cached arithmetic formula matching recomputation ends the freshness review requirement", async () => {
  const fixture = fixtureChunks({ cachedRaw: "24" });
  const result = await withMock(fixture, 24, () => run(fixture, 24));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.facts.length, 1);
  assert.ok(
    !result.extraction.quality_warnings.some((warning) => warning.includes(FORMULA_MARKER)),
    "a verified match publishes without the freshness review marker",
  );
});
const FORMULA_MARKER = "formula_cache_review_required";

test("a cached arithmetic formula contradicting recomputation requires review with an explicit mismatch message", async () => {
  const fixture = fixtureChunks({ cachedRaw: "48" });
  const result = await withMock(fixture, 48, () => run(fixture, 48));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.facts.length, 0, "the contradicting value does not publish");
  assert.match(
    result.extraction.quality_warnings.join(" "),
    /formula_cache_review_required/,
    "the mismatch surfaces with the review marker",
  );
});

test("alerts and actions citing a verified cached arithmetic cell pass without formula_cache_review_required, while mismatches stay rejected", async () => {
  const matching = fixtureChunks({ cachedRaw: "24" });
  const matchResult = await withMock(matching, 24, () => run(matching, 24), { includeAlertsAndActions: true });
  assert.equal(matchResult.ok, true, matchResult.ok ? undefined : matchResult.errorMessage);
  assert.equal(matchResult.extraction.alerts.length, 1);
  assert.equal(matchResult.extraction.actions.length, 1);
  assert.ok(
    !matchResult.extraction.quality_warnings.some((warning) => warning.includes(FORMULA_MARKER)),
    matchResult.extraction.quality_warnings.join(" "),
  );

  const mismatched = fixtureChunks({ cachedRaw: "48" });
  const mismatchResult = await withMock(mismatched, 48, () => run(mismatched, 48), { includeAlertsAndActions: true });
  assert.equal(mismatchResult.ok, true, mismatchResult.ok ? undefined : mismatchResult.errorMessage);
  assert.equal(mismatchResult.extraction.alerts.length, 0);
  assert.equal(mismatchResult.extraction.actions.length, 0);
  assert.match(
    mismatchResult.extraction.quality_warnings.join(" "),
    /formula_cache_review_required/,
  );
});

// SUM ranges, arithmetic inside SUM, and percent literals extend the same
// deterministic verifier; anything else stays review-required.
function rangeFixture({ formula, cachedRaw, inputs }) {
  const sheetName = "Cost";
  const row = 5;
  const citedCell = "F5";
  const rowLocation = { kind: "xlsx", sheetName, tableNumber: 0, rowStart: row, rowEnd: row, cellRangeStart: "A5", cellRangeEnd: "F5" };
  const cellAt = (reference, value) => ({
    sheetName,
    tableNumber: 0,
    row: Number(/\d+/.exec(reference)[0]),
    cell: reference,
    label: null,
    rawValue: String(value),
    value: String(value),
    dateIso: null,
    numberFormat: null,
  });
  const rowText = `Amount: =${formula} (stored cached result: ${cachedRaw}; freshness not established); formula cache: cached_value`;
  const chunks = [{
    chunkIndex: 0,
    chunkText: rowText,
    sectionLabel: "Cost",
    sourceLocation: rowLocation,
    formulaCells: [{
      sheetName,
      cellReference: citedCell,
      formula: `=${formula}`,
      formulaCacheStatus: "cached_value",
      formulaCacheType: "number",
      formulaCacheRaw: cachedRaw,
      cacheProvenance: "stored_cached_result",
      rowStart: row,
      rowEnd: row,
    }],
    sourceReferences: [
      { sourceId: "c0s0", chunkIndex: 0, text: rowText, modelText: rowText, sourceLocation: { ...rowLocation, cellRangeStart: citedCell, cellRangeEnd: citedCell }, cell: cellAt(citedCell, cachedRaw) },
      { sourceId: "c0s1", chunkIndex: 0, text: `Amount: ${cachedRaw}`, modelText: `Amount: ${cachedRaw}`, sourceLocation: { ...rowLocation, cellRangeStart: citedCell, cellRangeEnd: citedCell }, cell: cellAt(citedCell, cachedRaw) },
      { sourceId: "c0s2", chunkIndex: 0, text: rowText, modelText: rowText, sourceLocation: rowLocation, rowCells: inputs.map(([reference, value]) => cellAt(reference, value)) },
    ],
  }];
  return { chunks, factSource: "c0s1", excerpt: `Amount: ${cachedRaw}` };
}

async function runFormula(formula, cachedRaw, inputs) {
  const fixture = rangeFixture({ formula, cachedRaw, inputs });
  return withMock(fixture, Number(cachedRaw), () => run(fixture, Number(cachedRaw)));
}

const SUM_COLUMN = [["E5", 1], ["E6", 2], ["E7", 3], ["E8", 4], ["E9", 5]];

test("SUM over a same-sheet range that matches recomputation publishes without review", async () => {
  const result = await runFormula("SUM(E5:E9)", "15", SUM_COLUMN);
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.facts.length, 1, result.extraction.quality_warnings.join(" "));
  assert.ok(!result.extraction.quality_warnings.some((warning) => warning.includes(FORMULA_MARKER)));
});

test("SUM over a same-sheet range that contradicts recomputation requires review", async () => {
  const result = await runFormula("SUM(E5:E9)", "16", SUM_COLUMN);
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.facts.length, 0);
  assert.match(result.extraction.quality_warnings.join(" "), /formula_cache_review_required/);
});

test("SUM mixing ranges and comma arguments verifies deterministically", async () => {
  const result = await runFormula("SUM(A1,B1:B3)", "10", [["A1", 1], ["B1", 2], ["B2", 3], ["B3", 4]]);
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.facts.length, 1, result.extraction.quality_warnings.join(" "));
});

test("SUM over an arithmetic argument recomputes from its referenced cells", async () => {
  const match = await runFormula("SUM(D21*G21)", "6", [["D21", 2], ["G21", 3]]);
  assert.equal(match.ok, true, match.ok ? undefined : match.errorMessage);
  assert.equal(match.extraction.facts.length, 1, match.extraction.quality_warnings.join(" "));

  const mismatch = await runFormula("SUM(D21*G21)", "7", [["D21", 2], ["G21", 3]]);
  assert.equal(mismatch.extraction.facts.length, 0);
  assert.match(mismatch.extraction.quality_warnings.join(" "), /formula_cache_review_required/);
});

test("a percent literal multiplies as a fraction and its mismatch stays review-required", async () => {
  const match = await runFormula("D5*30%", "30", [["D5", 100]]);
  assert.equal(match.ok, true, match.ok ? undefined : match.errorMessage);
  assert.equal(match.extraction.facts.length, 1, match.extraction.quality_warnings.join(" "));

  const mismatch = await runFormula("D5*30%", "31", [["D5", 100]]);
  assert.equal(mismatch.extraction.facts.length, 0);
  assert.match(mismatch.extraction.quality_warnings.join(" "), /formula_cache_review_required/);
});

test("IF and cross-sheet formulas stay not_verifiable and keep the freshness review requirement", async () => {
  for (const [formula, inputs] of [
    ["IF(E5>0,1,0)", [["E5", 1]]],
    ["'Other'!A5*2", [["A5", 3]]],
  ]) {
    const result = await runFormula(formula, "1", inputs);
    assert.equal(result.ok, true, `${formula}: ${result.ok ? "" : result.errorMessage}`);
    assert.equal(result.extraction.facts.length, 0, formula);
    assert.match(result.extraction.quality_warnings.join(" "), /formula_cache_review_required/, formula);
  }
});
