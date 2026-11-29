// T01 — 2-subsystem fixture pack (SB01 + SB02) & blocking-only snapshot
// `complete` rule.
//
// Three layers of verification:
// 1. Fixture pack integrity: every file listed in expected-2sub.json exists,
//    every workbook parses cleanly through the production parser, and no
//    formula cell is left without a usable cached value under the same
//    predicate process-document.ts uses to emit "Formula results are
//    unavailable" (bad cache status that is not a guarded blank).
// 2. Parser × expected-2sub.json end-to-end: the current week's row in every
//    session workbook reproduces the pack's expected planned/actual/variance/
//    RAG and cut-off through real parser provenance.
// 3. The SQL `complete` rule: static assertions on the migration plus a
//    behavioural suite that runs the real assurance_assessment_evidence and
//    publish_assurance_assessment_snapshot functions from the migration files
//    in a disposable postgres:16-alpine container (never the development
//    database). Informational-only gaps (evidence_role_supporting,
//    superseded_by_newer_confirmed_period, reporting_period_not_confirmed on
//    a supporting document) must not block `complete`; missing baseline or
//    current evidence, an unconfirmed period on a non-supporting document,
//    unprocessed coverage, and more_evidence_required must still force
//    `partial`.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { loadWorkerModules } from "./helpers/worker-modules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const packRoot = join(repoRoot, "demo-evidence-fixtures", "smart-building-itb-2sub");
const expectations = JSON.parse(readFileSync(join(packRoot, "expected-2sub.json"), "utf8"));
const blockingMigrationPath = join(
  repoRoot, "supabase", "migrations", "202611290001_snapshot_complete_blocking_gaps.sql");
const queueMigrationPath = join(
  repoRoot, "supabase", "migrations", "202611050008_automatic_assessment_queue.sql");

const UNAVAILABLE_FORMULA_STATUSES = ["missing_cache", "cached_empty", "cached_error", "unknown"];
const CUTOFF = "2026-10-16";

// Shared parse state: workbooks are parsed once and reused by every layer.
let parseDocumentBuffer;
let isGuardedBlankFormulaCell;
const parses = new Map(); // pack-relative .xlsx path -> ParseResult

function packFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(packRoot, path));
    }
  };
  walk(packRoot);
  return out.sort();
}

function indexWorkbook(parsed) {
  const cells = new Map();
  const formulas = new Map();
  for (const chunk of parsed.chunks) {
    for (const ref of chunk.sourceReferences ?? []) {
      for (const cell of ref.rowCells ?? []) {
        const key = `${cell.sheetName}!${cell.cell}`;
        if (!cells.has(key)) cells.set(key, cell);
      }
    }
    for (const formula of chunk.formulaCells ?? []) {
      const key = `${formula.sheetName}!${formula.cellReference}`;
      if (!formulas.has(key)) formulas.set(key, formula);
    }
  }
  return { cells, formulas };
}

function unresolvedFormulaCells(parsed) {
  return parsed.chunks.flatMap((chunk) =>
    (chunk.formulaCells ?? []).filter(
      (cell) =>
        UNAVAILABLE_FORMULA_STATUSES.includes(cell.formulaCacheStatus) &&
        !isGuardedBlankFormulaCell(chunk, cell, parsed.chunks),
    ));
}

before(async () => {
  const modules = await loadWorkerModules();
  parseDocumentBuffer = modules.parseDocumentBuffer;
  isGuardedBlankFormulaCell = modules.extraction.isGuardedBlankFormulaCell;
  for (const file of expectations.files.filter((file) => file.endsWith(".xlsx"))) {
    const buffer = readFileSync(join(packRoot, file));
    parses.set(file, await parseDocumentBuffer(
      file.split("/").pop(),
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    ));
  }
});

// ---------------------------------------------------------------------------
// Layer 1: fixture pack integrity
// ---------------------------------------------------------------------------

