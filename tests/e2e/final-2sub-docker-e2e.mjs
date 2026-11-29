// T07 — repeatable E2E helper for the pure PostgreSQL + S3 (MinIO/RustFS)
// final verification on the `smart-building-itb-2sub` fixture pack.
//
// The browser-facing user flow (signup → login → project → upload via
// presigned PUT → metadata confirmation → snapshot/report checks → logout) is
// driven through computer use (`ego-browser`) against the real app; this script
// covers everything that must NOT depend on a browser: disposable Docker
// infrastructure, migrations, buckets, the parse-document worker loop, the
// automatic assessment queue drain, and direct database assertions.
//
// Usage: node tests/e2e/final-2sub-docker-e2e.mjs <command>
//   boot     start disposable postgres + S3 containers, migrate, create buckets
//   down     remove the disposable containers (docker rm -f)
//   worker   drain the parse_document queue (claim RPC → POST parse-document)
//   assess   drain the automatic assessment queue via the internal endpoint
//   verify   run the T07 database assertions (storage registry, parser
//            diagnostics, snapshot completeness)
//
// Required env (defaults in parentheses):
//   DATABASE_URL (postgresql://xass:xass_e2e_secret@localhost:55443/xassurance)
//   APP_URL      (http://localhost:3310)
//   XASS_WORKER_SECRET / XASS_ASSESSMENT_SECRET must match the app process.
import { spawnSync } from "node:child_process";
import pg from "pg";

const PG_CONTAINER = "e2e-w4-pg";
const S3_CONTAINER = "e2e-w4-s3";
const S3_PORT = 59043;
const DATABASE_URL =
  process.env.DATABASE_URL ??
  `postgresql://xass:xass_e2e_secret@localhost:55443/xassurance`;
const APP_URL = process.env.APP_URL ?? "http://localhost:3310";
const WORKER_SECRET = process.env.XASS_WORKER_SECRET ?? "e2e-worker-secret";
const ASSESSMENT_SECRET =
  process.env.XASS_ASSESSMENT_SECRET ?? "e2e-assessment-secret";
const REPO_ROOT = new URL("../..", import.meta.url).pathname;

function fail(message) {
  console.error(`T07 FAIL: ${message}`);
  process.exitCode = 1;
}

function dockerRun(args) {
  return spawnSync("docker", args, { encoding: "utf8" });
}

async function dbClient() {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  return client;
}

async function command(name) {
  switch (name) {
    case "boot":
      return boot();
    case "down":
      return down();
    case "worker":
      return drainWorker();
    case "assess":
      return drainAssessment();
    case "verify":
      return verify();
    default:
      fail(`unknown command: ${name} (boot|down|worker|assess|verify)`);
  }
}

async function boot() {
  const existing = spawnSync("docker", ["ps", "-a", "--filter", `name=${PG_CONTAINER}`, "--format", "{{.Names}}"], { encoding: "utf8" });
  if (existing.stdout.trim() === PG_CONTAINER) {
    console.log("✓ containers already running (boot skipped)");
    return;
  }
  const pgUp = dockerRun([
    "run", "-d", "--rm", "--name", PG_CONTAINER,
    "-e", "POSTGRES_PASSWORD=xass_e2e_secret",
    "-e", "POSTGRES_USER=xass",
    "-e", "POSTGRES_DB=xassurance",
    "-p", "55443:5432",
    "postgres:16-alpine",
  ]);
  const s3Up = dockerRun([
    "run", "-d", "--rm", "--name", S3_CONTAINER,
    "-e", "MINIO_ROOT_USER=xassadmin",
    "-e", "MINIO_ROOT_PASSWORD=xass-e2e-minio-secret",
    "-e", "RUSTFS_ACCESS_KEY=xassadmin",
    "-e", "RUSTFS_SECRET_KEY=xass-e2e-minio-secret",
    // The browser performs presigned PUTs cross-origin from the app host.
    "-e", "RUSTFS_CORS_ALLOWED_ORIGINS=http://localhost:3310,http://127.0.0.1:3310",
    "-p", `${S3_PORT}:9000`,
    "rustfs/rustfs:latest",
  ]);
  if (pgUp.status !== 0 || s3Up.status !== 0) {
    fail(`container start failed: ${pgUp.stderr || ""} ${s3Up.stderr || ""}`);
    return;
  }
  const { CreateBucketCommand, HeadBucketCommand, S3Client } = await import("@aws-sdk/client-s3");
  const s3 = new S3Client({
    endpoint: `http://localhost:${S3_PORT}`,
    region: "us-east-1",
    credentials: { accessKeyId: "xassadmin", secretAccessKey: "xass-e2e-minio-secret" },
    forcePathStyle: true,
  });
  const deadline = Date.now() + 60_000;
  let ready = false;
  while (Date.now() < deadline && !ready) {
    try { await s3.send(new HeadBucketCommand({ Bucket: "project-evidence" })); ready = true; }
    catch { await new Promise((resolve) => setTimeout(resolve, 1000)); }
  }
  for (const bucket of ["project-evidence", "project-reports"]) {
    try { await s3.send(new CreateBucketCommand({ Bucket: bucket })); } catch { /* exists */ }
  }
  const migrate = spawnSync("node", ["db/migrate.mjs"], {
    encoding: "utf8",
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL },
  });
  if (migrate.status !== 0) {
    fail(`db/migrate.mjs failed: ${migrate.stderr || migrate.stdout}`);
    return;
  }
  console.log(`✓ boot complete (postgres ${PG_CONTAINER}, s3 ${S3_CONTAINER}, buckets, migrations)`);
}

