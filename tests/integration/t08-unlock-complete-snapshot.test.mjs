// T08 — unlock an honest `complete` snapshot.
//
// Four root causes proved by a live SCCIC LLM end-to-end run:
// 1. The snapshot `complete` rule required every source document to process
//    all four domains, so a weekly report with `budget = absent` and an RAB
//    with `risk = absent` could never publish `complete`.
// 2. Cost amounts rendered as formula text (`(stored cached result: N)`) and
//    blank sheet currencies left `normalized_amount`/`currency` null, and
//    workbook GRAND TOTAL / purchase-request TOTAL rows were never extracted
//    deterministically.
// 3. Minor excluded LLM risk rows downgraded `risk` coverage to `unprocessed`
//    even when provenance-verified risk snapshots existed.
// 4. An approved S-Curve + progress RAG rule could not assess `schedule`
//    without a per-milestone forecast date.
//
// Every fail-closed behavior stays: a domain absent across ALL sources, any
// unprocessed/ambiguous source, an unusable formula, and a missing approved
// rule still block `complete` or force `more_evidence_required`.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import net from "node:net";

import { loadWorkerModules } from "./helpers/worker-modules.mjs";
import { parsePromptSourceReferences } from "./helpers/prompt-references.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const fixtureRoot = join(repoRoot, "demo-evidence-fixtures", "smart-building-itb-2sub", "00_baseline");
const migrationPath = join(
  repoRoot, "supabase", "migrations", "202611300001_aggregate_domain_coverage_complete.sql");
const queueMigrationPath = join(
  repoRoot, "supabase", "migrations", "202611050008_automatic_assessment_queue.sql");
const CUTOFF = "2026-10-16";
const DIM = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"];

// ---------------------------------------------------------------------------
// Migration shape: signature, security, grants, aggregate rule
// ---------------------------------------------------------------------------

