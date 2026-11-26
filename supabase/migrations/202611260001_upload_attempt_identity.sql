-- Upload attempt identity and atomic finalize.
--
-- A filename and a size never identify a retry. Every prepare call mints (or
-- receives) an upload_attempt_id, an explicit retry carries the attempt it is
-- retrying, and finalize resolves the document row strictly by the Storage path
-- the server authorized. Finalization now performs the identity write, the
-- status transition and the parse-job insert in one transaction under a row
-- lock, so overlapping finalize calls can no longer regress a document back to
-- 'uploaded' or leave a deduplicated job without a matching document state.

alter table public.documents
  add column upload_attempt_id uuid;

create unique index documents_project_upload_attempt_idx
  on public.documents (project_id, upload_attempt_id)
  where upload_attempt_id is not null;

comment on column public.documents.upload_attempt_id is
  'Server-minted identity of the current upload attempt for this document row; a retry carries it and a new file never inherits it.';

-- ---------------------------------------------------------------------------
-- Prepare one regular (non-archive) upload attempt. Without a document id the
-- call always creates a new row: a deliberate re-upload of the same file name
-- and byte size is a new attempt with its own storage path and document id.
-- With a document id the call is an explicit retry: it swaps in a fresh,
-- fenced storage path only while the row is still the unfinalized attempt the
-- caller names, so a stale prepare can never mutate a newer attempt.
-- ---------------------------------------------------------------------------
create or replace function public.prepare_document_upload(
  p_project_id uuid,
  p_submission_id uuid,
  p_document_id uuid,
  p_storage_path text,
  p_attempt_id uuid,
  p_title text,
  p_file_name text,
  p_file_size bigint,
  p_mime_type text,
  p_document_type text,
  p_document_type_hint text,
  p_document_date date,
  p_reporting_period date,
  p_workstream text
)
returns table (
  document_id uuid,
  attempt_id uuid,
  created boolean,
  previous_storage_path text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_attempt_id uuid := case when p_document_id is null then coalesce(p_attempt_id, gen_random_uuid())
    else gen_random_uuid() end;
  v_document_id uuid;
  v_created boolean := false;
  v_previous_storage_path text;
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_project_id is null or p_submission_id is null or p_storage_path is null or p_file_name is null then
    raise exception 'Project, submission, file name, and storage path are required.';
  end if;
  if split_part(p_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;
  if not exists (
    select 1
    from public.document_upload_submissions
    where id = p_submission_id
      and project_id = p_project_id
      and created_by = auth.uid()
  ) then
    raise exception 'Evidence submission was not found in this project.';
  end if;

  if p_document_id is null then
    insert into public.documents (
      id,
      project_id,
      uploader_id,
      submission_id,
      upload_attempt_id,
      document_type,
      document_type_hint,
      title,
      file_name,
      file_size,
      mime_type,
      storage_path,
      document_date_hint,
      reporting_period_hint,
      workstream_hint,
      processing_status
    ) values (
      v_attempt_id,
      p_project_id,
      auth.uid(),
      p_submission_id,
      v_attempt_id,
      coalesce(nullif(p_document_type, ''), 'unknown')::public.document_type,
      nullif(p_document_type_hint, '')::public.document_type,
      coalesce(nullif(p_title, ''), p_file_name),
      p_file_name,
      p_file_size,
      p_mime_type,
      p_storage_path,
      p_document_date,
      p_reporting_period,
      p_workstream,
      'uploaded'::public.document_processing_status
    ) on conflict do nothing
    returning id into v_document_id;
    v_created := found;
    if not v_created then
      select id into v_document_id from public.documents
      where project_id = p_project_id and uploader_id = auth.uid()
        and submission_id = p_submission_id and upload_attempt_id = v_attempt_id
        and storage_path = p_storage_path and file_name = p_file_name and file_size = p_file_size;
      if not found then
        raise exception 'This upload attempt is no longer current. Start the file again.';
      end if;
    end if;
  else
    select storage_path into v_previous_storage_path
    from public.documents
    where id = p_document_id
      and project_id = p_project_id
    for update;

    update public.documents
    set
      storage_path = p_storage_path,
      upload_attempt_id = v_attempt_id,
      title = coalesce(nullif(p_title, ''), title),
      file_name = p_file_name,
      file_size = p_file_size,
      mime_type = p_mime_type,
      document_type = coalesce(nullif(p_document_type, ''), 'unknown')::public.document_type,
      document_type_hint = nullif(p_document_type_hint, '')::public.document_type,
      document_date_hint = p_document_date,
      reporting_period_hint = p_reporting_period,
      workstream_hint = p_workstream,
      submission_id = p_submission_id,
      processing_status = 'uploaded'::public.document_processing_status,
      processing_error = null,
      content_hash = null,
      updated_at = now()
    where id = p_document_id
      and project_id = p_project_id
      and submission_id = p_submission_id
      and uploader_id = auth.uid()
      and processing_status in ('uploaded', 'failed')
      and content_hash is null
      and not exists (
        select 1
        from public.ai_jobs
        where ai_jobs.document_id = documents.id
          and ai_jobs.job_type = 'parse_document'
          and ai_jobs.status in ('queued', 'processing')
      )
      and upload_attempt_id is not distinct from p_attempt_id
    returning id into v_document_id;

    if v_document_id is null then
      raise exception 'This upload attempt is no longer current. Start the file again.';
    end if;
  end if;

  return query select
    v_document_id,
    v_attempt_id,
    v_created,
    case when v_previous_storage_path is distinct from p_storage_path then v_previous_storage_path else null end;
end;
$$;

revoke all on function public.prepare_document_upload(uuid, uuid, uuid, text, uuid, text, text, bigint, text, text, text, date, date, text) from public, anon;
grant execute on function public.prepare_document_upload(uuid, uuid, uuid, text, uuid, text, text, bigint, text, text, text, date, date, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Atomic finalize. The document row is locked by its storage path (the
-- attempt identity the server authorized at prepare time), so the identity
-- write, status transition and job insert cannot interleave with another
-- finalize of the same attempt. An active job wins and repairs a drifted row
-- instead of queueing twice; an exact replay returns the terminal job without
-- regressing state; anything else is a new attempt for the current content.
-- ---------------------------------------------------------------------------
create or replace function public.finalize_document_upload(
  p_project_id uuid,
  p_submission_id uuid,
  p_storage_path text,
  p_file_name text,
  p_file_size bigint,
  p_mime_type text,
  p_content_hash text,
  p_title text,
  p_document_type text,
  p_document_type_hint text,
  p_document_date date,
  p_reporting_period date,
  p_workstream text,
  p_process_automatically boolean,
  p_source text default 'upload',
  p_process_error text default null,
  p_attempt_id uuid default null
)
returns table (
  document_id uuid,
  job_id uuid,
  queued boolean,
  processing_status text,
  created boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_document public.documents%rowtype;
  v_active_job_id uuid;
  v_active_status text;
  v_latest_job_id uuid;
  v_latest_status text;
  v_latest_path text;
  v_latest_hash text;
  v_new_job_id uuid;
  v_status public.document_processing_status;
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_project_id is null or p_storage_path is null or p_file_name is null
    or p_content_hash is null or p_file_size is null or p_file_size <= 0 then
    raise exception 'Project, file name, size, storage path, and content hash are required.';
  end if;
  if split_part(p_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;
  if p_submission_id is not null and not exists (
    select 1
    from public.document_upload_submissions
    where id = p_submission_id
      and project_id = p_project_id
  ) then
    raise exception 'Evidence submission was not found in this project.';
  end if;

  select * into v_document
  from public.documents
  where (p_attempt_id is not null and project_id = p_project_id and upload_attempt_id = p_attempt_id)
     or (p_attempt_id is null and storage_path = p_storage_path)
  for update;

  -- Both attempt-based and legacy path-based requests need a prepared row.
  if not found or v_document.storage_path <> p_storage_path then
    raise exception 'This upload attempt is no longer current.';
  end if;
  if v_document.project_id <> p_project_id then
    raise exception 'Storage path does not belong to the target project.';
  end if;
  if v_document.uploader_id is distinct from auth.uid() then
    raise exception 'Not authorized to finalize this upload.';
  end if;
  if p_submission_id is not null and v_document.submission_id is distinct from p_submission_id then
    raise exception 'This upload attempt is no longer current.';
  end if;

  select jobs.id, jobs.status::text
  into v_active_job_id, v_active_status
  from public.ai_jobs as jobs
  where jobs.document_id = v_document.id
    and jobs.job_type = 'parse_document'
    and jobs.status in ('queued', 'processing')
  order by jobs.created_at desc, jobs.id desc
  limit 1;

  select jobs.id, jobs.status::text, jobs.metadata->>'upload_storage_path', jobs.metadata->>'upload_content_hash'
  into v_latest_job_id, v_latest_status, v_latest_path, v_latest_hash
  from public.ai_jobs as jobs
  where jobs.document_id = v_document.id
    and jobs.job_type = 'parse_document'
  order by jobs.created_at desc, jobs.id desc
  limit 1;

  if v_active_job_id is not null then
    if v_latest_path is not null and v_latest_path <> p_storage_path then
      raise exception 'This upload attempt is no longer current.';
    end if;
    if v_document.content_hash is not null and v_document.content_hash <> p_content_hash then
      raise exception 'This upload attempt was already finalized with different content.';
    end if;
    -- Repair drift left by an overlapping finalize: the active attempt owns
    -- the state, so the document follows the job instead of regressing.
    v_status := v_active_status::public.document_processing_status;
    update public.documents
    set processing_status = v_status, updated_at = now()
    where id = v_document.id
      and documents.processing_status is distinct from v_status;
    return query select v_document.id, v_active_job_id, true, v_active_status, false;
    return;
  end if;

  if v_document.content_hash is not null and v_document.content_hash <> p_content_hash then
    raise exception 'This upload attempt was already finalized with different content.';
  end if;

  if v_latest_job_id is not null
    and v_latest_status in ('completed', 'needs_review', 'failed', 'cancelled')
    and coalesce(v_latest_path, '') = p_storage_path
    and coalesce(v_latest_hash, '') = p_content_hash then
    -- Exact replay of the same attempt and content: return the terminal job
    -- and repair any drifted document status instead of queueing again.
    v_status := case when v_document.processing_status in ('uploaded', 'queued', 'processing')
      then v_latest_status::public.document_processing_status else v_document.processing_status end;
    update public.documents
    set
      processing_status = v_status,
      content_hash = coalesce(content_hash, p_content_hash),
      updated_at = now()
    where id = v_document.id
      and documents.processing_status in ('uploaded', 'queued', 'processing');
    return query select v_document.id, v_latest_job_id, false, v_status::text, false;
    return;
  end if;

  if v_document.content_hash is not null and v_document.processing_status = 'needs_review' then
    return query select v_document.id, null::uuid, false, 'needs_review'::text, false;
    return;
  end if;

  update public.documents
  set
    content_hash = p_content_hash,
    file_size = p_file_size,
    file_name = p_file_name,
    mime_type = p_mime_type,
    title = coalesce(nullif(p_title, ''), title),
    document_type = coalesce(nullif(p_document_type, ''), 'unknown')::public.document_type,
    document_type_hint = nullif(p_document_type_hint, '')::public.document_type,
    document_date_hint = p_document_date,
    reporting_period_hint = p_reporting_period,
    workstream_hint = p_workstream,
    submission_id = coalesce(submission_id, p_submission_id),
    processing_status = case
      when p_process_automatically then 'uploaded'::public.document_processing_status
      else 'needs_review'::public.document_processing_status
    end,
    processing_error = case when p_process_automatically then null else p_process_error end,
    updated_at = now()
  where id = v_document.id;

  if p_process_automatically then
    insert into public.ai_jobs (
      project_id,
      document_id,
      job_type,
      status,
      metadata
    ) values (
      p_project_id,
      v_document.id,
      'parse_document',
      'queued',
      jsonb_build_object(
        'source', coalesce(p_source, 'upload'),
        'upload_storage_path', p_storage_path,
        'upload_content_hash', p_content_hash
      )
    )
    returning id into v_new_job_id;

    update public.documents
    set processing_status = 'queued'::public.document_processing_status,
        processing_error = null,
        updated_at = now()
    where id = v_document.id;

    return query select v_document.id, v_new_job_id, true, 'queued'::text, false;
    return;
  end if;

  return query select v_document.id, null::uuid, false, 'needs_review'::text, false;
end;
$$;

revoke all on function public.finalize_document_upload(uuid, uuid, text, text, bigint, text, text, text, text, text, date, date, text, boolean, text, text, uuid) from public, anon;
grant execute on function public.finalize_document_upload(uuid, uuid, text, text, bigint, text, text, text, text, text, date, date, text, boolean, text, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Fenced upload failure. A stale failure (another attempt already owns the
-- row, the bytes were finalized, or work is already queued) is a no-op, never
-- a demotion of a newer attempt.
-- ---------------------------------------------------------------------------
create or replace function public.fail_document_upload(
  p_project_id uuid,
  p_document_id uuid,
  p_storage_path text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_document public.documents%rowtype;
begin
  if auth.uid() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  select * into v_document
  from public.documents
  where id = p_document_id
    and project_id = p_project_id
    and uploader_id = auth.uid()
  for update;

  if not found then
    return false;
  end if;
  if v_document.storage_path is distinct from p_storage_path then
    return false;
  end if;
  if v_document.processing_status <> 'uploaded' or v_document.content_hash is not null then
    return false;
  end if;
  if exists (
    select 1
    from public.ai_jobs
    where document_id = p_document_id
      and job_type = 'parse_document'
      and status in ('queued', 'processing')
  ) then
    return false;
  end if;

  update public.documents
  set
    processing_status = 'failed'::public.document_processing_status,
    processing_error = 'File upload interrupted. Retry the upload.',
    updated_at = now()
  where id = p_document_id;

  return true;
end;
$$;

revoke all on function public.fail_document_upload(uuid, uuid, text) from public, anon;
grant execute on function public.fail_document_upload(uuid, uuid, text) to authenticated;
