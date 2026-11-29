// T06 — extraction resilience: deterministic formula evaluation for
// cached_empty cells, excerpt normalization with no over-downgrade, bounded
// transient retries that skip completed groups, suggested_workstream
// normalization, and the gap-reason copy mapping. Every fail-closed behavior
// that predates T06 must keep failing closed: an unresolvable formula, a
// circular chain, a foreign excerpt, and a genuine workstream disagreement
// still surface as gaps.
import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { test } from "node:test";

import { loadWorkerModules, compileModuleGraph } from "./helpers/worker-modules.mjs";
import { parsePromptSourceReferences } from "./helpers/prompt-references.mjs";

const { parseDocumentBuffer, extractDocumentGroups, processDocumentJob } = await loadWorkerModules();
const require = createRequire(import.meta.url);
const JSZip = require("jszip");

const DIM = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"];

// --- gap-reasons module (self-contained TS, compiled like the worker graph) ---
const gapReasonsSource = fileURLToPath(new URL("../../src/features/dashboard/lib/gap-reasons.ts", import.meta.url));
let gapReasons;
{
  const { compiled } = compileModuleGraph(gapReasonsSource);
  const entry = compiled.get(gapReasonsSource);
  try {
    gapReasons = await import(pathToFileURL(entry.target).href);
  } finally {
    for (const { target } of compiled.values()) {
      try { unlinkSync(target); } catch {}
    }
  }
}

// --- shared harnesses --------------------------------------------------------

function modelResponse(value) {
  return new Response(JSON.stringify({ message: { content: JSON.stringify(value) } }), { status: 200 });
}

function validGroupOutput(sourceId, overrides = {}) {
  return {
    facts: [],
    summary: { summary_text: "s", confidence: 0.8, quality_warning: null, sources: [{ source_id: sourceId }] },
    health_snapshots: DIM.map((d) => ({ dimension: d, score: null, status: "insufficient_evidence", evidence_coverage: null, status_text: "n", source_summary: "n", snapshot_date: null, source_id: null })),
    alerts: [],
    actions: [],
    cost_observations: [],
    assurance_observations: { milestones: [], progress: [], risk_snapshots: [], risk_register_statements: [] },
    group_metadata_suggestions: { suggested_document_date: null, detected_reporting_period: null, suggested_workstream: null, source_id: null },
    ...overrides,
  };
}

function memoryGroupStore() {
  const rows = new Map();
  return {
    rows,
    async loadGroups() {
      return [...rows.values()];
    },
    async saveGroup(row) {
      rows.set(row.groupKey, row);
    },
  };
}

function extractionJob(fileBuffer, { fileName = "report.txt", workstreamHint = null } = {}) {
  return {
    jobId: "t06",
    projectId: "t06",
    documentId: "t06",
    fileName,
    title: "t",
    documentTypeHint: null,
    documentDateHint: null,
    reportingPeriodHint: null,
    workstreamHint,
    fileBuffer,
  };
}

function asArrayBuffer(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

// Installs a mock provider for the whole extraction path and a sandboxed env.
async function withMockedProvider(mock, run, extraEnv = {}) {
  const savedFetch = globalThis.fetch;
  const envKeys = ["XASS_LLM_PROVIDER", "OLLAMA_BASE_URL", "OLLAMA_MODEL", ...Object.keys(extraEnv)];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  globalThis.fetch = mock;
  try {
    process.env.XASS_LLM_PROVIDER = "ollama";
    process.env.OLLAMA_BASE_URL = "http://t06.invalid";
    process.env.OLLAMA_MODEL = "t06";
    Object.assign(process.env, extraEnv);
    return await run();
  } finally {
    globalThis.fetch = savedFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// A provider mock that routes classification, summary, and group prompts, and
// records every group-prompt call so tests can prove which groups were sent.
function providerMock({ onGroupPrompt }) {
  const groupCalls = [];
  const mock = async (_url, init = {}) => {
    const prompt = JSON.parse(String(init.body)).messages?.[1]?.content ?? "";
    const refs = parsePromptSourceReferences(prompt);
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse({
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.9,
          classification_reason: "x",
          source_id: refs[0]?.source_id ?? null,
        },
        quality_warning: null,
      });
    }
    if (prompt.startsWith("Create a concise")) {
      return modelResponse({ summary_text: "- x", confidence: 0.5, source_indexes: [0] });
    }
    groupCalls.push(prompt);
    return onGroupPrompt(prompt, refs);
  };
  return { mock, groupCalls };
}

async function makeXlsx(files) {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(files)) zip.file(path, content);
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return asArrayBuffer(buffer);
}

