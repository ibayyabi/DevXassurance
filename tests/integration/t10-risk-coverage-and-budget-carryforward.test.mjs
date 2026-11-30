// T10 — three fixes, one suite:
// 1. The two remaining raw engine coverage sentences localize cleanly and are
//    parsed as per-document evidence groups (never "Alasan spesifik belum
//    tersedia").
// 2. `applyCoverageGaps` does not downgrade Risk because a baseline workbook
//    (RAB/Gantt) carries no risk content; a current risk gap still fails closed.
// 3. `assurance_assessment_evidence` carries the latest cost-bearing `current`
//    period forward when the newest `current` period has no cost evidence, and
//    still supersedes older cost documents when a newer period does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const carryForwardMigrationPath = resolve(
  repoRoot, "supabase", "migrations", "202611300002_budget_current_carry_forward.sql");

function load(path, dependencies) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", code)(
    (id) => {
      if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
      return dependencies[id];
    },
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}
const parse = (path) => load(path, {});
const analysis = parse("src/features/assurance/lib/analysis.ts");
const costEvidence = parse("src/features/assurance/lib/cost-evidence.ts");
const costQueries = parse("src/features/assurance/lib/cost-queries.ts");
const wbsComparison = load("src/features/assurance/lib/wbs-comparison.ts", {
  "./cost-evidence": costEvidence,
});
const progressRagDefaults = parse("src/features/assurance/lib/progress-rag-defaults.ts");
const scheduleComparison = load("src/features/assurance/lib/schedule-comparison.ts", {
  "./analysis": analysis,
  "./wbs-comparison": wbsComparison,
  "./progress-rag-defaults": progressRagDefaults,
});
const riskComparison = parse("src/features/assurance/lib/risk-comparison.ts");
const reviewPeriod = parse("src/features/assurance/lib/review-period.ts");
const analysisPipeline = load("src/features/assurance/lib/analysis-pipeline.ts", {
  "./analysis": analysis,
  "./cost-evidence": costEvidence,
  "./cost-queries": costQueries,
  "./risk-comparison": riskComparison,
  "./schedule-comparison": scheduleComparison,
  "./wbs-comparison": wbsComparison,
  "./review-period": reviewPeriod,
});
const gaps = parse("src/features/dashboard/lib/gap-reasons.ts");

const NO_COVERAGE =
  "No validated observation coverage exists for this source version; re-run extraction.";
const NO_EAC =
  "No explicitly reported EAC was found in the selected current evidence.";
const NO_COVERAGE_ID =
  "Belum ada cakupan observasi tervalidasi untuk versi berkas ini";
const NO_COVERAGE_ACTION =
  "Proses ulang berkas ini agar cakupan observasinya tercatat.";
const NO_EAC_ID =
  "Perkiraan biaya akhir (EAC) belum ditemukan pada dokumen periode berjalan";
const NO_EAC_ACTION =
  "Sertakan laporan realisasi biaya atau perkiraan biaya penyelesaian (EAC).";

// ---------------------------------------------------------------------------
// 1. Gap copy
// ---------------------------------------------------------------------------

test("both raw coverage sentences map to Indonesian dictionary copy", () => {
  assert.equal(gaps.gapReasonLabel(NO_COVERAGE), NO_COVERAGE_ID);
  assert.equal(gaps.gapReasonAction(NO_COVERAGE), NO_COVERAGE_ACTION);
  assert.equal(gaps.gapReasonLabel(NO_EAC), NO_EAC_ID);
  assert.equal(gaps.gapReasonAction(NO_EAC), NO_EAC_ACTION);
  assert.equal(gaps.localizeGapText(NO_COVERAGE), NO_COVERAGE_ID);
  assert.equal(gaps.localizeGapText(NO_EAC), NO_EAC_ID);
  for (const text of [NO_COVERAGE, NO_EAC]) {
    assert.notEqual(gaps.gapReasonLabel(text), gaps.FALLBACK_GAP_LABEL);
  }
});

