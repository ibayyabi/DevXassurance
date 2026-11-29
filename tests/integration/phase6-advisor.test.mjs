import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const actionSource = fileURLToPath(
  new URL("../../src/features/assistant/actions/assistant-actions.ts", import.meta.url),
);
const advisorSource = fileURLToPath(
  new URL("../../src/features/assistant/lib/advisor.ts", import.meta.url),
);
const ollamaSource = fileURLToPath(
  new URL("../../src/lib/ai/ollama.ts", import.meta.url),
);
const temporaryDirectory = mkdtempSync(join(tmpdir(), "xass-advisor-test-"));
const actionModule = join(temporaryDirectory, "assistant-actions.mjs");
const advisorModule = join(temporaryDirectory, "advisor.mjs");
const ollamaRealModule = join(temporaryDirectory, "ollama-real.mjs");
const queriesMock = join(temporaryDirectory, "project-queries.mjs");
const poolMock = join(temporaryDirectory, "pool.mjs");
const ollamaMock = join(temporaryDirectory, "ollama.mjs");
const compile = (source) =>
  ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

writeFileSync(advisorModule, compile(advisorSource));
writeFileSync(ollamaRealModule, compile(ollamaSource));
writeFileSync(
  queriesMock,
  `
let context;
export function configureMembership(next) { context = next; }
export async function requireProjectMembership(projectId) {
  if (!context?.projectIds?.includes(projectId)) throw new Error('not a project member');
  return { user: context.user };
}
`,
);
writeFileSync(
  poolMock,
  `
function holder() { return globalThis.__advisorPoolMock ?? {}; }
export async function query(sql, params) { return holder().query(sql, params); }
export async function queryOne(sql, params) { return holder().queryOne(sql, params); }
export async function callRpc(fnName, args, options) { return holder().callRpc(fnName, args, options); }
export async function callRpcRows(fnName, args, options) { return holder().callRpcRows(fnName, args, options); }
export async function withTransaction(fn, options) { return fn({ query: async () => ({ rows: [] }) }, options); }
`,
);
writeFileSync(
  ollamaMock,
  `
let handler = async () => ({ ok: false, warning: 'not configured' });
const calls = [];
export function configureModel(next) { handler = next; calls.length = 0; }
export function modelCalls() { return calls; }
export async function runOllamaChat(input) { calls.push(input); return handler(input); }
`,
);
writeFileSync(
  actionModule,
  compile(actionSource)
    .replace(
      'from "@/features/projects/lib/queries"',
      `from "${pathToFileURL(queriesMock).href}"`,
    )
    .replace(
      'from "@/features/assistant/lib/advisor"',
      `from "${pathToFileURL(advisorModule).href}"`,
    )
    .replace(
      'from "@/features/assistant/lib/types"',
      "from 'data:text/javascript,export {}'",
    )
    .replace('from "@/lib/ai/ollama"', `from "${pathToFileURL(ollamaMock).href}"`)
    .replace('from "@/lib/db/pool"', `from "${pathToFileURL(poolMock).href}"`),
);
let askAssistant;
let loadLatestAssistantConversation;
let buildDocumentSourceHref;
let buildSnapshotSourceHref;
let validateAdvisorResponse;
let GENERAL_METHOD_NOTES;
let ADVISOR_SYSTEM_PROMPT;
let runRealOllamaChat;
let configureMembership;
let configureModel;
let modelCalls;
try {
  ({ askAssistant, loadLatestAssistantConversation } = await import(
    pathToFileURL(actionModule).href
  ));
  ({
    buildDocumentSourceHref,
    buildSnapshotSourceHref,
    validateAdvisorResponse,
    GENERAL_METHOD_NOTES,
    ADVISOR_SYSTEM_PROMPT,
  } = await import(pathToFileURL(advisorModule).href));
  ({ runOllamaChat: runRealOllamaChat } = await import(
    pathToFileURL(ollamaRealModule).href
  ));
  ({ configureMembership } = await import(pathToFileURL(queriesMock).href));
  ({ configureModel, modelCalls } = await import(pathToFileURL(ollamaMock).href));
} finally {
  rmSync(temporaryDirectory, { recursive: true, force: true });
}

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "33333333-3333-4333-8333-333333333333";
const USER_B = "44444444-4444-4444-8444-444444444444";
const CONVERSATION_A = "55555555-5555-4555-8555-555555555555";
const CONVERSATION_B = "66666666-6666-4666-8666-666666666666";
const CHUNK_A = "77777777-7777-4777-8777-777777777777";
const CHUNK_B = "88888888-8888-4888-8888-888888888888";
const DOC_A = "99999999-9999-4999-8999-999999999999";
const SNAPSHOT_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SNAPSHOT_B = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function sourceRow({
  chunkId = CHUNK_A,
  projectId = PROJECT_A,
  documentId = DOC_A,
  text = "The current schedule shows delivery delayed by two weeks.",
  role = "current",
  period = "2026-06-01",
  reviewIds = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
  rank = 0.5,
} = {}) {
  return {
    chunk_id: chunkId,
    project_id: projectId,
    document_id: documentId,
    chunk_index: 0,
    chunk_text: text,
    page_number: 3,
    section_label: "Delivery status",
    parser_metadata: { sourceLocation: { kind: "pdf", pageNumber: 3 } },
    document_title: "Schedule Review",
    document_file_name: "schedule.pdf",
    confirmed_evidence_role: role,
    confirmed_reporting_period: period,
    review_ids: reviewIds,
    rank,
  };
}