function escapeXml(text) {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/"/gu, "&quot;");
}

// cells: [{ ref, literal?, text?, formula?, cached?: "empty" | "missing" }]
// Multi-sheet form: [{ name, cells }, ...]. Data rows must be contiguous with
// their header row, or the lone row becomes its own table header.
function buildWorkbook(sheetName, sheets) {
  const entries = Array.isArray(sheets) && Array.isArray(sheets[0]?.cells)
    ? sheets
    : [{ name: sheetName, cells: sheets }];
  const sheetFiles = {};
  const sheetDeclarations = entries.map((sheet, index) => {
    const byRow = new Map();
    for (const cell of sheet.cells) {
      const row = Number(/(\d+)$/u.exec(cell.ref)[1]);
      byRow.set(row, [...(byRow.get(row) ?? []), cell]);
    }
    const rows = [...byRow.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([row, cells]) => {
        const xml = cells.map((cell) => {
          if (cell.text !== undefined) {
            return `<c r="${cell.ref}" t="inlineStr"><is><t>${escapeXml(cell.text)}</t></is></c>`;
          }
          if (cell.literal !== undefined) {
            return `<c r="${cell.ref}"><v>${cell.literal}</v></c>`;
          }
          if (cell.formula !== undefined) {
            return cell.cached === "missing"
              ? `<c r="${cell.ref}"><f>${escapeXml(cell.formula)}</f></c>`
              : `<c r="${cell.ref}"><f>${escapeXml(cell.formula)}</f><v></v></c>`;
          }
          return "";
        }).join("");
        return `<row r="${row}">${xml}</row>`;
      }).join("");
    sheetFiles[`xl/worksheets/sheet${index + 1}.xml`] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
    return `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`;
  }).join("");
  const relationships = entries.map((_, index) =>
    `<Relationship Id="rId${index + 1}" Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join("");
  return makeXlsx({
    "xl/workbook.xml":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetDeclarations}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`,
    ...sheetFiles,
  });
}

function formulaCellByReference(parsed, reference) {
  return parsed.chunks.flatMap((chunk) => chunk.formulaCells ?? []).find((cell) => cell.cellReference === reference);
}

// --- Fix 1: gap-reason copy mapping ------------------------------------------

test("the recurring validator exclusions map to actionable Indonesian and English copy", () => {
  const cases = [
    ["assurance_observations.milestones[0] was excluded because assurance_observations.milestones[0].excerpt is not present in the cited source.",
      "Kutipan bukti tidak cocok persis dengan teks sumber",
      "Periksa teks pada dokumen asli",
      "The quoted excerpt does not exactly match the source text"],
    ["cost_observations[2] was excluded because cost_observations[2].measure does not match its cited source.",
      "Jenis angka biaya tidak cocok dengan kolom sumbernya",
      "Periksa judul kolom",
      "The cost measure does not match its source column"],
    ["cost_observations[0] was excluded because cost_observations[0].original_value does not numerically match the cited source and cannot be accepted from the excerpt alone.",
      "Angka yang dibaca tidak cocok secara numerik dengan sumbernya",
      "Periksa angka pada sel atau kolom sumber",
      "The extracted figure does not numerically match its source"],
    ["assurance_observations.milestones[1] was excluded because assurance_observations.milestones[1].label is not present in the cited excerpt.",
      "Nama milestone atau item tidak ditemukan di sumber yang dikutip",
      "Periksa nama item pada sumber",
      "The milestone or item label is not present in the cited source"],
    ["llm_provider_transient_failure",
      "Layanan AI terputus atau kehabisan waktu saat memproses dokumen",
      "Proses ulang dokumen ini",
      "The AI provider connection dropped or timed out while processing"],
    ["The configured AI provider returned HTTP 524.",
      "Layanan AI terputus atau kehabisan waktu saat memproses dokumen",
      "Proses ulang dokumen ini",
      "The AI provider connection dropped or timed out while processing"],
    ["The configured AI provider request failed or timed out.",
      "Layanan AI terputus atau kehabisan waktu saat memproses dokumen",
      "Proses ulang dokumen ini",
      "The AI provider connection dropped or timed out while processing"],
    ["Formula results are unavailable for 30 cell(s); examples: Sheet \"Cost\" cell G5 formula \"G5-F5+1\" (cached_empty). Recalculate and save the workbook.",
      "Hasil rumus tidak tersedia",
      "Hitung ulang dan simpan berkas",
      "The formula results are unavailable"],
  ];
  for (const [reason, idLabel, idActionFragment, enLabel] of cases) {
    assert.equal(gapReasons.gapReasonLabel(reason, "id"), idLabel, reason);
    assert.match(gapReasons.gapReasonAction(reason, "id"), new RegExp(idActionFragment), reason);
    assert.equal(gapReasons.gapReasonLabel(reason, "en"), enLabel, reason);
    assert.equal(gapReasons.localizeGapText(reason, "id"), idLabel, reason);
  }
});

