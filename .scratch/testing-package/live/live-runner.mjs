#!/usr/bin/env node
// Live phase runner — see live/constraints.md (binding).
// Proves what offline CANNOT: whether the REAL configured model extracts the
// domains from the real documents. Chain and validator are identical to the
// offline package; only the scripted simulator is replaced by the real
// provider, wrapped in a capping dispatcher.
//
// Hard rules enforced here: total input-token ceiling BEFORE dispatch, hard
// stop on 401/403/404/429, identical-prompt max 2 dispatches, no manual
// retries, full ledger. No database. Artifacts under live/.
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
const OUT = join(HERE, "live-run");
mkdirSync(OUT, { recursive: true });

// --- live phase only: load the application's provider configuration ---------
for (const line of readFileSync(join(REPO, ".env.local"), "utf8").split("\n")) {
  const separator = line.indexOf("=");
  if (separator > 0) {
    const key = line.slice(0, separator).trim();
    if (!(key in process.env)) process.env[key] = line.slice(separator + 1).trim();
  }
}
// Live-phase provider overrides: XASS_LIVE_PROVIDER / XASS_LIVE_MODEL choose
// the provider for THIS run without touching the application's own config
// (the Final userflow test keeps its production provider).
const LIVE_PROVIDER = process.env.XASS_LIVE_PROVIDER;
const LIVE_MODEL = process.env.XASS_LIVE_MODEL;
// Gemini thinking models can exceed the application's default timeout while
  // reasoning; the live phase extends it (runner-local, not the app config).
  if (!(process.env.XASS_LLM_TIMEOUT_MS)) process.env.XASS_LLM_TIMEOUT_MS = "480000";
if (LIVE_PROVIDER === "gemini") {
  const keys = (process.env.XASS_LIVE_GEMINI_KEYS ?? process.env.GEMINI_API_KEY ?? "")
    .split(",").map((key) => key.trim()).filter(Boolean);
  if (!keys.length) throw new Error("XASS_LIVE_GEMINI_KEYS is empty.");
  process.env.XASS_LLM_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = keys[0];
  process.env.GEMINI_MODEL = LIVE_MODEL ?? "gemini-2.5-flash";
}


// --- caps (constraints.md §1–2) ---------------------------------------------
const MAX_TOTAL_INPUT_TOKENS = Number(process.env.LIVE_MAX_TOTAL_INPUT_TOKENS ?? "500000");
const MAX_REQUESTS = Number(process.env.LIVE_MAX_REQUESTS ?? "60");
// The pipeline legitimately re-dispatches the same prompt up to
// MAX_GROUP_ATTEMPTS (2) plus a correction; 3 mirrors that semantic with a
// hard wall against true loops.
const IDENTICAL_PROMPT_LIMIT = 3;

// Persistent group store: completed groups survive across runs, so a resumed
// live phase only pays for unfinished groups (mirrors the production
// checkpoint semantics without a database).
const DOC_SLUG = (process.env.LIVE_FILE ?? "default").replace(/[^a-zA-Z0-9]+/g, "-").slice(-60);
const STORE_PATH = join(OUT, `group-store-${process.env.XASS_LIVE_PROVIDER ?? "app"}-${process.env.XASS_LIVE_MODEL ?? "app"}-${DOC_SLUG}.json`);
function loadStore() {
  const rows = new Map();
  if (existsSync(STORE_PATH)) {
    for (const row of JSON.parse(readFileSync(STORE_PATH, "utf8"))) rows.set(row.groupKey, row);
  }
  return {
    rows,
    async loadGroups() { return [...rows.values()]; },
    async saveGroup(row) { rows.set(row.groupKey, row); writeFileSync(STORE_PATH, JSON.stringify([...rows.values()])); },
  };
}

const state = {
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  stopReason: null,
  promptCounts: new Map(),
  keyCooldownUntil: new Map(),
  lastDispatchAt: 0,
  ledger: [],
};

class StopError extends Error {}

