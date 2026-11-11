// Shared contract for the XAssurance core testing package (T0–T5).
// Offline-first: no network, no .env reads, no database. The mock provider
// only replays scripted model responses — quality proof belongs to the live
// phase. See README.md for the binding rules.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, resolve } from "node:path";
import { globSync } from "node:fs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

let modulesPromise = null;
export async function loadModules() {
  if (!modulesPromise) {
    const { loadWorkerModules } = await import(join(REPO_ROOT, "tests/integration/helpers/worker-modules.mjs"));
    modulesPromise = loadWorkerModules();
  }
  return modulesPromise;
}

export function repoPath(...parts) {
  return join(REPO_ROOT, ...parts);
}

export function relPath(absolute) {
  return relative(REPO_ROOT, absolute).split("\\").join("/");
}

const DOC_EXTENSIONS = [".xlsx", ".docx", ".pdf", ".pptx", ".csv", ".txt"];

function listDocuments(rootRelative) {
  const root = repoPath(rootRelative);
  try {
    return globSync("**/*", { cwd: root })
      .filter((entry) => DOC_EXTENSIONS.includes(entry.slice(entry.lastIndexOf(".")).toLowerCase()))
      .sort()
      .map((entry) => ({ path: join(root, entry), relative: `${rootRelative}/${entry.split("\\").join("/")}` }));
  } catch {
    return [];
  }
}

export const FIXTURE_CORPUS = listDocuments("demo-evidence-fixtures/smart-building-itb");
export const REAL_CORPUS = listDocuments("DOKUMEN ASLI");
// The weekly monitoring workbooks of the 12 subsystems double as the
// parser-generality corpus (same template family, different sheets).
export const GENERATIONALITY_CORPUS = REAL_CORPUS.filter((file) => file.relative.includes("Pemantau Project"));
export const MULTIFORMAT_CORPUS = REAL_CORPUS.filter((file) => file.relative.includes("Dokumen/"));