test("migration keeps the exact signature, SECURITY DEFINER, search_path, and grants", () => {
  const sql = readFileSync(migrationPath, "utf8");
  assert.match(sql, /create or replace function public\.publish_assurance_assessment_snapshot\(/);
  assert.match(
    sql,
    /p_job_id uuid,\s*p_claim_token uuid,\s*p_generation bigint,\s*p_findings jsonb,\s*p_actions jsonb default '\[\]'::jsonb,\s*p_metadata jsonb default '\{\}'::jsonb/,
  );
  assert.match(sql, /returns jsonb language plpgsql security definer set search_path = '' as \$\$/);
  assert.match(
    sql,
    /revoke all on function public\.publish_assurance_assessment_snapshot\(uuid, uuid, bigint, jsonb, jsonb, jsonb\)/,
  );
  assert.match(
    sql,
    /grant execute on function public\.publish_assurance_assessment_snapshot\(uuid, uuid, bigint, jsonb, jsonb, jsonb\)\s*to service_role/,
  );
});

test("migration replaces per-document all-domain coverage with an aggregate per-domain rule", () => {
  const sql = readFileSync(migrationPath, "utf8");
  // The old per-source × all-domains requirement is gone.
  assert.equal(
    /cross join unnest\(array\['budget', 'schedule', 'progress', 'risk'\]::text\[\]\)/.test(sql),
    false,
    "the old per-document all-four-domains rule must be replaced",
  );
  // Every domain needs at least one processed source …
  assert.match(sql, /unnest\(array\['budget', 'schedule', 'progress', 'risk'\]::text\[\]\) as domain_row\(name\)/);
  assert.match(sql, /where coverage_row->>'domain' = domain_row\.name\s*and coverage_row->>'state' = 'processed'/);
  // … no source may report it unprocessed or conflicting, and a missing
  // coverage record still fails closed.
  assert.match(sql, /coverage_row->>'state' in \('unprocessed', 'ambiguous_conflicting'\)/);
  assert.match(sql, /jsonb_typeof\(coalesce\(value->'assurance_observation_coverage', 'null'::jsonb\)\)\s*is distinct from 'array'/);
  // The T01 blocking-only gap filter and the more_evidence_required check stay.
  assert.match(sql, /value->>'reason' is distinct from 'evidence_role_supporting'/);
  assert.match(sql, /value->>'reason' is distinct from 'superseded_by_newer_confirmed_period'/);
  assert.match(sql, /where value->>'condition' = 'more_evidence_required'/);
});

// ---------------------------------------------------------------------------
// Live SQL behaviour in a disposable postgres:16-alpine container
// ---------------------------------------------------------------------------

const sqlSuite = { ready: false, reason: null, container: null, port: null };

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
  return docker(
    ["exec", "-i", sqlSuite.container, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt", "-d", "postgres"],
    { input: sql },
  ).trim();
}

// The 4-domain coverage map is exact per file: a domain the file does not
// speak for is seeded as `absent`, exactly what a real weekly report or RAB
// publishes.
function seedDocument(projectId, doc) {
  const id = randomUUID();
  const hash = `hash-${id}`;
  const statements = [
    `insert into public.documents (id, project_id, title, file_name, confirmed_evidence_role,
      confirmed_reporting_period, processing_status, content_hash,
      assurance_observation_parser_version, assurance_observation_contract_version)
      values ('${id}', '${projectId}', '${doc.title}', '${doc.title}.xlsx', ${doc.role ? `'${doc.role}'` : "null"},
      ${doc.period ? `date '${doc.period}'` : "null"}, 'completed', '${hash}', 3, 2);`,
    `insert into public.cost_observations (project_id, document_id, source_content_hash,
      parser_version, contract_version, measure, source_value, normalized_amount, currency)
      values ('${projectId}', '${id}', '${hash}', 3, 2, 'schedule_progress',
      '{"percent_complete":0.5}', 0, 'IDR');`,
  ];
  for (const [domain, state] of Object.entries(doc.coverage)) {
    statements.push(`insert into public.assurance_observation_coverage (project_id, document_id,
      source_content_hash, parser_version, contract_version, domain, state, total_groups, processed_groups)
      values ('${projectId}', '${id}', '${hash}', 3, 2, '${domain}', '${state}', 1,
      ${state === "processed" ? 1 : 0});`);
  }
  psql(statements.join("\n"));
  return id;
}

function seedProject(baselineCoverage, currentCoverage) {
  const projectId = randomUUID();
  psql(`insert into public.projects (id) values ('${projectId}');`);
  seedDocument(projectId, {
    title: "RAB Baseline",
    role: "baseline",
    period: "2026-09-18",
    coverage: baselineCoverage,
  });
  seedDocument(projectId, {
    title: "Weekly Current",
    role: "current",
    period: "2026-10-16",
    coverage: currentCoverage,
  });
  return projectId;
}

const DEFAULT_FINDINGS = [
  { domain: "budget", condition: "on_track" },
  { domain: "schedule", condition: "on_track" },
  { domain: "risk", condition: "on_track" },
];

function publishProject(projectId) {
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
    `select public.publish_assurance_assessment_snapshot('${jobId}', '${token}', 1, $json$${JSON.stringify(DEFAULT_FINDINGS)}$json$);`,
  ));
  assert.equal(result.status, "published", `publication failed: ${JSON.stringify(result)}`);
  return result;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

