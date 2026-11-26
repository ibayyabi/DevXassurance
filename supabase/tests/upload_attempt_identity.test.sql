-- Behavior tests for upload attempt identity and ZIP intake fencing
-- (migrations 202611260001/202611260002). Runs inside one transaction that
-- always rolls back. Requires pgTAP.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/upload_attempt_identity.test.sql

begin;
select plan(49);

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, created_at, updated_at)
values ('60000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'upload-attempt@example.invalid', '', now(), '{}'::jsonb, now(), now())
on conflict (id) do nothing;
insert into public.profiles (id, full_name)
values ('60000000-0000-4000-8000-000000000001', 'Upload attempt member')
on conflict (id) do nothing;
insert into public.organizations (id, name)
values ('60000000-0000-4000-8000-000000000002', 'Upload attempt org')
on conflict (id) do nothing;
insert into public.projects (id, organization_id, name)
values ('60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000002', 'Upload attempt project')
on conflict (id) do nothing;
insert into public.project_members (project_id, user_id, role)
values ('60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000001', 'project_manager');
insert into public.document_upload_submissions (id, project_id, created_by, batch_id)
values
  ('60000000-0000-4000-8000-000000000011', '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000101'),
  ('60000000-0000-4000-8000-000000000012', '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000102'),
  ('60000000-0000-4000-8000-000000000013', '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000103');

create temp table upload_results (
  step text primary key,
  document_id uuid,
  job_id uuid,
  attempt_id uuid,
  queued boolean,
  processing_status text,
  created boolean,
  previous_storage_path text
);
create temp table archive_results (
  step text primary key,
  attempt_token uuid,
  manifest jsonb
);

select set_config('request.jwt.claims', '{"sub":"60000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- ---------------------------------------------------------------------------
-- A deliberate new upload of the same name and size is a new attempt.
-- ---------------------------------------------------------------------------
insert into upload_results (step, document_id, attempt_id, created, previous_storage_path)
select 'a1', document_id, attempt_id, created, previous_storage_path
from public.prepare_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000011', null,
  '60000000-0000-4000-8000-000000000003/a1-plan.pdf', null,
  'Plan', 'plan.pdf', 10, 'application/pdf', 'unknown', null, null, null, null);
select ok((select created from upload_results where step = 'a1'), 'the first upload creates a document row');

insert into upload_results (step, document_id, job_id, queued, processing_status, created)
select 'fa1', document_id, job_id, queued, processing_status, created
from public.finalize_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000011',
  '60000000-0000-4000-8000-000000000003/a1-plan.pdf', 'plan.pdf', 10, 'application/pdf',
  repeat('a', 64), 'Plan', 'unknown', null, null, null, null, true,
  'upload', null, (select attempt_id from upload_results where step = 'a1'));
select ok(
  (select job_id is not null and queued from upload_results where step = 'fa1'),
  'finalize queues the parse job for the prepared attempt');
select is(
  (select processing_status::text from public.documents where id = (select document_id from upload_results where step = 'a1')),
  'queued', 'finalize moves the document to queued');
select is(
  (select content_hash from public.documents where id = (select document_id from upload_results where step = 'a1')),
  repeat('a', 64), 'finalize stores the server-computed content identity');

insert into upload_results (step, document_id, attempt_id, created, previous_storage_path)
select 'a2', document_id, attempt_id, created, previous_storage_path
from public.prepare_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000011', null,
  '60000000-0000-4000-8000-000000000003/a2-plan.pdf', null,
  'Plan', 'plan.pdf', 10, 'application/pdf', 'unknown', null, null, null, null);
select ok((select created from upload_results where step = 'a2'), 'the same name and size creates a second document');
select ok(
  (select document_id from upload_results where step = 'a2') <> (select document_id from upload_results where step = 'a1'),
  'the deliberate re-upload has its own document id');
select ok(
  (select attempt_id from upload_results where step = 'a2') <> (select attempt_id from upload_results where step = 'a1'),
  'the deliberate re-upload has its own attempt identity');

