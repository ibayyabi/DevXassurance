// Integration test for the pure-PostgreSQL + MinIO foundation (T02).
//
// Always runs: static schema/lib checks and crypto primitives (bcrypt, SHA-256).
// When TEST_DATABASE_URL is set: drops/recreates the database, runs
// db/migrate.mjs TWICE (clean install + idempotency), then exercises the
// app_users/app_sessions/RPC flow.
// When MINIO_* env is set: exercises bucket create, put/get/delete and a real
// presigned PUT upload against a disposable MinIO container.
//
// Usage:
//   node --test tests/integration/pure-postgres-foundation.test.mjs
//   TEST_DATABASE_URL=... MINIO_ENDPOINT=... MINIO_ACCESS_KEY=... \
//   MINIO_SECRET_KEY=... MINIO_BUCKET=... node --test tests/integration/...
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASELINE_SQL_PATH = path.join(ROOT, 'db', 'migrations', '0001_pure_postgres_init.sql');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? '';
const MINIO_ENDPOINT = process.env.MINIO_ENDPOINT ?? '';
const MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY ?? '';
const MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY ?? '';
const MINIO_BUCKET = process.env.MINIO_BUCKET ?? 'project-evidence';
const RUN_DB_TESTS = TEST_DATABASE_URL.length > 0;
const RUN_MINIO_TESTS = MINIO_ENDPOINT.length > 0 && MINIO_ACCESS_KEY.length > 0;

/** Strip SQL comments (whole-line and trailing) so scans see functional SQL only. */
function stripSqlComments(sql) {
  return sql
    .split('\n')
    .map((line) => {
      const match = /\s--/.exec(line);
      return match ? line.slice(0, match.index) : line;
    })
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
}

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