test("a scope_label exclusion never borrows the milestone-label copy and unknown text keeps the fallback", () => {
  const scopeExclusion =
    "assurance_observations.progress[0] was excluded because assurance_observations.progress[0].scope_label is not present in the cited excerpt.";
  assert.notEqual(
    gapReasons.gapReasonLabel(scopeExclusion, "id"),
    "Nama milestone atau item tidak ditemukan di sumber yang dikutip",
  );
  assert.equal(gapReasons.gapReasonLabel("totally unknown machine code", "id"), gapReasons.FALLBACK_GAP_LABEL);
});

// --- Fix 2: deterministic formula evaluation for cached_empty cells ----------

test("a cached_empty arithmetic formula (G5-F5+1) is recomputed from same-sheet cells and stops failing closed", async () => {
  const parsed = await parseDocumentBuffer("weekly.xlsx", await buildWorkbook("Data", [
    { ref: "A1", text: "Uraian" }, { ref: "B1", text: "Nilai" },
    { ref: "F2", literal: "999999" },
    { ref: "G2", literal: "1000000" },
    { ref: "H2", formula: "G2-F2+1" },
  ]));
  assert.equal(parsed.ok, true, parsed.ok ? undefined : parsed.errorMessage);
  const cell = formulaCellByReference(parsed, "H2");
  assert.ok(cell, "the formula cell is parsed");
  assert.equal(cell.formulaCacheStatus, "computed_same_sheet");
  assert.equal(cell.formulaCacheRaw, "2");
  assert.equal(cell.cacheProvenance, "computed_from_source_cells");
  assert.ok(
    !parsed.parserMetadata.warnings.some((warning) => warning.includes("cell H2 has formula") && warning.includes("cached_empty")),
    parsed.parserMetadata.warnings.join(" | "),
  );
  assert.ok(
    parsed.chunks.some((chunk) => chunk.chunkText.includes("computed from source cells: 2; not stored in the workbook")),
    parsed.chunks.map((chunk) => chunk.chunkText).join(" | "),
  );
});

test("a guarded IF(D5=\"\",\"\",D5-C5) resolves to its computed value and to a proven blank", async () => {
  const computed = await parseDocumentBuffer("guard.xlsx", await buildWorkbook("Data", [
    { ref: "A1", text: "Uraian" },
    { ref: "C2", literal: "3" },
    { ref: "D2", literal: "5" },
    { ref: "E2", formula: 'IF(D2="","",D2-C2)' },
  ]));
  const computedCell = formulaCellByReference(computed, "E2");
  assert.equal(computedCell?.formulaCacheStatus, "computed_same_sheet");
  assert.equal(computedCell?.formulaCacheRaw, "2");

  const blank = await parseDocumentBuffer("guard-blank.xlsx", await buildWorkbook("Data", [
    { ref: "A1", text: "Uraian" },
    { ref: "C2", literal: "3" },
    // D2 is genuinely empty in this workbook.
    { ref: "E2", formula: 'IF(D2="","",D2-C2)' },
  ]));
  const blankCell = formulaCellByReference(blank, "E2");
  assert.equal(blankCell?.formulaCacheStatus, "computed_same_sheet");
  assert.equal(blankCell?.formulaCacheRaw, "", "the proven blank is still blank");
  assert.ok(
    !blank.parserMetadata.warnings.some((warning) => warning.includes("cell E2 has formula") && warning.includes("cached_empty")),
    blank.parserMetadata.warnings.join(" | "),
  );
});