insert into upload_results (step, document_id, job_id, queued, processing_status, created)
select 'fa2', document_id, job_id, queued, processing_status, created
from public.finalize_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000011',
  '60000000-0000-4000-8000-000000000003/a2-plan.pdf', 'plan.pdf', 10, 'application/pdf',
  repeat('b', 64), 'Plan', 'unknown', null, null, null, null, true,
  'upload', null, (select attempt_id from upload_results where step = 'a2'));
select ok((select queued from upload_results where step = 'fa2'), 'the second attempt receives its own applicable job');
select is(
  (select content_hash from public.documents where id = (select document_id from upload_results where step = 'a1')),
  repeat('a', 64), 'the prior evidence keeps its content identity');
select is(
  (select count(*) from public.ai_jobs
   where document_id in ((select document_id from upload_results where step = 'a1'), (select document_id from upload_results where step = 'a2'))),
  2::bigint, 'both attempts own exactly one job');

-- ---------------------------------------------------------------------------
-- Replaying one attempt is idempotent and repairs a regressed document row.
-- ---------------------------------------------------------------------------
select is(
  (select job_id from public.finalize_document_upload(
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000011',
    '60000000-0000-4000-8000-000000000003/a1-plan.pdf', 'plan.pdf', 10, 'application/pdf',
    repeat('a', 64), 'Plan', 'unknown', null, null, null, null, true,
    'upload', null, (select attempt_id from upload_results where step = 'a1'))),
  (select job_id from upload_results where step = 'fa1'), 'replaying an active attempt returns its job');
select is(
  (select count(*) from public.ai_jobs where document_id = (select document_id from upload_results where step = 'a1')),
  1::bigint, 'replaying an active attempt creates no duplicate job');

update public.ai_jobs set status = 'completed' where id = (select job_id from upload_results where step = 'fa1');
update public.documents set processing_status = 'completed' where id = (select document_id from upload_results where step = 'a1');

insert into upload_results (step, document_id, job_id, queued, processing_status, created)
select 'fa1-replay', document_id, job_id, queued, processing_status, created
from public.finalize_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000011',
  '60000000-0000-4000-8000-000000000003/a1-plan.pdf', 'plan.pdf', 10, 'application/pdf',
  repeat('a', 64), 'Plan', 'unknown', null, null, null, null, true,
  'upload', null, (select attempt_id from upload_results where step = 'a1'));
select ok(
  (select job_id from upload_results where step = 'fa1-replay') = (select job_id from upload_results where step = 'fa1')
    and not (select queued from upload_results where step = 'fa1-replay')
    and (select processing_status from upload_results where step = 'fa1-replay') = 'completed',
  'a terminal replay returns the same job without queuing again');

update public.documents set processing_status = 'uploaded' where id = (select document_id from upload_results where step = 'a1');
select public.finalize_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000011',
  '60000000-0000-4000-8000-000000000003/a1-plan.pdf', 'plan.pdf', 10, 'application/pdf',
  repeat('a', 64), 'Plan', 'unknown', null, null, null, null, true,
  'upload', null, (select attempt_id from upload_results where step = 'a1'));
select is(
  (select processing_status::text from public.documents where id = (select document_id from upload_results where step = 'a1')),
  'completed', 'a replay repairs a document regressed to uploaded');
select is(
  (select count(*) from public.ai_jobs where document_id = (select document_id from upload_results where step = 'a1')),
  1::bigint, 'the repair creates no duplicate job');

select throws_ok(
  format('select public.finalize_document_upload(%L, %L, %L, %L, %s, %L, %L, %L, %L, null, null, null, null, true, %L, null, %L)',
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000011',
    '60000000-0000-4000-8000-000000000003/a1-plan.pdf', 'plan.pdf', 10, 'application/pdf',
    repeat('f', 64), 'Plan', 'unknown', 'upload', (select attempt_id from upload_results where step = 'a1')),
  'P0001', null, 'changed content under the same attempt is rejected');

