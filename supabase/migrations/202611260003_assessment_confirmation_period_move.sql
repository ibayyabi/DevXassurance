-- Ticket: a moved reporting period must retire the cut-off it left, not only
-- the cut-off it landed on.
--
-- 202611050008 queued from the *new* confirmed reporting period only. Moving a
-- document from an earlier period to a later one removed it from the earlier
-- cut-off without re-deriving that cut-off, so its published snapshot stayed
-- live while its evidence no longer qualified. Queue from the earlier of the
-- old and the new period: that covers a move in either direction and every
-- later cut-off that depends on it.
--
-- When the period is cleared, published evidence can appear as a missing-period
-- gap at any cut-off. Keep invalidating all cut-offs in that case.

create or replace function public.signal_assessment_after_document_confirmation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.confirmed_reporting_period is null then
    perform public.signal_assurance_assessment_all(new.project_id, 'document_confirmation');
  else
    perform public.signal_assurance_assessment_from(new.project_id,
      least(old.confirmed_reporting_period, new.confirmed_reporting_period), 'document_confirmation');
  end if;
  return null;
end;
$$;
revoke all on function public.signal_assessment_after_document_confirmation()
  from public, anon, authenticated;
grant execute on function public.signal_assessment_after_document_confirmation()
  to service_role;
