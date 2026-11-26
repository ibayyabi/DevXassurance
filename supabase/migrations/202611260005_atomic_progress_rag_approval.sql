-- Lock the project before touching any rule row, including the first approval.
-- The update, insert, and existing invalidation/queue triggers commit together.
create function public.approve_progress_rag_rule(
  p_project_id uuid,
  p_rule_version text,
  p_thresholds jsonb,
  p_note text,
  p_approved_by uuid
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.projects where id = p_project_id for update;
  if not found then raise exception 'Project was not found.'; end if;

  update public.progress_rag_rules
  set state = 'superseded', superseded_at = clock_timestamp()
  where project_id = p_project_id and state = 'active';

  insert into public.progress_rag_rules (project_id, rule_version, thresholds, note, approved_by)
  values (p_project_id, p_rule_version, p_thresholds, p_note, p_approved_by);
end;
$$;

revoke all on function public.approve_progress_rag_rule(uuid, text, jsonb, text, uuid)
  from public, anon, authenticated;
grant execute on function public.approve_progress_rag_rule(uuid, text, jsonb, text, uuid)
  to service_role;
