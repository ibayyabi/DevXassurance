-- The automatic snapshot's `complete` rule counted every entry of
-- evidence->'gaps' as blocking, but two of those gaps are informational-only:
-- a supporting document (MoM/PDF) is never a comparison source, and a weekly
-- report replaced by a newer confirmed period is the normal shape of a
-- multi-session project. With both emitted in evidence->'gaps', no
-- multi-session project with a MoM could ever publish a `complete` snapshot.
-- This override keeps the exact signature, SECURITY DEFINER, search_path, and
-- grants, and only narrows the gap check to blocking gaps:
--   - evidence_role_supporting and superseded_by_newer_confirmed_period never
--     block;
--   - reporting_period_not_confirmed on a supporting document is part of the
--     same informational pattern and does not block; on a baseline/current
--     document (or any other reason, including an unlabelled gap) it still
--     blocks;
--   - baseline_evidence_not_confirmed, current_evidence_not_confirmed,
--     coverage_complete, and more_evidence_required stay strictly enforced.
create or replace function public.publish_assurance_assessment_snapshot(
  p_job_id uuid,
  p_claim_token uuid,
  p_generation bigint,
  p_findings jsonb,
  p_actions jsonb default '[]'::jsonb,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job public.assurance_assessment_jobs%rowtype;
  evidence jsonb;
  snapshot_id uuid := gen_random_uuid();
  snapshot_status text;
  domains_present integer;
  coverage_complete boolean;
  pending_generation boolean;
begin
  if p_job_id is null or p_claim_token is null or p_generation is null then
    raise exception 'A job, its claim token, and its generation are required.';
  end if;
  if jsonb_typeof(p_findings) is distinct from 'array' then
    raise exception 'Assessment findings must be an array.';
  end if;
  if jsonb_typeof(coalesce(p_actions, '[]'::jsonb)) is distinct from 'array'
    or jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) is distinct from 'object' then
    raise exception 'Assessment actions and metadata have an unsupported shape.';
  end if;

  select * into job from public.assurance_assessment_jobs where id = p_job_id for update;
  if not found then
    raise exception 'Assessment job was not found.';
  end if;
  if job.claim_token is null or job.claim_token <> p_claim_token or job.status <> 'processing' then
    raise exception 'Assessment publication rejected: this attempt lost ownership of the job.';
  end if;
  if job.lease_expires_at is null or job.lease_expires_at < now() then
    raise exception 'Assessment publication rejected: the attempt lease has expired.';
  end if;

  pending_generation := job.generation > p_generation;
  if pending_generation then
    update public.assurance_assessment_jobs
    set status = 'queued', claim_token = null, claimed_at = null, lease_expires_at = null,
        available_at = now(), last_error = null, updated_at = now()
    where id = job.id;
    return jsonb_build_object('status', 'requeued', 'reason', 'input_changed',
      'job_id', job.id, 'generation', job.generation);
  end if;

  evidence := public.assurance_assessment_evidence(job.project_id, job.cutoff);
  if evidence->>'fingerprint' is distinct from job.claimed_fingerprint then
    -- Evidence changed during the run: republish from the new input instead of
    -- recording a result that no longer matches what was assessed.
    update public.assurance_assessment_jobs
    set status = 'queued', claim_token = null, claimed_at = null, lease_expires_at = null,
        available_at = now(), last_error = null, updated_at = now()
    where id = job.id;
    return jsonb_build_object('status', 'requeued', 'reason', 'evidence_changed',
      'job_id', job.id, 'generation', job.generation);
  end if;

  select count(distinct value->>'domain') into domains_present
  from jsonb_array_elements(p_findings) as finding(value)
  where value->>'domain' in ('budget', 'schedule', 'risk');
  if jsonb_array_length(p_findings) <> 3 or domains_present <> 3 then
    raise exception 'Publish Budget, Schedule, and Risk exactly once.';
  end if;

  -- complete = every domain finding stands on processed coverage for every
  -- source, no domain was downgraded to a coverage gap, and no blocking
  -- evidence gap remains. Informational-only gaps do not block: a supporting
  -- document is never a comparison baseline or current source, and an older
  -- confirmed period superseded by a newer one is expected in a multi-session
  -- project. Anything else is published as partial so an incomplete result is
  -- never shown as complete.
  coverage_complete := not exists (
    select 1
    from jsonb_array_elements(evidence->'sources') as evidence_source(value)
    cross join unnest(array['budget', 'schedule', 'progress', 'risk']::text[]) as domain(name)
    left join lateral (
      select coverage_row as row
      from jsonb_array_elements(value->'assurance_observation_coverage')
        as coverage_entry(coverage_row)
      where coverage_row->>'domain' = name
    ) coverage on true
    where value->'assurance_observation_coverage' is null
      or coverage.row is null
      or coverage.row->>'state' <> 'processed'
  );
  snapshot_status := case
    when coverage_complete
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(evidence->'gaps', '[]'::jsonb)) as evidence_gap(value)
        where value->>'reason' is distinct from 'evidence_role_supporting'
          and value->>'reason' is distinct from 'superseded_by_newer_confirmed_period'
          and not (
            value->>'reason' = 'reporting_period_not_confirmed'
            and value->>'role' = 'supporting'
          )
      )
      and not exists (
        select 1 from jsonb_array_elements(p_findings) as finding(value)
        where value->>'condition' = 'more_evidence_required')
    then 'complete'
    else 'partial'
  end;

  update public.assurance_assessment_snapshots
  set superseded_at = now(), superseded_by = snapshot_id
  where project_id = job.project_id and cutoff = job.cutoff and superseded_at is null;

  insert into public.assurance_assessment_snapshots (
    id, project_id, cutoff, generation, status, job_id, attempt_id, fingerprint,
    reference_fingerprint, source_versions, evidence_gaps, coverage, findings, actions, metadata
  ) values (
    snapshot_id, job.project_id, job.cutoff, p_generation, snapshot_status, job.id, p_claim_token,
    evidence->>'fingerprint', job.claimed_reference_fingerprint,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'document_id', value->>'document_id', 'role', value->>'role',
        'period', value->>'period', 'processing_status', value->>'processing_status',
        'content_hash', value->'source_version'->>'content_hash',
        'parser_version', value->'source_version'->>'parser_version',
        'contract_version', value->'source_version'->>'contract_version')
        order by value->>'role', value->>'document_id')
      from jsonb_array_elements(evidence->'sources') as evidence_source(value)), '[]'::jsonb),
    coalesce(evidence->'gaps', '[]'::jsonb),
    coalesce(p_metadata->'coverage', '{}'::jsonb),
    p_findings, coalesce(p_actions, '[]'::jsonb),
    coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'cutoff', job.cutoff, 'generation', p_generation,
      'published_status', snapshot_status, 'coverage_complete', coverage_complete,
      'source_count', jsonb_array_length(evidence->'sources'),
      'attempt_count', job.attempt_count, 'enqueue_reason', job.reason)
  );

  update public.assurance_assessment_jobs
  set published_generation = p_generation,
      -- If input changed while this run was publishing, the newer generation
      -- stays queued so the update is never lost.
      status = case when generation > p_generation then 'queued' else 'succeeded' end,
      claim_token = null, claimed_at = null, lease_expires_at = null,
      available_at = case when generation > p_generation then now() else available_at end,
      last_error = null, updated_at = now()
  where id = job.id;

  return jsonb_build_object(
    'status', 'published', 'job_id', job.id, 'snapshot_id', snapshot_id,
    'snapshot_status', snapshot_status, 'generation', p_generation,
    'pending_generation', job.generation);
end;
$$;
revoke all on function public.publish_assurance_assessment_snapshot(uuid, uuid, bigint, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.publish_assurance_assessment_snapshot(uuid, uuid, bigint, jsonb, jsonb, jsonb)
  to service_role;
