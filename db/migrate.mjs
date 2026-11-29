#!/usr/bin/env node
// Idempotent migration runner for the pure-PostgreSQL baseline.
//
// Usage: DATABASE_URL=postgresql://... node db/migrate.mjs
//
// - Creates public.schema_migrations(filename text primary key, applied_at).
// - Applies db/migrations/*.sql in sorted filename order, each inside its own
//   transaction, and records it. Already-applied files are skipped, so the
//   runner is safe to run repeatedly.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const ADVISORY_LOCK_KEY = 0x78617373; // 'xass'

function fail(message) {
  console.error(`migrate: ${message}`);
  process.exitCode = 1;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    fail('DATABASE_URL is required (e.g. postgresql://xass:xass_secret@localhost:5432/xassurance)');
    return;
  }

  const files = (await readdir(MIGRATIONS_DIR))
    .filter((name) => name.endsWith('.sql'))
    .sort();

  if (files.length === 0) {
    console.log('migrate: no migration files found');
    return;
  }

  const client = new pg.Client({ connectionString: databaseUrl });
  try {
    await client.connect();
  } catch (error) {
    fail(`cannot connect to database: ${error.message}`);
    return;
  }

  let applied = 0;
  let skipped = 0;
  try {
    for (const filename of files) {
      // One transaction per migration: the schema_migrations row commits
      // together with the DDL it tracks.
      await client.query('begin');
      try {
        // Serialize concurrent runners; released automatically at commit.
        await client.query('select pg_advisory_xact_lock($1)', [ADVISORY_LOCK_KEY]);

        await client.query(
          'create table if not exists public.schema_migrations (' +
            'filename text primary key, ' +
            'applied_at timestamptz not null default now())',
        );

        const existing = await client.query(
          'select 1 from public.schema_migrations where filename = $1',
          [filename],
        );
        if (existing.rowCount > 0) {
          await client.query('commit');
          skipped += 1;
          console.log(`migrate: skip (already applied) ${filename}`);
          continue;
        }

        const sql = await readFile(path.join(MIGRATIONS_DIR, filename), 'utf8');
        await client.query(sql);
        await client.query(
          'insert into public.schema_migrations(filename) values ($1)',
          [filename],
        );
        await client.query('commit');
        applied += 1;
        console.log(`migrate: applied ${filename}`);
      } catch (error) {
        await client.query('rollback').catch(() => {});
        fail(`migration ${filename} failed: ${error.message}`);
        return;
      }
    }
  } finally {
    await client.end().catch(() => {});
  }

  console.log(`migrate: done (applied ${applied}, skipped ${skipped}, total ${files.length})`);
}

main();