test("2sub pack inventory: 0 file missing, no stray workbook", () => {
  const expected = expectations.files;
  assert.equal(expected.length, 16, "pack must list exactly 12 xlsx + 4 MoM files");
  const onDisk = packFiles();
  for (const file of expected) {
    assert.ok(existsSync(join(packRoot, file)), `missing expected file: ${file}`);
  }
  const allowed = new Set([...expected, "README.md", "expected-2sub.json"]);
  const strays = onDisk.filter((file) => !allowed.has(file));
  assert.deepEqual(strays, [], "unexpected stray files in the pack");
  assert.equal(expected.filter((f) => f.endsWith(".xlsx")).length, 12);
  assert.equal(expected.filter((f) => f.endsWith(".docx")).length, 4);
  // Scope guard: only SB01 and SB02 weekly reports are in the pack.
  const sessionReports = expected.filter((f) => f.includes("_Weekly.xlsx"));
  assert.equal(sessionReports.length, 8);
  for (const file of sessionReports) {
    assert.ok(/0[12]_/.test(file.split("/").pop()), `out-of-scope weekly report: ${file}`);
  }
});

test("2sub pack MoM files exist and parse cleanly as docx", async () => {
  const momFiles = expectations.files.filter((f) => f.endsWith(".docx"));
  assert.equal(momFiles.length, 4);
  for (const file of momFiles) {
    const buffer = readFileSync(join(packRoot, file));
    const parsed = await parseDocumentBuffer(
      file.split("/").pop(),
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    );
    assert.equal(parsed.ok, true, `${file} must parse: ${parsed.errorCode ?? ""}`);
  }
});

test("every 2sub workbook parses with 0 unresolved formula caches", () => {
  assert.equal(parses.size, 12, "all 12 workbooks parsed");
  for (const [file, parsed] of parses) {
    assert.equal(parsed.ok, true, `${file} must parse: ${parsed.errorCode ?? ""}`);
    const unresolved = unresolvedFormulaCells(parsed);
    assert.deepEqual(
      unresolved.map((cell) => `${cell.sheetName}!${cell.cellReference} (${cell.formulaCacheStatus})`),
      [],
      `${file} has formula cells without a usable cached value`,
    );
  }
});

test("weekly workbooks keep guarded blanks as intentionally empty cells", () => {
  // The audited ingest blocker was never missing <v> nodes; it is the
  // empty-string results of IF(...,"") templates. The pack keeps them and the
  // pipeline treats them as guarded blanks — assert the classification really
  // covers every cached_empty cell so no weekly file can regress into
  // "Formula results are unavailable".
  for (const [file, parsed] of parses) {
    if (!file.includes("_Weekly.xlsx")) continue;
    const formulaCells = parsed.chunks.flatMap((chunk) => chunk.formulaCells ?? []);
    const cachedEmpty = formulaCells.filter((cell) => cell.formulaCacheStatus === "cached_empty");
    const guarded = cachedEmpty.filter((cell) =>
      isGuardedBlankFormulaCell(
        parsed.chunks.find((chunk) => (chunk.formulaCells ?? []).includes(cell)) ?? parsed.chunks[0],
        cell,
        parsed.chunks,
      ));
    assert.ok(cachedEmpty.length > 0, `${file} should keep its guarded blank template cells`);
    assert.equal(guarded.length, cachedEmpty.length, `${file} has an unguarded cached_empty cell`);
  }
});

// ---------------------------------------------------------------------------
// Layer 2: parser × expected-2sub.json end-to-end
// ---------------------------------------------------------------------------

for (const session of expectations.sessions) {
  for (const [code, expected] of Object.entries(session.components)) {
    test(`parser reproduces ${code} ${session.session} (planned/actual/variance/RAG/cut-off)`, () => {
      const parsed = parses.get(`sessions/${session.session}/${expected.report_file}`);
      assert.ok(parsed?.ok, "workbook must be parsed");
      const { cells, formulas } = indexWorkbook(parsed);
      const row = 3 + session.week; // W1 starts at row 4 of the Weekly Report sheet
      const sheet = "Weekly Report";
      const cutOffCell = cells.get(`${sheet}!B${row}`);
      assert.equal(cutOffCell?.dateIso, session.cut_off, "current-week cut-off date");
      const planned = cells.get(`${sheet}!C${row}`);
      const actual = cells.get(`${sheet}!D${row}`);
      assert.ok(planned && actual, "planned/actual cells must surface through provenance");
      assert.ok(
        Math.abs(Number(planned.rawValue) - expected.planned_percent) < 1e-6,
        `planned: ${planned.rawValue} != ${expected.planned_percent}`,
      );
      assert.ok(
        Math.abs(Number(actual.rawValue) - expected.actual_percent) < 1e-6,
        `actual: ${actual.rawValue} != ${expected.actual_percent}`,
      );
      const variance = formulas.get(`${sheet}!E${row}`);
      const rag = formulas.get(`${sheet}!F${row}`);
      assert.equal(variance?.formulaCacheStatus, "cached_value", "variance must carry a cached result");
      assert.ok(
        Math.abs(Number(variance.formulaCacheRaw) - expected.variance_percent) < 1e-6,
        `variance: ${variance.formulaCacheRaw} != ${expected.variance_percent}`,
      );
      assert.equal(rag?.formulaCacheStatus, "cached_value", "RAG must carry a cached result");
      assert.equal(rag.formulaCacheRaw, expected.rag, "RAG value");
    });
  }
}

