import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import test from "node:test";

// The assurance lib modules import each other with extensionless relative
// specifiers (correct for the Next bundler); Node's resolver needs explicit
// extensions, so compile each one and rewrite the runtime imports — the same
// seam ticket-02/ticket-03 use. The automatic assessment runner is exercised
// against a stubbed pg pool layer, so the queue, the publish contract, and
// the "no provider" rule are all asserted without a live database.
const require = createRequire(import.meta.url);
const ts = require("typescript");

const resolve = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const MODULES = [
  "analysis",
  "cost-evidence",
  "cost-queries",
  "risk-comparison",
  "progress-rag-defaults",
  "schedule-comparison",
  "wbs-comparison",
  "analysis-pipeline",
  "automatic-assessment",
];
const sources = new Map(
  MODULES.map((name) => [
    name,
    resolve(`../../src/features/assurance/lib/${name}.ts`),
  ]),
);
const compiled = new Map(
  MODULES.map((name) => [
    name,
    join(dirname(sources.get(name)), `.assessment-${name}-${randomUUID()}.mjs`),
  ]),
);

// The compiled modules import "@/lib/db/pool"; rewrite it to a stub module the
// tests control through a mutable holder.
const poolStubPath = join(dirname(sources.get("automatic-assessment")), `.assessment-pool-${randomUUID()}.mjs`);
writeFileSync(
  poolStubPath,
  `function holder() { return globalThis.__assessmentPoolMock ?? {}; }
export async function query(sql, params) { return holder().query(sql, params); }
export async function queryOne(sql, params) { return holder().queryOne(sql, params); }
export async function callRpc(fnName, args, options) { return holder().callRpc(fnName, args, options); }
export async function callRpcRows(fnName, args, options) { return holder().callRpcRows(fnName, args, options); }
export async function withTransaction(fn, options) { return fn({ query: async () => ({ rows: [] }) }, options); }
export function getPool() { throw new Error("no live pool in assessment tests"); }
export async function closePool() {}
export const CURRENT_USER_GUC = "app.current_user_id";
`,
);