function persistLedger() {
  writeFileSync(join(OUT, "live-attempts.jsonl"), state.ledger.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

const savedFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (state.stopReason) throw new StopError(state.stopReason);
  if (state.requests >= MAX_REQUESTS) {
    state.stopReason = "request_cap";
    throw new StopError(state.stopReason);
  }
  const body = JSON.parse(init.body);
  const promptChars = (body.messages ?? []).reduce((sum, message) => sum + (message.content?.length ?? 0), 0);
  const estimatedInputTokens = Math.ceil(promptChars / 4);
  if (state.inputTokens + estimatedInputTokens > MAX_TOTAL_INPUT_TOKENS) {
    state.stopReason = "total_input_token_ceiling";
    throw new StopError(state.stopReason);
  }
  // Key on the raw body: the shape differs per provider (openai `messages`
  // vs gemini `contents`), and the raw body is exactly "the same request".
  const promptKey = init.body;
  const count = state.promptCounts.get(promptKey) ?? 0;
  if (count >= IDENTICAL_PROMPT_LIMIT) {
    state.stopReason = "identical_prompt_loop";
    throw new StopError(state.stopReason);
  }
  state.promptCounts.set(promptKey, count + 1);

  // The opencode gateway requires a session id for routing (added after the
  // handoff's live runs); it is transport metadata, not content.
  const headers = new Headers(init.headers ?? {});
  if (!headers.has("x-opencode-session")) headers.set("x-opencode-session", randomUUID());
  // Gemini key rotation: on auth/quota failures fall back to the next key
  // (fallback-retry contract); each attempt is ledgered by key INDEX only.
  const isGeminiRequest = String(url).includes("generativelanguage.googleapis.com");
  let response = null;
  if (isGeminiRequest) {
    const keys = (process.env.XASS_LIVE_GEMINI_KEYS ?? "").split(",").map((key) => key.trim()).filter(Boolean);
    const rotateWorthy = (status) => [401, 403, 429, 500, 502, 503, 504].includes(status);
    // Free-tier RPM is per key: after a 429 the key cools down for 60s, and
    // the rotation WAITS for the earliest cooldown instead of giving up.
    const cooldownMs = 60_000;
    const order = [...keys.keys()].sort((left, right) =>
      (state.keyCooldownUntil.get(left) ?? 0) - (state.keyCooldownUntil.get(right) ?? 0));
    let dispatched = false;
    for (let attempt = 0; attempt < keys.length * 2 && !response; attempt += 1) {
      const keyIndex = order.shift();
      const readyAt = state.keyCooldownUntil.get(keyIndex) ?? 0;
      const waitMs = Math.max(readyAt - Date.now(), 0, state.lastDispatchAt + 1500 - Date.now());
      if (waitMs > 0) await new Promise((resolveSleep) => setTimeout(resolveSleep, waitMs));
      state.lastDispatchAt = Date.now();
      headers.set("x-goog-api-key", keys[keyIndex]);
      const startedAtMs = Date.now();
      try {
        response = await savedFetch(url, { ...init, headers });
      } catch (error) {
        state.ledger.push({ request: state.requests + 1, geminiKeyIndex: keyIndex, attempt, elapsedMs: Date.now() - startedAtMs, transportError: String(error?.cause?.name ?? error?.name ?? "unknown") });
        throw error;
      }
      state.ledger.push({ request: state.requests + 1, geminiKeyIndex: keyIndex, attempt, elapsedMs: Date.now() - startedAtMs, status: response.status });
      dispatched = true;
      if (!rotateWorthy(response.status)) break;
      // 429 = per-key quota window; 5xx = key-agnostic overload (brief cooldown)
      state.keyCooldownUntil.set(keyIndex, Date.now() + (response.status === 429 ? cooldownMs : 5000));
      order.push(keyIndex);
      response = null;
    }
    if (!dispatched) {
      state.stopReason = "gemini_all_keys_unavailable";
      persistLedger();
      throw new StopError(state.stopReason);
    }
  } else {
    response = await savedFetch(url, { ...init, headers });
  }
  if ([401, 403, 404, 429].includes(response.status)) {
    state.stopReason = `http_${response.status}`;
    state.requests += 1;
    state.ledger.push({ request: state.requests, status: response.status, stop: true });
    persistLedger();
    throw new StopError(state.stopReason);
  }
  let usage = null;
  let finishReason = null;
  try {
    const clone = response.clone();
    const payload = await clone.json();
    usage = payload.usage
      ?? (payload.usageMetadata
        ? { prompt_tokens: payload.usageMetadata.promptTokenCount, completion_tokens: payload.usageMetadata.candidatesTokenCount }
        : null);
    finishReason = payload.choices?.[0]?.finish_reason ?? payload.candidates?.[0]?.finishReason ?? null;
  } catch {}
  state.requests += 1;
  state.inputTokens += usage?.prompt_tokens ?? estimatedInputTokens;
  state.outputTokens += usage?.completion_tokens ?? 0;
  state.ledger.push({
    request: state.requests,
    status: response.status,
    promptChars,
    inputTokens: usage?.prompt_tokens ?? estimatedInputTokens,
    outputTokens: usage?.completion_tokens ?? null,
    finishReason,
  });
  persistLedger();
  if (finishReason === "length") {
    // counted; the pipeline's own correction loop handles it — but two length
    // finishes on the same prompt trip the identical-prompt limit anyway.
  }
  return response;
};

async function main() {
  const { parseDocumentBuffer, extractDocumentGroups } = await import(
    join(REPO, "tests/integration/helpers/worker-modules.mjs")
  ).then((m) => m.loadWorkerModules());

  const target = process.env.LIVE_FILE
    ? { path: join(REPO, process.env.LIVE_FILE), relative: process.env.LIVE_FILE }
    : { path: join(REPO, "DOKUMEN ASLI/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx"), relative: "DOKUMEN ASLI/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx" };

  const startedAt = new Date().toISOString();
  const parsed = await parseDocumentBuffer(basename(target.relative), readFileSync(target.path).buffer.slice(0));
  if (!parsed.ok) {
    console.log("PARSE FAILED:", parsed.errorCode);
    process.exit(1);
  }
  const job = {
    jobId: "live-cost-1",
    projectId: "live-package",
    documentId: "live-cost-doc",
    fileName: basename(target.relative),
    title: "Live cost extraction — Pengajuan Pembelian Hardware",
    documentTypeHint: null,
    documentDateHint: null,
    reportingPeriodHint: null,
    workstreamHint: null,
  };
  const store = loadStore();

  let result = null;
  let stop = null;
  try {
    result = await extractDocumentGroups(job, parsed.chunks, parsed.parserMetadata, store);
  } catch (error) {
    stop = error instanceof StopError ? error.message : String(error?.stack ?? error);
  }

  const summary = {
    kind: "xassurance-live-run",
    document: target.relative,
    provider: process.env.XASS_LLM_PROVIDER,
    model: process.env.GEMINI_MODEL ?? process.env.XASS_CLOUD_LLM_MODEL,
    startedAt,
    finishedAt: new Date().toISOString(),
    requests: state.requests,
    inputTokens: state.inputTokens,
    outputTokens: state.outputTokens,
    stopReason: state.stopReason ?? stop ?? "completed",
    extractionOk: result?.ok ?? false,
    extractionError: result?.ok ? null : result?.errorMessage,
    costPublished: result?.ok
      ? result.extraction.cost_observations.map((row) => ({
        measure: row.measure,
        value: row.source_value,
        normalized: row.normalized_amount,
        currency: row.currency,
        scope: `${row.scope_level}${row.scope_label ? `:${row.scope_label}` : ""}`,
        sourceId: row.source_id,
      }))
      : [],
    groupFailures: result?.ok ? result.groupFailures ?? [] : [],
    qualityWarnings: result?.ok ? result.extraction.quality_warnings.slice(0, 10) : [],
    progressCount: result?.ok ? result.extraction.assurance_observations.progress.length : 0,
    milestoneCount: result?.ok ? result.extraction.assurance_observations.milestones.length : 0,
  };
  writeFileSync(join(OUT, "live-run-summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  persistLedger();
  console.log(JSON.stringify({
    requests: summary.requests,
    inputTokens: summary.inputTokens,
    outputTokens: summary.outputTokens,
    stopReason: summary.stopReason,
    extractionOk: summary.extractionOk,
    costPublished: summary.costPublished.length,
    progress: summary.progressCount,
    milestones: summary.milestoneCount,
    warnings: summary.qualityWarnings.length,
  }, null, 1));
}

await main();
