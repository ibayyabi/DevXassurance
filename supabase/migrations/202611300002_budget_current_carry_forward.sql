-- ---------------------------------------------------------------------------
-- Budget current-period carry-forward.
--
-- The evidence snapshot selects, per role, only the newest confirmed reporting
-- period at or before the cut-off. That is correct for schedule/progress,
-- whose weekly reports restate the latest position. It is wrong for budget:
-- a project-scope committed cost (for example, a procurement request) can be
-- published in an earlier `current` period while every weekly progress report
-- of the newest period carries no cost observation at all. Superseding that
-- cost source leaves Budget with no current cost evidence even though the
-- latest cost-bearing document at or before the cut-off is still valid.
--
-- Rule: keep the primary per-role selection unchanged. Only when no document
-- in the newest `current` period carries cost evidence (a cost observation, or
-- `budget` coverage in state `processed`) also select the documents of the
-- latest earlier `current` period that do. Carried-forward sources are part of
-- the snapshot, so they are not reported as superseded; older progress-only
-- reports still are, and a newest period that does contain cost keeps
-- superseding older cost documents exactly as before.
-- ---------------------------------------------------------------------------
create or replace function public.assurance_assessment_evidence(p_project_id uuid, p_cutoff date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  sources jsonb;
  gaps jsonb;
begin
  if p_project_id is null or p_cutoff is null then
    raise exception 'A project and an explicit cut-off are required for automatic assessment.';
  end if;
  if not exists (select 1 from public.projects where id = p_project_id) then
    raise exception 'Project was not found.';
  end if;

  -- Documents whose role and reporting period a reviewer confirmed, whose
  -- current source version still holds published observations, and whose period
  -- is at or before this cut-off. `has_cost_evidence` marks the rows the budget
  -- carry-forward may select.
  with eligible as (
    select
      d.id as document_id,
      d.confirmed_evidence_role as role,
      d.confirmed_reporting_period as period,
      (
        exists (
          select 1 from public.cost_observations o
          where o.project_id = d.project_id and o.document_id = d.id
            and o.source_content_hash = d.content_hash
            and o.parser_version = d.assurance_observation_parser_version
            and o.contract_version = d.assurance_observation_contract_version
        )
        or exists (
          select 1 from public.assurance_observation_coverage c
          where c.project_id = d.project_id and c.document_id = d.id
            and c.source_content_hash = d.content_hash
            and c.parser_version = d.assurance_observation_parser_version
            and c.contract_version = d.assurance_observation_contract_version
            and c.domain = 'budget'
            and c.state = 'processed'
        )
      ) as has_cost_evidence
    from public.documents d
    where d.project_id = p_project_id
      and d.confirmed_evidence_role in ('baseline', 'current')
      and d.confirmed_reporting_period is not null
      and d.confirmed_reporting_period <= p_cutoff
      and d.processing_status in ('completed', 'needs_review')
      and d.content_hash is not null
      and d.assurance_observation_parser_version is not null
      and d.assurance_observation_contract_version is not null
      and (
        d.processing_status = 'completed'
        -- A needs_review document contributes only when its current version has
        -- validated coverage; that is the same rule the manual evidence picker
        -- applies. A needs_review document without coverage is not evidence yet.
        or exists (
          select 1 from public.assurance_observation_coverage c
          where c.project_id = d.project_id and c.document_id = d.id
            and c.source_content_hash = d.content_hash
            and c.parser_version = d.assurance_observation_parser_version
            and c.contract_version = d.assurance_observation_contract_version
        )
      )
      and (
        exists (
          select 1 from public.assurance_observations o
          where o.project_id = d.project_id and o.document_id = d.id
            and o.source_content_hash = d.content_hash
            and o.parser_version = d.assurance_observation_parser_version
            and o.contract_version = d.assurance_observation_contract_version
        )
        or exists (
          select 1 from public.cost_observations o
          where o.project_id = d.project_id and o.document_id = d.id
            and o.source_content_hash = d.content_hash
            and o.parser_version = d.assurance_observation_parser_version
            and o.contract_version = d.assurance_observation_contract_version
        )
      )
  ),
  newest as (
    select role, max(period) as period
    from eligible
    group by role
  ),
  -- Latest earlier `current` period that carries cost, and only when the newest
  -- `current` period carries none. `max(period)` returns null otherwise, which
  -- the `chosen` join below treats as "no carry-forward".
  carry_forward as (
    select max(candidate.period) as period
    from eligible candidate
    join newest latest on latest.role = 'current'
    where candidate.role = 'current'
      and candidate.period < latest.period
      and candidate.has_cost_evidence
      and not exists (
        select 1 from eligible peer
        where peer.role = 'current'
          and peer.period = latest.period
          and peer.has_cost_evidence
      )
  ),
  chosen as (
    select e.document_id, e.role, e.period
    from eligible e
    join newest n on n.role = e.role and n.period = e.period
    union all
    select e.document_id, e.role, e.period
    from eligible e
    join carry_forward cf on cf.period = e.period
    where e.role = 'current'
      and e.has_cost_evidence
  )

  select coalesce(jsonb_agg(jsonb_build_object(
    'document_id', d.id,
    'role', c.role,
    'period', c.period,
    'processing_status', d.processing_status,
    'title', d.title,
    -- source_version is the exact published version this snapshot reads; a
    -- version change invalidates the snapshot instead of silently mixing rows.
    'source_version', jsonb_build_object(
      'content_hash', d.content_hash,
      'parser_version', d.assurance_observation_parser_version,
      'contract_version', d.assurance_observation_contract_version
    ),
    'source', jsonb_build_object(
      'title', d.title, 'file_name', d.file_name,
      'document_date', d.document_date,
      'confirmed_document_date', d.confirmed_document_date,
      'confirmed_document_type', d.confirmed_document_type,
      'confirmed_evidence_role', d.confirmed_evidence_role,
      'confirmed_reporting_period', d.confirmed_reporting_period,
      'confirmed_workstream', d.confirmed_workstream
    ),
    'cost_observations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'project_id', o.project_id, 'document_id', o.document_id,
        'source_content_hash', o.source_content_hash, 'parser_version', o.parser_version,
        'contract_version', o.contract_version, 'measure', o.measure, 'source_value', o.source_value,
        'normalized_amount', o.normalized_amount, 'currency', o.currency,
        'scope_level', o.scope_level, 'scope_label', o.scope_label,
        'scope_source_id', o.scope_source_id, 'scope_provenance', o.scope_provenance,
        'wbs_code', o.wbs_code, 'wbs_parent_code', o.wbs_parent_code,
        'wbs_name', o.wbs_name, 'scope_description', o.scope_description,
        'period_label', o.period_label, 'as_of_date', o.as_of_date,
        'status_label', o.status_label, 'evidence_chunk_index', o.evidence_chunk_index,
        'excerpt', o.excerpt, 'page_number', o.page_number, 'section_label', o.section_label,
        'source_location', o.source_location, 'observation_fingerprint', o.observation_fingerprint,
        'evidence_role', c.role
      ) order by o.measure, o.scope_label nulls first, o.evidence_chunk_index, o.id)
      from public.cost_observations o
      where o.project_id = p_project_id and o.document_id = d.id
        and o.source_content_hash = d.content_hash
        and o.parser_version = d.assurance_observation_parser_version
        and o.contract_version = d.assurance_observation_contract_version
    ), '[]'::jsonb),
    'assurance_observations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'domain', o.domain, 'observation_type', o.observation_type,
        'observation', o.observation, 'evidence_chunk_index', o.evidence_chunk_index,
        'excerpt', o.excerpt, 'page_number', o.page_number,
        'section_label', o.section_label, 'source_location', o.source_location
      ) order by o.domain, o.observation_type, o.evidence_chunk_index, o.id)
      from public.assurance_observations o
      where o.project_id = p_project_id and o.document_id = d.id
        and o.source_content_hash = d.content_hash
        and o.parser_version = d.assurance_observation_parser_version
        and o.contract_version = d.assurance_observation_contract_version
    ), '[]'::jsonb),
    'assurance_observation_coverage', (
      select jsonb_agg(jsonb_build_object(
        'domain', domains.domain,
        'state', coalesce(cv.state, 'unprocessed'),
        'total_groups', coalesce(cv.total_groups, 0),
        'processed_groups', coalesce(cv.processed_groups, 0),
        'reason', coalesce(cv.reason,
          'No validated observation coverage exists for this source version; re-run extraction.')
      ) order by domains.domain)
      from unnest(array['budget', 'schedule', 'progress', 'risk']::text[]) domains(domain)
      left join public.assurance_observation_coverage cv
        on cv.project_id = p_project_id and cv.document_id = d.id
        and cv.source_content_hash = d.content_hash
        and cv.parser_version = d.assurance_observation_parser_version
        and cv.contract_version = d.assurance_observation_contract_version
        and cv.domain = domains.domain
    )
  ) order by c.role, d.id), '[]'::jsonb)
  into sources
  from chosen c
  join public.documents d on d.id = c.document_id and d.project_id = p_project_id;

  -- Why otherwise published evidence is not part of this cut-off. These are
  -- published with the snapshot so a gap is never mistaken for a zero or a
  -- clean result. A document that has not published observations yet is not
  -- evidence and not a gap here; its own processing status shows that.
  with selected as (
    select (value->>'document_id')::uuid as document_id, value->>'role' as role
    from jsonb_array_elements(coalesce(sources, '[]'::jsonb)) as selected_source(value)
  ),
  published_rejections as (
    select jsonb_build_object(
      'document_id', d.id, 'title', d.title,
      'role', d.confirmed_evidence_role, 'reason', reason.text, 'detail', reason.detail
    ) as gap
    from public.documents d
    cross join lateral (
      select 'reporting_period_not_confirmed' as text,
        'No reviewer-confirmed reporting period; the document cannot be placed at a cut-off.' as detail
      where d.confirmed_reporting_period is null
      union all
      select 'evidence_role_not_confirmed',
        'No reviewer-confirmed baseline/current role; confirm the role or select it in a manual review.'
      where d.confirmed_reporting_period is not null and d.confirmed_evidence_role is null
      union all
      select 'evidence_role_supporting',
        'Confirmed as supporting evidence; supporting documents are never a comparison baseline or current source.'
      where d.confirmed_evidence_role = 'supporting'
      union all
      select 'requires_review_without_current_coverage',
        'A needs_review document contributes only with validated coverage for its current source version.'
      where d.processing_status = 'needs_review'
        and not exists (
          select 1 from public.assurance_observation_coverage c
          where c.project_id = d.project_id and c.document_id = d.id
            and c.source_content_hash = d.content_hash
            and c.parser_version = d.assurance_observation_parser_version
            and c.contract_version = d.assurance_observation_contract_version
        )
      union all
      select 'superseded_by_newer_confirmed_period',
        'A newer confirmed reporting period exists for this role at or before the cut-off.'
      where d.confirmed_reporting_period is not null
        and d.confirmed_reporting_period <= p_cutoff
        and d.confirmed_evidence_role in ('baseline', 'current')
        and not exists (select 1 from selected c where c.document_id = d.id)
        and exists (select 1 from selected c where c.role = d.confirmed_evidence_role)
    ) reason
    where d.project_id = p_project_id
      and d.processing_status in ('completed', 'needs_review')
      and d.content_hash is not null
      and d.assurance_observation_parser_version is not null
      and d.assurance_observation_contract_version is not null
      and (
        exists (
          select 1 from public.assurance_observations o
          where o.project_id = d.project_id and o.document_id = d.id
            and o.source_content_hash = d.content_hash
            and o.parser_version = d.assurance_observation_parser_version
            and o.contract_version = d.assurance_observation_contract_version
        )
        or exists (
          select 1 from public.cost_observations o
          where o.project_id = d.project_id and o.document_id = d.id
            and o.source_content_hash = d.content_hash
            and o.parser_version = d.assurance_observation_parser_version
            and o.contract_version = d.assurance_observation_contract_version
        )
      )
  ),
  role_gaps as (
    select jsonb_build_object(
      'document_id', null, 'title', null, 'role', missing.role,
      'reason', missing.role || '_evidence_not_confirmed',
      'detail', 'No document with a reviewer-confirmed ' || missing.role
        || ' role and a reporting period at or before this cut-off is available.'
    ) as gap
    from unnest(array['baseline', 'current']::text[]) missing(role)
    where not exists (select 1 from selected c where c.role = missing.role)
  )
  select coalesce(jsonb_agg(gap order by gap->>'reason', gap->>'document_id'), '[]'::jsonb)
  into gaps
  from (
    select gap from published_rejections where gap->>'reason' is not null
    union all
    select gap from role_gaps
  ) gap_rows;

  return jsonb_build_object(
    'project_id', p_project_id,
    'cutoff', p_cutoff,
    'sources', coalesce(sources, '[]'::jsonb),
    'gaps', gaps,
    'fingerprint', encode(sha256(convert_to(coalesce(sources, '[]'::jsonb)::text, 'UTF8')), 'hex')
  );
end;
$$;
revoke all on function public.assurance_assessment_evidence(uuid, date) from public, anon, authenticated;
grant execute on function public.assurance_assessment_evidence(uuid, date) to service_role;