before(async () => {
  if (spawnSync("docker", ["info"], { encoding: "utf8" }).status !== 0) {
    sqlSuite.reason = "docker daemon unavailable";
    return;
  }
  sqlSuite.container = `t08-pg-${randomUUID().slice(0, 8)}`;
  try {
    sqlSuite.port = await freePort();
    const image = spawnSync("docker", ["image", "inspect", "postgres:16-alpine"], { encoding: "utf8" });
    if (image.status !== 0) docker(["pull", "postgres:16-alpine"]);
    docker([
      "run", "-d", "--rm", "--name", sqlSuite.container,
      "-p", `127.0.0.1:${sqlSuite.port}:5432`,
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_USER=postgres",
      "postgres:16-alpine",
    ]);
    let ready = false;
    for (let attempt = 0; attempt < 120 && !ready; attempt += 1) {
      const probe = spawnSync(
        "docker", ["exec", sqlSuite.container, "pg_isready", "-U", "postgres", "-d", "postgres"],
        { encoding: "utf8" },
      );
      ready = probe.status === 0;
      if (!ready) {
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
    psql(extractCreateFunction(readFileSync(queueMigrationPath, "utf8"), "assurance_assessment_evidence"));
    psql(readFileSync(migrationPath, "utf8"));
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
  "aggregate coverage publishes complete when each domain is processed by at least one file",
  withSqlSuite(() => {
    // Weekly report: budget absent. RAB: risk absent. Together every domain is
    // processed, so the snapshot is honestly complete.
    const projectId = seedProject(
      { budget: "processed", schedule: "absent", progress: "absent", risk: "absent" },
      { budget: "absent", schedule: "processed", progress: "processed", risk: "processed" },
    );
    const result = publishProject(projectId);
    assert.equal(result.snapshot_status, "complete");
  }),
);

test(
  "a domain absent across every source still publishes partial",
  withSqlSuite(() => {
    const projectId = seedProject(
      { budget: "processed", schedule: "processed", progress: "processed", risk: "absent" },
      { budget: "processed", schedule: "processed", progress: "processed", risk: "absent" },
    );
    const result = publishProject(projectId);
    assert.equal(result.snapshot_status, "partial");
  }),
);

test(
  "an unprocessed or ambiguous source blocks complete even when another source processed the domain",
  withSqlSuite(() => {
    for (const state of ["unprocessed", "ambiguous_conflicting"]) {
      const projectId = seedProject(
        { budget: "processed", schedule: "processed", progress: "processed", risk: state },
        { budget: "processed", schedule: "processed", progress: "processed", risk: "processed" },
      );
      const result = publishProject(projectId);
      assert.equal(result.snapshot_status, "partial", `risk ${state} must fail closed`);
    }
  }),
);

test(
  "the disposable T08 postgres container is removed after the SQL suite",
  (t) => {
    if (!sqlSuite.container) {
      t.skip("no disposable container was created");
      return;
    }
    const name = sqlSuite.container;
    docker(["rm", "-f", name]);
    const inspect = spawnSync("docker", ["inspect", name], { encoding: "utf8" });
    assert.notEqual(inspect.status, 0, `container ${name} still exists`);
    console.log(`T08 disposable container removed: ${name} (port ${sqlSuite.port})`);
    sqlSuite.container = null;
  },
);

// ---------------------------------------------------------------------------
// Deterministic cost normalization and total extraction
// ---------------------------------------------------------------------------

function modelResponse(value) {
  return new Response(JSON.stringify({ message: { content: JSON.stringify(value) } }), { status: 200 });
}

function validGroupOutput(sourceId, overrides = {}) {
  return {
    facts: [],
    summary: { summary_text: "s", confidence: 0.8, quality_warning: null, sources: [{ source_id: sourceId }] },
    health_snapshots: DIM.map((dimension) => ({
      dimension, score: null, status: "insufficient_evidence", evidence_coverage: null,
      status_text: "n", source_summary: "n", snapshot_date: null, source_id: null,
    })),
    alerts: [],
    actions: [],
    cost_observations: [],
    assurance_observations: { milestones: [], progress: [], risk_snapshots: [], risk_register_statements: [] },
    group_metadata_suggestions: {
      suggested_document_date: null, detected_reporting_period: null,
      suggested_workstream: null, source_id: null,
    },
    ...overrides,
  };
}

// Routes the three provider prompts (classification, summary, group tasks) and
// lets each test answer a group prompt by its content.
function providerMock(onGroupPrompt) {
  return async (_url, init = {}) => {
    const prompt = JSON.parse(String(init.body)).messages?.[1]?.content ?? "";
    const refs = parsePromptSourceReferences(prompt);
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse({
        document_suggestions: {
          suggested_document_type: null,
          suggested_evidence_role: null,
          classification_confidence: 0.5,
          classification_reason: "x",
          source_id: refs[0]?.source_id ?? null,
        },
        quality_warning: null,
      });
    }
    if (prompt.startsWith("Create a concise")) {
      return modelResponse({ summary_text: "- x", confidence: 0.5, source_indexes: [0] });
    }
    return onGroupPrompt(prompt, refs);
  };
}

async function withMockedProvider(mock, run) {
  const savedFetch = globalThis.fetch;
  const savedEnv = Object.fromEntries(
    ["XASS_LLM_PROVIDER", "OLLAMA_BASE_URL", "OLLAMA_MODEL", "XASS_EXTRACTION_MAX_GROUP_ATTEMPTS"]
      .map((key) => [key, process.env[key]]),
  );
  globalThis.fetch = mock;
  try {
    process.env.XASS_LLM_PROVIDER = "ollama";
    process.env.OLLAMA_BASE_URL = "http://t08.invalid";
    process.env.OLLAMA_MODEL = "t08";
    process.env.XASS_EXTRACTION_MAX_GROUP_ATTEMPTS = "1";
    return await run();
  } finally {
    globalThis.fetch = savedFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function memoryGroupStore() {
  const rows = new Map();
  return {
    async loadGroups() {
      return [...rows.values()];
    },
    async saveGroup(row) {
      rows.set(row.groupKey, row);
    },
  };
}

let parseDocumentBuffer;
let extractDocumentGroups;
before(async () => {
  ({ parseDocumentBuffer, extractDocumentGroups } = await loadWorkerModules());
});

async function extractFixture(fileName, mock, store = memoryGroupStore()) {
  const buffer = readFileSync(join(fixtureRoot, fileName));
  const fileBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const parsed = await parseDocumentBuffer(fileName, fileBuffer);
  assert.equal(parsed.ok, true, `${fileName} must parse: ${parsed.errorCode ?? ""}`);
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    {
      jobId: "t08", projectId: "t08", documentId: "t08", fileName, title: fileName,
      documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null,
      workstreamHint: null, fileBuffer,
    },
    parsed.chunks,
    { parserVersion: "t08-fixtures-v1", warnings: [] },
    store,
  ));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  return result.extraction;
}

const fixtureMock = providerMock((_prompt, refs) => modelResponse(validGroupOutput(refs[0]?.source_id)));

test("RAB baseline workbooks emit their GRAND TOTAL as approved baseline project cost", async () => {
  for (const fileName of [
    "Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx",
    "Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx",
  ]) {
    const extraction = await extractFixture(fileName, fixtureMock);
    const total = extraction.cost_observations.find(
      (observation) => observation.measure === "approved_baseline" && observation.scope_level === "project",
    );
    assert.ok(total, `${fileName} must emit its grand total deterministically`);
    assert.equal(total.normalized_amount, 6852481794, `${fileName} grand total amount`);
    assert.equal(total.currency, "IDR", `${fileName} inherits the workbook currency`);
    assert.equal(total.scope_label, null);
    assert.equal(total.source_location?.sheetName, "Revised ADB Procurement Recap (");
    assert.equal(total.source_location?.cellRangeStart, "H58", "exact cell provenance");
    assert.equal(total.source_location?.cellRangeEnd, "H58");
  }
});

test("a purchase request emits its TOTAL row as committed project cost with exact cell provenance", async () => {
  const extraction = await extractFixture(
    "Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx",
    fixtureMock,
  );
  const total = extraction.cost_observations.find(
    (observation) => observation.measure === "committed" && observation.scope_level === "project",
  );
  assert.ok(total, "the purchase request total must be extracted deterministically");
  assert.equal(total.normalized_amount, 1375170793);
  assert.equal(total.currency, "IDR");
  assert.equal(total.source_location?.sheetName, "Master Hardware");
  assert.equal(total.source_location?.cellRangeStart, "L33");
  assert.equal(total.source_location?.cellRangeEnd, "L33");
});

test("a re-extraction from the same checkpoint keeps the committed total", async () => {
  const store = memoryGroupStore();
  const fileName = "Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx";
  const first = await extractFixture(fileName, fixtureMock, store);
  const second = await extractFixture(fileName, fixtureMock, store);
  for (const extraction of [first, second]) {
    const total = extraction.cost_observations.find(
      (observation) => observation.measure === "committed" && observation.scope_level === "project",
    );
    assert.ok(total, "the committed total must survive checkpoint reuse");
    assert.equal(total.normalized_amount, 1375170793);
    assert.equal(total.currency, "IDR");
  }
});

test("a stored cached formula result normalizes its amount and inherits the sheet currency", async () => {
  const sourceValue = "=D5 (stored cached result: 62,000,000; freshness not established)";
  const excerpt = `RAB Total: ${sourceValue} [currency: IDR]`;
  const rowLocation = {
    kind: "xlsx", sheetName: "RAB", tableNumber: 0,
    rowStart: 2, rowEnd: 2, cellRangeStart: "B2", cellRangeEnd: "H2",
  };
  const cell = {
    sheetName: "RAB", row: 2, column: "H", cell: "H2", label: "RAB Total",
    value: sourceValue, rawValue: "62000000", dateIso: null,
    numberFormat: "_-[$Rp-421]* #,##0.00_-;\\-[$Rp-421]* #,##0.00_-", currencyHint: "IDR",
  };
  const chunks = [{
    chunkIndex: 0,
    chunkText: excerpt,
    sourceLocation: rowLocation,
    sourceReferences: [{
      sourceId: "c0s0", chunkIndex: 0, text: excerpt, modelText: excerpt,
      sourceLocation: rowLocation, rowCells: [cell],
    }],
  }];
  const mock = providerMock((_prompt, refs) => modelResponse(validGroupOutput(refs[0]?.source_id, {
    cost_observations: [{
      measure: "approved_baseline",
      source_value: sourceValue,
      scope_level: "project",
      scope_label: null,
      period_label: null,
      as_of_date: null,
      status_label: null,
      source_id: refs[0]?.source_id,
    }],
  })));
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    {
      jobId: "t08c", projectId: "t08", documentId: "t08", fileName: "rab.xlsx", title: "rab",
      documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null,
      workstreamHint: null, fileBuffer: new ArrayBuffer(0),
    },
    chunks,
    { parserVersion: "t08-cached-v1" },
    memoryGroupStore(),
  ));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.cost_observations.length, 1);
  const observation = result.extraction.cost_observations[0];
  assert.equal(observation.normalized_amount, 62000000, "the cached result is the amount");
  assert.equal(observation.currency, "IDR", "a blank cell currency inherits the sheet currency");
});

