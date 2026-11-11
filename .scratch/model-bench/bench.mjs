// Benchmark harness: SB03 (Kontrol Akses) per-model, memory store only.
// Modes: GRUP-W5 (chunks 0..22, non-W5 groups = valid-empty fake) and DOKUMEN-PENUH.
// Usage: set -a; . ./.env.local; set +a; XASS_CLOUD_LLM_MODEL=<m> MODE=grup-w5 RUN=1 node .scratch/model-bench/bench.mjs
// Never prints secrets. DOKUMEN ASLI/ is read-only.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const { loadWorkerModules } = await import(join(repoRoot, "tests/integration/helpers/worker-modules.mjs"));

const MODE = process.env.BENCH_MODE ?? process.env.MODE ?? "grup-w5";
const RUN = process.env.BENCH_RUN ?? process.env.RUN ?? "1";
const MODEL = process.env.XASS_CLOUD_LLM_MODEL ?? "(unset)";
const OUT_DIR = here;
mkdirSync(OUT_DIR, { recursive: true });

const SB03 = join(repoRoot, "DOKUMEN ASLI/Pemantau Project/3. KONTROL AKSES/03_Kontrol_Akses_Subcontractor_Weekly.xlsx");

const calls = []; // { url, task, status, ms, prompt_tokens, completion_tokens, hasAssurance, hasFacts }
const promptOf = (body) => {
  try {
    const parsed = JSON.parse(String(body));
    return parsed?.messages?.find?.((m) => m?.role === "user")?.content
      ?? parsed?.contents?.[0]?.parts?.[0]?.text ?? "";
  } catch { return String(body); }
};
const taskOf = (prompt) =>
  /Task: collect every source-backed cost/i.test(prompt) ? "DOMAIN"
  : /Task: analyze this bounded group/i.test(prompt) ? "ANALYSIS"
  : /Classify the entire document/i.test(prompt) ? "CLASSIFY"
  : /EXECUTIVE_SUMMARY_INPUT_JSON/.test(prompt) ? "SUMMARY" : "OTHER";
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const requestBody = String(init?.body ?? "");
  const prompt = promptOf(requestBody);
  const headers = { ...(init.headers ?? {}), "User-Agent": "devx/1.0" };
  const started = Date.now();
  let status = 0;
  let bodyText = "";
  let usage = null;
  let unavailable = false;
  let hasAssurance = false;
  let hasFacts = false;
  let fetchError = null;
  try {
    const res = await origFetch(url, { ...init, headers });
    status = res.status ?? 0;
    try { bodyText = await res.text(); } catch { bodyText = ""; }
    try {
      const envelope = JSON.parse(bodyText);
      usage = envelope?.usage ?? null;
      unavailable = /model is unavailable|unavailable/i.test(bodyText) && !envelope?.choices?.length;
      const raw = envelope?.choices?.[0]?.message?.content
        ?? envelope?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      try {
        const content = JSON.parse(raw);
        hasAssurance = content && typeof content.assurance_observations === "object" && content.assurance_observations !== null
          && ["milestones", "progress", "risk_snapshots", "risk_register_statements"].every((k) => Array.isArray(content.assurance_observations[k]));
        hasFacts = content && Array.isArray(content.facts) && content.summary !== undefined;
      } catch { /* non-JSON model content: measured, not compliant */ }
    } catch { /* non-JSON envelope */ }
    return new Response(bodyText, { status, headers: { "Content-Type": "application/json" } });
  } catch (error) {
    fetchError = `${error?.name ?? "Error"}: ${error?.message ?? error}`;
    throw error;
  } finally {
    calls.push({ url: String(url), task: taskOf(prompt), status, ms: Date.now() - started, prompt_tokens: usage?.prompt_tokens ?? null, completion_tokens: usage?.completion_tokens ?? null, unavailable, hasAssurance, hasFacts, promptChars: prompt.length, fetchError });
  }
};

const { parseDocumentBuffer, extractDocumentGroups } = await loadWorkerModules(repoRoot);
const buf = readFileSync(SB03);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const parsed = await parseDocumentBuffer("03_Kontrol_Akses_Subcontractor_Weekly.xlsx", ab);
if (!parsed.ok) {
  console.log(JSON.stringify({ ok: false, stage: "parse", error: parsed.errorCode ?? "parse_failed" }));
  process.exit(1);
}
let chunks = parsed.chunks;
if (MODE === "grup-w5") chunks = chunks.filter((c) => c.chunkIndex <= 22);

const store = {
  rows: new Map(),
  async loadGroups() { return []; },
  async saveGroup(row) { this.rows.set(row.groupKey, row); },
};

const job = {
  jobId: `bench-${Date.now()}`,
  projectId: "bench-project",
  documentId: `bench-doc-${MODE}-run${RUN}`,
  fileName: "03_Kontrol_Akses_Subcontractor_Weekly.xlsx",
  title: "Weekly Progress Report — Kontrol Akses",
  documentTypeHint: null,
  documentDateHint: null,
  reportingPeriodHint: null,
  workstreamHint: null,
  fileBuffer: ab,
};

