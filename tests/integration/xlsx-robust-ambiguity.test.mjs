import assert from "node:assert/strict";
import { readdirSync, readFileSync, unlinkSync } from "node:fs";
import { compileModuleGraph } from "./helpers/worker-modules.mjs";
import { parsePromptSourceReferences } from "./helpers/prompt-references.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// One compiled module graph supplies both seams: the real parser (so the
// baseline PMO workbooks are parsed exactly as the worker parses them) and the
// real extraction validator/aggregator (so domain-scoped ambiguity coverage is
// proven end to end, parser warnings included).
const { compiled } = compileModuleGraph(
  fileURLToPath(new URL("../../worker/src/jobs/process-document.ts", import.meta.url)),
);
const findTarget = (suffix) => {
  for (const [sourcePath, entry] of compiled) {
    if (sourcePath.includes(suffix)) return entry.target;
  }
  throw new Error(`compiled module not found: ${suffix}`);
};
const parserModule = findTarget("document-parser.ts");
const extractionModule = findTarget("document-extraction.ts");
let parseDocumentBuffer;
let extractDocumentGroups;
try {
  ({ parseDocumentBuffer } = await import(pathToFileURL(parserModule).href));
  ({ extractDocumentGroups } = await import(pathToFileURL(extractionModule).href));
} finally {
  for (const { target } of compiled.values()) {
    try { unlinkSync(target); } catch {}
  }
}

const JSZip = require("jszip");
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const baselineDir = join(repoRoot, "demo-evidence-fixtures/smart-building-itb-2sub/00_baseline");
const sessionsDir = join(repoRoot, "demo-evidence-fixtures/smart-building-itb-2sub/sessions");

const BASELINE_WORKBOOKS = [
  "KEGIATAN SMART BUILDING.xlsx",
  "Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx",
  "Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx",
  "Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx",
];