// ---------------------------------------------------------------------------
// Risk coverage anti-over-downgrade
// ---------------------------------------------------------------------------

function riskRow(sourceId, overrides = {}) {
  return {
    risk_id: "R-1",
    name: "Delay",
    description: null,
    status: "Open",
    rating_label: "High",
    rating_value: null,
    scale_label: null,
    owner: null,
    mitigation: null,
    mitigation_due_date: null,
    raw_mitigation_due_date: null,
    wbs: null,
    period_label: null,
    as_of_date: null,
    raw_value: "Risk R-1: Delay is Open and rated High.",
    excerpt: "Risk R-1: Delay is Open and rated High.",
    source_id: sourceId,
    ...overrides,
  };
}

function riskDocumentChunks() {
  return [
    {
      chunkIndex: 0,
      chunkText: "Risk Register A: Risk R-1: Delay is Open and rated High.",
      sourceLocation: { kind: "xlsx", sheetName: "Risk A", tableNumber: 0, rowStart: 2, rowEnd: 2, cellRangeStart: "A2", cellRangeEnd: "D2" },
    },
    {
      chunkIndex: 1,
      chunkText: "Risk Register B: Risk R-2: Cost overrun is Open and rated High.",
      sourceLocation: { kind: "xlsx", sheetName: "Risk B", tableNumber: 0, rowStart: 2, rowEnd: 2, cellRangeStart: "A2", cellRangeEnd: "D2" },
    },
  ];
}