function snapshotRow({
  id = SNAPSHOT_A,
  projectId = PROJECT_A,
  cutoff = "2026-06-30",
  generation = 2,
  status = "partial",
  superseded_at = null,
} = {}) {
  return {
    id,
    project_id: projectId,
    cutoff,
    generation,
    status,
    superseded_at,
    published_at: "2026-06-30T10:00:00.000Z",
    source_versions: [{ document_id: DOC_A, role: "current", period: cutoff }],
    evidence_gaps: [
      {
        document_id: DOC_A,
        document_title: "Laporan Mingguan Juni",
        reason: "baseline_not_accepted",
      },
    ],
    coverage: {
      byRole: {
        baseline: { budget: { state: "missing" } },
        current: {
          budget: { state: "processed" },
          schedule: { state: "processed" },
          progress: { state: "processed" },
          risk: { state: "processed" },
        },
      },
    },
    findings: [
      {
        domain: "budget",
        condition: "more_evidence_required",
        headline: "Budget comparison needs an accepted cost baseline",
        explanation: "No reviewer-accepted project cost baseline is active.",
      },
      {
        domain: "schedule",
        condition: "needs_attention",
        headline: "Tonggak Commissioning terlambat 14 hari",
        explanation: "Pemasangan panel kontrol bergeser dari target awal.",
      },
      {
        domain: "risk",
        condition: "critical",
        headline: "Satu risiko kritis masih terbuka pada pengiriman trafo",
        explanation: null,
      },
    ],
    actions: [
      {
        domain: "schedule",
        title: "Confirm the delayed milestone owner and approve a dated schedule recovery plan.",
        priority: "high",
        status: "open",
      },
    ],
    metadata: {
      results: {
        budget_evidence_summary: {
          baseline_observations: [
            {
              document_id: DOC_A,
              document_title: "RAB Awal",
              measure: "approved_baseline",
              scope_label: "Proyek Utama",
              normalized_amount: 1500000000,
              currency: "IDR",
              source_value: "Rp 1.500.000.000",
            },
          ],
          current_observation_count: 2,
        },
        progress_computed_statuses: [
          {
            scopeLevel: "project",
            scopeLabel: null,
            asOfDate: cutoff,
            planned: { percent: 60, sourceRef: { documentId: DOC_A, documentTitle: "Laporan Mingguan Juni" } },
            actual: { percent: 52, sourceRef: { documentId: DOC_A, documentTitle: "Laporan Mingguan Juni" } },
            variancePercentPoints: -8,
            condition: "needs_attention",
            reason: null,
          },
        ],
        progress_observations: [
          {
            scopeLevel: "project",
            scopeLabel: null,
            measureKind: "actual",
            current: { asOfDate: cutoff, sourceRef: { documentId: DOC_A } },
            prior: { percent: 45, asOfDate: "2026-05-31" },
            deltaPercentPoints: 7,
          },
        ],
        progress_source_rag_claims: [
          {
            role: "current",
            document_id: DOC_A,
            scope_level: "project",
            scope_label: null,
            rag_label: "Amber",
            as_of_date: cutoff,
          },
        ],
        schedule_milestone_comparisons: [
          {
            canonicalLabel: "Commissioning Panel Utama",
            condition: "needs_attention",
            delayDays: 14,
            baseline: { date: "2026-07-01", sourceRef: { documentId: DOC_A } },
            current: { date: "2026-07-15", sourceRef: { documentId: DOC_A } },
          },
          {
            canonicalLabel: "Fondasi Gardu",
            condition: "on_track",
            delayDays: 0,
            baseline: { date: "2026-06-15", sourceRef: { documentId: DOC_A } },
            current: { date: "2026-06-15", sourceRef: { documentId: DOC_A } },
          },
        ],
        risk_item_findings: [
          {
            changeType: "new",
            canonicalId: "R-001",
            comparisonKey: "risk-1",
            current: {
              sourceId: "R-001",
              name: "Keterlambatan pengiriman trafo utama",
              status: "open",
              ratingLabel: "Critical",
              owner: "Manajer Pengadaan",
              dueDate: "2026-07-10",
              wbs: "WBS-2",
              sourceRef: { documentId: DOC_A },
            },
          },
        ],
        risk_unidentified_items: [],
      },
    },
  };
}