test("the common PMO function set evaluates deterministically", async () => {
  const parsed = await parseDocumentBuffer("functions.xlsx", await buildWorkbook("Data", [
    { ref: "A1", text: "Uraian" }, { ref: "B1", text: "Nilai" },
    { ref: "E2", literal: "1" }, { ref: "E3", literal: "2" }, { ref: "E4", literal: "3" },
    { ref: "E5", literal: "4" }, { ref: "E6", literal: "5" },
    { ref: "D3", text: "catatan" },
    { ref: "F7", literal: "2.675" },
    { ref: "G2", formula: "SUM(E2:E6)" },
    { ref: "G3", formula: "AVERAGE(E2:E6)" },
    { ref: "G4", formula: "MIN(E2:E6)" },
    { ref: "G5", formula: "MAX(E2:E6)" },
    { ref: "G6", formula: "COUNT(E2:E6)" },
    { ref: "G7", formula: "COUNTA(D3:E6)" },
    { ref: "G8", formula: "ROUND(F7,2)" },
    { ref: "G9", formula: "IFERROR(1/0,9)" },
  ]));
  const expected = {
    G2: "15", G3: "3", G4: "1", G5: "5", G6: "5", G7: "5", G8: "2.68", G9: "9",
  };
  for (const [reference, value] of Object.entries(expected)) {
    const cell = formulaCellByReference(parsed, reference);
    assert.equal(cell?.formulaCacheStatus, "computed_same_sheet", reference);
    assert.equal(cell?.formulaCacheRaw, value, reference);
  }
});

test("unknown functions, cross-sheet references, circular chains, and unresolved inputs stay fail-closed", async () => {
  const parsed = await parseDocumentBuffer("closed.xlsx", await buildWorkbook("Other", [
    { ref: "A1", text: "Uraian" },
    { ref: "G2", literal: "10" },
    { ref: "H2", formula: "FOO(G2)" },
    { ref: "H3", formula: "'Other'!G2*2" },
    { ref: "A4", formula: "A5+1" },
    { ref: "A5", formula: "A4+1" },
    { ref: "H6", formula: "X6*2", cached: "missing" },
    { ref: "H7", formula: "H6+1" },
  ]));
  for (const reference of ["H2", "H3", "A4", "A5", "H7"]) {
    const cell = formulaCellByReference(parsed, reference);
    assert.equal(cell?.formulaCacheStatus, "cached_empty", `${reference} stays fail-closed`);
    assert.equal(cell?.cacheProvenance, null, reference);
  }
  for (const reference of ["H2", "H3", "A4", "A5", "H7"]) {
    assert.ok(
      parsed.parserMetadata.warnings.some((warning) =>
        warning.includes(`cell ${reference} has formula`) && warning.includes("cached_empty"),
      ),
      `${reference} keeps its unavailable-formula warning`,
    );
  }
});