test("an accepted risk snapshot keeps risk processed despite a minor excluded row in another group", async () => {
  const mock = providerMock((prompt, refs) => {
    if (prompt.includes("Risk Register A")) {
      return modelResponse(validGroupOutput(refs[0]?.source_id, {
        assurance_observations: {
          milestones: [], progress: [],
          risk_snapshots: [riskRow(refs[0]?.source_id)],
          risk_register_statements: [],
        },
      }));
    }
    // Excerpt not present in the cited chunk: the row is excluded, not accepted.
    return modelResponse(validGroupOutput(refs[0]?.source_id, {
      assurance_observations: {
        milestones: [], progress: [],
        risk_snapshots: [riskRow(refs[0]?.source_id, {
          risk_id: "R-2",
          raw_value: "Risk R-2: Cost overrun is Critical.",
          excerpt: "Risk R-2: Cost overrun is Critical.",
        })],
        risk_register_statements: [],
      },
    }));
  });
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    {
      jobId: "t08r", projectId: "t08", documentId: "t08", fileName: "risk-report.xlsx", title: "risk",
      documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null,
      workstreamHint: null, fileBuffer: new ArrayBuffer(0),
    },
    riskDocumentChunks(),
    { parserVersion: "t08-risk-v1" },
    memoryGroupStore(),
  ));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  assert.equal(result.extraction.assurance_observations.risk_snapshots.length, 1);
  const riskCoverage = result.extraction.assurance_observation_coverage.find((row) => row.domain === "risk");
  assert.equal(riskCoverage.state, "processed", "accepted risk evidence proves the domain");
  assert.match(riskCoverage.reason ?? "", /excluded/u, "the exclusion stays transparent");
});