function makeSupabase({
  chunks = [],
  interactions = [],
  actions = [],
  findings = [],
  reviews = [],
  snapshots = [],
} = {}) {
  const store = {
    chunks,
    interactions: [...interactions],
    actions,
    findings,
    reviews,
    snapshots,
    rpcCalls: [],
  };
  const tableOf = (sql) => /(?:from|insert into|update) public\.(\w+)/.exec(sql)?.[1] ?? sql;
  const rankedChunks = (parameters) => {
    const terms = parameters.p_query.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return store.chunks
      .filter((row) => row.project_id === parameters.p_project_id && row.chunk_text.trim())
      .filter((row) => !parameters.p_review_id || row.review_ids?.includes(parameters.p_review_id))
      .filter(
        (row) =>
          !parameters.p_evidence_role ||
          row.confirmed_evidence_role === parameters.p_evidence_role,
      )
      .map((row) => {
        const words = new Set(
          row.chunk_text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [],
        );
        const score = terms.filter((term) => words.has(term)).length;
        return { ...row, rank: score / Math.max(terms.length, 1) };
      })
      .filter((row) => row.rank > 0)
      .sort((left, right) => right.rank - left.rank);
  };
  const readTable = (sql, params = [], single = false) => {
    const table = tableOf(sql);
    let rows = [];
    if (table === "assistant_interactions") {
      if (/insert into/.test(sql)) {
        store.interactions.push({
          project_id: params[0],
          assurance_review_id: params[1],
          conversation_id: params[2],
          user_id: params[3],
          question: params[4],
          answer: params[5],
          insufficient_evidence: params[6],
          evidence_links: params[7],
          inferred_claims: params[8],
          recommended_action_ids: params[9],
          created_at: `2026-06-09T00:00:${String(store.interactions.length).padStart(2, "0")}Z`,
        });
        return single ? { id: "interaction-new" } : { id: "interaction-new" };
      }
      rows = store.interactions.filter((row) =>
        row.project_id === params[0] && row.user_id === params[1]);
      if (/conversation_id is not null/.test(sql)) {
        rows = rows.filter((row) => row.conversation_id);
        rows = [...rows].sort((left, right) => right.created_at.localeCompare(left.created_at));
        const row = rows[0] ?? null;
        return row ? { conversation_id: row.conversation_id } : null;
      }
      if (/conversation_id = / .test(sql)) rows = rows.filter((row) => row.conversation_id === params[2]);
      rows = [...rows].sort((left, right) => right.created_at.localeCompare(left.created_at));
      return single ? rows[0] ?? null : rows.slice(0, 20);
    }
    if (table === "assurance_reviews") {
      rows = store.reviews.filter((row) => row.project_id === params[0]);
      if (/id = \$2::uuid/.test(sql)) {
        rows = rows.filter((row) => row.id === params[1]);
        return single ? rows[0] ?? null : rows;
      }
      rows = [...rows].sort((left, right) => String(right.reporting_period).localeCompare(String(left.reporting_period)));
      return single ? rows[0] ?? null : rows;
    }
    if (table === "assurance_assessment_snapshots") {
      rows = store.snapshots
        .filter((row) => row.project_id === params[0])
        .filter((row) => (row.superseded_at ?? null) === null)
        .filter((row) => row.status === "complete" || row.status === "partial");
      rows = [...rows].sort((left, right) =>
        String(right.cutoff).localeCompare(String(left.cutoff)) || right.generation - left.generation);
      return single ? rows[0] ?? null : rows.slice(0, 12);
    }
    if (table === "assurance_findings") {
      rows = store.findings
        .filter((row) => row.project_id === params[0])
        .filter((row) => (params[1] ?? []).includes(row.review_id));
      return single ? rows[0] ?? null : rows.slice(0, 8);
    }
    if (table === "assurance_actions") {
      if (/id = any\(/.test(sql)) {
        rows = store.actions
          .filter((row) => row.project_id === params[0])
          .filter((row) => (params[1] ?? []).includes(row.id));
      } else {
        rows = store.actions
          .filter((row) => row.project_id === params[0])
          .filter((row) => (params[1] ?? []).includes(row.review_id))
          .filter((row) => row.status !== "completed");
      }
      return single ? rows[0] ?? null : rows;
    }
    return single ? null : [];
  };
  const supabase = {
    async callRpcRows(name, args) {
      const parameters = {
        p_project_id: args[0],
        p_query: args[1],
        p_evidence_role: args[2],
        p_reporting_period: args[3],
        p_review_id: args[4],
        p_limit: args[5],
      };
      store.rpcCalls.push({ name, parameters });
      return rankedChunks(parameters).slice(0, parameters.p_limit);
    },
    async callRpc(name, args) {
      store.rpcCalls.push({ name, parameters: { positional: args } });
      return true;
    },
    async query(sql, params) {
      return readTable(sql, params ?? [], false);
    },
    async queryOne(sql, params) {
      return readTable(sql, params ?? [], true);
    },
  };
  return { supabase, store };
}

class FakeQuery {
  constructor(table, store) {
    this.table = table;
    this.store = store;
    this.filters = [];
    this.orders = [];
    this.maximum = Infinity;
    this.inserted = undefined;
  }
  select() {
    return this;
  }
  eq(key, value) {
    this.filters.push((row) => row[key] === value);
    return this;
  }
  neq(key, value) {
    this.filters.push((row) => row[key] !== value);
    return this;
  }
  in(key, values) {
    this.filters.push((row) => values.includes(row[key]));
    return this;
  }
  is(key, value) {
    this.filters.push((row) => (row[key] ?? null) === value);
    return this;
  }
  not(key, _operator, value) {
    this.filters.push((row) => row[key] !== value);
    return this;
  }
  order(key, options) {
    this.orders.push({ key, ascending: options?.ascending !== false });
    return this;
  }
  limit(value) {
    this.maximum = value;
    return this;
  }
  insert(value) {
    this.inserted = value;
    return this;
  }
  maybeSingle() {
    return Promise.resolve(this.resolve(true));
  }
  then(resolve, reject) {
    return Promise.resolve(this.resolve()).then(resolve, reject);
  }
  resolve(single = false) {
    if (this.table === "assistant_interactions" && this.inserted !== undefined) {
      this.store.interactions.push({
        ...this.inserted,
        created_at: `2026-06-09T00:00:${String(this.store.interactions.length).padStart(2, "0")}Z`,
      });
      return { data: null, error: null };
    }
    const records =
      this.table === "assistant_interactions"
        ? this.store.interactions
        : this.table === "assurance_actions"
          ? this.store.actions
          : this.table === "assurance_findings"
            ? this.store.findings
            : this.table === "assurance_reviews"
              ? this.store.reviews
              : this.table === "assurance_assessment_snapshots"
                ? this.store.snapshots
                : [];
    let results = records.filter((row) => this.filters.every((filter) => filter(row)));
    if (this.orders.length > 0) {
      results = [...results].sort((left, right) => {
        for (const { key, ascending } of this.orders) {
          const l = left[key];
          const r = right[key];
          let cmp = 0;
          if (typeof l === "number" && typeof r === "number") {
            cmp = l - r;
          } else {
            cmp = String(l ?? "").localeCompare(String(r ?? ""));
          }
          if (cmp !== 0) return ascending ? cmp : -cmp;
        }
        return 0;
      });
    }
    results = results.slice(0, this.maximum);
    return { data: single ? results[0] ?? null : results, error: null };
  }
}

function configure({ supabase, projectIds = [PROJECT_A], userId = USER_A }) {
  globalThis.__advisorPoolMock = supabase;
  configureMembership({ supabase, projectIds, user: { id: userId } });
}

function formData(
  projectId,
  question,
  conversationId = CONVERSATION_A,
  activeReviewId = "",
) {
  const data = new FormData();
  data.set("projectId", projectId);
  data.set("question", question);
  data.set("conversationId", conversationId);
  if (activeReviewId) data.set("activeReviewId", activeReviewId);
  return data;
}

function modelCitingFirstSource({ user }) {
  const prompt = JSON.parse(user);
  const source = prompt.current_verified_sources[0];
  const excerpt = source.excerpt.slice(0, 200);
  return {
    ok: true,
    provider: "ollama",
    model: "test",
    content: JSON.stringify({
      claims: [
        {
          text: "Jadwal menunjukkan keterlambatan berdasarkan bukti.",
          citations: [{ source_id: source.source_id, excerpt }],
        },
      ],
    }),
  };
}

test("exact and paraphrased questions use ranked project retrieval and confirmed filters", async () => {
  const { supabase, store } = makeSupabase({ chunks: [sourceRow()] });
  configure({ supabase });
  configureModel(modelCitingFirstSource);

  const exact = await askAssistant(
    { conversationId: CONVERSATION_A, messages: [] },
    formData(PROJECT_A, "schedule delivery delayed"),
  );
  assert.equal(exact.messages[0].sources[0].id, CHUNK_A);
  assert.match(exact.messages[0].answer, /\[S1\]/);
  assert.equal("confidence" in exact.messages[0].sources[0], false);

  const paraphrased = await askAssistant(
    exact,
    formData(
      PROJECT_A,
      "What is happening with the schedule during the current period in 2026-06?",
    ),
  );
  assert.equal(paraphrased.messages.at(-1).sources[0].id, CHUNK_A);
  assert.equal(store.rpcCalls[0].name, "search_project_document_chunks");
  assert.equal(store.rpcCalls[0].parameters.p_query, "schedule delivery delayed");
  assert.equal(store.rpcCalls[1].parameters.p_evidence_role, "current");
  assert.equal(store.rpcCalls[1].parameters.p_reporting_period, "2026-06-01");
  assert.equal(store.rpcCalls[1].parameters.p_review_id, null);
  assert.equal(modelCalls().length, 2);
});

test("no-match evidence returns insufficient evidence without calling the model", async () => {
  const { supabase } = makeSupabase({
    chunks: [sourceRow({ text: "Procurement submittal for electrical equipment." })],
  });
  configure({ supabase });
  configureModel(async () => {
    throw new Error("model must not be called for no-match retrieval");
  });

  const result = await askAssistant(
    { conversationId: CONVERSATION_A, messages: [] },
    formData(PROJECT_A, "Does the contract include an ocean freight delay?"),
  );
  assert.equal(result.messages[0].insufficientEvidence, true);
  assert.deepEqual(result.messages[0].sources, []);
  assert.match(result.messages[0].answer, /belum memiliki bukti yang cocok/u);
  assert.equal(modelCalls().length, 0);
});

test("follow-ups load scoped prior turns but cite only fresh retrieval results", async () => {
  const prior = {
    project_id: PROJECT_A,
    user_id: USER_A,
    conversation_id: CONVERSATION_A,
    question: "What is the latest schedule status?",
    answer: "The previous answer said delivery was delayed.",
    insufficient_evidence: false,
    evidence_links: [sourceRow()],
    inferred_claims: [],
    recommended_action_ids: [],
    created_at: "2026-06-08T10:00:00.000Z",
  };
  const { supabase, store } = makeSupabase({
    chunks: [sourceRow({ text: "Current schedule records a two-week delay.", rank: 0.9 })],
    interactions: [prior],
  });
  configure({ supabase });
  configureModel(modelCitingFirstSource);

  const result = await askAssistant(
    { conversationId: CONVERSATION_A, messages: [] },
    formData(PROJECT_A, "Why?"),
  );
  const prompt = JSON.parse(modelCalls()[0].user);
  assert.equal(prompt.prior_conversation_context_only[0].question, prior.question);
  assert.equal(prompt.prior_conversation_context_only[0].answer, prior.answer);
  assert.deepEqual(
    prompt.current_verified_sources.map((source) => source.source_id),
    [CHUNK_A],
  );
  assert.equal(result.messages.at(-1).sources[0].id, CHUNK_A);
  assert.match(store.rpcCalls[0].parameters.p_query, /What is the latest schedule status\?/u);
  assert.equal(store.interactions.at(-1).conversation_id, CONVERSATION_A);
});

test("valid source IDs with forged excerpts are rejected, while exact excerpts are cited", async () => {
  const { supabase } = makeSupabase({ chunks: [sourceRow()] });
  configure({ supabase });
  configureModel(async ({ user }) => {
    const prompt = JSON.parse(user);
    return {
      ok: true,
      provider: "ollama",
      model: "test",
      content: JSON.stringify({
        claims: [
          {
            text: "The budget is approved.",
            citations: [
              {
                source_id: prompt.current_verified_sources[0].source_id,
                excerpt: "This forged text is not in the retrieved source.",
              },
            ],
          },
        ],
      }),
    };
  });
  const forged = await askAssistant(
    { conversationId: CONVERSATION_A, activeReviewId: null, messages: [] },
    formData(PROJECT_A, "schedule status"),
  );
  assert.equal(forged.messages[0].insufficientEvidence, true);
  assert.deepEqual(forged.messages[0].sources, []);
  assert.doesNotMatch(forged.messages[0].answer, /budget is approved/u);

  configure({ supabase });
  configureModel(modelCitingFirstSource);
  const valid = await askAssistant(
    { conversationId: CONVERSATION_A, activeReviewId: null, messages: [] },
    formData(PROJECT_A, "schedule status"),
  );
  assert.equal(valid.messages.at(-1).insufficientEvidence, false);
  assert.equal(valid.messages.at(-1).sources[0].id, CHUNK_A);
});

test("active review constrains ordinary retrieval while historical questions remain project scoped", async () => {
  const reviewId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherReviewId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const { supabase, store } = makeSupabase({
    chunks: [
      sourceRow({ reviewIds: [reviewId] }),
      sourceRow({
        chunkId: CHUNK_B,
        reviewIds: [otherReviewId],
        text: "Historical schedule evidence from the prior review.",
      }),
    ],
    reviews: [{ id: reviewId, project_id: PROJECT_A }],
  });
  configure({ supabase });
  configureModel(modelCitingFirstSource);

  const active = await askAssistant(
    { conversationId: CONVERSATION_A, activeReviewId: null, messages: [] },
    formData(PROJECT_A, "schedule status", CONVERSATION_A, reviewId),
  );
  assert.equal(store.rpcCalls[0].parameters.p_review_id, reviewId);
  assert.deepEqual(
    active.messages[0].sources.map((source) => source.id),
    [CHUNK_A],
  );

  const historical = await askAssistant(
    active,
    formData(PROJECT_A, "Compare historical schedule evidence", CONVERSATION_A, reviewId),
  );
  assert.equal(store.rpcCalls[1].parameters.p_review_id, null);
  const historicalPrompt = JSON.parse(modelCalls().at(-1).user);
  assert.deepEqual(
    new Set(historicalPrompt.current_verified_sources.map((source) => source.source_id)),
    new Set([CHUNK_A, CHUNK_B]),
  );
  assert.ok(historical.messages.at(-1).sources.length > 0);
  assert.equal(historical.activeReviewId, reviewId);
  assert.equal((await loadLatestAssistantConversation(PROJECT_A)).activeReviewId, reviewId);
});

test("a review ID from another project cannot constrain or trigger retrieval", async () => {
  const foreignReviewId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const { supabase, store } = makeSupabase({
    chunks: [sourceRow()],
    reviews: [{ id: foreignReviewId, project_id: PROJECT_B }],
  });
  configure({ supabase });
  configureModel(async () => {
    throw new Error("an unverified review must not call the model");
  });
  const result = await askAssistant(
    { conversationId: CONVERSATION_A, activeReviewId: null, messages: [] },
    formData(PROJECT_A, "schedule status", CONVERSATION_A, foreignReviewId),
  );
  assert.equal(store.rpcCalls.length, 0);
  assert.equal(result.messages[0].insufficientEvidence, true);
  assert.equal(result.activeReviewId, null);
  assert.match(result.messages[0].answer, /Tinjauan aktif tidak dapat diverifikasi/u);
});

test("question length is bounded before retrieval, with the exact limit accepted", async () => {
  const { supabase, store } = makeSupabase({ chunks: [sourceRow({ text: "schedule x" })] });
  configure({ supabase });
  configureModel(modelCitingFirstSource);
  const exact = await askAssistant(
    { conversationId: CONVERSATION_A, activeReviewId: null, messages: [] },
    formData(PROJECT_A, `schedule ${"x".repeat(991)}`),
  );
  assert.equal(store.rpcCalls.length, 1);
  assert.equal(store.rpcCalls[0].parameters.p_query.length, 1000);
  assert.equal(exact.messages[0].insufficientEvidence, false, JSON.stringify(exact.messages[0]));

  const tooLong = await askAssistant(
    exact,
    formData(PROJECT_A, `schedule ${"x".repeat(992)}`),
  );
  assert.equal(store.rpcCalls.length, 1);
  assert.equal(modelCalls().length, 1);
  assert.equal(tooLong.messages.at(-1).insufficientEvidence, true);
  assert.match(tooLong.messages.at(-1).answer, /maksimal 1000 karakter/u);
});

test("stale model source IDs are rejected instead of displayed", async () => {
  const { supabase } = makeSupabase({ chunks: [sourceRow()] });
  configure({ supabase });
  configureModel(async () => ({
    ok: true,
    provider: "ollama",
    model: "test",
    content: JSON.stringify({
      claims: [
        {
          text: "A forged claim says the budget is approved.",
          citations: [
            {
              source_id: CHUNK_B,
              excerpt: "The current schedule shows delivery delayed by two weeks.",
            },
          ],
        },
      ],
    }),
  }));

  const result = await askAssistant(
    { conversationId: CONVERSATION_A, activeReviewId: null, messages: [] },
    formData(PROJECT_A, "schedule status"),
  );
  assert.equal(result.messages[0].insufficientEvidence, true);
  assert.deepEqual(result.messages[0].sources, []);
  assert.doesNotMatch(result.messages[0].answer, /forged claim|budget is approved/u);
  assert.match(result.messages[0].answer, /Tidak ada jawaban tanpa dasar yang ditampilkan/u);
});

test("project, user, and conversation scopes exclude other history and source rows", async () => {
  const sameConversationOtherProject = {
    project_id: PROJECT_B,
    user_id: USER_A,
    conversation_id: CONVERSATION_A,
    question: "PROJECT B PRIVATE QUESTION",
    answer: "PROJECT B PRIVATE ANSWER",
    insufficient_evidence: false,
    evidence_links: [],
    inferred_claims: [],
    recommended_action_ids: [],
    created_at: "2026-06-09T10:00:00.000Z",
  };
  const anotherConversation = {
    ...sameConversationOtherProject,
    project_id: PROJECT_A,
    conversation_id: CONVERSATION_B,
    question: "OTHER CONVERSATION QUESTION",
    answer: "OTHER CONVERSATION ANSWER",
  };
  const anotherUser = {
    ...sameConversationOtherProject,
    project_id: PROJECT_A,
    user_id: USER_B,
    question: "OTHER USER QUESTION",
    answer: "OTHER USER ANSWER",
  };
  const { supabase, store } = makeSupabase({
    chunks: [
      sourceRow(),
      sourceRow({
        chunkId: CHUNK_B,
        projectId: PROJECT_B,
        text: "Project B schedule confidential evidence.",
      }),
    ],
    interactions: [sameConversationOtherProject, anotherConversation, anotherUser],
  });
  configure({ supabase });
  configureModel(modelCitingFirstSource);

  const result = await askAssistant(
    { conversationId: CONVERSATION_A, messages: [] },
    formData(PROJECT_A, "schedule status"),
  );
  const prompt = JSON.parse(modelCalls()[0].user);
  assert.deepEqual(prompt.prior_conversation_context_only, []);
  assert.deepEqual(
    prompt.current_verified_sources.map((source) => source.source_id),
    [CHUNK_A],
  );
  assert.equal(store.rpcCalls[0].parameters.p_project_id, PROJECT_A);
  assert.equal(result.messages[0].sources[0].documentId, DOC_A);

  configure({ supabase });
  const latest = await loadLatestAssistantConversation(PROJECT_A);
  assert.equal(latest.conversationId, CONVERSATION_B);
  assert.equal(latest.messages.at(-1).question, "OTHER CONVERSATION QUESTION");
  assert.ok(!latest.messages.some((message) => message.question.includes("PRIVATE")));

  await assert.rejects(
    askAssistant(
      { conversationId: CONVERSATION_A, messages: [] },
      formData(PROJECT_B, "schedule status"),
    ),
    /not a project member/,
  );
});

test("automatic snapshot without manual assurance_reviews provides citable findings, progress, milestones, risks, and gaps", async () => {
  const { supabase, store } = makeSupabase({
    snapshots: [snapshotRow()],
  });
  configure({ supabase });

  const initial = await loadLatestAssistantConversation(PROJECT_A);
  assert.equal(initial.activeReviewId, null);
  assert.equal(initial.latestSnapshotCutoff, "2026-06-30");
  assert.equal(initial.latestSnapshotStatus, "partial");

  configureModel(({ user }) => {
    const prompt = JSON.parse(user);
    const ids = prompt.current_verified_sources.map((source) => source.source_id);
    assert.ok(ids.includes(`snapshot:${SNAPSHOT_A}:findings`));
    assert.ok(ids.includes(`snapshot:${SNAPSHOT_A}:progress`));
    assert.ok(ids.includes(`snapshot:${SNAPSHOT_A}:milestones`));
    assert.ok(ids.includes(`snapshot:${SNAPSHOT_A}:risks`));
    assert.ok(ids.includes(`snapshot:${SNAPSHOT_A}:gaps`));
    assert.equal(prompt.latest_automatic_snapshot_meta.cutoff, "2026-06-30");
    assert.equal(prompt.latest_automatic_snapshot_meta.status, "partial");

    const progressSource = prompt.current_verified_sources.find(
      (s) => s.source_id === `snapshot:${SNAPSHOT_A}:progress`,
    );
    const riskSource = prompt.current_verified_sources.find(
      (s) => s.source_id === `snapshot:${SNAPSHOT_A}:risks`,
    );
    return {
      ok: true,
      provider: "ollama",
      model: "test",
      content: JSON.stringify({
        claims: [
          {
            text: "Progres proyek mencapai realisasi 52% terhadap rencana 60%.",
            citations: [
              {
                source_id: progressSource.source_id,
                excerpt: progressSource.excerpt.slice(0, 120),
              },
            ],
          },
          {
            text: "Risiko kritis R-001 terkait keterlambatan pengiriman trafo utama masih terbuka.",
            citations: [
              {
                source_id: riskSource.source_id,
                excerpt: riskSource.excerpt.slice(0, 140),
              },
            ],
          },
        ],
      }),
    };
  });

  const answerState = await askAssistant(
    initial,
    formData(PROJECT_A, "Apa kondisi proyek yang paling penting saat ini?"),
  );
  const lastAnswer = answerState.messages.at(-1);
  assert.equal(lastAnswer.insufficientEvidence, false);
  assert.match(lastAnswer.answer, /\[S1\]/);
  assert.match(lastAnswer.answer, /\[S2\]/);
  assert.equal(lastAnswer.sources[0].sourceKind, "assessment_snapshot");
  assert.equal(lastAnswer.sources[0].snapshotCutoff, "2026-06-30");
  assert.ok(
    lastAnswer.inferredClaims.some((note) =>
      note.includes("Snapshot asesmen otomatis untuk cut-off 2026-06-30 berstatus parsial"),
    ),
  );
  assert.equal(lastAnswer.recommendations.length, 1);
  assert.match(lastAnswer.recommendations[0].title, /penanggung jawab tonggak jadwal/u);
  assert.equal(
    lastAnswer.recommendations[0].sourcePath,
    `/app/projects/${PROJECT_A}/dashboard?assessment=2026-06-30`,
  );
  // Persisted recommended_action_ids must remain strictly UUID-only for Postgres uuid[] compatibility.
  assert.deepEqual(store.interactions.at(-1).recommended_action_ids, []);
});

test("automatic snapshot works alongside manual assurance_reviews and document chunks", async () => {
  const reviewId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const { supabase } = makeSupabase({
    reviews: [{ id: reviewId, project_id: PROJECT_A, reporting_period: "2026-06-01" }],
    chunks: [
      sourceRow({
        reviewIds: [reviewId],
        text: "Laporan mingguan mencatat tonggak Commissioning mengalami keterlambatan 14 hari.",
      }),
    ],
    snapshots: [snapshotRow({ status: "complete" })],
  });
  configure({ supabase });

  configureModel(({ user }) => {
    const prompt = JSON.parse(user);
    const chunkSource = prompt.current_verified_sources.find((s) => s.source_id === CHUNK_A);
    const milestoneSource = prompt.current_verified_sources.find(
      (s) => s.source_id === `snapshot:${SNAPSHOT_A}:milestones`,
    );
    assert.ok(chunkSource);
    assert.ok(milestoneSource);
    return {
      ok: true,
      provider: "ollama",
      model: "test",
      content: JSON.stringify({
        claims: [
          {
            text: "Dokumen laporan dan snapshot menunjukkan keterlambatan 14 hari pada Commissioning.",
            citations: [
              { source_id: chunkSource.source_id, excerpt: chunkSource.excerpt },
              {
                source_id: milestoneSource.source_id,
                excerpt: milestoneSource.excerpt.slice(0, 120),
              },
            ],
          },
        ],
      }),
    };
  });

  const result = await askAssistant(
    { conversationId: CONVERSATION_A, activeReviewId: reviewId, messages: [] },
    formData(PROJECT_A, "Tonggak jadwal mana yang terlambat?", CONVERSATION_A, reviewId),
  );
  assert.equal(result.messages[0].insufficientEvidence, false);
  assert.deepEqual(
    result.messages[0].sources.map((s) => s.id),
    [CHUNK_A, `snapshot:${SNAPSHOT_A}:milestones`],
  );
});

test("automatic snapshot stays fail-closed for unrelated queries, stale/superseded/foreign snapshots, forged excerpts, and mismatched periods", async () => {
  const { supabase } = makeSupabase({
    snapshots: [
      snapshotRow({ id: SNAPSHOT_B, projectId: PROJECT_B, status: "complete" }),
      snapshotRow({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", status: "stale" }),
      snapshotRow({ id: "ffffffff-ffff-4fff-8fff-ffffffffffff", status: "failed" }),
      snapshotRow({
        id: "12121212-1212-4121-8121-121212121212",
        status: "complete",
        superseded_at: "2026-06-30T11:00:00.000Z",
      }),
      snapshotRow({ id: SNAPSHOT_A, cutoff: "2026-06-30", status: "complete" }),
    ],
  });
  configure({ supabase });
  configureModel(async () => {
    throw new Error("model must not be called for unrelated or mismatched-period snapshot queries");
  });

  // Unrelated question stays fail-closed without calling the model.
  const unrelated = await askAssistant(
    { conversationId: CONVERSATION_A, messages: [] },
    formData(PROJECT_A, "Does the contract include an ocean freight delay?"),
  );
  assert.equal(unrelated.messages[0].insufficientEvidence, true);
  assert.deepEqual(unrelated.messages[0].sources, []);
  assert.equal(modelCalls().length, 0);

  // Explicit earlier reporting period (2026-03) must not leak 2026-06-30 snapshot.
  const wrongPeriod = await askAssistant(
    { conversationId: CONVERSATION_A, messages: [] },
    formData(PROJECT_A, "Bagaimana progres realisasi pada 2026-03?"),
  );
  assert.equal(wrongPeriod.messages.at(-1).insufficientEvidence, true);
  assert.equal(modelCalls().length, 0);

  // Valid snapshot question with forged excerpt must be rejected fail-closed.
  configureModel(({ user }) => {
    const prompt = JSON.parse(user);
    assert.equal(prompt.latest_automatic_snapshot_meta.snapshot_id, SNAPSHOT_A);
    return {
      ok: true,
      provider: "ollama",
      model: "test",
      content: JSON.stringify({
        claims: [
          {
            text: "Proyek selesai 100% tanpa risiko.",
            citations: [
              {
                source_id: `snapshot:${SNAPSHOT_A}:progress`,
                excerpt: "Kutipan palsu yang tidak ada pada snapshot.",
              },
            ],
          },
        ],
      }),
    };
  });
  const forged = await askAssistant(
    { conversationId: CONVERSATION_A, messages: [] },
    formData(PROJECT_A, "Bagaimana progres realisasi dibandingkan rencana?"),
  );
  assert.equal(forged.messages.at(-1).insufficientEvidence, true);
  assert.deepEqual(forged.messages.at(-1).sources, []);
  assert.match(
    forged.messages.at(-1).answer,
    /Tidak ada jawaban tanpa dasar yang ditampilkan/u,
  );
});

test("Indonesian localization, localized model errors, and document source link format are enforced", async () => {
  assert.match(ADVISOR_SYSTEM_PROMPT, /Bahasa Indonesia/u);
  assert.ok(GENERAL_METHOD_NOTES.every((note) => !/\b(confirm|trace|before)\b/iu.test(note)));

  const { supabase } = makeSupabase({ chunks: [sourceRow()] });
  configure({ supabase });
  configureModel(async () => ({
    ok: false,
    provider: "ollama",
    model: "qwen2.5:3b",
    warning: "OLLAMA_BASE_URL is not configured.",
  }));

  const failedModel = await askAssistant(
    { conversationId: CONVERSATION_A, messages: [] },
    formData(PROJECT_A, "schedule status"),
  );
  assert.equal(modelCalls().at(-1).scope, "assistant");
  assert.equal(failedModel.messages[0].insufficientEvidence, true);
  assert.match(failedModel.messages[0].answer, /layanan AI belum dikonfigurasi/u);
  assert.doesNotMatch(failedModel.messages[0].answer, /OLLAMA_BASE_URL is not configured/u);

  assert.equal(
    buildDocumentSourceHref(PROJECT_A, DOC_A),
    `/app/projects/${PROJECT_A}/documents?document=${DOC_A}#document-${DOC_A}`,
  );
  assert.equal(
    buildSnapshotSourceHref(PROJECT_A, "2026-06-30"),
    `/app/projects/${PROJECT_A}/dashboard?assessment=2026-06-30`,
  );
});

const LLM_ENV_KEYS = [
  "XASS_LLM_PROVIDER",
  "XASS_LLM_TIMEOUT_MS",
  "XASS_CLOUD_LLM_BASE_URL",
  "XASS_CLOUD_LLM_API_KEY",
  "XASS_CLOUD_LLM_MODEL",
  "XASS_LLM_DISABLE_RESPONSE_FORMAT",
  "XASS_LLM_REASONING_EFFORT",
  "XASS_LLM_DISABLE_THINKING",
  "XASS_LLM_CACHE_PROMPT",
  "GEMINI_API_BASE_URL",
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "GROQ_API_BASE_URL",
  "GROQ_API_KEY",
  "GROQ_MODEL",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
  "OLLAMA_CLOUD_BASE_URL",
  "OLLAMA_CLOUD_MODEL",
  "OLLAMA_API_KEY",
  "XASS_ASSISTANT_LLM_PROVIDER",
  "XASS_ASSISTANT_LLM_MODEL",
  "XASS_ASSISTANT_LLM_BASE_URL",
  "XASS_ASSISTANT_LLM_API_KEY",
  "XASS_ASSISTANT_LLM_TIMEOUT_MS",
  "XASS_ASSISTANT_LLM_DISABLE_RESPONSE_FORMAT",
  "XASS_ASSISTANT_LLM_REASONING_EFFORT",
  "XASS_ASSISTANT_LLM_DISABLE_THINKING",
  "XASS_ASSISTANT_LLM_CACHE_PROMPT",
];

async function withMockedLlmEnv(overrides, run) {
  const savedEnv = new Map(LLM_ENV_KEYS.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const fetchCalls = [];
  for (const key of LLM_ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) process.env[key] = value;
  }

  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const headers = init?.headers ?? {};
    fetchCalls.push({ url: String(url), headers, body });
    if (String(url).includes(":generateContent")) {
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"claims":[]}' }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"claims":[]}' } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    await run(fetchCalls);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of savedEnv.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("assistant LLM overrides stay isolated from extraction default scope and enforce endpoint security", async () => {
  await withMockedLlmEnv(
    {
      XASS_LLM_PROVIDER: "openai-compatible",
      XASS_CLOUD_LLM_BASE_URL: "https://extraction.example/v1",
      XASS_CLOUD_LLM_API_KEY: "extract-secret",
      XASS_CLOUD_LLM_MODEL: "extract-model",
      XASS_LLM_DISABLE_THINKING: "1",
      XASS_LLM_CACHE_PROMPT: "1",
      GEMINI_API_KEY: "gemini-secret",
      GEMINI_MODEL: "gemini-2.5-flash",
      XASS_ASSISTANT_LLM_PROVIDER: "gemini",
      XASS_ASSISTANT_LLM_MODEL: "gemini-2.5-pro",
    },
    async (fetchCalls) => {
      // 1. Default scope (extraction / documents) ignores XASS_ASSISTANT_LLM_* overrides.
      const defaultRes = await runRealOllamaChat({
        system: "sys",
        user: "usr",
        format: "json",
      });
      assert.equal(defaultRes.ok, true);
      assert.equal(defaultRes.provider, "openai-compatible");
      assert.equal(defaultRes.model, "extract-model");
      assert.equal(fetchCalls[0].url, "https://extraction.example/v1/chat/completions");
      assert.equal(fetchCalls[0].headers.Authorization, "Bearer extract-secret");
      assert.deepEqual(fetchCalls[0].body.chat_template_kwargs, { enable_thinking: false });

      // 2. Assistant scope routes to Gemini using XASS_ASSISTANT_LLM_MODEL and GEMINI_API_KEY.
      const assistantRes = await runRealOllamaChat({
        scope: "assistant",
        system: "sys",
        user: "usr",
        format: "json",
      });
      assert.equal(assistantRes.ok, true);
      assert.equal(assistantRes.provider, "gemini");
      assert.equal(assistantRes.model, "gemini-2.5-pro");
      assert.equal(
        fetchCalls[1].url,
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
      );
      assert.equal(fetchCalls[1].headers["x-goog-api-key"], "gemini-secret");
    },
  );

  // 3. Assistant scope falls back to global XASS_LLM_* when XASS_ASSISTANT_LLM_* is unset.
  await withMockedLlmEnv(
    {
      XASS_LLM_PROVIDER: "openai-compatible",
      XASS_CLOUD_LLM_BASE_URL: "https://extraction.example/v1",
      XASS_CLOUD_LLM_API_KEY: "extract-secret",
      XASS_CLOUD_LLM_MODEL: "extract-model",
    },
    async (fetchCalls) => {
      const fallbackRes = await runRealOllamaChat({
        scope: "assistant",
        system: "sys",
        user: "usr",
        format: "json",
      });
      assert.equal(fallbackRes.ok, true);
      assert.equal(fallbackRes.provider, "openai-compatible");
      assert.equal(fallbackRes.model, "extract-model");
      assert.equal(fetchCalls[0].url, "https://extraction.example/v1/chat/completions");
    },
  );

  // 4. Separate OpenAI-compatible assistant endpoint does not inherit extraction flags.
  await withMockedLlmEnv(
    {
      XASS_LLM_PROVIDER: "openai-compatible",
      XASS_CLOUD_LLM_BASE_URL: "https://extraction.example/v1",
      XASS_CLOUD_LLM_API_KEY: "extract-secret",
      XASS_CLOUD_LLM_MODEL: "extract-model",
      XASS_LLM_DISABLE_THINKING: "1",
      XASS_LLM_CACHE_PROMPT: "1",
      XASS_ASSISTANT_LLM_PROVIDER: "openai-compatible",
      XASS_ASSISTANT_LLM_BASE_URL: "https://assistant.example/v1/",
      XASS_ASSISTANT_LLM_API_KEY: "assistant-secret",
      XASS_ASSISTANT_LLM_MODEL: "assistant-model",
    },
    async (fetchCalls) => {
      const customRes = await runRealOllamaChat({
        scope: "assistant",
        system: "sys",
        user: "usr",
        format: "json",
      });
      assert.equal(customRes.ok, true);
      assert.equal(fetchCalls[0].url, "https://assistant.example/v1/chat/completions");
      assert.equal(fetchCalls[0].headers.Authorization, "Bearer assistant-secret");
      assert.equal(fetchCalls[0].body.model, "assistant-model");
      assert.equal("chat_template_kwargs" in fetchCalls[0].body, false);
      assert.equal("cache_prompt" in fetchCalls[0].body, false);
    },
  );

  // 5. Security guard: custom assistant base URL without XASS_ASSISTANT_LLM_API_KEY fails closed without leaking global key.
  await withMockedLlmEnv(
    {
      XASS_LLM_PROVIDER: "openai-compatible",
      XASS_CLOUD_LLM_BASE_URL: "https://extraction.example/v1",
      XASS_CLOUD_LLM_API_KEY: "extract-secret",
      XASS_ASSISTANT_LLM_PROVIDER: "openai-compatible",
      XASS_ASSISTANT_LLM_BASE_URL: "https://untrusted-assistant.example/v1",
      XASS_ASSISTANT_LLM_MODEL: "assistant-model",
    },
    async (fetchCalls) => {
      const blockedRes = await runRealOllamaChat({
        scope: "assistant",
        system: "sys",
        user: "usr",
        format: "json",
      });
      assert.equal(blockedRes.ok, false);
      assert.match(blockedRes.warning, /is not configured/u);
      assert.equal(fetchCalls.length, 0);
    },
  );
});

test("validateAdvisorResponse parses fenced or think-prefixed JSON while keeping strict citation verification", () => {
  const source = {
    id: CHUNK_A,
    documentId: DOC_A,
    chunkIndex: 0,
    documentTitle: "Schedule Review",
    excerpt: "The current schedule shows delivery delayed by two weeks.",
    pageNumber: 3,
    sectionLabel: "Delivery status",
    sourceLocation: null,
    reportingPeriod: "2026-06-01",
    evidenceRole: "current",
    reviewIds: [],
    retrievalRank: 0.9,
  };

  const validFenced = validateAdvisorResponse(
    `<think>internal reasoning</think>\n\`\`\`json\n${JSON.stringify({
      claims: [
        {
          text: "Pengiriman tertunda dua minggu.",
          citations: [{ source_id: CHUNK_A, excerpt: "delivery delayed by two weeks." }],
        },
      ],
    })}\n\`\`\``,
    [source],
  );
  assert.ok(validFenced);
  assert.equal(validFenced.claims.length, 1);
  assert.deepEqual(validFenced.claims[0].sourceIds, [CHUNK_A]);

  const forgedFenced = validateAdvisorResponse(
    `\`\`\`json\n${JSON.stringify({
      claims: [
        {
          text: "Proyek selesai lebih cepat.",
          citations: [{ source_id: CHUNK_A, excerpt: "finished two weeks early" }],
        },
      ],
    })}\n\`\`\``,
    [source],
  );
  assert.ok(forgedFenced);
  assert.equal(forgedFenced.claims.length, 0);
  assert.ok(forgedFenced.rejectedClaimCount >= 1);
});