// In GRUP-W5 mode, fake valid-empty responses for groups that do NOT contain
// the W5 row, so only the W5 group (chunk 22) spends real model calls.
const INSUFFICIENT = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"].map((dimension) => ({
  dimension, score: null, status: "insufficient_evidence", evidence_coverage: null,
  status_text: "No source-reported health status was validated for this dimension.",
  source_summary: "No source-reported health status was validated for this dimension.",
  snapshot_date: null, source_id: null,
}));
const fakeForPrompt = (prompt) => {
  // Cite from SOURCE_REFERENCES_JSON only: DOCUMENT_CONTEXT_REFERENCES_JSON
  // appears first in the prompt but is NOT in the group's allowed sources.
  const refs = prompt.split("SOURCE_REFERENCES_JSON=")[1] ?? "";
  const sid = refs.match(/"source_id"\s*:\s*"([^"]+)"/)?.[1] ?? null;
  if (!sid) return null;
  return {
    choices: [{ message: {
      content: JSON.stringify({
        facts: [], summary: { summary_text: "No narrative evidence in this group.", confidence: 0.5, quality_warning: null, sources: [{ source_id: sid }] },
        health_snapshots: INSUFFICIENT, alerts: [], actions: [],
        cost_observations: [],
        assurance_observations: { milestones: [], progress: [], risk_snapshots: [], risk_register_statements: [] },
        group_metadata_suggestions: { suggested_document_date: null, detected_reporting_period: null, suggested_workstream: null, source_id: null },
      }),
    } }],
    usage: { prompt_tokens: 0, completion_tokens: 0 },
  };
};
// Measure the candidate model only: disable the Gemini strong-model fallback
// (harness env, not a code change) so latency/tokens belong to one model.
process.env.XASS_EXTRACTION_GEMINI_FALLBACK = "0";
const fetchForMode = globalThis.fetch;
if (MODE === "grup-w5") {
  globalThis.fetch = async (url, init = {}) => {
    const prompt = promptOf(init?.body ?? "");
    const real = prompt.includes("Classify the entire document")
      || prompt.includes("EXECUTIVE_SUMMARY_INPUT_JSON")
      || prompt.includes("Week: W5");
    if (!real) {
      const fake = fakeForPrompt(prompt);
      if (fake) return new Response(JSON.stringify(fake), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return fetchForMode(url, init);
  };
}

const started = Date.now();
const outcome = await extractDocumentGroups(job, chunks, parsed.parserMetadata, store);
const totalMs = Date.now() - started;

// calls[] already carries task/timing/usage/compliance (fakes bypass fetch
// logging in grup-w5 mode, so only real model calls are analyzed).
const analyzed = calls;

const byTask = {};
for (const a of analyzed) {
  (byTask[a.task] ??= []).push(a.ms);
}
const pct = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] / 100) / 10;
};
const stats = Object.fromEntries(Object.entries(byTask).map(([k, v]) => [k, { n: v.length, median_s: pct(v, 0.5), p90_s: pct(v, 0.9) }]));

const domainCalls = analyzed.filter((a) => a.task === "DOMAIN");
const domainCompliance = domainCalls.length
  ? Math.round(1000 * domainCalls.filter((a) => a.hasAssurance).length / domainCalls.length) / 10
  : null;

// W5 check on SB03: planned 17.25 / actual 8 for cut-off 2026-10-16.
let w5 = null;
if (outcome.ok) {
  const prog = outcome.extraction.assurance_observations.progress.filter((p) =>
    p.as_of_date === "2026-10-16" || (p.excerpt ?? "").includes("2026-10-16"));
  w5 = {
    planned: prog.filter((p) => p.measure_kind === "planned").map((p) => p.percent),
    actual: prog.filter((p) => p.measure_kind === "actual").map((p) => p.percent),
    unspecified: prog.filter((p) => p.measure_kind === "unspecified").map((p) => p.percent),
    n_progress_total: outcome.extraction.assurance_observations.progress.length,
    quality_warnings: outcome.extraction.quality_warnings.slice(0, 5),
  };
}

const errors = {
  http400: analyzed.filter((a) => a.status === 400).length,
  http429: analyzed.filter((a) => a.status === 429).length,
  http5xx: analyzed.filter((a) => a.status >= 500).length,
  unavailable: analyzed.filter((a) => a.unavailable).length,
};

const result = {
  model: MODEL, mode: MODE, run: RUN,
  total_s: Math.round(totalMs / 100) / 10,
  realCalls: analyzed.length,
  stats, domainCompliance_pct: domainCompliance,
  tokens: {
    prompt: analyzed.reduce((a, c) => a + (c.prompt_tokens ?? 0), 0),
    completion: analyzed.reduce((a, c) => a + (c.completion_tokens ?? 0), 0),
  },
  errors,
  w5,
  outcome: outcome.ok ? "ok" : `${outcome.errorCode}: ${String(outcome.errorMessage).slice(0, 300)}`,
  groupsCheckpointed: store.rows.size,
};

const safe = MODEL.replace(/[^a-zA-Z0-9.-]+/g, "_");
writeFileSync(join(OUT_DIR, `result-${safe}-${MODE}-run${RUN}.json`), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, w5 }, null, 2));
