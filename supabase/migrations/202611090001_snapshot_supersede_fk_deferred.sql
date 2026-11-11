-- publish_assurance_assessment_snapshot supersedes the live snapshot of a cut-off
-- (superseded_by = new snapshot id) before inserting the new row. With an
-- immediate FK, re-assessing any cut-off that already has a snapshot failed
-- with a foreign-key violation on every attempt. Deferring the check to commit
-- keeps the function body unchanged; the new row exists by then.
alter table public.assurance_assessment_snapshots
  alter constraint assurance_assessment_snapshots_superseded_by_fkey
  deferrable initially deferred;