test("risk with no accepted snapshot still fails closed as unprocessed", async () => {
  const mock = providerMock((_prompt, refs) => modelResponse(validGroupOutput(refs[0]?.source_id, {
    assurance_observations: {
      milestones: [], progress: [],
      risk_snapshots: [riskRow(refs[0]?.source_id, {
        raw_value: "Risk R-9: Not in source.",
        excerpt: "Risk R-9: Not in source.",
      })],
      risk_register_statements: [],
    },
  })));
  const result = await withMockedProvider(mock, () => extractDocumentGroups(
    {
      jobId: "t08r2", projectId: "t08", documentId: "t08", fileName: "risk-only.xlsx", title: "risk",
      documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null,
      workstreamHint: null, fileBuffer: new ArrayBuffer(0),
    },
    [{
      chunkIndex: 0,
      chunkText: "Risk Register A: Risk R-1: Delay is Open and rated High.",
      sourceLocation: { kind: "xlsx", sheetName: "Risk A", tableNumber: 0, rowStart: 2, rowEnd: 2, cellRangeStart: "A2", cellRangeEnd: "D2" },
    }],
    { parserVersion: "t08-risk-v2" },
    memoryGroupStore(),
  ));
  assert.equal(result.ok, true, result.ok ? undefined : result.errorMessage);
  const riskCoverage = result.extraction.assurance_observation_coverage.find((row) => row.domain === "risk");
  assert.equal(riskCoverage.state, "unprocessed");
});

// ---------------------------------------------------------------------------
// Approved S-Curve schedule assessment
// ---------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const ts = require("typescript");
const compile = (source) =>
  ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
const resolveLib = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const analysisSource = resolveLib("../../src/features/assurance/lib/analysis.ts");
const costSource = resolveLib("../../src/features/assurance/lib/cost-evidence.ts");
const wbsSource = resolveLib("../../src/features/assurance/lib/wbs-comparison.ts");
const scheduleSource = resolveLib("../../src/features/assurance/lib/schedule-comparison.ts");
const defaultsSource = resolveLib("../../src/features/assurance/lib/progress-rag-defaults.ts");
const analysisModule = join(dirname(analysisSource), `.t08-analysis-${randomUUID()}.mjs`);
const costModule = join(dirname(costSource), `.t08-cost-${randomUUID()}.mjs`);
const wbsModule = join(dirname(wbsSource), `.t08-wbs-${randomUUID()}.mjs`);
const defaultsModule = join(dirname(defaultsSource), `.t08-defaults-${randomUUID()}.mjs`);
const scheduleModule = join(dirname(scheduleSource), `.t08-schedule-${randomUUID()}.mjs`);
writeFileSync(analysisModule, compile(analysisSource));
writeFileSync(costModule, compile(costSource));
writeFileSync(defaultsModule, compile(defaultsSource));
writeFileSync(
  wbsModule,
  compile(wbsSource).replace('from "./cost-evidence"', `from "${pathToFileURL(costModule).href}"`),
);
writeFileSync(
  scheduleModule,
  compile(scheduleSource)
    .replace('from "./analysis"', `from "${pathToFileURL(analysisModule).href}"`)
    .replace('from "./wbs-comparison"', `from "${pathToFileURL(wbsModule).href}"`)
    .replace('from "./progress-rag-defaults"', `from "${pathToFileURL(defaultsModule).href}"`),
);
process.on("exit", () => {
  for (const file of [analysisModule, costModule, wbsModule, defaultsModule, scheduleModule]) {
    try {
      unlinkSync(file);
    } catch {
      // best effort
    }
  }
});