-- ---------------------------------------------------------------------------
-- Explicit retry stays on its attempt; a stale attempt cannot move it.
-- ---------------------------------------------------------------------------
insert into upload_results (step, document_id, attempt_id, created, previous_storage_path)
select 'b1', document_id, attempt_id, created, previous_storage_path
from public.prepare_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012', null,
  '60000000-0000-4000-8000-000000000003/b1-plan.pdf', null,
  'Plan', 'plan.pdf', 10, 'application/pdf', 'unknown', null, null, null, null);
select ok((select created from upload_results where step = 'b1'), 'the retry fixture document is created');

insert into upload_results (step, document_id, attempt_id, created)
select 'b1-replayed', document_id, attempt_id, created
from public.prepare_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012', null,
  '60000000-0000-4000-8000-000000000003/b1-plan.pdf', (select attempt_id from upload_results where step = 'b1'),
  'Plan', 'plan.pdf', 10, 'application/pdf', 'unknown', null, null, null, null);
select is((select document_id from upload_results where step = 'b1-replayed'),
  (select document_id from upload_results where step = 'b1'), 'replayed prepare returns the existing document');
select ok(not (select created from upload_results where step = 'b1-replayed'), 'replayed prepare does not add evidence');

insert into upload_results (step, document_id, attempt_id, created, previous_storage_path)
select 'b2', document_id, attempt_id, created, previous_storage_path
from public.prepare_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012',
  (select document_id from upload_results where step = 'b1'),
  '60000000-0000-4000-8000-000000000003/b2-plan.pdf',
  (select attempt_id from upload_results where step = 'b1'),
  'Plan', 'plan.pdf', 10, 'application/pdf', 'unknown', null, null, null, null);
select is(
  (select document_id from upload_results where step = 'b2'),
  (select document_id from upload_results where step = 'b1'), 'an explicit retry reuses its document id');
select is(
  (select previous_storage_path from upload_results where step = 'b2'),
  '60000000-0000-4000-8000-000000000003/b1-plan.pdf', 'the retry reports the superseded candidate path');
select isnt((select attempt_id from upload_results where step = 'b2'),
  (select attempt_id from upload_results where step = 'b1'), 'retry rotates the attempt id');

select throws_ok(
  format('select public.prepare_document_upload(%L, %L, null, %L, %L, %L, %L, 10, %L, %L, null, null, null, null)',
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012',
    '60000000-0000-4000-8000-000000000003/b1-plan.pdf',
    (select attempt_id from upload_results where step = 'b1'), 'Plan', 'plan.pdf', 'application/pdf', 'unknown'),
  'P0001', null, 'replaying an initial prepare superseded by a retry cannot create a duplicate');

select throws_ok(
  format('select public.prepare_document_upload(%L, %L, %L, %L, %L, %L, %L, 10, %L, %L, null, null, null, null)',
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012',
    (select document_id from upload_results where step = 'b1'),
    '60000000-0000-4000-8000-000000000003/b3-plan.pdf',
    (select attempt_id from upload_results where step = 'b1'), 'Plan', 'plan.pdf', 'application/pdf', 'unknown'),
  'P0001', null, 'a stale prepare cannot mutate the current attempt');

select throws_ok(
  format('select public.finalize_document_upload(%L, %L, %L, %L, 10, %L, %L, %L, %L, null, null, null, null, true, %L, null, %L)',
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012',
    '60000000-0000-4000-8000-000000000003/b1-plan.pdf', 'plan.pdf', 'application/pdf',
    repeat('c', 64), 'Plan', 'unknown', 'upload', (select attempt_id from upload_results where step = 'b1')),
  'P0001', null, 'a superseded path cannot finalize the current attempt');