test("an extraction citing a computed_same_sheet cell publishes without the formula review markers", async () => {
  const rowLocation = { kind: "xlsx", sheetName: "Weekly", tableNumber: 0, rowStart: 12, rowEnd: 12, cellRangeStart: "A12", cellRangeEnd: "C12" };
  const cellAt = (column, rawValue) => ({ sheetName: "Weekly", tableNumber: 0, row: 12, cell: `${column}12`, label: null, rawValue, value: rawValue, dateIso: null, numberFormat: null });
  const rowText = "Remaining: =B12*2 (computed from source cells: 24; not stored in the workbook); formula cache: computed_same_sheet";
  const chunks = [{
    chunkIndex: 0,
    chunkText: rowText,
    sectionLabel: "Weekly",
    sourceLocation: rowLocation,
    formulaCells: [{
      sheetName: "Weekly",
      cellReference: "C12",
      formula: "=B12*2",
      formulaCacheStatus: "computed_same_sheet",
      formulaCacheType: "number",
      formulaCacheRaw: "24",
      cacheProvenance: "computed_from_source_cells",
      rowStart: 12,
      rowEnd: 12,
    }],
    sourceReferences: [
      { sourceId: "c0s0", chunkIndex: 0, text: rowText, modelText: rowText, sourceLocation: rowLocation, rowCells: [cellAt("B", "12"), cellAt("C", "24")] },
      { sourceId: "c0s1", chunkIndex: 0, text: rowText, modelText: rowText, sourceLocation: { ...rowLocation, cellRangeStart: "C12", cellRangeEnd: "C12" }, cell: cellAt("C", "24") },
    ],
  }];
  const { mock } = providerMock({
    onGroupPrompt: (_prompt, refs) => modelResponse(validGroupOutput(refs[0].source_id, {
      facts: [{ fact_type: "risk", extracted_text: "Remaining 24", original_value: "24", confidence: 0.9, source_id: "c0s1" }],
    })),
  });
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    { jobId: "t06c", projectId: "t06", documentId: "t06", fileName: "weekly.xlsx", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
    chunks,
    { parserVersion: "t06-computed-v1", warnings: [] },
    memoryGroupStore(),
  ));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.facts.length, 1);
  const warnings = result.extraction.quality_warnings.join(" ");
  assert.ok(!warnings.includes("formula_result_unavailable"), warnings);
  assert.ok(!warnings.includes("formula_cache_review_required"), warnings);
});

// --- Fix 3: excerpt normalization + no over-downgrade ------------------------

const PROGRESS_CHUNK_CANONICAL = "Progress: 8% — “Jalan Tol” —  June 2026.";

function progressFixture({ excerpt, percent, rawValue }) {
  return [{
    chunkIndex: 0,
    chunkText: PROGRESS_CHUNK_CANONICAL,
    sectionLabel: "Progress",
  }];
}

function progressModelRow({ excerpt, percent, rawValue, sourceId, periodLabel = "June 2026" }) {
  return {
    raw_value: rawValue,
    percent,
    scope_level: "project",
    scope_label: null,
    period_label: periodLabel,
    as_of_date: null,
    excerpt,
    source_id: sourceId,
  };
}

test("a model excerpt differing only in quote style or spacing matches the canonical source and publishes it", async () => {
  const { mock } = providerMock({
    onGroupPrompt: (_prompt, refs) => modelResponse(validGroupOutput(refs[0].source_id, {
      assurance_observations: {
        milestones: [],
        progress: [progressModelRow({
          excerpt: 'Progress: 8% — "Jalan Tol" — June 2026.',
          percent: 8,
          rawValue: "8%",
          sourceId: refs[0].source_id,
          periodLabel: null,
        })],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    })),
  });
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    { jobId: "t06q", projectId: "t06", documentId: "t06", fileName: "quote.txt", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
    progressFixture({}),
    { parserVersion: "t06-quote-v1" },
    memoryGroupStore(),
  ));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.assurance_observations.progress.length, 1);
  assert.equal(
    result.extraction.assurance_observations.progress[0].excerpt,
    PROGRESS_CHUNK_CANONICAL,
    "the canonical curly-quoted source text is published, never the variant",
  );
  assert.ok(!result.extraction.quality_warnings.some((warning) => /excerpt is not present in/u.test(warning)));
});

test("a genuinely different excerpt is still rejected fail-closed", async () => {
  const { mock } = providerMock({
    onGroupPrompt: (_prompt, refs) => modelResponse(validGroupOutput(refs[0].source_id, {
      assurance_observations: {
        milestones: [],
        progress: [progressModelRow({
          excerpt: "Progress: 9% — June 2026.",
          percent: 9,
          rawValue: "9%",
          sourceId: refs[0].source_id,
        })],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    })),
  });
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    { jobId: "t06q2", projectId: "t06", documentId: "t06", fileName: "quote.txt", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
    progressFixture({}),
    { parserVersion: "t06-quote-v1" },
    memoryGroupStore(),
  ));
  assert.equal(result.ok, true);
  assert.equal(result.extraction.assurance_observations.progress.length, 0);
  assert.match(result.extraction.quality_warnings.join(" "), /excluded/u);
});