function compileModule(name) {
  let text = ts.transpileModule(readFileSync(sources.get(name), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const dependency of MODULES) {
    text = text.replaceAll(
      `from "./${dependency}"`,
      `from "${pathToFileURL(compiled.get(dependency)).href}"`,
    );
    text = text.replaceAll(
      `from "@/features/assurance/lib/${dependency}"`,
      `from "${pathToFileURL(compiled.get(dependency)).href}"`,
    );
  }
  text = text.replaceAll(`from "@/lib/db/pool"`, `from "${pathToFileURL(poolStubPath).href}"`);
  writeFileSync(compiled.get(name), text);
}

for (const name of MODULES) {
  compileModule(name);
}
process.on("exit", () => {
  for (const file of [...compiled.values(), poolStubPath]) {
    try {
      unlinkSync(file);
    } catch {
      // best effort
    }
  }
});

const { assessClaimedJob, runAutomaticAssessments } = await import(
  pathToFileURL(compiled.get("automatic-assessment")).href
);

/** Empty pg reads; only RPCs are recorded unless the test configures rows. */
function createPoolStub({ rpc, queryRows = [], fromThrows = false } = {}) {
  return {
    async query(sql, params) {
      if (fromThrows) throw new Error(`connection refused to ${/from public\.(\w+)/.exec(sql)?.[1] ?? sql}`);
      if (/cost_baselines/.test(sql)) return queryRows;
      return [];
    },
    async queryOne(sql, params) {
      if (fromThrows) throw new Error(`connection refused to ${/from public\.(\w+)/.exec(sql)?.[1] ?? sql}`);
      return null;
    },
    async callRpc(name, args) {
      return rpc(name, args);
    },
    async callRpcRows(name, args) {
      return rpc(name, args);
    },
  };
}

function setPoolMock(mock) {
  globalThis.__assessmentPoolMock = mock;
}

function coverageRow(domain, state = "processed") {
  return {
    domain,
    state,
    total_groups: 1,
    processed_groups: state === "processed" ? 1 : 0,
    reason: null,
  };
}

function source(overrides = {}) {
  return {
    document_id: "doc-current",
    role: "current",
    title: "Week 2 report",
    source_version: {
      content_hash: "b".repeat(64),
      parser_version: "xass/1",
      contract_version: "pmo-assurance-observations/1",
    },
    cost_observations: [],
    assurance_observations: [
      {
        id: "obs-1",
        domain: "progress",
        observation_type: "progress",
        observation: {
          scope_level: "project",
          percent: 18,
          measure_kind: "actual",
          period_label: "W2",
          as_of_date: "2026-02-28",
        },
        evidence_chunk_index: 0,
        excerpt: "Actual progress 18% at W2",
        page_number: 1,
        section_label: null,
        source_location: null,
      },
    ],
    assurance_observation_coverage: [
      coverageRow("budget"),
      coverageRow("schedule"),
      coverageRow("progress"),
      coverageRow("risk", "unprocessed"),
    ],
    ...overrides,
  };
}

function claim(overrides = {}) {
  return {
    job_id: "job-1",
    claim_token: "80000000-0000-4000-8000-0000000000aa",
    generation: 1,
    project_id: "project-1",
    cutoff: "2026-02-28",
    fingerprint: "c".repeat(64),
    sources: [source()],
    evidence_gaps: [],
    observation_decisions: [],
    reference_fingerprint: "d".repeat(64),
    reference_versions: { cost_baseline_ids: [] },
    references: {},
    progress_rag_rule: null,
    prior_risk_snapshot: {
      current_cutoff: "2026-02-28",
      review: null,
      sources: [],
      observation_decisions: [],
      gap_reason: "no_prior_assessment_snapshot",
    },
    ...overrides,
  };
}

function recordRpc({ publish = { status: "published", snapshot_id: "snapshot-1", snapshot_status: "partial" }, fail = { status: "retry_scheduled" } } = {}) {
  const calls = [];
  return {
    calls,
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === "publish_assurance_assessment_snapshot") return publish;
      if (name === "fail_assurance_assessment_job") return fail;
      return null;
    },
  };
}

/** Any network attempt fails the test instead of silently succeeding. */
function forbidNetwork() {
  const original = globalThis.fetch;
  const attempts = [];
  globalThis.fetch = async (url) => {
    attempts.push(String(url));
    throw new Error(`unexpected network call to ${url}`);
  };
  return {
    attempts,
    restore() {
      globalThis.fetch = original;
    },
  };
}

test("a claimed cut-off with no usable evidence publishes gaps per domain, never a zero", async () => {
  const network = forbidNetwork();
  try {
    const recorder = recordRpc();
    setPoolMock(createPoolStub({ rpc: recorder.rpc }));
    const outcome = await assessClaimedJob(
      claim({ sources: [], evidence_gaps: [{ document_id: "doc-x", title: "x.pdf", reason: "reporting_period_not_confirmed" }] }),
    );

    assert.equal(outcome.status, "published");
    assert.equal(outcome.snapshotStatus, "partial");
    const published = recorder.calls.find((call) => call.name === "publish_assurance_assessment_snapshot");
    assert.ok(published, "the snapshot is published through the fenced RPC");
    assert.equal(published.args[2], 1);
    assert.equal(published.args[3].length, 3);
    for (const finding of published.args[3]) {
      assert.equal(finding.condition, "more_evidence_required");
      assert.ok(["budget", "schedule", "risk"].includes(finding.domain));
    }
    assert.match(published.args[5].evidence_gaps[0].reason, /reporting_period_not_confirmed/);
    assert.equal(published.args[5].assessment_mode, "automatic");
    assert.equal(recorder.calls.some((call) => call.name === "fail_assurance_assessment_job"), false);
    assert.deepEqual(network.attempts, [], "assessment never calls a provider");
  } finally {
    network.restore();
  }
});