select throws_ok(
  $$select public.finalize_document_upload(
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012',
    '60000000-0000-4000-8000-000000000003/b1-plan.pdf', 'plan.pdf', 10, 'application/pdf',
    repeat('c', 64), 'Plan', 'unknown', null, null, null, null, true)$$,
  'P0001', null, 'a path-only replay cannot create evidence from a superseded path');

insert into upload_results (step, document_id, job_id, queued, processing_status, created)
select 'fb2', document_id, job_id, queued, processing_status, created
from public.finalize_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012',
  '60000000-0000-4000-8000-000000000003/b2-plan.pdf', 'plan.pdf', 10, 'application/pdf',
  repeat('c', 64), 'Plan', 'unknown', null, null, null, null, true,
  'upload', null, (select attempt_id from upload_results where step = 'b2'));
select ok((select queued from upload_results where step = 'fb2'), 'the retried attempt finalizes into a job');

-- ---------------------------------------------------------------------------
-- ZIP preparation and manifest claim fences.
-- ---------------------------------------------------------------------------
insert into upload_results (step, attempt_id)
select 'zip1', attempt_id
from public.prepare_archive_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
  'bundle.zip', '60000000-0000-4000-8000-000000000003/c1-bundle.zip', null);
select ok((select attempt_id from upload_results where step = 'zip1') is not null, 'a fresh archive upload is claimed once');

insert into upload_results (step, attempt_id)
select 'zip2', attempt_id
from public.prepare_archive_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
  'bundle.zip', '60000000-0000-4000-8000-000000000003/c2-bundle.zip',
  (select attempt_id from upload_results where step = 'zip1'));
select isnt(
  (select attempt_id from upload_results where step = 'zip2'),
  (select attempt_id from upload_results where step = 'zip1'), 'an explicit archive retry rotates its attempt identity');
select throws_ok(
  format('select public.prepare_archive_upload(%L, %L, %L, %L, %L)',
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
    'bundle.zip', '60000000-0000-4000-8000-000000000003/c3-bundle.zip',
    (select attempt_id from upload_results where step = 'zip1')),
  'P0001', null, 'a stale archive prepare cannot move a newer attempt');
select ok(
  (select archive_manifest->'cleanupPaths' from public.document_upload_submissions where id = '60000000-0000-4000-8000-000000000013')
    ? '60000000-0000-4000-8000-000000000003/c1-bundle.zip',
  'the archive retry records its superseded candidate path');

insert into archive_results (step, attempt_token, manifest)
select 'claim1', attempt_token, manifest
from public.claim_archive_import(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
  '60000000-0000-4000-8000-000000000003/c2-bundle.zip', 'fingerprint-1', null);
select is(
  (select manifest->>'status' from archive_results where step = 'claim1'),
  'processing', 'the claim marks the manifest as processing');

select throws_ok(
  format('select public.claim_archive_import(%L, %L, %L, %L, null)',
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
    '60000000-0000-4000-8000-000000000003/c2-bundle.zip', 'fingerprint-1'),
  'P0001', null, 'an overlapping import is rejected');

select ok(
  public.save_archive_manifest(
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
    (select attempt_token from archive_results where step = 'claim1'),
    (select (manifest - 'attemptToken') || jsonb_build_object('status', 'cleanup_pending')
       from archive_results where step = 'claim1')),
  'the claiming attempt can save its manifest without echoing managed fields');
select throws_ok(
  $$select public.claim_archive_import(
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
    '60000000-0000-4000-8000-000000000003/c2-bundle.zip', 'fingerprint-1', null)$$,
  'P0001', null, 'cleanup keeps the lease until the attempt releases it');
select ok(
  not public.save_archive_manifest(
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
    gen_random_uuid(),
    (select manifest from archive_results where step = 'claim1')),
  'a foreign token cannot save the manifest');
select ok(
  public.complete_archive_cleanup(
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
    (select attempt_token from archive_results where step = 'claim1'),
    (select manifest from archive_results where step = 'claim1') || jsonb_build_object('status', 'complete', 'cleanupPaths', '[]'::jsonb)),
  'the claiming attempt completes cleanup');