test("one excluded minor row no longer downgrades a domain that proven rows already cover", async () => {
  const run = (progressRows) => {
    const { mock } = providerMock({
      onGroupPrompt: (_prompt, refs) => modelResponse(validGroupOutput(refs[0].source_id, {
        assurance_observations: {
          milestones: [],
          progress: progressRows.map((row) => progressModelRow({ ...row, sourceId: refs[0].source_id })),
          risk_snapshots: [],
          risk_register_statements: [],
        },
      })),
    });
    return withMockedProvider(mock, () => extractDocumentGroups(
      { jobId: "t06d", projectId: "t06", documentId: "t06", fileName: "progress.txt", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
      [{ chunkIndex: 0, chunkText: "Progress: 8% — June 2026." }],
      { parserVersion: "t06-downgrade-v1" },
      memoryGroupStore(),
    ));
  };
  const mixed = await run([
    { excerpt: "Progress: 8% — June 2026.", percent: 8, rawValue: "8%" },
    { excerpt: "Progress: 8% — June 2026.", percent: 9, rawValue: "9%" },
  ]);
  assert.equal(mixed.ok, true, mixed.ok ? undefined : mixed.errorMessage);
  const mixedCoverage = mixed.extraction.assurance_observation_coverage.find((row) => row.domain === "progress");
  assert.equal(mixedCoverage.state, "processed", "the accepted 8% row proves the domain");
  assert.match(mixedCoverage.reason ?? "", /progress\[1\]/u, "the exclusion stays transparent in the reason");
  assert.match(mixed.extraction.quality_warnings.join(" "), /progress\[1\] was excluded/u);

  const onlyExcluded = await run([
    { excerpt: "Progress: 8% — June 2026.", percent: 9, rawValue: "9%" },
  ]);
  assert.equal(onlyExcluded.ok, true);
  const excludedCoverage = onlyExcluded.extraction.assurance_observation_coverage.find((row) => row.domain === "progress");
  assert.equal(excludedCoverage.state, "unprocessed", "a domain with no accepted row can still not prove absence");
});

// --- Fix 4: bounded transient retry + skip completed groups ------------------

test("a timeout is retried at the group level with backoff and then succeeds", async () => {
  let groupPromptCalls = 0;
  const { mock, groupCalls } = providerMock({
    onGroupPrompt: (prompt, refs) => {
      groupPromptCalls += 1;
      if (groupPromptCalls === 1) {
        throw Object.assign(new Error("The provider request timed out."), { name: "TimeoutError" });
      }
      return modelResponse(validGroupOutput(refs[0].source_id));
    },
  });
  const store = memoryGroupStore();
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    { jobId: "t06r", projectId: "t06", documentId: "t06", fileName: "retry.txt", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
    [{ chunkIndex: 0, chunkText: "Progress: 8% — June 2026." }],
    { parserVersion: "t06-retry-v1" },
    store,
  ), { XASS_EXTRACTION_TRANSIENT_RETRIES: "1", XASS_LLM_RETRY_BASE_MS: "1" });
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  // One failed analysis request, then the retried attempt's analysis + domain
  // requests: the group is retried exactly once.
  assert.equal(groupPromptCalls, 3, "the failed group attempt is retried exactly once");
  const checkpoint = [...store.rows.values()][0];
  assert.equal(checkpoint.status, "completed");
  assert.ok(checkpoint.attemptCount >= 2, "retry attempts stay accounted for");
  assert.ok(groupCalls.length === 3);
});

test("an HTTP 524 that exhausts the HTTP-level retries is recovered by the group-level retry", async () => {
  let groupPromptCalls = 0;
  const { mock } = providerMock({
    onGroupPrompt: (prompt, refs) => {
      groupPromptCalls += 1;
      // HTTP 524 is >= 500, so the HTTP layer retries it twice first; the
      // group-level retry then gets a healthy answer on its own first try.
      if (groupPromptCalls <= 3) return new Response("cloudflare timeout", { status: 524 });
      return modelResponse(validGroupOutput(refs[0].source_id));
    },
  });
  const store = memoryGroupStore();
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    { jobId: "t06r2", projectId: "t06", documentId: "t06", fileName: "retry.txt", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
    [{ chunkIndex: 0, chunkText: "Progress: 8% — June 2026." }],
    { parserVersion: "t06-retry-v1" },
    store,
  ), { XASS_LLM_TRANSIENT_RETRIES: "2", XASS_EXTRACTION_TRANSIENT_RETRIES: "1", XASS_LLM_RETRY_BASE_MS: "1" });
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  // 3 HTTP-level attempts on the first analysis request, then the retried
  // attempt's analysis + domain requests.
  assert.equal(groupPromptCalls, 5, "3 HTTP-level attempts + 1 group-level retry");
});