function down() {
  dockerRun(["rm", "-f", PG_CONTAINER]);
  dockerRun(["rm", "-f", S3_CONTAINER]);
  console.log("✓ disposable containers removed (docker rm -f)");
}

async function drainWorker() {
  const client = await dbClient();
  const appJobs = [];
  let claimed = 0;
  for (;;) {
    const claim = await client.query("select * from public.claim_next_available_document_job()");
    if (claim.rowCount === 0) break;
    const job = claim.rows[0];
    claimed += 1;
    const documentRow = await client.query(
      "select file_name from public.documents where id = $1::uuid",
      [job.document_id],
    );
    const fileName = documentRow.rows[0]?.file_name ?? job.document_id;
    const started = Date.now();
    const response = await fetch(`${APP_URL}/api/workers/parse-document`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-xass-worker-secret": WORKER_SECRET },
      body: JSON.stringify({
        job_id: job.id,
        claim_token: job.claim_token,
        project_id: job.project_id,
        document_id: job.document_id,
      }),
    });
    const result = await response.json().catch(() => ({}));
    // The worker endpoint only computes checkpoints; publication (and the
    // assessment enqueue) happens through complete_document_job, exactly like
    // the n8n completion workflow does.
    if (response.status === 200 && result.ok) {
      await client.query(
        "select public.complete_document_job($1::uuid, $2::uuid, $3::jsonb)",
        [job.id, job.claim_token, JSON.stringify(result)],
      );
    } else if (result.status === "retrying") {
      // Leave the job to its fenced retry path; a queued document is retried
      // by the next loop iteration.
    } else {
      await client.query(
        "select public.fail_document_job_attempt($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)",
        [job.id, job.project_id, job.document_id, job.claim_token, result.errorCode ?? "worker_failed", result.errorMessage ?? "The worker failed."],
      ).catch(() => {});
    }
    const documentAfter = await client.query(
      "select processing_status, processing_error from public.documents where id = $1::uuid",
      [job.document_id],
    );
    const status = documentAfter.rows[0]?.processing_status;
    console.log(
      `worker: ${fileName} → http ${response.status} ${result.ok ? "ok" : JSON.stringify(result).slice(0, 200)}; document=${status} (${Date.now() - started}ms)`,
    );
    appJobs.push({ fileName, http: response.status, status });
  }
  await client.end();
  if (claimed === 0) console.log("worker: queue empty");
  const failed = appJobs.filter((item) => item.status !== "completed" && item.status !== "needs_review");
  if (failed.length) fail(`documents not processed: ${failed.map((item) => `${item.fileName}=${item.status}`).join(", ")}`);
  else console.log(`✓ worker drain complete (${claimed} documents processed)`);
}

async function drainAssessment() {
  let round = 0;
  for (;;) {
    round += 1;
    const response = await fetch(`${APP_URL}/api/internal/assurance/assessment`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-xass-assessment-secret": ASSESSMENT_SECRET },
      body: JSON.stringify({ limit: 5 }),
    });
    const batch = await response.json().catch(() => ({}));
    if (response.status !== 200) {
      fail(`assessment endpoint ${response.status}: ${JSON.stringify(batch)}`);
      return;
    }
    for (const outcome of batch.outcomes ?? []) {
      console.log(`assess: job ${outcome.jobId} → ${outcome.status}${outcome.snapshotStatus ? ` (${outcome.snapshotStatus})` : ""}${outcome.reason ? ` reason=${outcome.reason}` : ""}${outcome.error ? ` error=${outcome.error}` : ""}`);
    }
    if ((batch.processed ?? 0) === 0 && (batch.recovered ?? 0) === 0) break;
    if (round > 20) {
      fail("assessment queue did not drain within 20 rounds");
      return;
    }
  }
  console.log("✓ assessment queue drained");
}

async function verify() {
  const client = await dbClient();
  try {
    return await verifyChecks(client);
  } finally {
    await client.end();
  }
}