const { buildMilestoneComparisons, buildScheduleFinding } = await import(
  pathToFileURL(scheduleModule).href
);

function progressStatus(overrides = {}) {
  const planned = {
    role: "current", scopeLevel: "project", scopeLabel: null, percent: 40,
    measureKind: "planned", periodLabel: "W5", periodBasis: "cumulative",
    asOfDate: "2026-10-16", excerpt: "Planned %: 40", sourceRef: null,
  };
  const actual = {
    role: "current", scopeLevel: "project", scopeLabel: null, percent: 25,
    measureKind: "actual", periodLabel: "W5", periodBasis: "cumulative",
    asOfDate: "2026-10-16", excerpt: "Actual %: 25", sourceRef: null,
  };
  return {
    scopeLevel: "project",
    scopeLabel: null,
    asOfDate: "2026-10-16",
    periodLabel: "W5",
    planned,
    actual,
    variancePercentPoints: -15,
    condition: "critical",
    ruleVersion: "rag-2026.1",
    thresholdSource: "project_rule",
    reason: null,
    ...overrides,
  };
}

test("an approved S-Curve condition assesses schedule when no milestone forecast exists", () => {
  const finding = buildScheduleFinding([], 0.7, [progressStatus()]);
  assert.equal(finding.condition, "critical");
  assert.equal(finding.severity, "critical");
  assert.deepEqual(finding.requiredEvidence, []);
  assert.match(finding.explanation, /Per-milestone forecast finish dates were not reported/u);
  assert.match(finding.explanation, /rag-2026\.1/u, "the approved rule version is stated");
  assert.deepEqual(finding.variance, { variance_percent_points: -15 });
  assert.equal(finding.baselineValue.percent, 40);
  assert.equal(finding.currentValue.percent, 25);
  assert.equal(finding.confidence, 0.7);

  const onTrack = buildScheduleFinding([], 0.5, [
    progressStatus({ condition: "on_track", variancePercentPoints: 3 }),
  ]);
  assert.equal(onTrack.condition, "on_track");
});

test("system-default thresholds do not assess schedule without an approved rule", () => {
  const finding = buildScheduleFinding([], 0.5, [
    progressStatus({ thresholdSource: "system_default", ruleVersion: null }),
  ]);
  assert.equal(finding.condition, "more_evidence_required");
  assert.deepEqual(finding.requiredEvidence, [
    "Approved milestone date",
    "Reported milestone forecast date",
  ]);
});

test("comparable milestone dates still win over the S-Curve condition", () => {
  const milestone = (label, date) => ({
    label, date, rawDate: date, scopeLevel: "project", scopeLabel: null,
    periodLabel: null, asOfDate: null, excerpt: `${label}: ${date}`, sourceRef: null,
  });
  const comparisons = buildMilestoneComparisons({
    baselineMilestones: [milestone("Go-live", "2026-03-01")],
    currentMilestones: [milestone("Go-live", "2026-03-05")],
    mappings: [],
  });
  const finding = buildScheduleFinding(
    comparisons,
    0.5,
    [progressStatus({ condition: "critical", variancePercentPoints: -30 })],
  );
  assert.equal(finding.condition, "needs_attention");
  assert.deepEqual(finding.variance, { delay_days: 4 });
});
