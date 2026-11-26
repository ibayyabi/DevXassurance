-- Both the member read and draft creation call this derivation. Read detail
-- from the exact immutable snapshot already selected by the summary.
alter function public.assurance_automatic_report_snapshot(uuid, date)
  rename to assurance_automatic_report_summary;

create function public.assurance_automatic_report_snapshot(p_project_id uuid, p_cutoff date)
returns jsonb language plpgsql security definer set search_path = '' stable as $$
declare
  summary jsonb := public.assurance_automatic_report_summary(p_project_id, p_cutoff);
  results jsonb;
begin
  select s.metadata->'results' into results
  from public.assurance_assessment_snapshots s
  where s.id = split_part(summary->>'snapshotId', ':', 2)::uuid and s.project_id = p_project_id;
  if results is null or results = '{}'::jsonb then return summary; end if;

  return summary || jsonb_build_object('details', jsonb_build_object(
    'milestones', results->'schedule_milestone_comparisons',
    'progress', results->'progress_computed_statuses',
    'reportedRag', results->'progress_source_rag_claims',
    'risks', results->'risk_item_findings',
    'unidentifiedRisks', results->'risk_unidentified_items'
  ));
end;
$$;
revoke all on function public.assurance_automatic_report_snapshot(uuid, date) from public, anon, authenticated;

-- Only the report RPCs may create drafts, approve them, or register exports.
-- The existing editorial action can still save text and reopen review.
revoke insert, update on public.report_previews from public, anon, authenticated;
revoke insert on public.report_exports from public, anon, authenticated;
grant update (edited_sections, review_state) on public.report_previews to authenticated;
drop policy report_previews_insert_by_project_uploaders on public.report_previews;
drop policy report_exports_insert_by_project_uploaders on public.report_exports;
drop policy report_previews_update_by_project_uploaders on public.report_previews;
create policy report_previews_edit_by_project_managers on public.report_previews
  for update to authenticated
  using (exists (
    select 1 from public.project_members m where m.project_id = report_previews.project_id
      and m.user_id = auth.uid() and m.role in ('admin', 'pmc_consultant', 'project_manager')
  ))
  with check (review_state = 'user_edited');

-- Automatic drafts have no review row. Lock only the pinned draft and fence
-- the export against editorial changes, not against later snapshot generations.
create function public.automatic_report_operation(
  p_project_id uuid,
  p_preview_id uuid,
  p_operation text,
  p_payload jsonb default '{}'
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  preview public.report_previews;
  fingerprint text;
begin
  if auth.uid() is null or not exists (
    select 1 from public.project_members where project_id = p_project_id
      and user_id = auth.uid() and role in ('admin', 'pmc_consultant', 'project_manager')
  ) then raise exception 'Your project role cannot manage reports.'; end if;

  select * into preview from public.report_previews
  where id = p_preview_id and project_id = p_project_id
    and assurance_review_id is null and snapshot_id like 'assessment:%'
  for update;
  if not found then raise exception 'No pinned automatic report draft was found.'; end if;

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
grant execute on function public.automatic_report_operation(uuid, uuid, text, jsonb) to authenticated;