test("a document-prefixed coverage sentence becomes a localized evidence group", () => {
  const summary = gaps.summarizeEvidenceExplanation(
    `01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx: ${NO_COVERAGE}`);
  assert.equal(summary.summary, null);
  assert.deepEqual(summary.groups, [{
    documentTitle: "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx",
    reason: NO_COVERAGE_ID,
    action: NO_COVERAGE_ACTION,
    count: 1,
  }]);
  assert.ok(summary.groups.every((group) => group.reason !== gaps.FALLBACK_GAP_LABEL));

  const eac = gaps.summarizeEvidenceExplanation(`Pengajuan Pembelian Hardware.xlsx: ${NO_EAC}`);
  assert.deepEqual(eac.groups, [{
    documentTitle: "Pengajuan Pembelian Hardware.xlsx",
    reason: NO_EAC_ID,
    action: NO_EAC_ACTION,
    count: 1,
  }]);
});

test("coverage gap text mixes document reasons and source-chunk reasons without fallback", () => {
  const summary = gaps.summarizeEvidenceExplanation(
    "No budget observations were found. Coverage gap: " +
    `A.xlsx: ${NO_EAC} ` +
    `B.xlsx: ${NO_COVERAGE} ` +
    "C.xlsx: Source chunks 3-3: A formula result in this source group is unavailable; " +
    "this group cannot prove that the domain has no value.");
  assert.notEqual(summary.summary, gaps.FALLBACK_GAP_LABEL);
  assert.deepEqual(summary.groups, [
    {
      documentTitle: "A.xlsx",
      reason: NO_EAC_ID,
      action: NO_EAC_ACTION,
      count: 1,
    },
    {
      documentTitle: "B.xlsx",
      reason: NO_COVERAGE_ID,
      action: NO_COVERAGE_ACTION,
      count: 1,
    },
    {
      documentTitle: "C.xlsx",
      reason: "Hasil rumus tidak tersedia",
      action: "Periksa nilai hasil perhitungan di lembar kerja asli.",
      count: 1,
    },
  ]);
  assert.ok(summary.groups.every((group) => group.reason !== gaps.FALLBACK_GAP_LABEL));
});

// ---------------------------------------------------------------------------
// 2. Risk coverage gaps: current decides, baseline RAB/Gantt does not
// ---------------------------------------------------------------------------

function coverageRow(overrides = {}) {
  return {
    domain: "risk",
    state: "processed",
    total_groups: 2,
    processed_groups: 2,
    reason: null,
    partial: false,
    ...overrides,
  };
}

function riskFinding(overrides = {}) {
  return {
    domain: "risk",
    condition: "needs_attention",
    severity: "warning",
    headline: "No uncontrolled high or critical risk was identified",
    explanation: "Risk register read from the weekly report.",
    requiredEvidence: [],
    confidence: "high",
    ...overrides,
  };
}

test("baseline RAB/Gantt without risk content does not downgrade an evaluated Risk", () => {
  for (const baselineRisk of [
    // A processed workbook that found no risk rows at all.
    coverageRow({ state: "absent", total_groups: 3, processed_groups: 3 }),
    // A selected workbook with no risk coverage record at all (the summary
    // folds a missing record into `unprocessed`).
    coverageRow({
      state: "unprocessed",
      total_groups: 0,
      processed_groups: 0,
      reason: "A selected source has no coverage record for this domain.",
    }),
  ]) {
    const [finding] = analysisPipeline.applyCoverageGaps(
      [riskFinding({ condition: "on_track", severity: "information" })],
      { baseline: { risk: baselineRisk }, current: { risk: coverageRow() } },
    );
    assert.equal(finding.condition, "on_track");
    assert.equal(finding.headline, "No uncontrolled high or critical risk was identified");
    assert.equal(finding.explanation, "Risk register read from the weekly report.");
    assert.doesNotMatch(finding.explanation, /Coverage gap/);

    // An already-negative risk finding keeps its condition; the baseline
    // absence must not even add a coverage-gap caveat.
    const [negative] = analysisPipeline.applyCoverageGaps(
      [riskFinding()],
      { baseline: { risk: baselineRisk }, current: { risk: coverageRow() } },
    );
    assert.equal(negative.condition, "needs_attention");
    assert.equal(negative.headline, "No uncontrolled high or critical risk was identified");
    assert.doesNotMatch(negative.explanation, /Coverage gap/);
  }
});

