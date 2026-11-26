-- ZIP intake fencing: archive manifests are shared state, so every transform
-- (prepare, import, replacement, failure, cleanup) is either claimed under a
-- row lock or compared-and-swapped against the attempt token minted by the
-- claim. A stale or overlapping request can therefore neither overwrite a
-- newer attempt's manifest nor delete Storage objects it no longer owns.

-- ---------------------------------------------------------------------------
-- Prepare (or explicitly retry) the archive object for one submission. A new
-- submission is claimed once; a retry must name the attempt it retries. The
-- replaced candidate path is recorded as a cleanup path only when this
-- submission owns it.
-- ---------------------------------------------------------------------------
create or replace function public.prepare_archive_upload(
  p_project_id uuid,
  p_submission_id uuid,
  p_archive_name text,
  p_storage_path text,
  p_attempt_id uuid
)
returns table (
  submission_id uuid,
  attempt_id uuid
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_submission public.document_upload_submissions%rowtype;
  v_manifest jsonb;
  v_status text;
  v_current_attempt text;
  v_attempt_id uuid := gen_random_uuid();
  v_cleanup_paths jsonb;
  v_previous_path text;
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_submission_id is null or p_archive_name is null or p_storage_path is null then
    raise exception 'Submission, archive name, and storage path are required.';
  end if;
  if split_part(p_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;

  select * into v_submission
  from public.document_upload_submissions
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = auth.uid()
  for update;

  if not found then
    raise exception 'Evidence submission was not found in this project.';
  end if;

  v_manifest := case
    when jsonb_typeof(v_submission.archive_manifest) = 'object' then v_submission.archive_manifest
    else '{}'::jsonb
  end;
  v_status := v_manifest->>'status';
  v_current_attempt := v_manifest->>'attemptId';

  if p_attempt_id is not null then
    if v_current_attempt is distinct from p_attempt_id::text then
      raise exception 'This archive upload attempt is no longer current. Start the archive again.';
    end if;
    if coalesce(v_status, 'uploading') not in ('uploading', 'upload_failed') then
      raise exception 'This archive upload attempt is no longer current. Start the archive again.';
    end if;
  else
    if v_current_attempt is not null and v_submission.archive_storage_path = p_storage_path
      and v_status in ('uploading', 'upload_failed') then
      return query select p_submission_id, v_current_attempt::uuid;
      return;
    end if;
    if v_current_attempt is not null
      or v_submission.archive_storage_path is not null
      or coalesce(v_status, 'uploading') in ('processing', 'retry_required', 'cleanup_pending', 'complete', 'superseded') then
      raise exception 'This archive submission is already in use. Start a new archive upload.';
    end if;
  end if;

  select coalesce(jsonb_agg(candidate.path), '[]'::jsonb)
  into v_cleanup_paths
  from (
    select value as path
    from jsonb_array_elements_text(coalesce(v_manifest->'cleanupPaths', '[]'::jsonb))
  ) as candidate
  where candidate.path like p_project_id::text || '/%';

  v_previous_path := v_submission.archive_storage_path;
  if v_previous_path is not null
    and v_previous_path <> p_storage_path
    and v_previous_path like p_project_id::text || '/%'
    and not (v_cleanup_paths ? v_previous_path) then
    v_cleanup_paths := v_cleanup_paths || to_jsonb(v_previous_path);
  end if;

  v_manifest := v_manifest || jsonb_build_object(
    'status', 'uploading',
    'attemptId', v_attempt_id,
    'cleanupPaths', v_cleanup_paths
  );

  update public.document_upload_submissions
  set
    archive_name = p_archive_name,
    archive_storage_path = p_storage_path,
    archive_manifest = v_manifest
  where id = p_submission_id;

  return query select p_submission_id, v_attempt_id;
end;
$$;

revoke all on function public.prepare_archive_upload(uuid, uuid, text, text, uuid) from public, anon;
grant execute on function public.prepare_archive_upload(uuid, uuid, text, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Claim the import of the archive object this submission currently owns.
-- Overlapping imports (and cleanups) serialize here: one wins the attempt
-- token, the other is told the import is already in progress. A crashed claim
-- is taken over only after its heartbeat is stale.
-- ---------------------------------------------------------------------------
create or replace function public.claim_archive_import(
  p_project_id uuid,
  p_submission_id uuid,
  p_storage_path text,
  p_fingerprint text,
  p_retry_member_identity text default null
)
returns table (
  attempt_token uuid,
  manifest jsonb
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_submission public.document_upload_submissions%rowtype;
  v_manifest jsonb;
  v_status text;
  v_claimed_at timestamptz;
  v_token uuid := gen_random_uuid();
  v_allowed boolean;
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_submission_id is null or p_storage_path is null or p_fingerprint is null then
    raise exception 'Submission, storage path, and fingerprint are required.';
  end if;

  select * into v_submission
  from public.document_upload_submissions
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = auth.uid()
  for update;

  if not found then
    raise exception 'Evidence submission was not found in this project.';
  end if;
  if v_submission.archive_storage_path is distinct from p_storage_path then
    raise exception 'This archive upload attempt is no longer current.';
  end if;

  v_manifest := case
    when jsonb_typeof(v_submission.archive_manifest) = 'object' then v_submission.archive_manifest
    else null
  end;
  if v_manifest is null then
    v_manifest := jsonb_build_object(
      'fingerprint', p_fingerprint,
      'members', '[]'::jsonb,
      'cleanupPaths', '[]'::jsonb
    );
  elsif (v_manifest->>'fingerprint') is null then
    v_manifest := v_manifest || jsonb_build_object('fingerprint', p_fingerprint);
  elsif (v_manifest->>'fingerprint') <> p_fingerprint then
    raise exception 'This archive changed after it was prepared. Start the archive again.';
  end if;

  if p_retry_member_identity is not null and not exists (
    select 1
    from jsonb_array_elements(coalesce(v_manifest->'members', '[]'::jsonb)) as member
    where member->>'identity' = p_retry_member_identity
      and member->>'status' = 'failed'
  ) then
    raise exception 'This archive member is not available for retry.';
  end if;

  v_status := coalesce(v_manifest->>'status', 'uploading');
  v_claimed_at := nullif(v_manifest->>'claimStartedAt', '')::timestamptz;
  v_allowed := v_status in ('uploading', 'upload_failed', 'retry_required')
    or (v_status in ('processing', 'cleanup_pending')
      and (v_claimed_at is null or v_claimed_at < now() - interval '15 minutes'));
  if not v_allowed then
    raise exception 'Archive import is already in progress for this submission. Refresh and retry.';
  end if;

  v_manifest := v_manifest || jsonb_build_object(
    'status', 'processing',
    'attemptToken', v_token,
    'claimStartedAt', now()
  );

  update public.document_upload_submissions
  set archive_manifest = v_manifest
  where id = p_submission_id;

  return query select v_token, v_manifest;
end;
$$;

revoke all on function public.claim_archive_import(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.claim_archive_import(uuid, uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Compare-and-swap every manifest write against the claimed attempt token.
-- Returns false when this request no longer owns the submission, in which case
-- the caller must stop without touching Storage.
-- ---------------------------------------------------------------------------
create or replace function public.save_archive_manifest(
  p_project_id uuid,
  p_submission_id uuid,
  p_attempt_token uuid,
  p_manifest jsonb,
  p_release_claim boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  update public.document_upload_submissions
  set archive_manifest = p_manifest || jsonb_build_object(
    'attemptId', archive_manifest->'attemptId',
    'attemptToken', case when p_release_claim then null else p_attempt_token end,
    'claimStartedAt', case when p_release_claim then null else clock_timestamp() end
  )
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = auth.uid()
    and (archive_manifest->>'attemptToken') = p_attempt_token::text;

  return found;
end;
$$;

revoke all on function public.save_archive_manifest(uuid, uuid, uuid, jsonb, boolean) from public, anon;
grant execute on function public.save_archive_manifest(uuid, uuid, uuid, jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Final cleanup write: clear the temporary archive path only while this
-- request still owns the attempt.
-- ---------------------------------------------------------------------------
create or replace function public.complete_archive_cleanup(
  p_project_id uuid,
  p_submission_id uuid,
  p_attempt_token uuid,
  p_manifest jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  update public.document_upload_submissions
  set
    archive_storage_path = null,
    archive_manifest = p_manifest || jsonb_build_object(
      'completedStoragePath', archive_storage_path, 'attemptToken', null, 'claimStartedAt', null
    )
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = auth.uid()
    and (archive_manifest->>'attemptToken') = p_attempt_token::text;

  return found;
end;
$$;

revoke all on function public.complete_archive_cleanup(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function public.complete_archive_cleanup(uuid, uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Fenced archive upload failure: only the current upload attempt can mark its
-- own archive as interrupted. A stale failure is a no-op.
-- ---------------------------------------------------------------------------
create or replace function public.fail_archive_upload(
  p_project_id uuid,
  p_submission_id uuid,
  p_archive_storage_path text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_submission public.document_upload_submissions%rowtype;
  v_manifest jsonb;
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  select * into v_submission
  from public.document_upload_submissions
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = auth.uid()
  for update;

  if not found then
    return false;
  end if;
  if p_archive_storage_path is null or v_submission.archive_storage_path is distinct from p_archive_storage_path then
    return false;
  end if;

  v_manifest := case
    when jsonb_typeof(v_submission.archive_manifest) = 'object' then v_submission.archive_manifest
    else '{}'::jsonb
  end;
  if coalesce(v_manifest->>'status', 'uploading') not in ('uploading', 'upload_failed') then
    return false;
  end if;

  update public.document_upload_submissions
  set archive_manifest = v_manifest || jsonb_build_object('status', 'upload_failed')
  where id = p_submission_id;

  return true;
end;
$$;

revoke all on function public.fail_archive_upload(uuid, uuid, text) from public, anon;
grant execute on function public.fail_archive_upload(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Move the previous archive's lineage to its own submission and hand the
-- current submission to the new content in one transaction. The old manifest
-- is retired as 'superseded' so neither import nor cleanup can touch it again;
-- its stored content is retained.
-- ---------------------------------------------------------------------------
create or replace function public.replace_archive_submission(
  p_project_id uuid,
  p_submission_id uuid,
  p_expected_storage_path text,
  p_expected_fingerprint text,
  p_archive_name text,
  p_new_storage_path text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_submission public.document_upload_submissions%rowtype;
  v_manifest jsonb;
  v_previous_path text;
  v_remaining_paths jsonb;
  v_status text;
  v_replacement_id uuid;
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_new_storage_path is null or split_part(p_new_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;

  select * into v_submission
  from public.document_upload_submissions
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = auth.uid()
  for update;

  if not found then
    raise exception 'Evidence submission was not found in this project.';
  end if;
  if v_submission.archive_storage_path is distinct from p_expected_storage_path then
    raise exception 'This archive upload attempt is no longer current.';
  end if;

  v_manifest := case
    when jsonb_typeof(v_submission.archive_manifest) = 'object' then v_submission.archive_manifest
    else null
  end;
  if v_manifest is null or (v_manifest->>'fingerprint') is distinct from p_expected_fingerprint then
    raise exception 'This archive changed after it was prepared. Start the archive again.';
  end if;
  v_status := coalesce(v_manifest->>'status', 'uploading');
  if v_status not in ('uploading', 'upload_failed') then
    raise exception 'This archive import already started.';
  end if;

  v_previous_path := case
    when jsonb_typeof(v_manifest->'cleanupPaths') = 'array'
      and jsonb_array_length(v_manifest->'cleanupPaths') > 0
      then nullif(v_manifest->'cleanupPaths'->>(jsonb_array_length(v_manifest->'cleanupPaths') - 1), '')
    else null
  end;
  select coalesce(jsonb_agg(candidate.path), '[]'::jsonb)
  into v_remaining_paths
  from (
    select value as path
    from jsonb_array_elements_text(coalesce(v_manifest->'cleanupPaths', '[]'::jsonb))
  ) as candidate
  where candidate.path is distinct from v_previous_path
    and candidate.path like p_project_id::text || '/%';

  insert into public.document_upload_submissions (project_id, created_by, batch_id)
  values (p_project_id, auth.uid(), v_submission.batch_id)
  returning id into v_replacement_id;

  update public.document_upload_submissions
  set
    archive_name = p_archive_name,
    archive_storage_path = p_new_storage_path,
    archive_manifest = null
  where id = v_replacement_id;

  update public.document_upload_submissions
  set
    archive_storage_path = v_previous_path,
    archive_manifest = v_manifest
      || jsonb_build_object('status', 'superseded', 'cleanupPaths', v_remaining_paths)
  where id = p_submission_id;

  return v_replacement_id;
end;
$$;

revoke all on function public.replace_archive_submission(uuid, uuid, text, text, text, text) from public, anon;
grant execute on function public.replace_archive_submission(uuid, uuid, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Atomic archive-member intake: the document and its parse job are created as
-- one pair inside one transaction. Idempotent on storage_path, and — because a
-- concurrent finalize of the SAME submission/member can win with a different
-- candidate Storage path — the unique conflict falls back to the canonical row
-- selected by (submission_id, archive_member_identity) so the caller always
-- observes a non-null document id instead of turning the member into a failure.
-- ---------------------------------------------------------------------------
create or replace function public.create_document_with_job(
  p_project_id uuid,
  p_submission_id uuid,
  p_archive_member_identity text,
  p_title text,
  p_file_name text,
  p_file_size bigint,
  p_mime_type text,
  p_storage_path text,
  p_document_type text,
  p_document_date date,
  p_process_automatically boolean,
  p_job_source text,
  p_job_metadata jsonb default '{}'::jsonb,
  p_content_hash text default null
)
returns table (
  document_id uuid,
  job_id uuid,
  queued boolean,
  created boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_document_type public.document_type;
  existing_document public.documents%rowtype;
  new_document_id uuid;
  new_job_id uuid;
  active_job_id uuid;
begin
  if p_project_id is null or p_storage_path is null or p_file_name is null then
    raise exception 'Project, file name, and storage path are required.';
  end if;

  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  if split_part(p_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;

  v_document_type := coalesce(nullif(p_document_type, ''), 'unknown')::public.document_type;

  select * into existing_document
  from public.documents
  where storage_path = p_storage_path
  for update;

  if found then
    if existing_document.project_id <> p_project_id then
      raise exception 'Storage path does not belong to the target project.';
    end if;

    select jobs.id into active_job_id
    from public.ai_jobs as jobs
    where jobs.document_id = existing_document.id
      and jobs.job_type = 'parse_document'
      and jobs.status in ('queued', 'processing')
    order by jobs.created_at
    limit 1;

    return query
      select existing_document.id, active_job_id, active_job_id is not null, false;
    return;
  end if;

  begin
    insert into public.documents (
      project_id,
      uploader_id,
      submission_id,
      archive_member_identity,
      document_type,
      title,
      file_name,
      file_size,
      mime_type,
      storage_path,
      document_date,
      processing_status,
      processing_error,
      content_hash
    ) values (
      p_project_id,
      auth.uid(),
      p_submission_id,
      p_archive_member_identity,
      v_document_type,
      p_title,
      p_file_name,
      p_file_size,
      p_mime_type,
      p_storage_path,
      p_document_date,
      case when p_process_automatically then 'queued'::public.document_processing_status else 'needs_review'::public.document_processing_status end,
      case
        when p_process_automatically then null
        else 'File retained as reference evidence; this format is not automatically analyzed.'
      end,
      -- Content identity crosses the atomic boundary: checkpoint readers only
      -- trust findings attributable to the document's current content.
      nullif(p_content_hash, '')
    )
    returning id into new_document_id;
  exception
    when unique_violation then
      -- A concurrent finalize won the race: prefer the row for this storage
      -- path, otherwise the canonical row for this submission/member identity
      -- (its candidate path may differ from ours).
      select * into existing_document
      from public.documents
      where storage_path = p_storage_path;

      if not found and p_archive_member_identity is not null and p_submission_id is not null then
        select * into existing_document
        from public.documents
        where project_id = p_project_id
          and submission_id = p_submission_id
          and archive_member_identity = p_archive_member_identity;
      end if;

      if not found then
        raise;
      end if;
      if existing_document.project_id <> p_project_id then
        raise exception 'Storage path does not belong to the target project.';
      end if;

      select jobs.id into active_job_id
      from public.ai_jobs as jobs
      where jobs.document_id = existing_document.id
        and jobs.job_type = 'parse_document'
        and jobs.status in ('queued', 'processing')
      order by jobs.created_at
      limit 1;

      return query
        select existing_document.id, active_job_id, active_job_id is not null, false;
      return;
  end;

  if p_process_automatically then
    insert into public.ai_jobs (
      project_id,
      document_id,
      job_type,
      status,
      metadata
    ) values (
      p_project_id,
      new_document_id,
      'parse_document',
      'queued',
      coalesce(p_job_metadata, '{}'::jsonb)
        || jsonb_build_object('source', coalesce(p_job_source, 'zip_import'))
    )
    returning id into new_job_id;

    return query
      select new_document_id, new_job_id, true, true;
  else
    return query
      select new_document_id, null::uuid, false, true;
  end if;
end;
$$;

revoke all on function public.create_document_with_job(uuid, uuid, text, text, text, bigint, text, text, text, date, boolean, text, jsonb, text) from public, anon;
grant execute on function public.create_document_with_job(uuid, uuid, text, text, text, bigint, text, text, text, date, boolean, text, jsonb, text) to authenticated;