async function verifyChecks(client) {
  const checks = [];
  const check = (label, ok, detail) => {
    checks.push({ label, ok, detail });
    console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  };

  // 1) Every uploaded object is registered in public.storage_objects.
  const objects = await client.query(
    "select count(*)::int as total from public.storage_objects where bucket_id = 'project-evidence'",
  );
  check("storage_objects registry has 16 evidence objects", objects.rows[0].total === 16, `count=${objects.rows[0].total}`);

  // 2) Parser: no document keeps unresolved formula cache cells. The
  // fail-closed predicate is exactly the process-document warning
  // ("Formula results are unavailable…"); guarded blanks (cached_empty on
  // IF(...,"") calendar cells) are intentional and excluded.
  const formula = await client.query(`
    select distinct d.file_name
      from public.document_chunks c
      join public.documents d on d.id = c.document_id
      cross join lateral jsonb_array_elements_text(coalesce(c.parser_metadata->'warnings', '[]'::jsonb)) w
     where w ilike '%Formula results are unavailable%'`);
  check("0 unresolved formula-cache warnings", formula.rowCount === 0,
    formula.rowCount ? formula.rows.map((row) => row.file_name).join("; ") : undefined);

  // 3) Parser: no false-positive candidate ambiguity indicators.
  const ambiguity = await client.query(`
    select count(*)::int as total
      from public.document_chunks c
      cross join lateral jsonb_array_elements_text(coalesce(c.parser_metadata->'warnings', '[]'::jsonb)) w
     where w ilike '%candidate ambiguity indicators%'`);
  check("0 candidate-ambiguity indicator groups", ambiguity.rows[0].total === 0, `count=${ambiguity.rows[0].total}`);

  // 4) Metadata confirmation: roles and periods per document.
  const roles = await client.query(`
    select confirmed_evidence_role as role,
           confirmed_reporting_period::text as period,
           count(*)::int as total
      from public.documents
     group by 1, 2 order by 1 nulls first`);
  const roleSummary = roles.rows.map(
    (row) => `${row.role ?? "unconfirmed"}${row.period ? `@${row.period}` : ""}=${row.total}`,
  ).join(", ");
  const expected = [
    "baseline@2026-09-18=4", "current@2026-10-09=2", "current@2026-10-16=2",
    "current@2026-10-23=2", "current@2026-10-30=2", "supporting=4",
  ];
  check(
    "16 documents confirmed: 4 baseline, 8 current (4 cut-offs), 4 supporting without period",
    expected.every((entry) => roleSummary.includes(entry)),
    roleSummary,
  );

  // 5) Latest automatic snapshot exists and publishes progress results.
  const snapshot = await client.query(`
    select s.cutoff::text as cutoff, s.status, s.id
      from public.assurance_assessment_snapshots s
     where s.status <> 'stale'
     order by s.cutoff desc limit 1`);
  const latest = snapshot.rows[0];
  check("latest automatic snapshot exists", Boolean(latest),
    latest ? `${latest.cutoff} status=${latest.status}` : undefined);

  // 6) The blocking-only complete rule: informational gaps must be the ONLY
  // evidence gaps at the newest cut-off (MoM + superseded sessions must not
  // block; that is the T01 rule under test). Honest coverage absence on the
  // weekly reports (they carry no budget-domain data) keeps coverage_complete
  // false, which fail-closed publishes as partial — never a false complete.
  if (latest) {
    const gaps = await client.query(`
      select coalesce(evidence_gaps, '[]'::jsonb) as gaps,
             coalesce(metadata->'coverage'->>'complete', 'false') as coverage_complete
        from public.assurance_assessment_snapshots where id = $1::uuid`, [latest.id]);
    const blockingReasons = ["baseline_evidence_not_confirmed", "current_evidence_not_confirmed", "more_evidence_required"];
    const gapRows = gaps.rows[0]?.gaps ?? [];
    const blocking = gapRows.filter((gap) =>
      blockingReasons.includes(String(gap.reason)) ||
      (gap.reason === "reporting_period_not_confirmed" && gap.role !== "supporting"));
    check(
      "newest cut-off evidence gaps are informational-only (MoM + superseded do not block)",
      blocking.length === 0,
      gapRows.length ? gapRows.map((gap) => gap.reason).join(", ") : "no gaps",
    );
    const findings = await client.query(
      "select findings from public.assurance_assessment_snapshots where id = $1::uuid",
      [latest.id],
    );
    const rows = findings.rows[0]?.findings ?? [];
    check("budget/schedule/risk findings published", rows.length === 3,
      rows.map((row) => `${row.domain}=${row.condition}`).join(", "));
  }

  // 7) Report export artifacts (if the UI export already ran).
  const exports_ = await client.query(`
    select e.file_name, e.storage_bucket, e.storage_path, o.name is not null as registered
      from public.report_exports e
      left join public.storage_objects o on o.bucket_id = e.storage_bucket and o.name = e.storage_path
     order by e.created_at desc limit 5`);
  check("report exports registered", exports_.rowCount > 0,
    exports_.rowCount ? exports_.rows.map((row) => `${row.file_name} registered=${row.registered}`).join("; ") : "no exports yet");

  if (checks.some((item) => !item.ok)) fail("verify reported failures above");
  else console.log("✓ verify PASS");
}

const name = process.argv[2];
command(name).catch((error) => fail(error?.stack ?? String(error)));