test("current risk coverage still fails closed when unprocessed", () => {
  for (const currentRisk of [
    coverageRow({
      state: "unprocessed",
      total_groups: 0,
      processed_groups: 0,
      reason: "A selected source has no coverage record for this domain.",
    }),
    coverageRow({ state: "ambiguous_conflicting", reason: "Sources disagree about the risk register." }),
    coverageRow({ state: "absent", total_groups: 2, processed_groups: 2 }),
  ]) {
    const [finding] = analysisPipeline.applyCoverageGaps(
      [riskFinding({ condition: "on_track", severity: "information" })],
      {
        baseline: { risk: coverageRow({ state: "absent", total_groups: 3, processed_groups: 3 }) },
        current: { risk: currentRisk },
      },
    );
    assert.equal(finding.condition, "more_evidence_required");
    assert.equal(
      finding.headline,
      "No uncontrolled high or critical risk was identified: coverage gap",
    );
    assert.match(finding.explanation, /Coverage gap: /);
    assert.ok(
      finding.requiredEvidence.includes("Complete current risk observation coverage"),
      `missing required evidence: ${JSON.stringify(finding.requiredEvidence)}`,
    );

    // A negative finding keeps its condition but is marked as a coverage gap.
    const [negative] = analysisPipeline.applyCoverageGaps(
      [riskFinding()],
      {
        baseline: { risk: coverageRow({ state: "absent", total_groups: 3, processed_groups: 3 }) },
        current: { risk: currentRisk },
      },
    );
    assert.equal(negative.condition, "needs_attention");
    assert.equal(negative.headline, "No uncontrolled high or critical risk was identified");
    assert.match(negative.explanation, /Coverage gap: /);
  }
});

test("the baseline exemption is risk-only: budget still fails closed on a baseline gap", () => {
  const [finding] = analysisPipeline.applyCoverageGaps(
    [riskFinding({
      domain: "budget",
      condition: "on_track",
      severity: "information",
      headline: "Committed cost is within the approved baseline (EAC not reported)",
    })],
    {
      baseline: { budget: coverageRow({ domain: "budget", state: "absent" }) },
      current: { budget: coverageRow({ domain: "budget" }) },
    },
  );
  assert.equal(finding.condition, "more_evidence_required");
  assert.match(finding.explanation, /Coverage gap: /);
});

// ---------------------------------------------------------------------------
// 3. Budget current carry-forward, against real migration SQL
// ---------------------------------------------------------------------------

const MINIMAL_SCHEMA = `
create table public.projects (id uuid primary key);
create table public.documents (
  id uuid primary key,
  project_id uuid not null references public.projects(id),
  title text,
  file_name text,
  document_date date,
  confirmed_document_date date,
  confirmed_document_type text,
  confirmed_evidence_role text,
  confirmed_reporting_period date,
  confirmed_workstream text,
  processing_status text not null default 'completed',
  content_hash text,
  assurance_observation_parser_version integer,
  assurance_observation_contract_version integer
);
create table public.assurance_observations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  document_id uuid not null,
  source_content_hash text,
  parser_version integer,
  contract_version integer,
  domain text,
  observation_type text,
  observation text,
  evidence_chunk_index integer,
  excerpt text,
  page_number integer,
  section_label text,
  source_location text
);
create table public.cost_observations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  document_id uuid not null,
  source_content_hash text,
  parser_version integer,
  contract_version integer,
  measure text,
  source_value text,
  normalized_amount numeric,
  currency text,
  scope_level text,
  scope_label text,
  scope_source_id uuid,
  scope_provenance text,
  wbs_code text,
  wbs_parent_code text,
  wbs_name text,
  scope_description text,
  period_label text,
  as_of_date date,
  status_label text,
  evidence_chunk_index integer,
  excerpt text,
  page_number integer,
  section_label text,
  source_location text,
  observation_fingerprint text
);
create table public.assurance_observation_coverage (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  document_id uuid not null,
  source_content_hash text,
  parser_version integer,
  contract_version integer,
  domain text,
  state text,
  total_groups integer default 0,
  processed_groups integer default 0,
  reason text
);
`;