/** A cost observation row as published in a source's `cost_observations`. */
function costObservation(overrides = {}) {
  return {
    id: "cost-1",
    document_id: "doc-current",
    measure: "approved_baseline",
    source_value: "IDR 1,000,000",
    normalized_amount: 1_000_000,
    currency: "IDR",
    scope_level: "project",
    scope_label: null,
    scope_source_id: null,
    scope_provenance: null,
    wbs_code: null,
    wbs_parent_code: null,
    wbs_name: null,
    scope_description: null,
    period_label: "February 2026",
    as_of_date: "2026-02-01",
    status_label: null,
    evidence_chunk_index: 0,
    excerpt: "Approved baseline IDR 1,000,000",
    page_number: 1,
    section_label: null,
    source_location: null,
    ...overrides,
  };
}

/** Pool stub whose `cost_baselines` read returns the supplied rows. */
function createBaselinePoolStub({ rpc, baselines = [] }) {
  return createPoolStub({ rpc, queryRows: baselines });
}

function acceptedProjectBaseline(overrides = {}) {
  return {
    id: "manual-baseline",
    scope_level: "project",
    scope_label: null,
    amount: 500_000,
    currency: "IDR",
    effective_date: "2026-01-01",
    state: "accepted",
    observation_id: "cost-manual",
    source_document_id: "doc-baseline",
    approval_note: null,
    approved_at: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

test("a published source snapshot runs the real pipeline and carries its provenance", async () => {
  const network = forbidNetwork();
  try {
    const recorder = recordRpc();
    setPoolMock(createPoolStub({ rpc: recorder.rpc }));
    const outcome = await assessClaimedJob(claim());

    assert.equal(outcome.status, "published");
    const published = recorder.calls.find((call) => call.name === "publish_assurance_assessment_snapshot");
    const domains = published.args[3].map((finding) => finding.domain).sort();
    assert.deepEqual(domains, ["budget", "risk", "schedule"]);
    assert.ok(
      Array.isArray(published.args[5].results.progress_observations),
      "reported progress is published beside the computed findings",
    );
    assert.equal(
      published.args[5].results.progress_source_observations.length,
      1,
      "the cited progress row reaches the published metadata",
    );
    assert.equal(
      published.args[5].results.progress_source_observations[0].observation_id,
      "obs-1",
    );
    assert.equal(
      published.args[5].results.progress_source_observations[0].percent,
      18,
    );
    assert.deepEqual(
      published.args[5].source_versions.map((version) => version.document_id),
      ["doc-current"],
    );
    assert.equal(published.args[5].source_fingerprint, "c".repeat(64));
    assert.deepEqual(network.attempts, []);
  } finally {
    network.restore();
  }
});

test("an unambiguous approved baseline observation fills the project budget without an accepted row", async () => {
  const network = forbidNetwork();
  try {
    const recorder = recordRpc();
    setPoolMock(createPoolStub({ rpc: recorder.rpc }));
    const outcome = await assessClaimedJob(claim({
      sources: [
        source({
          document_id: "doc-baseline",
          role: "baseline",
          title: "Approved budget",
          assurance_observations: [],
          cost_observations: [costObservation({
            id: "cost-base", document_id: "doc-baseline",
            measure: "approved_baseline", as_of_date: "2026-02-01",
          })],
        }),
        source({
          cost_observations: [costObservation({
            id: "cost-eac", measure: "eac", source_value: "IDR 900,000",
            normalized_amount: 900_000, as_of_date: "2026-02-28",
          })],
        }),
      ],
    }));

    assert.equal(outcome.status, "published");
    const published = recorder.calls.find((call) => call.name === "publish_assurance_assessment_snapshot");
    const budget = published.args[3].find((finding) => finding.domain === "budget");
    assert.equal(budget.condition, "on_track", "the baseline document's approved value is compared");
    assert.equal(budget.baselineValue.amount, 1_000_000);
    assert.equal(budget.baselineValue.accepted_at, "2026-02-28");
    assert.equal(budget.variance.comparable, true);
    assert.ok(
      budget.sourceExcerpts.some((excerpt) => excerpt.documentId === "doc-baseline"),
      "the source document that stated the fallback baseline is cited",
    );
  } finally {
    network.restore();
  }
});

test("conflicting approved baseline values stay an accepted-baseline gap", async () => {
  const recorder = recordRpc();
  setPoolMock(createPoolStub({ rpc: recorder.rpc }));
  const outcome = await assessClaimedJob(claim({
    sources: [
      source({
        document_id: "doc-baseline",
        role: "baseline",
        assurance_observations: [],
        cost_observations: [
          costObservation({ id: "cost-base-a", document_id: "doc-baseline", normalized_amount: 1_000_000 }),
          costObservation({ id: "cost-base-b", document_id: "doc-baseline", normalized_amount: 1_200_000 }),
        ],
      }),
      source({
        cost_observations: [costObservation({
          id: "cost-eac", measure: "eac", normalized_amount: 900_000, as_of_date: "2026-02-28",
        })],
      }),
    ],
  }));

  assert.equal(outcome.status, "published");
  const published = recorder.calls.find((call) => call.name === "publish_assurance_assessment_snapshot");
  const budget = published.args[3].find((finding) => finding.domain === "budget");
  assert.equal(budget.variance.reason, "baseline_not_accepted");
  assert.equal(budget.baselineValue, null);
});

test("an accepted cost baseline row wins over the source document's approved value", async () => {
  const recorder = recordRpc();
  setPoolMock(createBaselinePoolStub({ rpc: recorder.rpc, baselines: [acceptedProjectBaseline()] }));
  const outcome = await assessClaimedJob(claim({
    sources: [
      source({
        document_id: "doc-baseline",
        role: "baseline",
        assurance_observations: [],
        cost_observations: [costObservation({ id: "cost-base", document_id: "doc-baseline" })],
      }),
      source({
        cost_observations: [costObservation({
          id: "cost-eac", measure: "eac", normalized_amount: 900_000, as_of_date: "2026-02-28",
        })],
      }),
    ],
  }));

  assert.equal(outcome.status, "published");
  const published = recorder.calls.find((call) => call.name === "publish_assurance_assessment_snapshot");
  const budget = published.args[3].find((finding) => finding.domain === "budget");
  assert.equal(budget.baselineValue.amount, 500_000, "the accepted row is used, not the source value");
  assert.equal(budget.variance.percent, 80);
  assert.equal(budget.condition, "critical");
});

test("without a project RAG rule the documented default assesses progress without faking approval", async () => {
  const recorder = recordRpc();
  setPoolMock(createPoolStub({ rpc: recorder.rpc }));
  const plannedActual = source({
    assurance_observations: [
      {
        id: "obs-planned",
        domain: "progress",
        observation_type: "progress",
        observation: {
          scope_level: "project",
          percent: 23,
          measure_kind: "planned",
          period_label: "W2",
          period_basis: "weekly",
          as_of_date: "2026-02-28",
        },
        evidence_chunk_index: 0,
        excerpt: "Planned progress 23% at W2",
        page_number: 1,
        section_label: null,
        source_location: null,
      },
      {
        id: "obs-actual",
        domain: "progress",
        observation_type: "progress",
        observation: {
          scope_level: "project",
          percent: 18,
          measure_kind: "actual",
          period_label: "W2",
          period_basis: "weekly",
          as_of_date: "2026-02-28",
        },
        evidence_chunk_index: 0,
        excerpt: "Actual progress 18% at W2",
        page_number: 1,
        section_label: null,
        source_location: null,
      },
    ],
  });
  const outcome = await assessClaimedJob(claim({ sources: [plannedActual] }));

  assert.equal(outcome.status, "published");
  const published = recorder.calls.find((call) => call.name === "publish_assurance_assessment_snapshot");
  const rule = published.args[5].results.progress_rag_rule;
  assert.equal(rule, null, "the system default is never stored as an approved project rule");
  const status = published.args[5].results.progress_computed_statuses[0];
  assert.equal(status.variancePercentPoints, -5);
  assert.equal(status.condition, "on_track", "exactly -5 pp is green under the default");
  assert.equal(status.ruleVersion, null);
  assert.equal(status.thresholdSource, "system_default");
  assert.equal(status.reason, null);
});

test("a project-approved RAG rule still takes precedence over the default", async () => {
  const recorder = recordRpc();
  setPoolMock(createPoolStub({ rpc: recorder.rpc }));
  const outcome = await assessClaimedJob(claim({
    progress_rag_rule: {
      id: "rule-1",
      rule_version: "project-v2",
      thresholds: { amber_below_pp: 2, red_below_pp: -2 },
      note: "Project approved",
      approved_by: "pmo",
      approved_at: "2026-01-15",
    },
  }));

  assert.equal(outcome.status, "published");
  const published = recorder.calls.find((call) => call.name === "publish_assurance_assessment_snapshot");
  const rule = published.args[5].results.progress_rag_rule;
  assert.equal(rule.rule_version, "project-v2");
  assert.deepEqual(rule.thresholds, { amber_below_pp: 2, red_below_pp: -2 });
  assert.equal(
    published.args[5].results.progress_computed_statuses[0].ruleVersion,
    "project-v2",
  );
});

test("evidence that changed while computing requeues instead of publishing", async () => {
  const recorder = recordRpc({
    publish: { status: "requeued", reason: "evidence_changed" },
  });
  setPoolMock(createPoolStub({ rpc: recorder.rpc }));
  const outcome = await assessClaimedJob(claim());

  assert.equal(outcome.status, "requeued");
  assert.equal(outcome.reason, "evidence_changed");
  assert.equal(recorder.calls.some((call) => call.name === "fail_assurance_assessment_job"), false);
});

test("an unprovable cut-off fails permanently instead of retrying forever", async () => {
  const recorder = recordRpc({ fail: { status: "failed" } });
  setPoolMock(createPoolStub({ rpc: recorder.rpc }));
  const outcome = await assessClaimedJob(claim({ cutoff: "2026-13-01" }));

  assert.equal(outcome.status, "failed");
  const failure = recorder.calls.find((call) => call.name === "fail_assurance_assessment_job");
  assert.equal(failure.args[3], false);
  assert.equal(
    recorder.calls.some((call) => call.name === "publish_assurance_assessment_snapshot"),
    false,
  );
});

test("a pipeline failure is reported as retryable while the lease is held", async () => {
  const recorder = recordRpc({ fail: { status: "retry_scheduled" } });
  setPoolMock(createPoolStub({ rpc: recorder.rpc, fromThrows: true }));
  const outcome = await assessClaimedJob(claim());

  assert.equal(outcome.status, "requeued");
  assert.equal(outcome.reason, "retry_scheduled");
  const failure = recorder.calls.find((call) => call.name === "fail_assurance_assessment_job");
  assert.equal(failure.args[3], true);
  assert.match(failure.args[2], /connection refused/);
});

test("a drained batch recovers first, claims one project at a time, and stops when idle", async () => {
  const network = forbidNetwork();
  try {
    const calls = [];
    const claims = [claim({ job_id: "job-1" }), claim({ job_id: "job-2", cutoff: "2026-03-31" })];
    let claimed = 0;
    const rpc = async (name, args) => {
      calls.push({ name, args });
      if (name === "recover_expired_assurance_assessment_jobs") return 3;
      if (name === "claim_next_assurance_assessment_job") {
        const next = claims[claimed];
        claimed += 1;
        return next ?? null;
      }
      if (name === "publish_assurance_assessment_snapshot") {
        return { status: "published", snapshot_id: "snapshot-x", snapshot_status: "complete" };
      }
      return null;
    };
    setPoolMock(createPoolStub({ rpc }));

    const batch = await runAutomaticAssessments({
      worker: "test",
      limit: 10,
    });

    assert.equal(batch.recovered, 3);
    assert.equal(batch.processed, 2);
    assert.equal(batch.failed, 0);
    assert.equal(
      calls.filter((call) => call.name === "claim_next_assurance_assessment_job").length,
      3,
      "the drain stops after the first empty claim",
    );
    assert.equal(calls.at(-1).name, "claim_next_assurance_assessment_job");
    assert.deepEqual(network.attempts, []);
  } finally {
    network.restore();
  }
});
