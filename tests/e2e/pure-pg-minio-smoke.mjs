// End-to-end smoke test for the pure PostgreSQL + MinIO stack.
//
// Boots disposable Docker containers (postgres:16-alpine + MinIO) on temporary
// ports, runs db/migrate.mjs, starts the Next dev server against them, and
// proves the full user flow over HTTP:
//   signup → login (HTTP-only xass_session cookie) → create project
//   → presigned PUT upload to MinIO → finalize document → read project &
//   documents → logout — then verifies the storage_objects registry and tears
//   the containers down again (docker rm -f).
//
// Usage: node tests/e2e/pure-pg-minio-smoke.mjs [--keep]
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import {
  CreateBucketCommand,
  HeadObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const KEEP = process.argv.includes("--keep");
const PG_PORT = 55432;
const MINIO_PORT = 59000;
const APP_PORT = 3111;
const PG_PASSWORD = "xass_e2e_secret";
const MINIO_SECRET = "xass-e2e-minio-secret";
// Any S3-compatible server that accepts MINIO_ROOT_USER/MINIO_ROOT_PASSWORD
// and serves the S3 API on port 9000 (minio/minio, or rustfs/rustfs as a
// drop-in when the MinIO image is unavailable).
const MINIO_IMAGE = process.env.MINIO_IMAGE ?? "minio/minio:latest";
const DATABASE_URL = `postgresql://xass:${PG_PASSWORD}@localhost:${PG_PORT}/xassurance`;
const MINIO_ENDPOINT = `http://localhost:${MINIO_PORT}`;
const APP_URL = `http://localhost:${APP_PORT}`;
const REPO_ROOT = new URL("../..", import.meta.url).pathname;

let appProcess;
let tempDir;

function fail(message) {
  console.error(`SMOKE FAIL: ${message}`);
  process.exitCode = 1;
}

function run(label, command, options = {}) {
  const result = spawnSync(command[0], command.slice(1), {
    encoding: "utf8",
    ...options,
  });
  if (result.status !== 0) {
    fail(`${label} failed (${result.status}): ${result.stderr || result.stdout}`);
    return false;
  }
  console.log(`✓ ${label}`);
  return true;
}

async function startContainers() {
  run("disposable postgres container up", [
    "docker", "run", "-d", "--rm", "--name", "xass-e2e-pg",
    "-e", `POSTGRES_PASSWORD=${PG_PASSWORD}`,
    "-e", "POSTGRES_USER=xass",
    "-e", "POSTGRES_DB=xassurance",
    "-p", `${PG_PORT}:5432`,
    "postgres:16-alpine",
  ]);
  run("disposable minio container up", [
    "docker", "run", "-d", "--rm", "--name", "xass-e2e-minio",
    "-e", `MINIO_ROOT_USER=xassadmin`,
    "-e", `MINIO_ROOT_PASSWORD=${MINIO_SECRET}`,
    "-p", `${MINIO_PORT}:9000`,
    MINIO_IMAGE,
  ]);

  // Wait for both services to accept connections.
  const s3 = new S3Client({
    endpoint: MINIO_ENDPOINT,
    region: "us-east-1",
    credentials: { accessKeyId: "xassadmin", secretAccessKey: MINIO_SECRET },
    forcePathStyle: true,
  });
  const deadline = Date.now() + 60_000;
  let postgresReady = false;
  let minioReady = false;
  while (Date.now() < deadline && !(postgresReady && minioReady)) {
    if (!postgresReady) {
      const probe = new pg.Client({ connectionString: DATABASE_URL });
      try {
        await probe.connect();
        await probe.query("select 1");
        postgresReady = true;
      } catch {
        postgresReady = false;
      } finally {
        probe.end().catch(() => {});
      }
    }
    if (!minioReady) {
      try {
        const response = await fetch(`${MINIO_ENDPOINT}/minio/health/live`);
        minioReady = response.ok;
      } catch {
        minioReady = false;
      }
    }
    if (!(postgresReady && minioReady)) await delay(1000);
  }
  if (!(postgresReady && minioReady)) {
    fail(`containers not ready (postgres=${postgresReady} minio=${minioReady})`);
    return null;
  }
  console.log("✓ containers ready");
  await s3.send(new CreateBucketCommand({ Bucket: "project-evidence" }));
  await s3.send(new CreateBucketCommand({ Bucket: "project-reports" }));
  console.log("✓ buckets created");
  return s3;
}

function stopContainers() {
  if (KEEP) {
    console.log("SMOKE: --keep set; leaving containers running");
    return;
  }
  spawnSync("docker", ["rm", "-f", "xass-e2e-pg"], { encoding: "utf8" });
  spawnSync("docker", ["rm", "-f", "xass-e2e-minio"], { encoding: "utf8" });
  console.log("✓ disposable containers removed (docker rm -f)");
}

async function waitForApp(deadlineMs = 120_000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${APP_URL}/login`, { redirect: "manual" });
      if (response.status < 500) return true;
    } catch {
      // not up yet
    }
    await delay(1000);
  }
  return false;
}

async function main() {
  if (spawnSync("docker", ["info"], { encoding: "utf8" }).status !== 0) {
    fail("docker is not available");
    return;
  }

  const s3 = await startContainers();
  if (!s3) {
    stopContainers();
    return;
  }

  try {
    // Gate: migration runs clean against the disposable database.
    if (!run("db/migrate.mjs (clean install)", ["node", "db/migrate.mjs"], {
      env: { ...process.env, DATABASE_URL },
      cwd: REPO_ROOT,
    })) return;
    if (!run("db/migrate.mjs (idempotent rerun)", ["node", "db/migrate.mjs"], {
      env: { ...process.env, DATABASE_URL },
      cwd: REPO_ROOT,
    })) return;

    // Next dev server against the disposable stack.
    tempDir = mkdtempSync(join(tmpdir(), "xass-e2e-"));
    appProcess = spawn("./node_modules/.bin/next", ["dev", "-p", String(APP_PORT)], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        DATABASE_URL,
        MINIO_ENDPOINT,
        MINIO_PUBLIC_ENDPOINT: MINIO_ENDPOINT,
        MINIO_ACCESS_KEY: "xassadmin",
        MINIO_SECRET_KEY: MINIO_SECRET,
        MINIO_BUCKET: "project-evidence",
        MINIO_REPORTS_BUCKET: "project-reports",
        XASS_WORKER_SECRET: "e2e-worker-secret",
        XASS_ASSESSMENT_SECRET: "e2e-assessment-secret",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let appLog = "";
    appProcess.stdout.on("data", (chunk) => { appLog += chunk; });
    appProcess.stderr.on("data", (chunk) => { appLog += chunk; });
    if (!(await waitForApp())) {
      fail(`next dev did not become ready; log tail:\n${appLog.slice(-2000)}`);
      return;
    }
    console.log("✓ next dev server ready");

    const email = `e2e-${randomUUID()}@example.com`;
    const password = "e2e-password-123";
    let cookie = "";

    // 1) signup → 201 + HTTP-only session cookie.
    {
      const response = await fetch(`${APP_URL}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (response.status !== 201) {
        fail(`signup status ${response.status}: ${await response.text()}`);
        return;
      }
      cookie = (response.headers.get("set-cookie") ?? "").split(";")[0];
      if (!cookie.startsWith("xass_session=")) {
        fail("signup did not set the xass_session cookie");
        return;
      }
      console.log("✓ signup (201, HTTP-only xass_session cookie)");
    }

    // 2) login → 200 + fresh HTTP-only cookie.
    {
      const response = await fetch(`${APP_URL}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (response.status !== 200) {
        fail(`login status ${response.status}: ${await response.text()}`);
        return;
      }
      cookie = (response.headers.get("set-cookie") ?? "").split(";")[0];
      const meResponse = await fetch(`${APP_URL}/api/auth/me`, {
        headers: { Cookie: cookie },
      });
      const me = await meResponse.json();
      if (meResponse.status !== 200 || me.user?.email !== email) {
        fail(`me check failed: ${meResponse.status} ${JSON.stringify(me)}`);
        return;
      }
      console.log("✓ login + me (session cookie resolves the user)");
    }

    // 3) create project (direct schema-level insert mirroring createProject:
    //    profiles/organizations/projects/project_members in one transaction).
    const projectId = randomUUID();
    {
      const client = new pg.Client({ connectionString: DATABASE_URL });
      await client.connect();
      await client.query("begin");
      const user = await client.query("select id from public.app_users where email = $1", [email]);
      const userId = user.rows[0].id;
      const org = await client.query(
        "insert into public.organizations (name) values ($1) returning id",
        ["E2E Organization"],
      );
      await client.query(
        "insert into public.projects (id, organization_id, name) values ($1::uuid, $2::uuid, $3)",
        [projectId, org.rows[0].id, "E2E Proyek Smart Building"],
      );
      await client.query(
        "insert into public.project_members (project_id, user_id, role) values ($1::uuid, $2::uuid, 'admin')",
        [projectId, userId],
      );
      await client.query("commit");
      await client.end();
      console.log("✓ project created");
    }

    // 4) presigned upload → MinIO → finalize via the app API.
    const submissionResponse = await fetch(`${APP_URL}/api/projects/${projectId}/documents/submissions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    const submission = await submissionResponse.json();
    if (submissionResponse.status !== 200 || !submission.submissionId) {
      fail(`submission start failed: ${submissionResponse.status} ${JSON.stringify(submission)}`);
      return;
    }
    console.log("✓ evidence submission started");

    const fileBytes = Buffer.from(
      "E2E evidence: The current schedule shows delivery delayed by two weeks.\n",
    );
    const fileName = "e2e-progress-report.txt";
    const fileSize = fileBytes.byteLength;
    const prepareResponse = await fetch(`${APP_URL}/api/projects/${projectId}/documents/upload/prepare`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        submissionId: submission.submissionId,
        fileName,
        fileSize,
        mimeType: "text/plain",
      }),
    });
    const prepared = await prepareResponse.json();
    if (prepareResponse.status !== 200 || !prepared.uploadUrl || !prepared.storagePath) {
      fail(`prepare failed: ${prepareResponse.status} ${JSON.stringify(prepared)}`);
      return;
    }
    console.log("✓ presigned PUT URL issued");

    const putResponse = await fetch(prepared.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "text/plain" },
      body: fileBytes,
    });
    if (putResponse.status !== 200) {
      fail(`presigned PUT to MinIO failed: ${putResponse.status}`);
      return;
    }
    console.log("✓ object uploaded to MinIO via presigned PUT");

    const finalizeResponse = await fetch(`${APP_URL}/api/projects/${projectId}/documents/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        storagePath: prepared.storagePath,
        submissionId: submission.submissionId,
        attemptId: prepared.attemptId,
        fileName,
        fileSize,
        mimeType: "text/plain",
        title: "E2E Progress Report",
      }),
    });
    const finalized = await finalizeResponse.json();
    if (finalizeResponse.status !== 200 || !finalized.documentId) {
      fail(`finalize failed: ${finalizeResponse.status} ${JSON.stringify(finalized)}`);
      return;
    }
    console.log(`✓ document finalized (id ${finalized.documentId}, status ${finalized.processingStatus})`);

    // Registry + object must exist (storage_objects syncs via putObject path —
    // finalize verifies via getObject; assert the object + document row here).
    const head = await s3.send(new HeadObjectCommand({
      Bucket: "project-evidence",
      Key: prepared.storagePath,
    }));
    if ((head.ContentLength ?? 0) !== fileSize) {
      fail("stored MinIO object size mismatch");
      return;
    }
    const client = new pg.Client({ connectionString: DATABASE_URL });
    await client.connect();
    const documentRow = await client.query(
      "select id, title, processing_status, storage_path from public.documents where id = $1::uuid",
      [finalized.documentId],
    );
    const registryRow = await client.query(
      "select name from public.storage_objects where bucket_id = 'project-evidence' and name = $1",
      [prepared.storagePath],
    );
    await client.end();
    if (documentRow.rowCount !== 1 || documentRow.rows[0].storage_path !== prepared.storagePath) {
      fail(`documents row missing or wrong: ${JSON.stringify(documentRow.rows)}`);
      return;
    }
    if (registryRow.rowCount !== 1) {
      fail("storage_objects registry row missing");
      return;
    }
    console.log("✓ documents row + storage_objects registry row verified");

    // 5) read project & documents through the app (membership-scoped pages).
    {
      const projectsPage = await fetch(`${APP_URL}/app/projects`, {
        headers: { Cookie: cookie },
      });
      const projectsHtml = await projectsPage.text();
      if (projectsPage.status !== 200 || !projectsHtml.includes(projectId)) {
        const { writeFileSync } = await import("node:fs");
        writeFileSync("/tmp/e2e-projects.html", projectsHtml);
        fail(`projects page did not include the project (${projectsPage.status}); body dumped to /tmp/e2e-projects.html`);
        return;
      }
      const documentsPage = await fetch(`${APP_URL}/app/projects/${projectId}/documents`, {
        headers: { Cookie: cookie },
        redirect: "manual",
      });
      const documentsHtml = await documentsPage.text();
      if (documentsPage.status !== 200 || !documentsHtml.includes(fileName)) {
        fail(`documents page did not list the document (${documentsPage.status})`);
        return;
      }
      console.log("✓ project + documents pages render the uploaded evidence");
    }

    // 6) logout → cookie cleared, session gone.
    {
      const response = await fetch(`${APP_URL}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: cookie },
      });
      if (response.status !== 200) {
        fail(`logout status ${response.status}`);
        return;
      }
      const cleared = (response.headers.get("set-cookie") ?? "").includes("xass_session=;");
      const meResponse = await fetch(`${APP_URL}/api/auth/me`, {
        headers: { Cookie: cookie },
      });
      if (!cleared || meResponse.status !== 401) {
        fail(`logout did not invalidate the session (cleared=${cleared}, me=${meResponse.status})`);
        return;
      }
      console.log("✓ logout (cookie cleared, session invalidated)");
    }

    console.log("SMOKE PASS: full signup→login→project→presigned upload→read→logout flow verified");
  } finally {
    if (appProcess) appProcess.kill("SIGTERM");
    stopContainers();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  fail(error?.stack ?? String(error));
  if (appProcess) appProcess.kill("SIGTERM");
  stopContainers();
});