function docker(args, options = {}) {
  return spawnSync("docker", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function extractCreateFunction(sqlText, functionName) {
  const re = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${functionName}\\(`);
  const found = re.exec(sqlText);
  assert.ok(found, `function public.${functionName} not found in migration SQL`);
  const end = sqlText.indexOf("\n$$;", found.index);
  assert.ok(end > 0, `function public.${functionName} has no terminating $$;`);
  return sqlText.slice(found.index, end + "\n$$;".length);
}

function waitForPostgres(container) {
  // The initdb entrypoint briefly starts a temporary server for its init step
  // and then restarts the real one, so one successful probe is not enough:
  // require two consecutive successful queries a moment apart.
  let streak = 0;
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const probe = docker([
      "exec", container, "psql", "-U", "postgres", "-qAt", "-d", "postgres", "-c", "select 1",
    ]);
    streak = probe.status === 0 ? streak + 1 : 0;
    if (streak >= 2) return true;
    const state = docker(["inspect", "-f", "{{.State.Running}} {{.State.ExitCode}}", container]).stdout.trim();
    if (state.startsWith("false")) {
      const logs = docker(["logs", container]);
      throw new Error(`container exited before readiness: ${logs.stdout || logs.stderr}`);
    }
    spawnSync("sleep", ["0.25"]);
  }
  return false;
}

// Seed one confirmed document. `cost` adds a cost observation; `progress` adds
// a progress observation; `coverage` adds per-domain coverage rows.
function seedDocument(psql, projectId, doc) {
  const id = randomUUID();
  const hash = `hash-${id}`;
  const statements = [
    `insert into public.documents (id, project_id, title, file_name, confirmed_evidence_role,
      confirmed_reporting_period, processing_status, content_hash,
      assurance_observation_parser_version, assurance_observation_contract_version)
      values ('${id}', '${projectId}', '${doc.title}', '${doc.title}.xlsx',
      '${doc.role}', date '${doc.period}', 'completed', '${hash}', 3, 2);`,
  ];
  if (doc.cost) {
    statements.push(`insert into public.cost_observations (project_id, document_id,
      source_content_hash, parser_version, contract_version, measure, source_value,
      normalized_amount, currency, scope_level)
      values ('${projectId}', '${id}', '${hash}', 3, 2, 'committed_cost',
      '{"amount":2500000000}', 2500000000, 'IDR', 'project');`);
  }
  if (doc.progress ?? true) {
    statements.push(`insert into public.assurance_observations (project_id, document_id,
      source_content_hash, parser_version, contract_version, domain, observation_type,
      observation, evidence_chunk_index, excerpt)
      values ('${projectId}', '${id}', '${hash}', 3, 2, 'progress', 'progress',
      '{"percent_complete":0.5}', 1, 'progress row');`);
  }
  for (const coverage of doc.coverage ?? []) {
    statements.push(`insert into public.assurance_observation_coverage (project_id, document_id,
      source_content_hash, parser_version, contract_version, domain, state, total_groups,
      processed_groups, reason)
      values ('${projectId}', '${id}', '${hash}', 3, 2, '${coverage.domain}', '${coverage.state}',
      ${coverage.totalGroups ?? 1}, ${coverage.processedGroups ?? (coverage.state === "processed" ? 1 : 0)},
      ${coverage.reason ? `'${coverage.reason}'` : "null"});`);
  }
  psql(statements.join("\n"));
  return id;
}

function evidence(psql, projectId, cutoff) {
  return JSON.parse(psql(
    `select public.assurance_assessment_evidence('${projectId}', date '${cutoff}');`,
  ));
}

function supersededIds(result) {
  return result.gaps
    .filter((gap) => gap.reason === "superseded_by_newer_confirmed_period")
    .map((gap) => gap.document_id)
    .sort();
}

test("assurance_assessment_evidence carries the latest cost-bearing current period forward", async (t) => {
  if (docker(["info"]).status !== 0) {
    t.skip("docker daemon unavailable");
    return;
  }
  const container = `t10-pg-test-${randomUUID().slice(0, 8)}`;
  const started = docker([
    "run", "-d", "--name", container,
    "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_USER=postgres",
    "postgres:16-alpine",
  ]);
  if (started.status !== 0) {
    t.skip(`postgres container unavailable: ${started.stderr || started.stdout}`);
    return;
  }
  const psql = (sql) => {
    const result = docker([
      "exec", "-i", container, "psql", "-U", "postgres",
      "-v", "ON_ERROR_STOP=1", "-qAt", "-d", "postgres",
    ], { input: sql });
    assert.equal(result.status, 0, `psql failed: ${result.stderr || result.stdout}`);
    return result.stdout.trim();
  };

  try {
    assert.ok(waitForPostgres(container), "disposable postgres did not become ready");
    psql("create role anon nologin; create role authenticated nologin; create role service_role nologin;");
    psql(MINIMAL_SCHEMA);
    psql(extractCreateFunction(
      readFileSync(carryForwardMigrationPath, "utf8"),
      "assurance_assessment_evidence",
    ));

    // Project A: the newest current period (2026-10-30) has progress-only
    // weekly reports; the procurement request at 2026-10-16 carries the only
    // current cost. The 2026-10-23 weekly report has no cost and must stay
    // superseded.
    const projectA = randomUUID();
    psql(`insert into public.projects (id) values ('${projectA}');`);
    const pengajuan = seedDocument(psql, projectA, {
      title: "Pengajuan Pembelian Hardware",
      role: "current",
      period: "2026-10-16",
      cost: true,
      coverage: [{ domain: "budget", state: "processed" }],
    });
    const sb01Earlier = seedDocument(psql, projectA, {
      title: "SB01 Weekly 2026-10-16",
      role: "current",
      period: "2026-10-16",
      cost: false,
      coverage: [{ domain: "budget", state: "absent", totalGroups: 3 }],
    });
    const sb01Progress = seedDocument(psql, projectA, {
      title: "SB01 Weekly 2026-10-23",
      role: "current",
      period: "2026-10-23",
      cost: false,
      coverage: [{ domain: "budget", state: "absent", totalGroups: 3 }],
    });
    const sb01Latest = seedDocument(psql, projectA, {
      title: "SB01 Weekly 2026-10-30",
      role: "current",
      period: "2026-10-30",
      cost: false,
      coverage: [
        { domain: "budget", state: "absent", totalGroups: 3 },
        { domain: "risk", state: "processed", totalGroups: 37, processedGroups: 37 },
      ],
    });
    const sb02Latest = seedDocument(psql, projectA, {
      title: "SB02 Weekly 2026-10-30",
      role: "current",
      period: "2026-10-30",
      cost: false,
      coverage: [
        { domain: "budget", state: "absent", totalGroups: 3 },
        { domain: "risk", state: "processed", totalGroups: 33, processedGroups: 33 },
      ],
    });

    const carried = evidence(psql, projectA, "2026-10-30");
    assert.deepEqual(
      carried.sources.map((source) => source.document_id).sort(),
      [pengajuan, sb01Latest, sb02Latest].sort(),
      "the 2026-10-30 weekly reports and the carried 2026-10-16 cost request are selected",
    );
    const carriedCost = carried.sources.find((source) => source.document_id === pengajuan);
    assert.equal(carriedCost.period, "2026-10-16");
    assert.equal(carriedCost.role, "current");
    assert.equal(carriedCost.cost_observations.length, 1);
    assert.deepEqual(
      supersededIds(carried),
      [sb01Earlier, sb01Progress].sort(),
      "only the cost-less earlier current documents are superseded",
    );
    assert.ok(
      !carried.gaps.some((gap) => gap.reason === "superseded_by_newer_confirmed_period"
        && gap.document_id === pengajuan),
      "the carried cost source is not reported as superseded",
    );

    // Project B: the newest current period does contain cost evidence, so the
    // older cost document is still superseded exactly as before.
    const projectB = randomUUID();
    psql(`insert into public.projects (id) values ('${projectB}');`);
    const oldCost = seedDocument(psql, projectB, {
      title: "Pengajuan Pembelian Hardware",
      role: "current",
      period: "2026-10-16",
      cost: true,
      coverage: [{ domain: "budget", state: "processed" }],
    });
    const latestCost = seedDocument(psql, projectB, {
      title: "SB01 Weekly 2026-10-30",
      role: "current",
      period: "2026-10-30",
      cost: true,
      coverage: [{ domain: "budget", state: "processed" }],
    });

    const superseded = evidence(psql, projectB, "2026-10-30");
    assert.deepEqual(
      superseded.sources.map((source) => source.document_id),
      [latestCost],
      "no carry-forward when the newest current period already has cost evidence",
    );
    assert.deepEqual(supersededIds(superseded), [oldCost]);
  } finally {
    const removed = docker(["rm", "-f", container]);
    assert.equal(removed.status, 0, `docker rm -f failed: ${removed.stderr || removed.stdout}`);
    const remaining = docker(["ps", "-a", "--filter", `name=^${container}$`, "-q"]).stdout.trim();
    assert.equal(remaining, "", `disposable container still present: ${remaining}`);
    console.log(`disposable container ${container} removed`);
  }
});
