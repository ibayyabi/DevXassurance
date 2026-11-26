import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import { loadWorkerModules } from "./helpers/worker-modules.mjs";
import { parsePromptSourceReferences } from "./helpers/prompt-references.mjs";

const require = createRequire(import.meta.url);
const JSZip = require("jszip");
const ts = require("typescript");

const { parseDocumentBuffer, extractDocumentGroups } = await loadWorkerModules();

const DIMENSIONS = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"];

async function loadOllamaModule() {
  const tempDir = mkdtempSync(join(tmpdir(), "xass-ollama-test-"));
  const sourcePath = fileURLToPath(new URL("../../src/lib/ai/ollama.ts", import.meta.url));
  const transpiled = ts.transpileModule(readFileSync(sourcePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const outPath = join(tempDir, "ollama.mjs");
  writeFileSync(outPath, transpiled);
  try {
    return await import(pathToFileURL(outPath).href);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const { runOllamaChat, parseJsonObject } = await loadOllamaModule();

function makeJob(buffer, overrides = {}) {
  return {
    jobId: "job-qw-1",
    projectId: "project-qw-1",
    documentId: "doc-qw-1",
    fileName: typeof buffer === "string" ? "status-report.txt" : "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx",
    title: "Weekly Progress Report",
    documentTypeHint: null,
    documentDateHint: null,
    reportingPeriodHint: null,
    workstreamHint: null,
    fileBuffer: typeof buffer === "string" ? new TextEncoder().encode(buffer).buffer : buffer,
    ...overrides,
  };
}

function emptyStore() {
  return {
    async loadGroups() { return []; },
    async saveGroup() {},
  };
}

function validAnalysisPayload(sourceId) {
  return {
    facts: [],
    summary: {
      summary_text: "Grounded summary of group evidence.",
      confidence: 0.9,
      quality_warning: null,
      sources: [{ source_id: sourceId }],
    },
    health_snapshots: DIMENSIONS.map((dimension) => ({
      dimension,
      score: null,
      status: "insufficient_evidence",
      evidence_coverage: null,
      status_text: "No explicit status reported in group.",
      source_summary: "No explicit status reported in group.",
      snapshot_date: null,
      source_id: null,
    })),
    alerts: [],
    actions: [],
    group_metadata_suggestions: {
      suggested_document_date: null,
      detected_reporting_period: null,
      suggested_workstream: null,
      source_id: null,
    },
  };
}

function validDomainPayload() {
  return {
    cost_observations: [],
    assurance_observations: {
      milestones: [],
      progress: [],
      risk_snapshots: [],
      risk_register_statements: [],
    },
  };
}

function validClassificationPayload(sourceId) {
  return {
    document_suggestions: {
      suggested_document_type: "progress_report",
      suggested_evidence_role: "current",
      classification_confidence: 0.92,
      classification_reason: "Periodic progress report.",
      source_id: sourceId,
    },
    quality_warning: null,
  };
}

function validExecutiveSummaryPayload() {
  return {
    summary_text: "- Weekly progress report processed cleanly.",
    confidence: 0.9,
    source_indexes: [0],
  };
}

async function buildStructuredWorkbook({ includeCostRow = false } = {}) {
  const headers = includeCostRow
    ? ["Subsystem / Scope", "Week", "Cut-off Date", "Actual %", "Milestone", "Due Date", "Approved Budget"]
    : ["Subsystem / Scope", "Week", "Cut-off Date", "Actual %", "Milestone", "Due Date"];
  const rows = [
    ["Alarm Kebencanaan", "W4", "2026-10-09", "12.5%", "", "", ...(includeCostRow ? [""] : [])],
    ["Alarm Kebencanaan", "", "", "", "Tower crane delivery", "2026-02-03", ...(includeCostRow ? [""] : [])],
  ];
  if (includeCostRow) {
    rows.push(["Alarm Kebencanaan", "W4", "2026-10-09", "", "", "", "IDR 500000000"]);
  }

  const cell = (ref, val) => `<c r="${ref}" t="inlineStr"><is><t>${val}</t></is></c>`;
  const rowXml = (rowNum, values) =>
    `<row r="${rowNum}">${values.map((v, idx) => (v ? cell(`${String.fromCharCode(65 + idx)}${rowNum}`, v) : "")).join("")}</row>`;

  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Weekly Report" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Weekly progress report</t></is></c></row>` +
      rowXml(3, headers) +
      rows.map((r, i) => rowXml(4 + i, r)).join("") +
      `</sheetData></worksheet>`,
  );
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

async function withMockedOpenAiEnv(envOverrides, fetchHandler, fn) {
  const originalFetch = globalThis.fetch;
  const savedEnv = new Map();
  const keys = [
    "XASS_LLM_PROVIDER",
    "XASS_CLOUD_LLM_BASE_URL",
    "XASS_CLOUD_LLM_MODEL",
    "XASS_CLOUD_LLM_API_KEY",
    "GROQ_API_KEY",
    "GROQ_MODEL",
    "GROQ_API_BASE_URL",
    "XASS_LLM_DISABLE_THINKING",
    "XASS_LLM_CACHE_PROMPT",
    "XASS_LLM_SKIP_WARNING_RETRY",
    "XASS_EXTRACTION_MAX_FACTS",
    "XASS_EXTRACTION_MAX_ALERTS",
    "XASS_EXTRACTION_MAX_ACTIONS",
    "XASS_EXTRACTION_DISABLE_SHEET_INTERPRETATION",
    "XASS_PROVIDER_CONCURRENCY",
  ];
  for (const key of keys) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
  Object.assign(process.env, {
    XASS_LLM_PROVIDER: "openai-compatible",
    XASS_CLOUD_LLM_BASE_URL: "https://llama.sccic.org/v1",
    XASS_CLOUD_LLM_MODEL: "qwen3.8-flash-next",
    XASS_CLOUD_LLM_API_KEY: "test-offline-key",
    ...envOverrides,
  });

  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const content = await fetchHandler({ url, init, body });
    return new Response(
      JSON.stringify({ choices: [{ message: { content } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, val] of savedEnv.entries()) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
}

function classifyPromptKind(prompt) {
  if (prompt.includes("Classify the entire document once")) return "classify";
  if (prompt.includes("Task: analyze this bounded group's narrative assurance signals.")) return "analysis";
  if (prompt.includes("Task: collect every source-backed cost and assurance observation")) return "domain";
  if (prompt.includes("Create a concise whole-document assurance summary")) return "summary";
  return "unknown";
}

function parseJob(job) {
  return parseDocumentBuffer(job.fileName, job.fileBuffer);
}

test("Quick Win #1: granular retry re-runs only the failing domain task and reuses cached analysis", async () => {
  const narrative = "Project Status Report\nReporting period: 2026-10-01.\nApproved baseline budget is IDR 120000000.\nActual progress is 40% as of 2026-10-09.";
  const parsed = await parseJob(makeJob(narrative));
  const counts = { classify: 0, analysis: 0, domain: 0, summary: 0 };

  const outcome = await withMockedOpenAiEnv({}, ({ body }) => {
    const prompt = body.messages[1].content;
    const kind = classifyPromptKind(prompt);
    counts[kind] += 1;
    const refs = parsePromptSourceReferences(prompt);
    const firstId = refs[0]?.source_id ?? "c0:p1";

    if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
    if (kind === "analysis") return JSON.stringify(validAnalysisPayload(firstId));
    if (kind === "domain") {
      if (counts.domain === 1) return "NOT VALID JSON";
      return JSON.stringify(validDomainPayload());
    }
    return JSON.stringify(validExecutiveSummaryPayload());
  }, () => extractDocumentGroups(makeJob(narrative), parsed.chunks, parsed.parserMetadata, emptyStore()));

  assert.equal(outcome.ok, true);
  assert.equal(counts.analysis, 1, "analysis should run once and be reused on retry");
  assert.equal(counts.domain, 2, "only the failing domain task should be retried");
});

test("Quick Win #2: compact SOURCE_REFERENCES format parses cleanly and reduces prompt character count", async () => {
  const workbook = await buildStructuredWorkbook({ includeCostRow: true });
  const parsed = await parseJob(makeJob(workbook));
  let capturedAnalysisPrompt = "";

  const outcome = await withMockedOpenAiEnv({}, ({ body }) => {
    const prompt = body.messages[1].content;
    const kind = classifyPromptKind(prompt);
    const refs = parsePromptSourceReferences(prompt);
    const firstId = refs[0]?.source_id ?? "c0:r1";
    if (kind === "analysis") capturedAnalysisPrompt = prompt;
    if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
    if (kind === "analysis") return JSON.stringify(validAnalysisPayload(firstId));
    if (kind === "domain") return JSON.stringify(validDomainPayload());
    return JSON.stringify(validExecutiveSummaryPayload());
  }, () => extractDocumentGroups(makeJob(workbook), parsed.chunks, parsed.parserMetadata, emptyStore()));

  assert.equal(outcome.ok, true);
  assert.ok(capturedAnalysisPrompt.includes("SOURCE_REFERENCES:\n"), "uses compact SOURCE_REFERENCES header");
  assert.ok(!capturedAnalysisPrompt.includes("SOURCE_REFERENCES_JSON="), "omits legacy verbose JSON block");

  const refs = parsePromptSourceReferences(capturedAnalysisPrompt);
  assert.ok(refs.length >= 3, "compact block preserves all source references");
  const compactBlock = /^SOURCE_REFERENCES:\n([\s\S]*?)(?:\n\n|$)/m.exec(capturedAnalysisPrompt)[0];
  const verboseEquivalent = `SOURCE_REFERENCES_JSON=${JSON.stringify(refs)}`;
  assert.ok(
    compactBlock.length < verboseEquivalent.length * 0.85,
    `expected compact block (${compactBlock.length} chars) to be meaningfully shorter than verbose JSON (${verboseEquivalent.length} chars)`,
  );
});

function makeDeterministicChunk({ includeRiskRow = false } = {}) {
  const milestoneRowCells = [
    { sheetName: "Schedule", cell: "A2", label: "Milestone", value: "Tower crane delivery", rawValue: "Tower crane delivery" },
    { sheetName: "Schedule", cell: "B2", label: "Due Date", value: "2026-02-03", rawValue: "2026-02-03", dateIso: "2026-02-03" },
  ];
  const milestoneRef = {
    sourceId: "c0:r2",
    chunkIndex: 0,
    text: "Row 2 | Milestone: Tower crane delivery | Due Date: 2026-02-03",
    modelText: "Row 2 | Milestone: Tower crane delivery | Due Date: 2026-02-03",
    sourceLocation: {
      kind: "xlsx",
      sheetName: "Schedule",
      rowStart: 2,
      rowEnd: 2,
      cellRangeStart: "A2",
      cellRangeEnd: "B2",
    },
    rowCells: milestoneRowCells,
  };
  const refs = [milestoneRef];
  if (includeRiskRow) {
    refs.push({
      sourceId: "c0:r3",
      chunkIndex: 0,
      text: "Row 3 | Risk ID: R-01 | Risk: Permit delay | Status: Open | Rating: High | Owner: PMO",
      modelText: "Row 3 | Risk ID: R-01 | Risk: Permit delay | Status: Open | Rating: High | Owner: PMO",
      sourceLocation: {
        kind: "xlsx",
        sheetName: "Schedule",
        rowStart: 3,
        rowEnd: 3,
        cellRangeStart: "A3",
        cellRangeEnd: "E3",
      },
      rowCells: [
        { sheetName: "Schedule", cell: "A3", label: "Risk ID", value: "R-01", rawValue: "R-01" },
        { sheetName: "Schedule", cell: "B3", label: "Risk", value: "Permit delay", rawValue: "Permit delay" },
        { sheetName: "Schedule", cell: "C3", label: "Status", value: "Open", rawValue: "Open" },
        { sheetName: "Schedule", cell: "D3", label: "Rating", value: "High", rawValue: "High" },
        { sheetName: "Schedule", cell: "E3", label: "Owner", value: "PMO", rawValue: "PMO" },
      ],
    });
  }
  return {
    chunks: [{
      chunkIndex: 0,
      sectionLabel: "Schedule",
      chunkText: refs.map((r) => r.text).join("\n"),
      sourceLocation: { kind: "xlsx", sheetName: "Schedule", rowStart: 2, rowEnd: includeRiskRow ? 3 : 2 },
      sourceReferences: refs,
    }],
    parserMetadata: {
      parser: "xlsx-test",
      parserVersion: "test-v1",
      sheetNames: ["Schedule"],
    },
  };
}

test("Quick Win #3: skips domain LLM call for non-domain XLSX sheets (cover/instructions/legend)", async () => {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Instructions" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Template Filling Guide</t></is></c></row>` +
      `<row r="2"><c r="A2" t="inlineStr"><is><t>Fill in each tab every Friday before noon.</t></is></c></row>` +
      `</sheetData></worksheet>`,
  );
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  const fileBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const parsed = await parseDocumentBuffer("instructions.xlsx", fileBuffer);
  const counts = { classify: 0, analysis: 0, domain: 0, summary: 0 };

  const outcome = await withMockedOpenAiEnv({}, ({ body }) => {
    const prompt = body.messages[1].content;
    const kind = classifyPromptKind(prompt);
    counts[kind] += 1;
    const refs = parsePromptSourceReferences(prompt);
    const firstId = refs[0]?.source_id ?? "c0:r1";
    if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
    if (kind === "analysis") return JSON.stringify(validAnalysisPayload(firstId));
    if (kind === "domain") return JSON.stringify(validDomainPayload());
    return JSON.stringify(validExecutiveSummaryPayload());
  }, () => extractDocumentGroups(makeJob(fileBuffer, { fileName: "instructions.xlsx" }), parsed.chunks, parsed.parserMetadata, emptyStore()));

  assert.equal(outcome.ok, true);
  assert.ok(counts.analysis >= 1);
  assert.equal(counts.domain, 0, "domain LLM call should be skipped for non-domain XLSX sheets");
});

test("Quick Win #4: filters deterministically-covered non-cost/risk XLSX rows out of domain prompt when domain runs", async () => {
  const workbook = await buildStructuredWorkbook({ includeCostRow: true });
  const parsed = await parseJob(makeJob(workbook));
  let analysisRefs = [];
  let domainRefs = [];

  const outcome = await withMockedOpenAiEnv({}, ({ body }) => {
    const prompt = body.messages[1].content;
    const kind = classifyPromptKind(prompt);
    const refs = parsePromptSourceReferences(prompt);
    const firstId = refs[0]?.source_id ?? "c0:r1";
    if (kind === "analysis" && refs.length > analysisRefs.length) analysisRefs = refs;
    if (kind === "domain" && refs.length > domainRefs.length) domainRefs = refs;
    if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
    if (kind === "analysis") return JSON.stringify(validAnalysisPayload(firstId));
    if (kind === "domain") return JSON.stringify(validDomainPayload());
    return JSON.stringify(validExecutiveSummaryPayload());
  }, () => extractDocumentGroups(makeJob(workbook), parsed.chunks, parsed.parserMetadata, emptyStore()));

  assert.equal(outcome.ok, true);
  assert.ok(analysisRefs.length > 0 && domainRefs.length > 0);
  assert.ok(
    domainRefs.length < analysisRefs.length,
    `expected domain refs (${domainRefs.length}) to be filtered down from analysis refs (${analysisRefs.length})`,
  );
  assert.ok(
    domainRefs.some((ref) => ref.text.includes("IDR 500000000")),
    "budget-relevant XLSX row must remain in domain prompt",
  );
});

test("Quick Win #5: conditional prompt rules omit unused layout_drift/context rules while keeping static prefix byte-identical", async () => {
  const docA = "Alpha Status Report\nActual progress is 25% as of 2026-10-09.";
  const docB = "Beta Risk Report\nRisk R-01 remains open with mitigation due 2026-11-01.";
  const parsedA = await parseJob(makeJob(docA, { fileName: "alpha.txt" }));
  const parsedB = await parseJob(makeJob(docB, { fileName: "beta.txt" }));
  const analysisPrompts = [];
  const domainPrompts = [];

  for (const [doc, parsed, fileName] of [[docA, parsedA, "alpha.txt"], [docB, parsedB, "beta.txt"]]) {
    const outcome = await withMockedOpenAiEnv({}, ({ body }) => {
      const prompt = body.messages[1].content;
      const kind = classifyPromptKind(prompt);
      const refs = parsePromptSourceReferences(prompt);
      const firstId = refs[0]?.source_id ?? "c0:p1";
      if (kind === "analysis") analysisPrompts.push(prompt);
      if (kind === "domain") domainPrompts.push(prompt);
      if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
      if (kind === "analysis") return JSON.stringify(validAnalysisPayload(firstId));
      if (kind === "domain") return JSON.stringify(validDomainPayload());
      return JSON.stringify(validExecutiveSummaryPayload());
    }, () => extractDocumentGroups(makeJob(doc, { fileName }), parsed.chunks, parsed.parserMetadata, emptyStore()));
    assert.equal(outcome.ok, true);
  }

  for (const prompt of [...analysisPrompts, ...domainPrompts]) {
    assert.ok(!prompt.includes('marked "layout_drift"'), "layout_drift rule omitted when no drifted rows exist");
    assert.ok(!prompt.includes("DOCUMENT_CONTEXT_REFERENCES_JSON exposes"), "context rule omitted when contextSources is empty");
  }
  const staticPrefix = (prompt) => prompt.slice(0, prompt.indexOf("\nDocument context:"));
  assert.equal(staticPrefix(analysisPrompts[0]), staticPrefix(analysisPrompts[1]), "analysis static prefix must be byte-identical");
  assert.equal(staticPrefix(domainPrompts[0]), staticPrefix(domainPrompts[1]), "domain static prefix must be byte-identical");
});

test("Quick Win #6: strips leading <think> blocks safely and gates llama.cpp flags behind opt-in env vars", async () => {
  // 1) ollama.ts parseJsonObject handles leading <think> with braces inside
  assert.deepEqual(
    parseJsonObject("<think>Let's consider {fake: 1} first.</think>\n<THINK>second pass</THINK>\n{\"ok\":true}"),
    { ok: true },
  );
  // Unclosed <think> must not hang
  assert.equal(parseJsonObject("<think>truncated response without closing tag"), null);

  // 2) worker requestModel + parseModelObject with <think> and opt-in env flags
  const narrative = "Status Report\nActual progress is 50% as of 2026-10-09.";
  const parsed = await parseJob(makeJob(narrative));
  const seenBodiesWithFlags = [];

  const outcome = await withMockedOpenAiEnv(
    { XASS_LLM_DISABLE_THINKING: "1", XASS_LLM_CACHE_PROMPT: "true" },
    ({ body }) => {
      seenBodiesWithFlags.push(body);
      const prompt = body.messages[1].content;
      const kind = classifyPromptKind(prompt);
      const refs = parsePromptSourceReferences(prompt);
      const firstId = refs[0]?.source_id ?? "c0:p1";
      const payload = kind === "classify"
        ? validClassificationPayload(firstId)
        : kind === "analysis"
          ? validAnalysisPayload(firstId)
          : kind === "domain"
            ? validDomainPayload()
            : validExecutiveSummaryPayload();
      return `<think>reasoning with {braces} inside</think>\n${JSON.stringify(payload)}`;
    },
    () => extractDocumentGroups(makeJob(narrative), parsed.chunks, parsed.parserMetadata, emptyStore()),
  );

  assert.equal(outcome.ok, true, "worker parseModelObject should accept JSON after leading <think> block");
  assert.ok(seenBodiesWithFlags.length >= 3);
  for (const body of seenBodiesWithFlags) {
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    assert.equal(body.cache_prompt, true);
  }

  // 3) ollama.ts runOpenAiCompatibleRequest: flags present when enabled for openai-compatible, absent when unset or groq
  const ollamaBodies = [];
  await withMockedOpenAiEnv(
    { XASS_LLM_DISABLE_THINKING: "1", XASS_LLM_CACHE_PROMPT: "1" },
    ({ body }) => {
      ollamaBodies.push(body);
      return "{\"hello\":\"world\"}";
    },
    async () => {
      const res = await runOllamaChat({ system: "sys", user: "usr", format: "json" });
      assert.equal(res.ok, true);
    },
  );
  assert.deepEqual(ollamaBodies[0].chat_template_kwargs, { enable_thinking: false });
  assert.equal(ollamaBodies[0].cache_prompt, true);

  const groqBodies = [];
  await withMockedOpenAiEnv(
    {
      XASS_LLM_PROVIDER: "groq",
      GROQ_API_KEY: "test-groq",
      GROQ_MODEL: "llama-3.3-70b-versatile",
      XASS_LLM_DISABLE_THINKING: "1",
      XASS_LLM_CACHE_PROMPT: "1",
    },
    ({ body }) => {
      groqBodies.push(body);
      return "{\"hello\":\"groq\"}";
    },
    async () => {
      const res = await runOllamaChat({ system: "sys", user: "usr", format: "json" });
      assert.equal(res.ok, true);
    },
  );
  assert.equal("chat_template_kwargs" in groqBodies[0], false, "groq must not receive chat_template_kwargs");
  assert.equal("cache_prompt" in groqBodies[0], false, "groq must not receive cache_prompt");
});

test("Quick Win #7: XASS_LLM_SKIP_WARNING_RETRY=1 completes on the first attempt despite non-fatal row warnings", async () => {
  const narrative = "Weekly Status Report\nActual progress is 40% as of 2026-10-09.\nApproved baseline budget is IDR 120000000.";
  const parsed = await parseJob(makeJob(narrative));
  // An unsupported severity is a row-level exclusion warning, not a validator
  // error: the group is still returned, but the default route retries it once.
  const warnedAnalysis = (sourceId) => ({
    ...validAnalysisPayload(sourceId),
    alerts: [{
      severity: "critical-ish",
      impacted_area: "Schedule",
      explanation: "Delivery milestone is at risk.",
      evidence_count: 1,
      recommended_action: "Recover the schedule.",
      source_id: sourceId,
    }],
  });

  const run = async (env) => {
    const counts = { classify: 0, analysis: 0, domain: 0, summary: 0 };
    const outcome = await withMockedOpenAiEnv(env, ({ body }) => {
      const prompt = body.messages[1].content;
      const kind = classifyPromptKind(prompt);
      counts[kind] += 1;
      const firstId = parsePromptSourceReferences(prompt)[0]?.source_id ?? "c0:p1";
      if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
      if (kind === "analysis") return JSON.stringify(warnedAnalysis(firstId));
      if (kind === "domain") return JSON.stringify(validDomainPayload());
      return JSON.stringify(validExecutiveSummaryPayload());
    }, () => extractDocumentGroups(makeJob(narrative), parsed.chunks, parsed.parserMetadata, emptyStore()));
    return { counts, outcome };
  };

  const defaultRun = await run({});
  assert.equal(defaultRun.outcome.ok, true);
  assert.equal(defaultRun.counts.analysis, 2, "default mode retries the warned analysis task once");

  const fastRun = await run({ XASS_LLM_SKIP_WARNING_RETRY: "1" });
  assert.equal(fastRun.outcome.ok, true);
  assert.equal(fastRun.counts.analysis, 1, "skip-warning-retry must accept the warned group on attempt 1");
  assert.equal(fastRun.counts.domain, 1);
  assert.ok(
    fastRun.outcome.extraction.quality_warnings.some((warning) => warning.includes("alerts[0]")),
    "the rejected row stays attached as a quality warning",
  );
});

test("Quick Win #8: minimal health_snapshots: [] is accepted and auto-filled with all six insufficient_evidence dimensions", async () => {
  const narrative = "Weekly Status Report\nActual progress is 40% as of 2026-10-09.";
  const parsed = await parseJob(makeJob(narrative));
  const counts = { classify: 0, analysis: 0, domain: 0, summary: 0 };

  const outcome = await withMockedOpenAiEnv({}, ({ body }) => {
    const prompt = body.messages[1].content;
    const kind = classifyPromptKind(prompt);
    counts[kind] += 1;
    const firstId = parsePromptSourceReferences(prompt)[0]?.source_id ?? "c0:p1";
    if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
    if (kind === "analysis") return JSON.stringify({ ...validAnalysisPayload(firstId), health_snapshots: [] });
    if (kind === "domain") return JSON.stringify(validDomainPayload());
    return JSON.stringify(validExecutiveSummaryPayload());
  }, () => extractDocumentGroups(makeJob(narrative), parsed.chunks, parsed.parserMetadata, emptyStore()));

  assert.equal(outcome.ok, true);
  assert.equal(counts.analysis, 1, "missing dimensions must not trigger a retry");
  const snapshots = outcome.extraction.health_snapshots;
  assert.deepEqual(snapshots.map((snapshot) => snapshot.dimension).sort(), [...DIMENSIONS].sort());
  for (const snapshot of snapshots) {
    assert.equal(snapshot.status, "insufficient_evidence");
    assert.equal(snapshot.score, null);
    assert.equal(snapshot.evidence_coverage, null);
    assert.equal(snapshot.snapshot_date, null);
    assert.equal(snapshot.status_text, "No explicit status reported in this source group.");
    assert.equal(snapshot.source_summary, "No explicit status reported in this source group.");
  }
});

test("Quick Win #9: dynamic output caps and XASS_EXTRACTION_DISABLE_SHEET_INTERPRETATION shape the analysis prompt", async () => {
  const workbook = await buildStructuredWorkbook();
  const parsed = await parseJob(makeJob(workbook));
  // The parser flags ambiguous sheets through this warning shape; the group
  // candidate interpretation (and its prompt schema) derives from it.
  const ambiguousMetadata = {
    ...parsed.parserMetadata,
    warnings: ['Sheet "Weekly Report" table rows 3-4 (candidate ambiguity indicators: merged header).'],
  };

  const captureAnalysisPrompt = async (env) => {
    let prompt = "";
    const outcome = await withMockedOpenAiEnv(env, ({ body }) => {
      const current = body.messages[1].content;
      const kind = classifyPromptKind(current);
      if (kind === "analysis") prompt = current;
      const firstId = parsePromptSourceReferences(current)[0]?.source_id ?? "c0:r1";
      if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
      if (kind === "analysis") return JSON.stringify(validAnalysisPayload(firstId));
      if (kind === "domain") return JSON.stringify(validDomainPayload());
      return JSON.stringify(validExecutiveSummaryPayload());
    }, () => extractDocumentGroups(makeJob(workbook), parsed.chunks, ambiguousMetadata, emptyStore()));
    return { prompt, outcome };
  };

  const baseline = await captureAnalysisPrompt({});
  assert.ok(baseline.prompt.includes('"sheet_interpretation"'), "ambiguous groups keep the schema by default");
  assert.ok(baseline.prompt.includes("Return at most 50 facts, 20 alerts, and 20 actions."));

  const fast = await captureAnalysisPrompt({
    XASS_EXTRACTION_MAX_FACTS: "10",
    XASS_EXTRACTION_MAX_ALERTS: "3",
    XASS_EXTRACTION_MAX_ACTIONS: "4",
    XASS_EXTRACTION_DISABLE_SHEET_INTERPRETATION: "1",
  });
  assert.ok(!fast.prompt.includes("sheet_interpretation"), "fast mode omits the schema and instruction");
  assert.ok(fast.prompt.includes("Return at most 10 facts, 3 alerts, and 4 actions."));
  assert.equal(fast.outcome.ok, true);
  assert.ok(
    !fast.outcome.extraction.quality_warnings.some((warning) => warning.includes("flagged an ambiguous XLSX group")),
    "omitting the disabled candidate field is not an exclusion warning",
  );
});

test("group output accepts 50 facts but rejects 51 or a non-array", async () => {
  const statement = "Actual progress is 40% as of 2026-10-09.";
  const narrative = `Weekly Status Report\n${statement}`;
  const job = makeJob(narrative);
  const parsed = await parseJob(job);

  for (const count of [50, 51, null]) {
    const rows = [];
    const outcome = await withMockedOpenAiEnv({}, ({ body }) => {
      const prompt = body.messages[1].content;
      const kind = classifyPromptKind(prompt);
      const sourceId = parsePromptSourceReferences(prompt)[0]?.source_id ?? "c0:p1";
      if (kind === "classify") return JSON.stringify(validClassificationPayload(sourceId));
      if (kind === "domain") return JSON.stringify(validDomainPayload());
      if (kind !== "analysis") return JSON.stringify(validExecutiveSummaryPayload());
      return JSON.stringify({
        ...validAnalysisPayload(sourceId),
        facts: count === null ? {} : Array.from({ length: count }, () => ({
          fact_type: "progress",
          extracted_text: statement,
          original_value: statement,
          confidence: 0.9,
          source_id: sourceId,
        })),
      });
    }, () => extractDocumentGroups(job, parsed.chunks, parsed.parserMetadata, {
      ...emptyStore(),
      async saveGroup(row) { rows.push(row); },
    }));

    if (count === 50) {
      assert.equal(outcome.ok, true, outcome.errorMessage);
    } else {
      assert.equal(outcome.ok, false);
      assert.ok(rows.some((row) => row.status === "failed"
        && row.lastError?.includes("facts must be an array with at most 50 entries")));
    }
  }
});

test("Quick Win #10: analysis and domain run concurrently when XASS_PROVIDER_CONCURRENCY=2", async () => {
  const narrative = "Weekly Status Report\nActual progress is 40% as of 2026-10-09.\nApproved baseline budget is IDR 120000000.";
  const parsed = await parseJob(makeJob(narrative));

  const measure = async (concurrency) => {
    const state = { inFlight: 0, maxInFlight: 0 };
    const env = concurrency === undefined ? {} : { XASS_PROVIDER_CONCURRENCY: concurrency };
    const outcome = await withMockedOpenAiEnv(env, async ({ body }) => {
      const prompt = body.messages[1].content;
      const kind = classifyPromptKind(prompt);
      if (kind === "analysis" || kind === "domain") {
        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
        await new Promise((resolve) => setTimeout(resolve, 25));
        state.inFlight -= 1;
      }
      const firstId = parsePromptSourceReferences(prompt)[0]?.source_id ?? "c0:p1";
      if (kind === "classify") return JSON.stringify(validClassificationPayload(firstId));
      if (kind === "analysis") return JSON.stringify(validAnalysisPayload(firstId));
      if (kind === "domain") return JSON.stringify(validDomainPayload());
      return JSON.stringify(validExecutiveSummaryPayload());
    }, () => extractDocumentGroups(makeJob(narrative), parsed.chunks, parsed.parserMetadata, emptyStore()));
    return { ...state, outcome };
  };

  const sequential = await measure("1");
  assert.equal(sequential.outcome.ok, true);
  assert.equal(sequential.maxInFlight, 1, "concurrency 1 keeps the two tasks sequential");

  const parallel = await measure("2");
  assert.equal(parallel.outcome.ok, true);
  assert.equal(parallel.maxInFlight, 2, "concurrency 2 runs analysis and domain in parallel");

  const unset = await measure(undefined);
  assert.equal(unset.outcome.ok, true);
  assert.equal(unset.maxInFlight, 1, "the unset default keeps the sequential no-wasted-domain-call contract");
});
