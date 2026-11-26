-- Ticket: one canonical lifecycle for automatic report drafts.
--
-- 202611260004 gave assurance_report_operation a null-review branch so an
-- automatic draft could be approved and exported. 202611260006 added
-- automatic_report_operation, and the report workspace already dispatches every
-- automatic draft to it (report-workspace.tsx). The 0004 branch survived only
-- as a weaker second door: it locked the preview but never proved that the
-- pinned publication still describes the evidence the draft was generated from.
--
-- This migration makes automatic_report_operation the single approve/check/
-- finish path and hardens it:
--   * identity: snapshot_id is "assessment:<uuid>", snapshot_version is the
--     same string, and that row belongs to this project and to the preview's
--     own cut-off;
--   * publication status: the pinned row and the live publication for the same
--     cut-off must both be partial or complete;
--   * normal supersession stays usable: a historical publication may still be
--     approved or exported while the evidence it was built from is unchanged.
--     The pinned row's evidence and reference fingerprints must match the live
--     publication's, so an ordinary re-publication (same inputs) passes while
--     a later invalidation does not;
--   * later invalidation is caught. 202611050008:596-610 and 930-941 mark only
--     non-superseded rows stale, so a draft pinned to an already superseded row
--     would otherwise escape an invalidation that happened after supersession.
--     In that case the live publication is either still stale (status check) or
--     was re-derived from changed evidence (fingerprint check), and the pinned
--     row itself keeps the stale marker when it was the live publication at
--     invalidation time (status check);
--   * exports keep 0006's fingerprint, object validation, and DML fence;
--   * create_automatic only pins an identity whose publication is still
--     partial or complete, and only with a null review id, so an invalidated
--     cut-off never becomes a draft and an automatic draft never borrows a
--     review's identity.
--
-- Normal supersession leaves the previous row partial or complete; invalidation
-- sets it stale before any later supersession. The pinned-row status check
-- therefore separates the two historical cases, and the live-publication
-- comparison covers invalidation that happened after the pinned row was
-- superseded.
--
-- assurance_report_operation keeps create_automatic (now gated on publication
-- status) and the review-bound lifecycle unchanged. With a null review,
-- create_automatic is the only accepted operation.