select is(
  (select archive_storage_path from public.document_upload_submissions where id = '60000000-0000-4000-8000-000000000013'),
  null::text, 'cleanup clears the temporary archive path');
select is(
  (select archive_manifest->>'completedStoragePath' from public.document_upload_submissions where id = '60000000-0000-4000-8000-000000000013'),
  '60000000-0000-4000-8000-000000000003/c2-bundle.zip', 'cleanup stores the path identity needed to replay the result');
select ok(
  not public.save_archive_manifest(
    '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013',
    (select attempt_token from archive_results where step = 'claim1'),
    (select manifest from archive_results where step = 'claim1')),
  'a completed attempt cannot overwrite its terminal manifest');

-- ---------------------------------------------------------------------------
-- A duplicate member identity returns the canonical document even when the
-- losing candidate used a different Storage path.
-- ---------------------------------------------------------------------------
insert into upload_results (step, document_id, job_id, queued, created)
select 'member1', document_id, job_id, queued, created
from public.create_document_with_job(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013', 'member-1',
  'notes.txt', 'notes.txt', 12, 'text/plain',
  '60000000-0000-4000-8000-000000000003/d1-notes.txt', 'unknown', null, true,
  'zip_import', '{}'::jsonb, repeat('d', 64));
select ok((select created from upload_results where step = 'member1'), 'the first archive member is created');

insert into upload_results (step, document_id, job_id, queued, created)
select 'member2', document_id, job_id, queued, created
from public.create_document_with_job(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000013', 'member-1',
  'notes.txt', 'notes.txt', 12, 'text/plain',
  '60000000-0000-4000-8000-000000000003/d2-notes.txt', 'unknown', null, true,
  'zip_import', '{}'::jsonb, repeat('d', 64));
select is(
  (select document_id from upload_results where step = 'member2'),
  (select document_id from upload_results where step = 'member1'),
  'a duplicate member identity returns the canonical document id');
select ok(not (select created from upload_results where step = 'member2'), 'a duplicate member identity creates no second document');
select is(
  (select count(*) from public.documents
   where submission_id = '60000000-0000-4000-8000-000000000013' and archive_member_identity = 'member-1'),
  1::bigint, 'the submission/member identity is unique');

-- ---------------------------------------------------------------------------
-- Stale failure reports never demote a newer or finished attempt.
-- ---------------------------------------------------------------------------
select ok(
  not public.fail_document_upload(
    '60000000-0000-4000-8000-000000000003', (select document_id from upload_results where step = 'a1'),
    '60000000-0000-4000-8000-000000000003/a1-plan.pdf'),
  'a finished attempt cannot be marked failed');
select is(
  (select processing_status::text from public.documents where id = (select document_id from upload_results where step = 'a1')),
  'completed', 'the finished attempt keeps its terminal state');

insert into upload_results (step, document_id)
select 'fail1', document_id
from public.prepare_document_upload(
  '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000012', null,
  '60000000-0000-4000-8000-000000000003/b4-plan.pdf', null,
  'Plan', 'plan.pdf', 10, 'application/pdf', 'unknown', null, null, null, null);
select ok(
  not public.fail_document_upload(
    '60000000-0000-4000-8000-000000000003', (select document_id from upload_results where step = 'fail1'),
    '60000000-0000-4000-8000-000000000003/b1-plan.pdf'),
  'a failure with a foreign path is a no-op');
select is(
  (select processing_status::text from public.documents where id = (select document_id from upload_results where step = 'fail1')),
  'uploaded', 'the foreign failure leaves the attempt untouched');
select ok(
  public.fail_document_upload(
    '60000000-0000-4000-8000-000000000003', (select document_id from upload_results where step = 'fail1'),
    '60000000-0000-4000-8000-000000000003/b4-plan.pdf'),
  'the owning failure is applied');

select * from finish();
rollback;