export function readDocument(file) {
  const buffer = readFileSync(file);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

// ---------------------------------------------------------------------------
// Result schema: every assertion is recorded with evidence, never a bare bool.
// status: pass | fail | blocked   fixable: test | parser | product | env
// ---------------------------------------------------------------------------
export function defineTest({ id, domain = "core", run }) {
  return { id, domain, run };
}

export function createResults() {
  const results = [];
  return {
    results,
    add(result) {
      results.push({
        status: "fail",
        fixable: "test",
        layer: "extract",
        expected: "",
        actual: "",
        details: {},
        ...result,
      });
    },
  };
}

// ---------------------------------------------------------------------------
// In-memory extraction group store (same shape the integration tests use).
// ---------------------------------------------------------------------------
export function memoryGroupStore() {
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

// ---------------------------------------------------------------------------
// Mock provider plumbing: XASS_LLM_PROVIDER=ollama + a scripted fetch mock.
// The simulator reads the real SOURCE_REFERENCES_JSON the worker built from
// parser output, so citations use real source IDs and verbatim values.
// ---------------------------------------------------------------------------
export async function withMockProvider(fetchMock, run) {
  const keys = ["XASS_LLM_PROVIDER", "OLLAMA_BASE_URL", "OLLAMA_MODEL"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const savedFetch = globalThis.fetch;
  process.env.XASS_LLM_PROVIDER = "ollama";
  process.env.OLLAMA_BASE_URL = "http://ollama.test";
  process.env.OLLAMA_MODEL = "test-model";
  globalThis.fetch = fetchMock;
  try {
    return await run();
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function modelResponse(value) {
  return new Response(JSON.stringify({ message: { content: JSON.stringify(value) } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
export { modelResponse };

const isClassificationPrompt = (prompt) => prompt.startsWith("Classify the entire document");
const isSummaryPrompt = (prompt) => prompt.startsWith("Create a concise whole-document assurance summary");
const isAnalysisPrompt = (prompt) => prompt.includes("Task: analyze this bounded group");

function referencesFromPrompt(prompt) {
  const match = prompt.match(/^SOURCE_REFERENCES_JSON=(.+)$/m);
  if (!match) throw new Error("group prompt carries no SOURCE_REFERENCES_JSON");
  return JSON.parse(match[1]);
}

function baseGroupOutput(references) {
  const dimensions = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"];
  return {
    facts: [],
    summary: {
      summary_text: "Source-backed assurance evidence for this group.",
      confidence: 0.8,
      quality_warning: null,
      sources: [{ source_id: references[0].source_id }],
    },
    health_snapshots: dimensions.map((dimension) => ({
      dimension,
      score: null,
      status: "insufficient_evidence",
      evidence_coverage: 0,
      status_text: `No validated ${dimension} status in this group.`,
      source_summary: `No ${dimension} evidence in this group.`,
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

// The extraction simulator: replays a deterministic, rule-driven "model" whose
// citations always come from the parser-authored references. Rules (all
// optional):
//   costRules:   [{ headerCue: RegExp, measure, docScope? }] — a row cell whose
//                label matches the cue and whose value is numeric becomes a
//                cost observation citing the row.
//   riskRules:   [{ textCue: RegExp }] — a narrative/row reference whose text
//                matches the cue becomes a risk snapshot citing it.
//   actionRules: [{ textCue: RegExp }] — same for actions.
//   factRules:   [{ textCue: RegExp, factType }] — unattributed evidence.
// Each produced observation copies the exact value/wording from the cited
// reference text (digit-for-digit), so the standing validator can prove it.
export function createSimulator(rules = {}) {
  return async function fetchMock(_url, init) {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isSummaryPrompt(prompt)) {
      const input = JSON.parse(prompt.match(/^EXECUTIVE_SUMMARY_INPUT_JSON=(.+)$/m)[1]);
      return modelResponse({
        summary_text: "- Simulator summary for testing.",
        confidence: 0.8,
        source_indexes: [input.sources[0].source_index],
      });
    }
    if (isClassificationPrompt(prompt)) {
      const references = referencesFromPrompt(prompt);
      return modelResponse({
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.9,
          classification_reason: "Simulator classification for testing.",
          source_id: references[0].source_id,
        },
        quality_warning: null,
      });
    }
    const references = referencesFromPrompt(prompt);
    const output = baseGroupOutput(references);
    if (!isAnalysisPrompt(prompt)) {
      applyCostRules(output, references, rules.costRules ?? []);
      applyRiskRules(output, references, rules.riskRules ?? []);
      applyActionRules(output, references, rules.actionRules ?? []);
    } else {
      applyFactRules(output, references, rules.factRules ?? []);
    }
    return modelResponse(output);
  };
}

// Prompt references are flat { source_id, chunk_index, source_location, text }
// — exactly what the real model sees (no rowCells). The simulator therefore
// parses the rendered text like a model would: row references (cell range
// wider than one cell) split into "Label: value" segments.
function isRowReference(reference) {
  const location = reference.source_location ?? {};
  return location.cellRangeStart !== location.cellRangeEnd;
}

// A segment's rendered value may carry the parser's model-visible format
// annotation ("2,357,276.00 [number format: _-[$Rp]...]") — the claimable
// value is the leading numeric token, which stays verbatim in the excerpt.
function numericValueOf(segment) {
  const match = /^[+-]?[\d.,]+(?:[eE][+-]?\d+)?/.exec(segment.value.trim());
  return match ? match[0] : null;
}

function segmentsOf(reference) {
  return (reference.text ?? "")
    .split(/\s*\|\s*/)
    .map((segment) => {
      const separator = segment.indexOf(":");
      return separator > 0
        ? { label: segment.slice(0, separator).trim(), value: segment.slice(separator + 1).trim() }
        : null;
    })
    .filter(Boolean);
}

// costRules entries: { headerCue, measure, roleCue? } — roleCue optionally
// restricts emission to rows whose text carries a measure role cue (RAB,
// realisasi, pengajuan pembelian, ...), mirroring what the validator will
// demand near the value (COST_MEASURE_SOURCE_CUES).
function applyCostRules(output, references, costRules) {
  if (!costRules.length) return;
  output.cost_observations = [];
  for (const rule of costRules) {
    for (const reference of references) {
      if (!isRowReference(reference)) continue;
      if (rule.roleCue && !rule.roleCue.test(reference.text ?? "")) continue;
      const segments = segmentsOf(reference);
      const target = segments.find(
        (segment) => rule.headerCue.test(segment.label) && numericValueOf(segment) !== null,
      );
      if (!target) continue;
      const targetValue = numericValueOf(target);
      const scopeSegment = segments.find((segment) =>
        /(?:wbs|work\s*package|component|sub[\s-]?system|scope)/i.test(segment.label) &&
        segment.value && !/^[\d.,]+$/.test(segment.value),
      );
      output.cost_observations.push({
        measure: rule.measure,
        source_value: targetValue,
        scope_level: scopeSegment ? "wbs" : "project",
        scope_label: scopeSegment ? scopeSegment.value : null,
        scope_source_id: null,
        wbs_code: null,
        wbs_parent_code: null,
        wbs_name: null,
        scope_description: null,
        period_label: null,
        as_of_date: null,
        status_label: null,
        source_id: reference.source_id,
      });
      if (output.cost_observations.length >= 8) return;
    }
  }
}

function applyRiskRules(output, references, riskRules) {
  if (!riskRules.length) return;
  output.assurance_observations.risk_snapshots = [];
  for (const rule of riskRules) {
    for (const reference of references) {
      const text = reference.text ?? "";
      const match = rule.textCue.exec(text);
      if (!match) continue;
      output.assurance_observations.risk_snapshots.push({
        risk_id: null,
        name: (match[1] ?? match[0]).slice(0, 80).trim(),
        description: null,
        status: null,
        rating_label: rule.ratingLabel ?? null,
        rating_value: rule.ratingValue ?? null,
        scale_label: null,
        owner: rule.owner ?? null,
        mitigation: null,
        mitigation_due_date: null,
        raw_mitigation_due_date: null,
        wbs: null,
        period_label: null,
        as_of_date: null,
        raw_value: match[0].slice(0, 200),
        excerpt: text.slice(0, 200),
        source_id: reference.source_id,
      });
      if (output.assurance_observations.risk_snapshots.length >= 8) return;
    }
  }
}

function applyActionRules(output, references, actionRules) {
  if (!actionRules.length) return;
  output.actions = [];
  for (const rule of actionRules) {
    for (const reference of references) {
      const text = reference.text ?? "";
      const match = rule.textCue.exec(text);
      if (!match) continue;
      output.actions.push({
        title: (match[1] ?? match[0]).slice(0, 80).trim(),
        owner_name: rule.owner ?? null,
        priority: rule.priority ?? "medium",
        status: "open",
        source_id: reference.source_id,
      });
      if (output.actions.length >= 8) return;
    }
  }
}

function applyFactRules(output, references, factRules) {
  if (!factRules.length) return;
  output.facts = [];
  for (const rule of factRules) {
    for (const reference of references) {
      const text = reference.text ?? "";
      const match = rule.textCue.exec(text);
      if (!match) continue;
      output.facts.push({
        fact_type: rule.factType,
        extracted_text: match[0].slice(0, 120),
        original_value: match[0].slice(0, 120),
        confidence: 0.9,
        source_id: reference.source_id,
      });
      if (output.facts.length >= 8) return;
    }
  }
}