create or replace function public.automatic_report_operation(
  p_project_id uuid,
  p_preview_id uuid,
  p_operation text,
  p_payload jsonb default '{}'
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  preview public.report_previews;
  pinned public.assurance_assessment_snapshots%rowtype;
  live public.assurance_assessment_snapshots%rowtype;
  fingerprint text;
begin
  if auth.uid() is null or not exists (
    select 1 from public.project_members where project_id = p_project_id
      and user_id = auth.uid() and role in ('admin', 'pmc_consultant', 'project_manager')
  ) then raise exception 'Your project role cannot manage reports.'; end if;

  select * into preview from public.report_previews
  where id = p_preview_id and project_id = p_project_id
    and assurance_review_id is null
  for update;
  if not found then raise exception 'No pinned automatic report draft was found.'; end if;

  if preview.snapshot_id is null
    or preview.snapshot_version is distinct from preview.snapshot_id
    or preview.snapshot_id !~ '^assessment:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then raise exception 'This report is not pinned to an automatic assessment snapshot.'; end if;

  select * into pinned from public.assurance_assessment_snapshots s
  where s.id = substring(preview.snapshot_id from 12)::uuid
    and s.project_id = p_project_id
    and s.cutoff = preview.snapshot_cutoff;
  if not found
  then raise exception 'This report is not pinned to the published assessment for its cut-off.'; end if;
  if pinned.status not in ('partial', 'complete')
  then raise exception 'The report snapshot is stale: its assessment was invalidated. Generate the report again.'; end if;

  -- The evidence fence. FOR SHARE makes a concurrent invalidation (which marks
  -- the live publication stale) wait, so approval or export cannot commit
  -- against evidence that was retired after this check.
  select * into live from public.assurance_assessment_snapshots s
  where s.project_id = p_project_id and s.cutoff = preview.snapshot_cutoff
    and s.superseded_at is null
  for share;
  if not found
    or live.status not in ('partial', 'complete')
    or live.fingerprint is distinct from pinned.fingerprint
    or live.reference_fingerprint is distinct from pinned.reference_fingerprint
  then raise exception 'The report snapshot is stale: the assessment evidence changed. Generate the report again.'; end if;

  if p_operation = 'approve' then
    if preview.review_state not in ('draft_ai_generated', 'user_edited') then
      raise exception 'Only a draft can be approved.';
    end if;
    update public.report_previews set review_state = 'reviewed', updated_at = clock_timestamp()
      where id = p_preview_id;
    insert into public.audit_events(project_id, actor_id, event_type, entity_type, entity_id, before_state, after_state)
    values (p_project_id, auth.uid(), 'report_reviewed', 'report_preview', p_preview_id, to_jsonb(preview),
      jsonb_build_object('review_state', 'reviewed', 'assessment_snapshot_id', preview.snapshot_id));
  elsif p_operation in ('export_check', 'export_finish') then
    if preview.review_state not in ('reviewed', 'exported') then
      raise exception 'Approve the report before exporting PDF or DOCX.';
    end if;
    fingerprint := encode(sha256(convert_to(jsonb_build_array(preview.snapshot_id, preview.original_sections,
      preview.edited_sections, preview.review_state, extract(epoch from preview.updated_at))::text, 'UTF8')), 'hex');
    if p_operation = 'export_check' then
      return jsonb_build_object('preview', to_jsonb(preview) - 'snapshot_manifest', 'report_fingerprint', fingerprint);
    end if;
    if p_payload->>'report_fingerprint' is distinct from fingerprint then
      raise exception 'Report content or approval changed during file creation. Retry the export.';
    end if;
    if coalesce(p_payload->>'format', '') not in ('pdf', 'docx')
      or p_payload->>'file_name' is null
      or p_payload->>'file_name' not like p_preview_id::text || '-%.' || (p_payload->>'format')
      or p_payload->>'storage_path' is distinct from p_project_id::text || '/' || (p_payload->>'file_name')
      or not exists (select 1 from storage.objects where bucket_id = 'project-reports'
        and name = p_payload->>'storage_path') then
      raise exception 'Invalid report export.';
    end if;
    insert into public.report_exports(project_id, report_preview_id, exported_by, export_format, storage_path, file_name, file_size)
    values (p_project_id, p_preview_id, auth.uid(), (p_payload->>'format')::public.report_export_format,
      p_payload->>'storage_path', p_payload->>'file_name', (p_payload->>'file_size')::bigint);
    update public.report_previews set review_state = 'exported', updated_at = clock_timestamp()
      where id = p_preview_id;
    insert into public.audit_events(project_id, actor_id, event_type, entity_type, entity_id, before_state, after_state)
    values (p_project_id, auth.uid(), 'report_exported', 'report_preview', p_preview_id, to_jsonb(preview), p_payload);
  else
    raise exception 'Invalid report operation.';
  end if;
  return jsonb_build_object('id', p_preview_id);
end;
$$;
revoke all on function public.automatic_report_operation(uuid, uuid, text, jsonb) from public, anon;

create or replace function public.assurance_report_operation(p_project_id uuid, p_review_id uuid,
  p_operation text, p_preview_id uuid default null, p_attempt_id uuid default null,
  p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.assurance_reviews; preview public.report_previews; attempt text; result_id uuid;
  report_fingerprint text; snapshot jsonb; derived_counts jsonb; auto_snapshot jsonb;
begin
  if p_operation = 'create_automatic' then
    if p_review_id is not null
      then raise exception 'An automatic report is not part of an assurance review.'; end if;
    if auth.uid() is null or not exists (
      select 1 from public.project_members where project_id = p_project_id
        and user_id = auth.uid() and role in ('admin', 'pmc_consultant', 'project_manager')
    ) then raise exception 'Your project role cannot manage reports.'; end if;
    perform 1 from public.projects where id = p_project_id for update;
    if not found then raise exception 'Project was not found.'; end if;
    if jsonb_typeof(p_payload->'sections') is distinct from 'object'
      or coalesce(p_payload->>'audience','') = '' or coalesce(p_payload->>'detail_level','') = ''
      or p_payload->>'snapshot_cutoff' is null
      then raise exception 'A report needs an audience, a detail level and its section content.'; end if;
    auto_snapshot := public.assurance_automatic_report_snapshot(
      p_project_id, (p_payload->>'snapshot_cutoff')::date);
    -- A draft may only pin a publication that still describes its evidence.
    -- Invalidation marks that publication stale before any later supersession,
    -- so a stale identity is refused even though the row still exists.
    if auto_snapshot->>'assessmentStatus' not in ('partial', 'complete')
      then raise exception 'The assessment snapshot is stale. Re-run the assessment before generating a report.'; end if;
    -- The caller may echo the identity it rendered from, but never choose it.
    if p_payload->>'snapshot_version' is not null
      and p_payload->>'snapshot_version' is distinct from auto_snapshot->>'snapshotVersion'
      then raise exception 'The report snapshot is not the published automatic assessment for this cut-off.'; end if;
    derived_counts := auto_snapshot->'counts';
    if p_payload->'counts' is not null and p_payload->'counts' is distinct from derived_counts
      then raise exception 'Report counts do not match the published assessment snapshot.'; end if;
    insert into public.report_previews(project_id,created_by,assurance_review_id,report_type,reporting_period,
      audience,detail_level,original_sections,included_evidence_counts,provenance,review_state,
      snapshot_id,snapshot_cutoff,snapshot_version,snapshot_manifest)
    values(p_project_id,auth.uid(),null,'assurance_report',auto_snapshot->>'cutoffLabel',
      p_payload->>'audience',p_payload->>'detail_level',p_payload->'sections',derived_counts,
      auto_snapshot->'sources' || jsonb_build_array(jsonb_build_object(
        'label','Automatic assessment snapshot',
        'source',auto_snapshot->'sources'->0->>'source')),
      'draft_ai_generated',
      auto_snapshot->>'snapshotId',
      (auto_snapshot->>'snapshotCutoff')::date,
      auto_snapshot->>'snapshotVersion',
      auto_snapshot || jsonb_build_object('audience',p_payload->>'audience',
        'detailLevel',p_payload->>'detail_level'))
    returning id into result_id;
    return jsonb_build_object('id',result_id);
  end if;

  -- An automatic draft has no assurance review. Its lifecycle lives in
  -- automatic_report_operation; create_automatic above is the only operation
  -- this RPC accepts with a null review.
  if p_review_id is null then
    raise exception 'Automatic reports are approved and exported through automatic_report_operation.';
  end if;

  r := public.lock_assurance_review(p_project_id,p_review_id);
  if public.assurance_analysis_is_current(p_project_id,p_review_id) is distinct from true
    then raise exception 'Run a successful analysis of the current evidence before using this report.'; end if;
  attempt := r.analysis_metadata->'last_success'->>'id';
  if p_attempt_id is not null and p_attempt_id::text <> attempt
    then raise exception 'The report analysis has changed. Generate a current report.'; end if;
  if p_preview_id is not null then
    select * into preview from public.report_previews where id = p_preview_id
      and project_id = p_project_id and assurance_review_id = p_review_id for update;
    if not found or not (preview.provenance @> jsonb_build_array(
      jsonb_build_object('label','Analysis attempt','source',attempt)))
      then raise exception 'This report is not associated with the current successful analysis.'; end if;
    report_fingerprint := encode(sha256(convert_to(jsonb_build_array(preview.original_sections,
      preview.edited_sections,preview.review_state)::text,'UTF8')),'hex');
  end if;
  if p_operation in ('context','create') then
    snapshot := public.assurance_report_snapshot(p_project_id,p_review_id,attempt);
    if snapshot is null then raise exception 'Assurance review was not found in this project.'; end if;
  end if;
  if p_operation = 'context' then
    return jsonb_build_object('attempt_id',attempt,'review',to_jsonb(r),'snapshot',snapshot,
      'findings',(select jsonb_agg(to_jsonb(f) order by domain) from public.assurance_findings f
        where review_id = p_review_id and project_id = p_project_id),
      'actions',coalesce((select jsonb_agg(to_jsonb(a) order by priority desc) from public.assurance_actions a
        where review_id = p_review_id and project_id = p_project_id),'[]'::jsonb),
      'evidence_count',(select count(*) from public.assurance_review_documents
        where review_id = p_review_id and project_id = p_project_id));
  elsif p_operation = 'create' then
    if p_attempt_id is null then raise exception 'An analysis association is required.'; end if;
    if jsonb_typeof(p_payload->'sections') is distinct from 'object'
      or coalesce(p_payload->>'audience','') = '' or coalesce(p_payload->>'detail_level','') = ''
      then raise exception 'A report needs an audience, a detail level and its section content.'; end if;
    if p_payload->>'snapshot_id' is not null and p_payload->>'snapshot_id' is distinct from attempt
      then raise exception 'The report snapshot is not the published analysis of this review.'; end if;
    if p_payload->>'snapshot_version' is not null and p_payload->>'snapshot_version' is distinct from attempt
      then raise exception 'The report snapshot is not the published analysis of this review.'; end if;
    if p_payload->>'snapshot_cutoff' is not null
      and (p_payload->>'snapshot_cutoff')::date is distinct from (snapshot->>'snapshotCutoff')::date
      then raise exception 'The report cut-off is not the published cut-off of this review.'; end if;
    derived_counts := snapshot->'counts';
    if p_payload->'counts' is not null and p_payload->'counts' is distinct from derived_counts
      then raise exception 'Report counts do not match the published assessment snapshot.'; end if;
    insert into public.report_previews(project_id,created_by,assurance_review_id,report_type,reporting_period,
      audience,detail_level,original_sections,included_evidence_counts,provenance,review_state,
      snapshot_id,snapshot_cutoff,snapshot_version,snapshot_manifest)
    values(p_project_id,auth.uid(),p_review_id,'assurance_report',snapshot->>'cutoffLabel',
      p_payload->>'audience',p_payload->>'detail_level',p_payload->'sections',derived_counts,
      snapshot->'sources' || jsonb_build_array(jsonb_build_object('label','Analysis attempt','source',attempt)),
      'draft_ai_generated',attempt,(snapshot->>'snapshotCutoff')::date,attempt,
      snapshot || jsonb_build_object('audience',p_payload->>'audience','detailLevel',p_payload->>'detail_level'))
    returning id into result_id;
    update public.assurance_reviews set status = 'report_draft', current_step = 'report', updated_at = clock_timestamp()
      where id = p_review_id and project_id = p_project_id;
    return jsonb_build_object('id',result_id);
  elsif p_operation = 'approve' and p_preview_id is not null then
    update public.report_previews set review_state = 'reviewed', updated_at = clock_timestamp() where id = p_preview_id;
    update public.assurance_reviews set status = 'approved', current_step = 'report', reviewed_by = auth.uid(),
      approved_at = clock_timestamp(), updated_at = clock_timestamp() where id = p_review_id and project_id = p_project_id;
    insert into public.audit_events(project_id,actor_id,event_type,entity_type,entity_id,before_state,after_state)
      values(p_project_id,auth.uid(),'report_reviewed','report_preview',p_preview_id,to_jsonb(preview),
        jsonb_build_object('review_state','reviewed','analysis_attempt_id',attempt));
    return jsonb_build_object('id',p_preview_id);
  elsif p_operation in ('export_check','export_finish') and p_preview_id is not null then
    if preview.review_state not in ('reviewed','exported') then raise exception 'Approve the report before exporting PDF or DOCX.'; end if;
    if p_operation = 'export_check' then
      return jsonb_build_object('attempt_id',attempt,'preview',to_jsonb(preview),'report_fingerprint',report_fingerprint);
    end if;
    if p_payload->>'report_fingerprint' is distinct from report_fingerprint
      then raise exception 'Report content or approval changed during file creation. Retry the export.'; end if;
    if p_payload->>'format' not in ('pdf','docx') or p_payload->>'storage_path' is null
      or split_part(p_payload->>'storage_path','/',1) <> p_project_id::text
      then raise exception 'Invalid report export.'; end if;
    insert into public.report_exports(project_id,report_preview_id,exported_by,export_format,storage_path,file_name,file_size,status)
      values(p_project_id,p_preview_id,auth.uid(),(p_payload->>'format')::public.report_export_format,
        p_payload->>'storage_path',p_payload->>'file_name',(p_payload->>'file_size')::bigint,'exported');
    update public.report_previews set review_state = 'exported', updated_at = clock_timestamp() where id = p_preview_id;
    insert into public.audit_events(project_id,actor_id,event_type,entity_type,entity_id,before_state,after_state)
      values(p_project_id,auth.uid(),'report_exported','report_preview',p_preview_id,to_jsonb(preview),p_payload);
    return jsonb_build_object('id',p_preview_id);
  end if;
  raise exception 'Invalid report operation.';
end;
$$;
revoke all on function public.assurance_report_operation(uuid,uuid,text,uuid,uuid,jsonb) from public, anon;
grant execute on function public.assurance_report_operation(uuid,uuid,text,uuid,uuid,jsonb) to authenticated;