function asArrayBuffer(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

const ambiguityWarnings = (result) =>
  result.ok
    ? result.parserMetadata.warnings.filter((warning) => warning.includes("candidate ambiguity indicators"))
    : [`parse failed: ${result.errorMessage}`];

async function parseWorkbook(fileName, buffer) {
  const result = await parseDocumentBuffer(fileName, asArrayBuffer(buffer));
  assert.equal(result.ok, true, `${fileName}: ${result.ok ? "" : result.errorMessage}`);
  return result;
}

function documentContextFromPrompt(prompt) {
  const references = parsePromptSourceReferences(prompt);
  assert.ok(references.length, "the model request includes source references");
  return references;
}
function executiveSummaryContextFromPrompt(prompt) {
  const match = prompt.match(/^EXECUTIVE_SUMMARY_INPUT_JSON=(.+)$/m);
  assert.ok(match, "the model request includes executive summary candidates");
  return JSON.parse(match[1]);
}
function isExecutiveSummaryPrompt(prompt) {
  return prompt.startsWith("Create a concise whole-document assurance summary");
}

// Minimal valid answers for every task the bounded extraction route runs
// (executive summary, classification, analysis, domain) with no observations,
// so coverage is decided by the parser's candidate-ambiguity warning alone.
function validModelOutput(prompt) {
  if (isExecutiveSummaryPrompt(prompt)) {
    const input = executiveSummaryContextFromPrompt(prompt);
    return {
      summary_text: "- The project status remains under review.",
      confidence: 0.8,
      source_indexes: input.sources.slice(0, 1).map((source) => source.source_index),
    };
  }
  const sources = documentContextFromPrompt(prompt);
  const source = sources[0];
  if (prompt.startsWith("Classify the entire document")) {
    return {
      document_suggestions: {
        suggested_document_type: "progress_report",
        suggested_evidence_role: "current",
        classification_confidence: 0.84,
        classification_reason: "The source identifies its own document type.",
        source_id: source.source_id,
      },
      quality_warning: null,
    };
  }
  return {
    facts: [],
    summary: {
      summary_text: "Source group summary.",
      confidence: 0.79,
      quality_warning: null,
      sources: [{ source_id: source.source_id }],
    },
    health_snapshots: [
      "overall", "schedule", "cost", "risk", "governance", "audit_readiness",
    ].map((dimension) => ({
      dimension,
      score: null,
      status: "insufficient_evidence",
      evidence_coverage: 0,
      status_text: "none",
      source_summary: "none",
      snapshot_date: null,
      source_id: null,
    })),
    alerts: [],
    actions: [],
    cost_observations: [],
    assurance_observations: {
      milestones: [],
      progress: [],
      risk_snapshots: [],
      risk_register_statements: [],
    },
    group_metadata_suggestions: {
      suggested_document_date: null,
      detected_reporting_period: null,
      suggested_workstream: null,
      source_id: null,
    },
  };
}

function modelResponse(value) {
  return new Response(
    JSON.stringify({ message: { content: JSON.stringify(value) } }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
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

async function withLocalOllama(fetchMock, run) {
  const envKeys = ["XASS_LLM_PROVIDER", "OLLAMA_BASE_URL", "OLLAMA_MODEL"];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const savedFetch = globalThis.fetch;
  process.env.XASS_LLM_PROVIDER = "ollama";
  process.env.OLLAMA_BASE_URL = "http://ollama.test";
  process.env.OLLAMA_MODEL = "test-model";
  globalThis.fetch = fetchMock;
  try {
    return await run();
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
}

function job(fileBuffer, overrides = {}) {
  return {
    jobId: "job-1",
    projectId: "project-1",
    documentId: "document-1",
    fileName: "workbook.xlsx",
    title: "Workbook",
    documentTypeHint: null,
    documentDateHint: null,
    reportingPeriodHint: null,
    workstreamHint: null,
    fileBuffer: asArrayBuffer(fileBuffer),
    ...overrides,
  };
}

const cell = (reference, value) => `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;
const numberCell = (reference, value) => `<c r="${reference}"><v>${value}</v></c>`;
const rowXml = (rowNumber, cells) => `<row r="${rowNumber}">${cells.join("")}</row>`;

async function buildWorkbook(sheets) {
  const zip = new JSZip();
  const workbookXml = sheets
    .map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join("");
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${workbookXml}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_sheet, index) => `<Relationship Id="rId${index + 1}" Target="worksheets/sheet${index + 1}.xml"/>`)
      .join("")}</Relationships>`,
  );
  for (const [index, sheet] of sheets.entries()) {
    zip.file("xl/worksheets/sheet" + (index + 1) + ".xml", sheet.xml);
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

function sheetXml(rows) {
  return `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join("")}</sheetData></worksheet>`;
}

const coverageStates = (extraction) =>
  Object.fromEntries(extraction.assurance_observation_coverage.map((row) => [row.domain, row.state]));

test("standard PMO Gantt and RAB/BoQ workbooks parse with zero false-positive candidate ambiguity indicators", async () => {
  for (const name of BASELINE_WORKBOOKS) {
    const result = await parseWorkbook(name, readFileSync(join(baselineDir, name)));
    const ambiguity = ambiguityWarnings(result);
    assert.deepEqual(
      ambiguity,
      [],
      `${name} must parse deterministically, got: ${JSON.stringify(ambiguity)}`,
    );
  }
  // The Gantt sheet's task rows survive normalization as raw evidence: the
  // workbook still renders its task register (columns and values intact).
  const gantt = await parseWorkbook(
    BASELINE_WORKBOOKS[0],
    readFileSync(join(baselineDir, BASELINE_WORKBOOKS[0])),
  );
  const sheetLabels = [...new Set(gantt.chunks.map((chunk) => chunk.sectionLabel))];
  assert.ok(sheetLabels.includes("Master Gantt"), `sheets parsed: ${JSON.stringify(sheetLabels)}`);
  const ganttText = gantt.chunks.map((chunk) => chunk.chunkText).join("\n");
  assert.match(ganttText, /Komponen: Alarm & Kebencanaan/);
  assert.match(ganttText, /Aktivitas: Assessment, threshold\/calibration & fire-alarm overlap check/);
  // The RAB workbooks still render their cost columns and amounts.
  const rab = await parseWorkbook(
    BASELINE_WORKBOOKS[2],
    readFileSync(join(baselineDir, BASELINE_WORKBOOKS[2])),
  );
  const rabText = rab.chunks.map((chunk) => chunk.chunkText).join("\n");
  assert.match(rabText, /Harga Satuan: 451200\.0/);
  assert.match(rabText, /Qty: 15\.0/);
});

test("SB01/SB02 weekly subcontractor workbooks keep zero candidate ambiguity indicators", async () => {
  const weeklyWorkbooks = [];
  for (const session of readdirSync(sessionsDir).sort()) {
    for (const name of readdirSync(join(sessionsDir, session)).sort()) {
      if (name.endsWith(".xlsx")) weeklyWorkbooks.push(join(session, name));
    }
  }
  assert.ok(weeklyWorkbooks.length >= 8, `expected the 8 weekly workbooks, got ${weeklyWorkbooks.length}`);
  for (const relative of weeklyWorkbooks) {
    const result = await parseWorkbook(relative, readFileSync(join(sessionsDir, relative)));
    assert.deepEqual(
      ambiguityWarnings(result),
      [],
      `${relative} must stay deterministic, got: ${JSON.stringify(ambiguityWarnings(result))}`,
    );
  }
});

test("a genuinely unresolvable layout still fails closed with candidate ambiguity indicators", async () => {
  // Two "Kode" headers that are not cost-structure labels, a mixed-type key
  // column, and a dense unheadered column squeezed beside the header: no PMO
  // pattern can prove this mapping, so every trigger must stay.
  const buffer = await buildWorkbook([{
    name: "Corrupt",
    xml: sheetXml([
      rowXml(1, [cell("A1", "Kode"), cell("B1", "Nama Wilayah"), cell("C1", "Kode"), cell("D1", "Lokasi")]),
      rowXml(2, [cell("A2", "A1"), cell("B2", "Tower A"), cell("C2", "X2"), cell("D2", "Lt. 3"), cell("E2", "extra")]),
      rowXml(3, [numberCell("A3", "2.0"), cell("B3", "Tower B"), cell("C3", "Y1"), cell("D3", "Lt. 5"), cell("E3", "side table")]),
      rowXml(4, [cell("A4", "A3"), cell("B4", "Tower C"), cell("C4", "Z9"), cell("D4", "Lt. 7"), cell("E4", "more")]),
      rowXml(5, [cell("A5", "B1"), cell("B5", "Tower D"), cell("C5", "Q4"), cell("D5", "Lt. 9"), cell("E5", "rows")]),
    ]),
  }]);
  const result = await parseWorkbook("corrupt-layout.xlsx", buffer);
  const ambiguity = ambiguityWarnings(result);
  assert.equal(ambiguity.length, 1, JSON.stringify(ambiguity));
  assert.match(ambiguity[0], /Sheet "Corrupt"/);
  const triggerList = ambiguity[0].match(/indicators: ([^;]+);/)?.[1]?.split(", ") ?? [];
  for (const trigger of ["duplicate_header", "inconsistent_cell_types", "non_square_header"]) {
    assert.ok(triggerList.includes(trigger), `missing ${trigger} in: ${ambiguity[0]}`);
  }
});

test("an ambiguous cost-only RAB sheet marks budget ambiguous_conflicting and never poisons risk, schedule, or progress", async () => {
  // "Nama Barang" repeats in unrelated columns. That is not a cost-structure
  // label, so even in a recognized RAB table the header mapping stays
  // genuinely ambiguous (fail closed) — while the sheet itself carries no
  // risk/schedule/progress signal at all.
  const buffer = await buildWorkbook([{
    name: "RAB Rusak",
    xml: sheetXml([
      rowXml(1, [
        cell("A1", "Kode Item"), cell("B1", "Nama Barang"), cell("C1", "Harga Satuan"),
        cell("D1", "Total"), cell("E1", "Nama Barang"),
      ]),
      rowXml(2, [cell("A2", "SB01"), cell("B2", "Sensor Akselerometer"), cell("C2", "100000"), cell("D2", "1500000"), cell("E2", "Sensor A")]),
      rowXml(3, [cell("A3", "SB02"), cell("B3", "Fire Alarm Panel"), cell("C3", "200000"), cell("D3", "400000"), cell("E3", "Panel B")]),
      rowXml(4, [cell("A4", "SB03"), cell("B4", "NAS Storage"), cell("C4", "300000"), cell("D4", "300000"), cell("E4", "NAS C")]),
    ]),
  }]);
  const parsed = await parseWorkbook("rab-rusak.xlsx", buffer);
  const ambiguity = ambiguityWarnings(parsed);
  assert.equal(ambiguity.length, 1, JSON.stringify(ambiguity));
  assert.match(ambiguity[0], /Sheet "RAB Rusak"/);
  assert.match(ambiguity[0], /duplicate_header/);

  const outcome = await withLocalOllama(
    (_url, init) => modelResponse(validModelOutput(JSON.parse(init.body).messages[1].content)),
    async () => extractDocumentGroups(
      job(buffer, { fileName: "rab-rusak.xlsx", title: "RAB Rusak" }),
      parsed.chunks,
      parsed.parserMetadata,
      memoryGroupStore(),
    ),
  );
  assert.equal(outcome.ok, true, `${outcome.errorCode ?? ""}: ${outcome.errorMessage ?? ""}`);
  const coverage = coverageStates(outcome.extraction);
  assert.equal(coverage.budget, "ambiguous_conflicting");
  assert.equal(coverage.schedule, "absent");
  assert.equal(coverage.progress, "absent");
  assert.equal(coverage.risk, "absent");
  const budgetReason = outcome.extraction.assurance_observation_coverage
    .find((row) => row.domain === "budget")?.reason ?? "";
  assert.match(budgetReason, /candidate-only ambiguous worksheet interpretation/);
  const riskReason = outcome.extraction.assurance_observation_coverage
    .find((row) => row.domain === "risk")?.reason ?? "";
  assert.equal(riskReason, "", "an ambiguous cost sheet must give risk no ambiguity reason");
});

test("an ambiguous schedule/Gantt sheet does not poison budget or risk", async () => {
  // A Gantt grid (contiguous week columns beside task/start columns) with two
  // "W1" columns: the Gantt normalization keeps the calendar layout
  // deterministic, but duplicated week labels stay a genuine ambiguity for
  // schedule only. The sheet carries no cost or risk signal.
  const buffer = await buildWorkbook([{
    name: "Gantt Rusak",
    xml: sheetXml([
      rowXml(1, [cell("A1", "Task"), cell("B1", "Start"), cell("C1", "W1"), cell("D1", "W2"), cell("E1", "W3"), cell("F1", "W1")]),
      rowXml(2, [cell("A2", "Tower crane delivery"), cell("B2", "2026-10-01"), cell("C2", "1"), cell("E2", "1")]),
      rowXml(3, [cell("A3", "Pump commissioning test"), cell("B3", "2026-10-05"), cell("D3", "1")]),
      rowXml(4, [cell("A4", "Punch-list closure"), cell("B4", "2026-10-09"), cell("C4", "1"), cell("F4", "1")]),
    ]),
  }]);
  const parsed = await parseWorkbook("gantt-rusak.xlsx", buffer);
  const ambiguity = ambiguityWarnings(parsed);
  assert.equal(ambiguity.length, 1, JSON.stringify(ambiguity));
  assert.match(ambiguity[0], /Sheet "Gantt Rusak"/);
  assert.match(ambiguity[0], /duplicate_header/);

  const outcome = await withLocalOllama(
    (_url, init) => modelResponse(validModelOutput(JSON.parse(init.body).messages[1].content)),
    async () => extractDocumentGroups(
      job(buffer, { fileName: "gantt-rusak.xlsx", title: "Gantt Rusak" }),
      parsed.chunks,
      parsed.parserMetadata,
      memoryGroupStore(),
    ),
  );
  assert.equal(outcome.ok, true, `${outcome.errorCode ?? ""}: ${outcome.errorMessage ?? ""}`);
  const coverage = coverageStates(outcome.extraction);
  assert.equal(coverage.schedule, "ambiguous_conflicting");
  assert.equal(coverage.budget, "absent");
  assert.equal(coverage.progress, "absent");
  assert.equal(coverage.risk, "absent");
});