describe('0001_pure_postgres_init.sql — static baseline checks', () => {
  let sql = '';
  let functionalSql = '';

  test('baseline migration exists', async () => {
    sql = await readFile(BASELINE_SQL_PATH, 'utf8');
    functionalSql = stripSqlComments(sql);
    assert.ok(sql.length > 10000, 'baseline migration looks substantial');
  });

  test('contains zero Supabase-specific references', () => {
    for (const token of [
      'auth.users',
      'auth.uid',
      'auth.role',
      'auth.jwt',
      'storage.objects',
      'storage.buckets',
      'CREATE POLICY',
      'ROW LEVEL SECURITY',
      'TO authenticated',
      'TO anon',
      'TO service_role',
    ]) {
      assert.ok(
        !functionalSql.toUpperCase().includes(token.toUpperCase()),
        `baseline must not reference ${token}`,
      );
    }
    assert.ok(!/\bGRANT\b/i.test(functionalSql), 'baseline must not contain GRANT statements');
    assert.ok(!/\bREVOKE\b/i.test(functionalSql), 'baseline must not contain REVOKE statements');
    // psql meta-commands (\restrict/\unrestrict) break the node-pg driver.
    assert.ok(!/^\\/m.test(functionalSql), 'baseline must not contain psql meta-commands');
  });

  test('pgcrypto extension is created at the top', () => {
    const firstStatementEnd = functionalSql.indexOf(';');
    const head = functionalSql.slice(0, firstStatementEnd);
    assert.match(head, /create extension if not exists pgcrypto/i);
  });

  test('consolidates the 39 baseline tables plus the 3 foundation tables', () => {
    // 39 consolidated tables + app_users + app_sessions + storage_objects.
    const tableCount = (functionalSql.match(/^CREATE TABLE public\./gim) ?? []).length;
    assert.equal(tableCount, 42, '39 consolidated + 3 foundation tables');
  });

  test('defines app auth tables and session-scoped actor RPC', () => {
    assert.match(functionalSql, /create table public\.app_users \(/i);
    assert.match(functionalSql, /create table public\.app_sessions \(/i);
    assert.match(functionalSql, /token_hash text unique not null/i);
    assert.match(functionalSql, /create function public\.current_app_user_id\(\)/i);
    assert.match(functionalSql, /app\.current_user_id/i);
  });

  test('profiles reference app_users instead of auth.users', () => {
    assert.match(
      functionalSql,
      /FOREIGN KEY \(id\) REFERENCES (public\.)?app_users\(id\) ON DELETE CASCADE/i,
    );
  });

  test('MinIO registry table replaces storage.objects reads', () => {
    assert.match(functionalSql, /create table public\.storage_objects \(/i);
    assert.match(functionalSql, /public\.storage_objects/);
    // Registry is read by RPC existence checks, e.g. the report export guard.
    assert.match(
      functionalSql,
      /from public\.storage_objects where bucket_id = 'project-reports'/i,
    );
  });

  test('publish_assurance_assessment_snapshot applies blocking-only gaps rule', () => {
    assert.match(
      functionalSql,
      /where coalesce\(blocking_gap\.entry->>'reason', ''\) not in\s*\('evidence_role_supporting', 'superseded_by_newer_confirmed_period'\)/i,
    );
  });

  test('carries the 202611270001 supporting-confirmation trigger fix', () => {
    assert.match(functionalSql, /CREATE FUNCTION public\.signal_assessment_after_document_confirmation\(\)/);
    assert.match(functionalSql, /was_assessable/);
    assert.match(functionalSql, /is_assessable/);
  });
});

describe('TypeScript foundation modules — static shape', () => {
  test('db client layer exports the required API', async () => {
    const pool = await readFile(path.join(ROOT, 'src', 'lib', 'db', 'pool.ts'), 'utf8');
    for (const snippet of [
      'export function getPool()',
      'export async function query<',
      'export async function queryOne<',
      'export async function withTransaction<',
      'export async function callRpc<',
      'app.current_user_id',
    ]) {
      assert.ok(pool.includes(snippet), `pool.ts must contain ${snippet}`);
    }
    const authz = await readFile(path.join(ROOT, 'src', 'lib', 'db', 'authz.ts'), 'utf8');
    assert.match(authz, /export async function assertProjectMember/);
    assert.match(authz, /project_members/);
  });

  test('auth module uses bcryptjs, SHA-256 token hashing, HTTP-only cookie', async () => {
    const password = await readFile(path.join(ROOT, 'src', 'lib', 'auth', 'password.ts'), 'utf8');
    assert.match(password, /bcryptjs/);
    assert.match(password, /export async function hashPassword/);
    assert.match(password, /export async function verifyPassword/);
    const session = await readFile(path.join(ROOT, 'src', 'lib', 'auth', 'session.ts'), 'utf8');
    assert.match(session, /xass_session/);
    assert.match(session, /httpOnly: true/);
    assert.match(session, /sameSite: 'lax'/);
    assert.match(session, /TOKEN_BYTES = 32/);
    assert.match(session, /randomBytes\(TOKEN_BYTES\)/);
    assert.match(session, /createHash\('sha256'\)/);
    assert.match(session, /export async function getCurrentUser/);
    assert.match(session, /export async function destroySession/);
  });

  test('MinIO client is path-style with internal + public endpoints', async () => {
    const minio = await readFile(path.join(ROOT, 'src', 'lib', 'storage', 'minio.ts'), 'utf8');
    assert.match(minio, /forcePathStyle: true/);
    assert.match(minio, /MINIO_ENDPOINT/);
    assert.match(minio, /MINIO_PUBLIC_ENDPOINT/);
    assert.match(minio, /MINIO_ACCESS_KEY/);
    assert.match(minio, /export async function createPresignedPutUrl/);
    assert.match(minio, /export async function signalStorageObjectChanged/);
    assert.match(minio, /invalidate_assurance_reference_results/);
  });
});

describe('crypto primitives used by the auth layer', () => {
  test('bcrypt hash/verify roundtrip', async () => {
    const hash = await bcrypt.hash('S3cure-Passw0rd!', 12);
    assert.match(hash, /^\$2[aby]\$/);
    assert.equal(await bcrypt.compare('S3cure-Passw0rd!', hash), true);
    assert.equal(await bcrypt.compare('wrong-password', hash), false);
  });

  test('session tokens hash to stable 64-char SHA-256 digests', () => {
    const token = createHash('sha256').update('seed', 'utf8').digest('hex').slice(0, 43);
    const hash1 = sha256Hex(token);
    const hash2 = sha256Hex(token);
    assert.equal(hash1, hash2);
    assert.match(hash1, /^[0-9a-f]{64}$/);
    assert.notEqual(hash1, sha256Hex(`${token}x`), 'different tokens hash differently');
  });
});

describe('runtime database foundation (requires TEST_DATABASE_URL)', { skip: !RUN_DB_TESTS }, () => {
  const { databaseUrl } = (() => {
    const url = new URL(TEST_DATABASE_URL);
    return { databaseUrl: url.pathname.replace(/^\//, '') };
  })();

  async function recreateDatabase() {
    const admin = new URL(TEST_DATABASE_URL);
    admin.pathname = '/postgres';
    const client = new pg.Client({ connectionString: admin.toString() });
    await client.connect();
    try {
      await client.query(`drop database if exists "${databaseUrl}"`);
      await client.query(`create database "${databaseUrl}"`);
    } finally {
      await client.end();
    }
  }

  function runMigrate() {
    return spawnSync(process.execPath, ['db/migrate.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    });
  }

  test('migrate.mjs applies a clean install from an empty database', async () => {
    await recreateDatabase();
    const first = runMigrate();
    assert.equal(first.status, 0, `first migrate run failed: ${first.stderr}`);
    assert.match(first.stdout, /applied 0001_pure_postgres_init\.sql/);
    assert.match(first.stdout, /applied 1, skipped 0/);
  });

  test('migrate.mjs is idempotent on second run', () => {
    const second = runMigrate();
    assert.equal(second.status, 0, `second migrate run failed: ${second.stderr}`);
    assert.match(second.stdout, /skip \(already applied\) 0001_pure_postgres_init\.sql/);
    assert.match(second.stdout, /applied 0, skipped 1/);
  });

  test('app_users + app_sessions + core RPC flow', async () => {
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const tables = await client.query(
        "select count(*)::int as n from pg_tables where schemaname = 'public'",
      );
      assert.equal(
        tables.rows[0].n,
        43,
        '39 baseline + app_users/app_sessions/storage_objects + schema_migrations',
      );

      const passwordHash = await bcrypt.hash('S3cure-Passw0rd!', 12);
      const user = await client.query(
        `insert into public.app_users (email, password_hash, full_name)
         values ($1, $2, $3) returning id, email`,
        ['founder@example.test', passwordHash, 'Ada Founder'],
      );
      const userId = user.rows[0].id;

      const session = await client.query(
        `insert into public.app_sessions (user_id, token_hash, expires_at)
         values ($1, $2, now() + interval '7 days') returning id`,
        [userId, sha256Hex('opaque-session-token')],
      );
      assert.ok(session.rows[0].id, 'session row inserted');

      const joined = await client.query(
        `select u.id, u.email, coalesce(p.full_name, u.full_name) as full_name
           from public.app_sessions s
           join public.app_users u on u.id = s.user_id
           left join public.profiles p on p.id = u.id
          where s.token_hash = $1 and s.expires_at > now()`,
        [sha256Hex('opaque-session-token')],
      );
      assert.equal(joined.rows.length, 1);
      assert.equal(joined.rows[0].email, 'founder@example.test');
      assert.equal(joined.rows[0].full_name, 'Ada Founder');

      // profiles still cascade from the local user table.
      await client.query('insert into public.profiles (id, full_name) values ($1, $2)', [
        userId,
        'Ada Founder',
      ]);

      // Session-scoped actor identity: the GUC lives for one transaction,
      // exactly like withTransaction()/callRpc() set it.
      await client.query('begin');
      try {
        const actor = await client.query('select set_config($1, $2, true)', [
          'app.current_user_id',
          userId,
        ]);
        assert.equal(actor.rows[0].set_config, userId);
        const actorId = await client.query('select public.current_app_user_id() as id');
        assert.equal(actorId.rows[0].id, userId);

        // Core membership RPC against the seeded demo project.
        const seedProjectId = '00000000-0000-4000-8000-000000000101';
        await client.query(
          `insert into public.project_members (project_id, user_id, role)
           values ($1::uuid, $2::uuid, 'project_manager')`,
          [seedProjectId, userId],
        );
        const member = await client.query(
          'select public.is_project_member($1::uuid) as member',
          [seedProjectId],
        );
        assert.equal(member.rows[0].member, true);
        const uploader = await client.query(
          'select public.can_upload_project_evidence($1::uuid) as allowed',
          [seedProjectId],
        );
        assert.equal(uploader.rows[0].allowed, true);
      } finally {
        await client.query('rollback').catch(() => {});
      }
    } finally {
      await client.end();
    }
  });
});

describe('MinIO S3 storage (requires MINIO_* env)', { skip: !RUN_MINIO_TESTS }, () => {
  const client = new S3Client({
    endpoint: MINIO_ENDPOINT,
    region: process.env.MINIO_REGION ?? 'us-east-1',
    credentials: { accessKeyId: MINIO_ACCESS_KEY, secretAccessKey: MINIO_SECRET_KEY },
    forcePathStyle: true,
  });

  test('bucket create + put/get/delete roundtrip', async () => {
    try {
      await client.send(new HeadBucketCommand({ Bucket: MINIO_BUCKET }));
    } catch {
      await client.send(new CreateBucketCommand({ Bucket: MINIO_BUCKET }));
    }
    const key = `t02-tests/${Date.now()}/roundtrip.txt`;
    const body = Buffer.from('DevXassurance pure-PG foundation evidence', 'utf8');
    await client.send(new PutObjectCommand({
      Bucket: MINIO_BUCKET,
      Key: key,
      Body: body,
      ContentType: 'text/plain',
    }));
    const fetched = await client.send(new GetObjectCommand({ Bucket: MINIO_BUCKET, Key: key }));
    const bytes = await fetched.Body.transformToByteArray();
    assert.equal(Buffer.from(bytes).toString('utf8'), body.toString('utf8'));
    assert.equal(fetched.ContentType, 'text/plain');
    await client.send(new DeleteObjectCommand({ Bucket: MINIO_BUCKET, Key: key }));
    await assert.rejects(
      () => client.send(new GetObjectCommand({ Bucket: MINIO_BUCKET, Key: key })),
      /NoSuchKey|The specified key does not exist/i,
      'object should be gone after delete',
    );
  });

  test('presigned PUT URL uploads directly to MinIO', async () => {
    const key = `t02-tests/${Date.now()}/presigned-upload.txt`;
    const contentType = 'text/plain';
    const url = await getSignedUrl(client, new PutObjectCommand({
      Bucket: MINIO_BUCKET,
      Key: key,
      ContentType: contentType,
    }), { expiresIn: 900 });

    assert.ok(url.includes(`/${MINIO_BUCKET}/${key}`), 'URL addresses the bucket/key');

    const payload = Buffer.from('uploaded via presigned url', 'utf8');
    const response = await fetch(url, {
      method: 'PUT',
      body: payload,
      headers: { 'content-type': contentType },
    });
    assert.ok(response.ok, `presigned PUT failed: ${response.status} ${await response.text()}`);

    const fetched = await client.send(new GetObjectCommand({ Bucket: MINIO_BUCKET, Key: key }));
    const bytes = await fetched.Body.transformToByteArray();
    assert.equal(Buffer.from(bytes).toString('utf8'), payload.toString('utf8'));
    await client.send(new DeleteObjectCommand({ Bucket: MINIO_BUCKET, Key: key }));
  });
});
