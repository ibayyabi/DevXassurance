// Opt-in, disposable PostgreSQL integration tests for the automatic report
// approval/export path (202611260004) and reporting-period invalidation
// (202611260003). Never connects to an app DB.
// XASS_INTEGRITY_PG_PORT=55439 node --test tests/database/automatic-report-invalidation.test.mjs
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const port = process.env.XASS_INTEGRITY_PG_PORT;
const psql = process.env.XASS_TEST_PSQL ?? 'C:/Program Files/PostgreSQL/17/bin/psql.exe';
const database = `xass_auto_report_${randomUUID().replaceAll('-', '')}`;
const args = db => ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', db];
function sql(text, db = database) {
  const result = spawnSync(psql, args(db), { input: text, encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
  return result.stdout.trim();
}
const id = n => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const user = id(1), reviewer = id(2), project = id(3), otherProject = id(4);
const doc = id(5);
const snapshot = id(6);
const auth = who => `set role authenticated; set request.jwt.claim.sub='${who}';`;
const call = (text, who = user) => sql(`${auth(who)} ${text}`);
const quoted = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

// A published automatic snapshot, as publish_assurance_assessment_snapshot
// would have written it (003's report derivation reads only these columns).
const autoFindings = ['budget', 'schedule', 'risk'].map(domain => ({
  domain, condition: 'on_track', severity: 'information',
  headline: 'Source-backed result', explanation: 'Verified evidence',
  confirmation_state: 'ai_extracted', requiredEvidence: [], sourceExcerpts: [],
}));
const autoVersion = `assessment:${snapshot}`;
const autoCounts = {
  snapshot_documents: 0, assessed_domains: 3, evidence_gaps: 0,
  critical_conditions: 0, actions: 0, confirmed_findings: 0,
};
const autoPayload = (version = autoVersion, extra = {}) => ({
  audience: 'PMO', detail_level: 'Standard',
  sections: { project_health: 'Budget - On Track', key_findings: 'Source-backed result' },
  counts: autoCounts, snapshot_cutoff: '2026-10-16', snapshot_version: version,
  ...extra,
});
// The review id is explicit null for an automatic draft: there is no review.
const reportOp = (reviewId, op, previewId = null, attemptId = null, payload = {}) =>
  call(`select public.assurance_report_operation('${project}',` +
    `${reviewId ? `'${reviewId}'` : 'null'},'${op}',` +
    `${previewId ? `'${previewId}'` : 'null'},${attemptId ? `'${attemptId}'` : 'null'},${quoted(payload)});`);
const previewRow = previewId =>
  JSON.parse(sql(`select to_jsonb(p) from public.report_previews p where id='${previewId}';`));
const cutoffOf = cutoff => (cutoff === null ? 'null' : `'${cutoff}'::date`);
const seedSnapshot = (target, generation, status, fingerprint = 'c'.repeat(64)) =>
  sql(`insert into public.assurance_assessment_snapshots
      (id,project_id,cutoff,generation,status,attempt_id,fingerprint,source_versions,
       evidence_gaps,coverage,findings,actions,metadata)
    values('${target}','${project}','2026-10-16',${generation},'${status}',gen_random_uuid(),'${fingerprint}',
      '[]'::jsonb,'[]'::jsonb,'{}'::jsonb,${quoted(autoFindings)},'[]'::jsonb,'{}'::jsonb);`);
// The canonical approve/check/finish path for a draft without a review.
const autoOp = (previewId, op, payload = {}, projectId = project) =>
  call(`select public.automatic_report_operation('${projectId}','${previewId}','${op}',${quoted(payload)});`);

before(() => {
  if (!port) return;
  assert.match(port, /^\d{4,5}$/);
  sql(`do $$begin
    if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
    if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
    end$$;`, 'postgres');
  sql(`create database ${database};`, 'postgres');
  sql(`create schema auth; create schema storage;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table storage.buckets(id text primary key,name text,public boolean);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,
      metadata jsonb,version text,created_at timestamptz default now(),updated_at timestamptz default now());
    create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
    grant usage on schema auth,storage to authenticated,anon; grant execute on function auth.uid() to authenticated,anon;`);
  const migrations = readdirSync('supabase/migrations')
    .filter(name => name.endsWith('.sql') && !name.includes('project_access_seed')).sort();
  for (const name of migrations) sql(readFileSync(join('supabase/migrations', name), 'utf8'));
  sql(`insert into auth.users values('${user}'),('${reviewer}');
    insert into public.profiles(id) values('${user}'),('${reviewer}');
    insert into public.organizations(id,name) values('${id(9)}','Test');
    insert into public.projects(id,organization_id,name) values('${project}','${id(9)}','Test'),('${otherProject}','${id(9)}','Other');
    insert into public.project_members(project_id,user_id,role) values
      ('${project}','${user}','admin'),('${otherProject}','${user}','admin'),('${project}','${reviewer}','pmo_reviewer');
    grant usage on schema public to authenticated,anon;
    grant select on all tables in schema public to authenticated;`);
});
after(() => {
  if (port) sql(`drop database ${database} with (force);`, 'postgres');
});

test('automatic report approval and export run without an assurance review', { skip: !port }, async t => {
  let preview;
  let version;
  await t.test('an automatic snapshot pins a draft with a null review id', () => {
    seedSnapshot(snapshot, 1, 'partial');
    assert.throws(() => reportOp(null, 'create_automatic', null, null,
      autoPayload(`assessment:${id(77)}`)), /not the published automatic assessment/);
    // An automatic draft never borrows a review identity.
    assert.throws(() => reportOp(user, 'create_automatic', null, null, autoPayload()),
      /not part of an assurance review/);
    preview = JSON.parse(reportOp(null, 'create_automatic', null, null, autoPayload())).id;
    const row = previewRow(preview);
    assert.equal(row.assurance_review_id, null);
    assert.equal(row.snapshot_id, autoVersion);
    assert.equal(row.snapshot_version, autoVersion);
    assert.equal(row.snapshot_cutoff, '2026-10-16');
    assert.equal(row.review_state, 'draft_ai_generated');
    version = row.snapshot_version;
  });

  await t.test('only project managers may approve an automatic draft', () => {
    assert.throws(() => call(
      `select public.automatic_report_operation('${project}','${preview}','approve');`, reviewer),
      /cannot manage reports/);
    assert.throws(() => sql(
      `set role anon; select public.automatic_report_operation('${project}','${preview}','approve');`),
      /permission denied/);
    assert.throws(() => autoOp(preview, 'approve', {}, otherProject),
      /No pinned automatic report draft/);
    // The review-bound RPC no longer runs an automatic lifecycle.
    assert.throws(() => call(
      `select public.assurance_report_operation('${project}',null,'approve','${preview}',null,'{}'::jsonb);`),
      /automatic_report_operation/);
    assert.throws(() => call(
      `select public.assurance_report_operation('${project}',null,'export_check','${preview}',null,'{}'::jsonb);`),
      /automatic_report_operation/);
    assert.equal(previewRow(preview).review_state, 'draft_ai_generated');
  });

  await t.test('approval is atomic, audited and tied to the pinned snapshot', () => {
    assert.equal(JSON.parse(autoOp(preview, 'approve')).id, preview);
    const row = previewRow(preview);
    assert.equal(row.review_state, 'reviewed');
    const audit = JSON.parse(sql(`select to_jsonb(e) from public.audit_events e
      where entity_id='${preview}' and event_type='report_reviewed' order by created_at desc limit 1;`));
    assert.equal(audit.after_state.assessment_snapshot_id, version);
    assert.throws(() => autoOp(preview, 'approve'), /Only a draft/);
  });

  await t.test('export fails on a changed report and commits only the checked revision', () => {
    const check = JSON.parse(autoOp(preview, 'export_check'));
    assert.equal(check.preview.id, preview, 'the export names the draft it rendered');
    assert.match(check.report_fingerprint, /^[0-9a-f]{64}$/);
    const fileName = `${preview}-report.pdf`;
    const path = `${project}/${fileName}`;
    const payload = (fingerprint, extra = {}) => ({
      report_fingerprint: fingerprint, format: 'pdf',
      storage_path: path, file_name: fileName, file_size: 10, ...extra,
    });
    sql(`update public.report_previews set edited_sections='{"project_health":"edited"}'::jsonb where id='${preview}';`);
    assert.throws(() => autoOp(preview, 'export_finish', payload(check.report_fingerprint)), /changed during file creation/);
    assert.throws(() => autoOp(preview, 'export_finish', payload('0'.repeat(64))), /changed during file creation/);
    const fresh = JSON.parse(autoOp(preview, 'export_check')).report_fingerprint;
    assert.throws(() => autoOp(preview, 'export_finish', payload(fresh, { storage_path: `${otherProject}/report.pdf` })), /Invalid report export/);
    assert.throws(() => autoOp(preview, 'export_finish', payload(fresh)), /Invalid report export/);
    sql(`insert into storage.objects(bucket_id, name) values ('project-reports', '${path}');`);
    assert.equal(JSON.parse(autoOp(preview, 'export_finish', payload(fresh))).id, preview);
    assert.equal(previewRow(preview).review_state, 'exported');
    assert.equal(sql(`select count(*) from public.report_exports where report_preview_id='${preview}'`), '1');
  });

  await t.test('a normal supersession stays usable, invalidation blocks every operation', () => {
    const normal = JSON.parse(reportOp(null, 'create_automatic', null, null, autoPayload())).id;
    // Same evidence republished as the next generation: the pinned row goes
    // historical but keeps status partial and the same fingerprints.
    seedSnapshot(id(20), 2, 'complete');
    sql(`update public.assurance_assessment_snapshots set superseded_at=now(), superseded_by='${id(20)}'
      where id='${snapshot}';`);
    autoOp(normal, 'approve');
    assert.equal(previewRow(normal).review_state, 'reviewed');

    // Invalidation marks only the live publication. The pinned historical row
    // keeps status partial, so the live publication is the only signal left.
    sql(`update public.assurance_assessment_snapshots set status='stale' where id='${id(20)}';`);
    assert.throws(() => autoOp(normal, 'export_check'), /evidence changed/);
    assert.throws(() => autoOp(normal, 'export_finish', {}), /evidence changed/);

    // A stale publication cannot open a new draft.
    assert.throws(() => reportOp(null, 'create_automatic', null, null, autoPayload()), /stale/);

    // Invalidation while the pinned row was still live leaves the stale marker
    // on that row itself, and supersession never clears it.
    seedSnapshot(id(21), 3, 'complete');
    sql(`update public.assurance_assessment_snapshots set superseded_at=now(), superseded_by='${id(21)}'
      where id='${id(20)}';`);
    const invalidated = JSON.parse(reportOp(null, 'create_automatic', null, null,
      autoPayload(`assessment:${id(21)}`))).id;
    sql(`update public.assurance_assessment_snapshots set status='stale' where id='${id(21)}';`);
    seedSnapshot(id(22), 4, 'complete');
    sql(`update public.assurance_assessment_snapshots set superseded_at=now(), superseded_by='${id(22)}'
      where id='${id(21)}';`);
    assert.throws(() => autoOp(invalidated, 'approve'), /invalidated/);
  });
});

test('a moved confirmed reporting period re-derives the cut-off it left', { skip: !port }, async t => {
  const job = (cutoff, generation = 1, status = 'succeeded') => sql(
    `insert into public.assurance_assessment_jobs(project_id,cutoff,status,generation,published_generation,attempt_count)
      values('${project}','${cutoff}','${status}',${generation},${generation},0)
      on conflict (project_id,cutoff) do update set generation=excluded.generation,
        status=excluded.status,published_generation=excluded.published_generation,attempt_count=0;`);
  const generationOf = cutoff =>
    sql(`select generation from public.assurance_assessment_jobs
      where project_id='${project}' and cutoff='${cutoff}';`);
  const statusOf = cutoff =>
    sql(`select status from public.assurance_assessment_jobs
      where project_id='${project}' and cutoff='${cutoff}';`);
  const resetJobs = () => sql(`update public.assurance_assessment_jobs
    set generation=1,status='succeeded',published_generation=1,attempt_count=0,
      claim_token=null,claimed_at=null,lease_expires_at=null;`);
  const setPeriod = period => sql(`update public.documents
    set confirmed_reporting_period=${cutoffOf(period)} where id='${doc}';`);

  await t.test('moving forward retires the old cut-off, not only the new one', () => {
    sql(`insert into public.documents(id,project_id,uploader_id,document_type,title,file_name,file_size,
        mime_type,storage_path,processing_status,content_hash,confirmed_evidence_role,confirmed_reporting_period)
      values('${doc}','${project}','${user}','progress_report','Evidence','evidence.pdf',10,
        'application/pdf','evidence','completed',repeat('a',64),'current','2026-08-31');`);
    job('2026-07-31'); job('2026-08-31'); job('2026-09-30');
    sql(`insert into public.assurance_assessment_snapshots
        (project_id,cutoff,generation,status,attempt_id,fingerprint,findings,actions,metadata)
      values('${project}','2026-08-31',1,'complete',gen_random_uuid(),repeat('d',64),
        ${quoted(autoFindings)},'[]'::jsonb,'{}'::jsonb);`);
    setPeriod('2026-09-30');
    assert.equal(generationOf('2026-08-31'), '2', 'the cut-off the document left is re-derived');
    assert.equal(generationOf('2026-09-30'), '2', 'the cut-off it joined is re-derived');
    assert.equal(generationOf('2026-07-31'), '1', 'earlier cut-offs never used the document');
    assert.equal(statusOf('2026-08-31'), 'queued');
    assert.equal(sql(`select status from public.assurance_assessment_snapshots
      where project_id='${project}' and cutoff='2026-08-31' and superseded_at is null;`), 'stale');
  });

  await t.test('moving backward invalidates from the earlier period and clearing invalidates all cut-offs', () => {
    resetJobs();
    setPeriod('2026-08-31');
    assert.equal(generationOf('2026-08-31'), '2');
    assert.equal(generationOf('2026-09-30'), '2');
    assert.equal(generationOf('2026-07-31'), '1');
    resetJobs();
    setPeriod(null);
    assert.equal(sql(`select confirmed_reporting_period from public.documents where id='${doc}'`), '');
    assert.equal(generationOf('2026-08-31'), '2', 'the cleared period still retires its own cut-off');
    assert.equal(generationOf('2026-09-30'), '2');
    assert.equal(generationOf('2026-07-31'), '2', 'the missing-period gap can affect any cut-off');
  });

  await t.test('a role-only change re-derives the period the document already has', () => {
    resetJobs();
    setPeriod('2026-08-31');
    resetJobs();
    sql(`update public.documents set confirmed_evidence_role='baseline' where id='${doc}';`);
    assert.equal(generationOf('2026-08-31'), '2');
    assert.equal(generationOf('2026-09-30'), '2');
    assert.equal(generationOf('2026-07-31'), '1');
    // Without a period the document can belong to any cut-off: unchanged
    // behaviour, every known cut-off is re-derived.
    resetJobs();
    setPeriod(null);
    resetJobs();
    sql(`update public.documents set confirmed_evidence_role='current' where id='${doc}';`);
    assert.equal(generationOf('2026-07-31'), '2');
    assert.equal(generationOf('2026-08-31'), '2');
    assert.equal(generationOf('2026-09-30'), '2');
  });
});