// ---------------------------------------------------------------------------
// Layer 3: the blocking-only snapshot `complete` rule
// ---------------------------------------------------------------------------

test("migration keeps the exact signature, SECURITY DEFINER, search_path, and grants", () => {
  const sql = readFileSync(blockingMigrationPath, "utf8");
  assert.match(sql, /create or replace function public\.publish_assurance_assessment_snapshot\(/);
  assert.match(sql, /p_job_id uuid,\s*p_claim_token uuid,\s*p_generation bigint,\s*p_findings jsonb,\s*p_actions jsonb default '\[\]'::jsonb,\s*p_metadata jsonb default '\{\}'::jsonb/);
  assert.match(sql, /returns jsonb language plpgsql security definer set search_path = '' as \$\$/);
  assert.match(sql, /revoke all on function public\.publish_assurance_assessment_snapshot\(uuid, uuid, bigint, jsonb, jsonb, jsonb\)/);
  assert.match(sql, /grant execute on function public\.publish_assurance_assessment_snapshot\(uuid, uuid, bigint, jsonb, jsonb, jsonb\)\s*to service_role/);
});

test("migration excludes informational-only gaps from blocking complete", () => {
  const sql = readFileSync(blockingMigrationPath, "utf8");
  // The old rule — any gap at all blocks — must be gone.
  assert.equal(
    /jsonb_array_length\(coalesce\(evidence->'gaps'/.test(sql),
    false,
    "the old any-gap-blocks check must be replaced",
  );
  // Blocking-only rule: informational reasons excluded …
  assert.match(sql, /value->>'reason' is distinct from 'evidence_role_supporting'/);
  assert.match(sql, /value->>'reason' is distinct from 'superseded_by_newer_confirmed_period'/);
  // … including reporting_period_not_confirmed on supporting documents …
  assert.match(sql, /not \(\s*value->>'reason' = 'reporting_period_not_confirmed'\s*and value->>'role' = 'supporting'\s*\)/);
  // … while coverage_complete and more_evidence_required stay enforced.
  assert.match(sql, /coverage_complete\s*:=\s*not exists/);
  assert.match(sql, /where value->>'condition' = 'more_evidence_required'/);
});

test("upstream evidence function still emits the informational gap reasons", () => {
  const sql = readFileSync(queueMigrationPath, "utf8");
  for (const reason of [
    "evidence_role_supporting",
    "superseded_by_newer_confirmed_period",
    "reporting_period_not_confirmed",
    "requires_review_without_current_coverage",
  ]) {
    assert.ok(sql.includes(`'${reason}'`), `queue migration must emit ${reason}`);
  }
  // baseline/current role gaps are built dynamically per role.
  assert.match(sql, /missing\.role \|\| '_evidence_not_confirmed'/);
});

// Behavioural suite: the real migration SQL runs against a disposable
// postgres:16-alpine container seeded with the minimal schema the functions
// touch. The development database is never touched.
const sqlSuite = { ready: false, reason: null, container: null };

function docker(args, { input } = {}) {
  const result = spawnSync("docker", args, { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(" ")} failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function extractCreateFunction(sqlText, functionName) {
  const re = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${functionName}\\(`);
  const found = re.exec(sqlText);
  assert.ok(found, `function public.${functionName} not found in migration SQL`);
  const end = sqlText.indexOf("\n$$;", found.index);
  assert.ok(end > 0, `function public.${functionName} has no terminating $$;`);
  return sqlText.slice(found.index, end + "\n$$;".length);
}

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
create table public.assurance_assessment_jobs (
  id uuid primary key,
  project_id uuid not null,
  cutoff date not null,
  generation bigint not null default 1,
  status text not null default 'queued',
  claim_token uuid,
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  available_at timestamptz,
  last_error text,
  updated_at timestamptz default now(),
  attempt_count integer not null default 0,
  max_attempts integer not null default 3,
  reason text,
  claimed_fingerprint text,
  claimed_reference_fingerprint text,
  published_generation bigint
);
create table public.assurance_assessment_snapshots (
  id uuid primary key,
  project_id uuid not null,
  cutoff date not null,
  generation bigint not null,
  status text not null,
  job_id uuid,
  attempt_id uuid,
  fingerprint text,
  reference_fingerprint text,
  source_versions jsonb,
  evidence_gaps jsonb,
  coverage jsonb,
  findings jsonb,
  actions jsonb,
  metadata jsonb,
  superseded_at timestamptz,
  superseded_by uuid
);
`;

function psql(sql) {
  const out = docker(
    ["exec", "-i", sqlSuite.container, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt", "-d", "postgres"],
    { input: sql },
  );
  return out.trim();
}

function seedDocument(projectId, doc) {
  const id = randomUUID();
  const hash = `hash-${id}`;
  const statements = [
    `insert into public.documents (id, project_id, title, file_name, confirmed_evidence_role,
      confirmed_reporting_period, processing_status, content_hash,
      assurance_observation_parser_version, assurance_observation_contract_version)
      values ('${id}', '${projectId}', '${doc.title}', '${doc.title}.xlsx', ${doc.role ? `'${doc.role}'` : "null"},
      ${doc.period ? `date '${doc.period}'` : "null"}, '${doc.status ?? "completed"}', '${hash}', 3, 2);`,
    `insert into public.cost_observations (project_id, document_id, source_content_hash,
      parser_version, contract_version, measure, source_value, normalized_amount, currency)
      values ('${projectId}', '${id}', '${hash}', 3, 2, 'schedule_progress',
      '{"percent_complete":0.5}', 0, 'IDR');`,
  ];
  for (const domain of doc.coverageDomains ?? []) {
    statements.push(`insert into public.assurance_observation_coverage (project_id, document_id,
      source_content_hash, parser_version, contract_version, domain, state, total_groups, processed_groups)
      values ('${projectId}', '${id}', '${hash}', 3, 2, '${domain}', '${doc.coverageState ?? "processed"}', 1,
      ${doc.coverageState === "processed" ? 1 : 0});`);
  }
  psql(statements.join("\n"));
  return id;
}

// Standard 2-subsystem-style evidence: a confirmed baseline, the newest
// confirmed weekly current report, the previous superseded weekly report, and
// a supporting MoM without a reporting period.
function seedProject(options = {}) {
  const projectId = randomUUID();
  psql(`insert into public.projects (id) values ('${projectId}');`);
  if (options.baseline ?? true) {
    seedDocument(projectId, {
      title: "Spesifikasi Teknis (baseline)",
      role: "baseline",
      period: options.baselinePeriod === undefined ? "2026-09-18" : options.baselinePeriod,
      coverageDomains: ["budget", "schedule", "progress", "risk"],
      coverageState: options.baselineCoverageState ?? "processed",
    });
  }
  if (options.oldCurrent ?? true) {
    seedDocument(projectId, {
      title: "01_Alarm_Weekly w4 (superseded)",
      role: "current",
      period: "2026-10-09",
    });
  }
  if (options.current ?? true) {
    seedDocument(projectId, {
      title: "01_Alarm_Weekly w5 (current)",
      role: "current",
      period: options.currentPeriod ?? "2026-10-16",
      coverageDomains: ["budget", "schedule", "progress", "risk"],
      coverageState: options.currentCoverageState ?? "processed",
    });
  }
  if (options.supporting ?? true) {
    seedDocument(projectId, { title: "MoM Diskusi Teknis (supporting)", role: "supporting", period: null });
  }
  if (options.needsReviewStray) {
    seedDocument(projectId, {
      title: "02_Kamera_Weekly needs_review",
      role: "current",
      period: "2026-10-12",
      status: "needs_review",
    });
  }
  return projectId;
}

const DEFAULT_FINDINGS = [
  { domain: "budget", condition: "ok" },
  { domain: "schedule", condition: "ok" },
  { domain: "risk", condition: "ok" },
];

function publishProject(projectId, { findings = DEFAULT_FINDINGS } = {}) {
  const fingerprint = psql(
    `select public.assurance_assessment_evidence('${projectId}', date '${CUTOFF}')->>'fingerprint';`,
  );
  assert.ok(fingerprint, "evidence function must return a fingerprint");
  const jobId = randomUUID();
  const token = randomUUID();
  psql(`insert into public.assurance_assessment_jobs (id, project_id, cutoff, generation, status,
      claim_token, claimed_at, lease_expires_at, available_at, attempt_count, max_attempts, reason,
      claimed_fingerprint, updated_at)
      values ('${jobId}', '${projectId}', date '${CUTOFF}', 1, 'processing', '${token}', now(),
      now() + interval '10 minutes', now(), 1, 3, 'integration-test', '${fingerprint}', now());`);
  const result = JSON.parse(psql(
    `select public.publish_assurance_assessment_snapshot('${jobId}', '${token}', 1, $json$${JSON.stringify(findings)}$json$);`,
  ));
  assert.equal(result.status, "published", `publication failed: ${JSON.stringify(result)}`);
  const snapshot = JSON.parse(psql(
    `select jsonb_build_object('id', id, 'status', status, 'evidence_gaps', evidence_gaps,
      'metadata', metadata) from public.assurance_assessment_snapshots where id = '${result.snapshot_id}';`,
  ));
  return { result, snapshot };
}

function gapReasons(snapshot) {
  return snapshot.evidence_gaps.map((gap) => gap.reason);
}

before(async () => {
  if (spawnSync("docker", ["info"], { encoding: "utf8" }).status !== 0) {
    sqlSuite.reason = "docker daemon unavailable";
    return;
  }
  sqlSuite.container = `zx-t01-sql-${randomUUID().slice(0, 8)}`;
  try {
    const image = spawnSync("docker", ["image", "inspect", "postgres:16-alpine"], { encoding: "utf8" });
    if (image.status !== 0) {
      docker(["pull", "postgres:16-alpine"]);
    }
    docker([
      "run", "-d", "--rm", "--name", sqlSuite.container,
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_USER=postgres",
      "postgres:16-alpine",
    ]);
    let ready = false;
    for (let i = 0; i < 120 && !ready; i += 1) {
      const probe = spawnSync(
        "docker", ["exec", sqlSuite.container, "pg_isready", "-U", "postgres", "-d", "postgres"],
        { encoding: "utf8" },
      );
      ready = probe.status === 0;
      if (!ready) {
        // Fail fast when the entrypoint exited instead of waiting out the
        // whole readiness window.
        const state = spawnSync(
          "docker", ["inspect", "-f", "{{.State.Running}} {{.State.ExitCode}}", sqlSuite.container],
          { encoding: "utf8" },
        ).stdout.trim();
        if (state.startsWith("false")) {
          const logs = spawnSync("docker", ["logs", sqlSuite.container], { encoding: "utf8" });
          throw new Error(`container exited before readiness: ${logs.stdout || logs.stderr}`);
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
      }
    }
    assert.ok(ready, "disposable postgres container did not become ready in time");
    psql("create role anon nologin; create role authenticated nologin; create role service_role nologin;");
    psql(MINIMAL_SCHEMA);
    // Real evidence function from the queue migration; the publish function
    // (and its grants) come from the blocking-gaps migration under test.
    psql(extractCreateFunction(readFileSync(queueMigrationPath, "utf8"), "assurance_assessment_evidence"));
    psql(readFileSync(blockingMigrationPath, "utf8"));
    sqlSuite.ready = true;
  } catch (error) {
    sqlSuite.reason = `disposable postgres setup failed: ${error.message}`;
    if (sqlSuite.container) {
      spawnSync("docker", ["rm", "-f", sqlSuite.container], { encoding: "utf8" });
      sqlSuite.container = null;
    }
  }
});

after(() => {
  if (sqlSuite.container) {
    spawnSync("docker", ["rm", "-f", sqlSuite.container], { encoding: "utf8" });
    sqlSuite.container = null;
  }
});

function withSqlSuite(testFn) {
  return async (t) => {
    if (!sqlSuite.ready) {
      t.skip(sqlSuite.reason ?? "disposable postgres unavailable");
      return;
    }
    await testFn();
  };
}

test(
  "informational-only gaps publish a complete snapshot",
  withSqlSuite(() => {
    const projectId = seedProject();
    const { result, snapshot } = publishProject(projectId);
    // The evidence genuinely carries gaps — under the previous rule this
    // snapshot could never be complete.
    assert.equal(gapReasons(snapshot).length, 3);
    assert.deepEqual(
      gapReasons(snapshot).sort(),
      ["evidence_role_supporting", "reporting_period_not_confirmed", "superseded_by_newer_confirmed_period"],
    );
    const supportingPeriodGap = snapshot.evidence_gaps.find(
      (gap) => gap.reason === "reporting_period_not_confirmed",
    );
    assert.equal(supportingPeriodGap.role, "supporting", "the unconfirmed period belongs to the MoM");
    assert.equal(result.snapshot_status, "complete");
    assert.equal(snapshot.status, "complete");
    assert.equal(snapshot.metadata.published_status, "complete");
    // Informational gaps stay recorded on the snapshot, never silently dropped.
    assert.equal(snapshot.evidence_gaps.length, 3);
  }),
);

test(
  "missing baseline evidence still forces partial",
  withSqlSuite(() => {
    const projectId = seedProject({ baseline: false });
    const { result, snapshot } = publishProject(projectId);
    assert.equal(result.snapshot_status, "partial");
    assert.equal(snapshot.status, "partial");
    assert.ok(gapReasons(snapshot).includes("baseline_evidence_not_confirmed"));
  }),
);

test(
  "missing current evidence still forces partial",
  withSqlSuite(() => {
    const projectId = seedProject({ current: false, oldCurrent: false });
    const { result, snapshot } = publishProject(projectId);
    assert.equal(result.snapshot_status, "partial");
    assert.equal(snapshot.status, "partial");
    assert.ok(gapReasons(snapshot).includes("current_evidence_not_confirmed"));
  }),
);

test(
  "unconfirmed reporting period on a non-supporting document still forces partial",
  withSqlSuite(() => {
    const projectId = seedProject({ baselinePeriod: null });
    const { result, snapshot } = publishProject(projectId);
    assert.equal(result.snapshot_status, "partial");
    assert.equal(snapshot.status, "partial");
    const periodGap = snapshot.evidence_gaps.find(
      (gap) => gap.reason === "reporting_period_not_confirmed" && gap.role === "baseline",
    );
    assert.ok(periodGap, "reporting_period_not_confirmed on the non-supporting document must be recorded");
    assert.ok(gapReasons(snapshot).includes("baseline_evidence_not_confirmed"));
  }),
);

test(
  "unprocessed coverage still forces partial even with only informational gaps",
  withSqlSuite(() => {
    const projectId = seedProject({ currentCoverageState: "unprocessed" });
    const { result, snapshot } = publishProject(projectId);
    assert.equal(result.snapshot_status, "partial");
    assert.equal(snapshot.status, "partial");
    assert.equal(snapshot.metadata.coverage_complete, false);
    // No blocking gap exists: the coverage check alone must downgrade this.
    const blockingReasons = gapReasons(snapshot).filter(
      (reason) => !["evidence_role_supporting", "superseded_by_newer_confirmed_period", "reporting_period_not_confirmed"].includes(reason),
    );
    assert.deepEqual(blockingReasons, []);
  }),
);

test(
  "more_evidence_required finding still forces partial",
  withSqlSuite(() => {
    const projectId = seedProject();
    const findings = [
      { domain: "budget", condition: "more_evidence_required" },
      { domain: "schedule", condition: "ok" },
      { domain: "risk", condition: "ok" },
    ];
    const { result, snapshot } = publishProject(projectId, { findings });
    assert.equal(result.snapshot_status, "partial");
    assert.equal(snapshot.status, "partial");
    assert.equal(gapReasons(snapshot).length, 3);
  }),
);

test(
  "requires_review_without_current_coverage still forces partial",
  withSqlSuite(() => {
    const projectId = seedProject({ needsReviewStray: true });
    const { result, snapshot } = publishProject(projectId);
    assert.equal(result.snapshot_status, "partial");
    assert.equal(snapshot.status, "partial");
    assert.ok(gapReasons(snapshot).includes("requires_review_without_current_coverage"));
  }),
);