test("retrying a document skips groups already completed in the extraction store", async () => {
  const firstRun = providerMock({
    onGroupPrompt: (_prompt, refs) => modelResponse(validGroupOutput(refs[0].source_id)),
  });
  const store = memoryGroupStore();
  const context = { jobId: "t06s", projectId: "t06", documentId: "t06", fileName: "resume.txt", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) };
  const first = await withMockedProvider(firstRun.mock, () => extractDocumentGroups(
    context,
    [{ chunkIndex: 0, chunkText: "Progress: 8% — June 2026." }],
    { parserVersion: "t06-resume-v1" },
    store,
  ));
  assert.equal(first.ok, true, first.ok ? undefined : first.errorMessage);
  const completedKeys = [...store.rows.values()].filter((row) => row.status === "completed").map((row) => row.groupKey);
  assert.ok(completedKeys.length, "the first run checkpoints its completed group");

  const retryRun = providerMock({
    onGroupPrompt: () => {
      throw new Error("a completed group must not be sent to the provider again");
    },
  });
  const second = await withMockedProvider(retryRun.mock, () => extractDocumentGroups(
    { ...context, jobId: "t06s2" },
    [{ chunkIndex: 0, chunkText: "Progress: 8% — June 2026." }],
    { parserVersion: "t06-resume-v1" },
    store,
  ));
  assert.equal(second.ok, true, second.ok ? undefined : second.errorMessage);
  assert.equal(retryRun.groupCalls.length, 0, "the completed group is skipped, only classification and summary run");
  assert.deepEqual(
    [...new Set([...store.rows.values()].map((row) => row.status))],
    ["completed"],
  );
});

// --- Fix 5: suggested_workstream normalization + majority consensus ----------

test("workstream label variants that differ only by their code prefix reach consensus", async () => {
  const parsed = await parseDocumentBuffer("workstreams.xlsx", await buildWorkbook("Main", [
    { name: "Alarm", cells: [{ ref: "A1", text: "Uraian" }, { ref: "A2", text: "Progress Alarm" }, { ref: "B2", literal: "8" }] },
    { name: "CCTV", cells: [{ ref: "A1", text: "Uraian" }, { ref: "A2", text: "Progress CCTV" }, { ref: "B2", literal: "9" }] },
    { name: "Access", cells: [{ ref: "A1", text: "Uraian" }, { ref: "A2", text: "Progress Access" }, { ref: "B2", literal: "7" }] },
  ]));
  assert.equal(parsed.ok, true, parsed.ok ? undefined : parsed.errorMessage);
  const variantsBySheet = { Alarm: "Alarm Kebencanaan", CCTV: "Alarm Kebencanaan", Access: "SB01 - Alarm Kebencanaan" };
  // Each group's prompt cites its own chunk first, and chunk source ids map
  // back to their sheet, so the mock can answer per sheet deterministically.
  const sheetBySourceId = new Map();
  for (const chunk of parsed.chunks) {
    for (const reference of chunk.sourceReferences ?? []) {
      sheetBySourceId.set(reference.sourceId, chunk.sourceLocation?.sheetName);
    }
  }
  const { mock } = providerMock({
    onGroupPrompt: (_prompt, refs) => {
      const sheet = sheetBySourceId.get(refs[0]?.source_id) ?? "Alarm";
      return modelResponse(validGroupOutput(refs[0].source_id, {
        group_metadata_suggestions: {
          suggested_document_date: null,
          detected_reporting_period: null,
          suggested_workstream: variantsBySheet[sheet],
          source_id: refs[0].source_id,
        },
      }));
    },
  });
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    { jobId: "t06w", projectId: "t06", documentId: "t06", fileName: "workstreams.xlsx", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
    parsed.chunks,
    { parserVersion: parsed.parserMetadata.parserVersion, warnings: [], sheetTitles: parsed.parserMetadata.sheetTitles, subjects: parsed.parserMetadata.subjects, reportingCutoffs: parsed.parserMetadata.reportingCutoffs },
    memoryGroupStore(),
  ));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(
    result.extraction.document_suggestions.suggested_workstream,
    "Alarm Kebencanaan",
    "the majority variant is published instead of blanking the field",
  );
  assert.ok(
    !result.extraction.quality_warnings.some((warning) => /disagreed on suggested_workstream/u.test(warning)),
    result.extraction.quality_warnings.join(" | "),
  );
  assert.ok(
    result.extraction.quality_warnings.some((warning) =>
      warning.includes("group_metadata_suggestions.suggested_workstream") && /merged/iu.test(warning),
    ),
    "the consensus merge stays transparent",
  );
});

test("genuinely different workstreams still conflict fail-closed on a tie", async () => {
  const parsed = await parseDocumentBuffer("conflict.xlsx", await buildWorkbook("Main", [
    { name: "Alarm", cells: [{ ref: "A1", text: "Uraian" }, { ref: "A2", text: "Progress Alarm" }, { ref: "B2", literal: "8" }] },
    { name: "CCTV", cells: [{ ref: "A1", text: "Uraian" }, { ref: "A2", text: "Progress CCTV" }, { ref: "B2", literal: "9" }] },
  ]));
  assert.equal(parsed.ok, true);
  const variantsBySheet = { Alarm: "Alarm Kebencanaan", CCTV: "CCTV Access Control" };
  const sheetBySourceId = new Map();
  for (const chunk of parsed.chunks) {
    for (const reference of chunk.sourceReferences ?? []) {
      sheetBySourceId.set(reference.sourceId, chunk.sourceLocation?.sheetName);
    }
  }
  const { mock } = providerMock({
    onGroupPrompt: (_prompt, refs) => modelResponse(validGroupOutput(refs[0].source_id, {
      group_metadata_suggestions: {
        suggested_document_date: null,
        detected_reporting_period: null,
        suggested_workstream: variantsBySheet[sheetBySourceId.get(refs[0]?.source_id) ?? "Alarm"],
        source_id: refs[0].source_id,
      },
    })),
  });
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    { jobId: "t06w2", projectId: "t06", documentId: "t06", fileName: "conflict.xlsx", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: new ArrayBuffer(0) },
    parsed.chunks,
    { parserVersion: parsed.parserMetadata.parserVersion, warnings: [] },
    memoryGroupStore(),
  ));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.document_suggestions.suggested_workstream, null);
  assert.match(
    result.extraction.quality_warnings.join(" "),
    /Conflicting evidence groups disagreed on suggested_workstream/u,
  );
});

test("a workstream hint that differs only by its code prefix does not force a classification review", async () => {
  const run = (workstreamHint) => {
    const { mock } = providerMock({
      onGroupPrompt: (_prompt, refs) => modelResponse(validGroupOutput(refs[0].source_id, {
        group_metadata_suggestions: {
          suggested_document_date: null,
          detected_reporting_period: null,
          suggested_workstream: "Alarm Kebencanaan",
          source_id: refs[0].source_id,
        },
      })),
    });
    return withMockedProvider(mock, () => processDocumentJob(
      extractionJob(asArrayBuffer("Progress: 8% — June 2026."), { fileName: "hint.txt", workstreamHint }),
      memoryGroupStore(),
    ));
  };
  const sameWorkstream = await run("SB01 - Alarm Kebencanaan");
  assert.equal(sameWorkstream.status, "completed");
  assert.equal(sameWorkstream.processing_status, "completed", "the prefix variant is the same workstream");
  assert.equal(sameWorkstream.document_suggestions.suggested_workstream, "Alarm Kebencanaan");

  const differentWorkstream = await run("CCTV Access Control");
  assert.equal(differentWorkstream.status, "completed");
  assert.equal(differentWorkstream.processing_status, "needs_review", "a genuinely different hint still forces review");
});
