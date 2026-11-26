import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function load(path, dependencies) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", code)((id) => {
    if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
    return dependencies[id];
  }, loaded, loaded.exports);
  return loaded.exports;
}

const projectId = "a1b2c3d4-0000-4000-8000-000000000001";

function membershipSupabase(rpcCalls, response) {
  return {
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return { data: response, error: null };
    },
  };
}

test("automatic snapshot read goes through the member-gated RPC with project scoping", async () => {
  const calls = [];
  const payload = {
    project_id: projectId,
    cutoff: "2026-10-16",
    status: "partial",
    pending_generation: true,
    snapshot: {
      id: "snap-1", cutoff: "2026-10-16", generation: 2, status: "partial",
      attempt_id: "attempt-9", fingerprint: "f".repeat(64),
      findings: [{ domain: "budget", condition: "more_evidence_required", headline: "Gap", explanation: "x", severity: "information" }],
      actions: [], evidence_gaps: [{ document_id: "doc-1", document_title: "W42.xlsx", reason: "period unproven" }],
      source_versions: [{ document_id: "doc-1", role: "current", content_hash: "a".repeat(64) }],
      metadata: {
        results: {
          progress_rag_rule: null,
          progress_computed_statuses: [
            {
              scopeLevel: "project", scopeLabel: "SB01.xlsx", asOfDate: "2026-10-16",
              periodLabel: "W5",
              planned: { percent: 18.13 }, actual: { percent: 20.4 },
              variancePercentPoints: 2.27, condition: "unassessed", reason: "no_approved_rule",
            },
            {
              scopeLevel: "project", scopeLabel: "SB02.xlsx", asOfDate: "2026-10-16",
              periodLabel: "W5",
              planned: { percent: 14.25 }, actual: { percent: 6 },
              variancePercentPoints: -8.25, condition: "unassessed", reason: "no_approved_rule",
            },
          ],
        },
      },
      published_at: "2026-11-07T01:00:00Z",
    },
    job: { generation: 3, published_generation: 2 },
  };
  const queries = load("src/features/dashboard/lib/queries.ts", {
    "@/features/projects/lib/queries": {
      requireProjectMembership: async () => ({
        supabase: membershipSupabase(calls, payload),
      }),
    },
    "@/features/dashboard/lib/constants": { healthDimensions: [] },
  });
  const state = await queries.getAutomaticAssessmentSnapshot(
    projectId,
  );
  assert.deepEqual(calls, [
    { name: "get_latest_assessment_snapshot", args: { p_project_id: projectId } },
  ]);
  const typed = state;
  assert.equal(typed.status, "partial");
  assert.equal(typed.pending, true, "a queued re-derivation stays visible");
  assert.equal(typed.snapshot.status, "partial");
  assert.equal(typed.snapshot.findings[0].domain, "budget");
  // Reported progress is lifted from the snapshot metadata, never re-queried.
  assert.equal(typed.snapshot.progress.length, 2);
  assert.deepEqual(
    typed.snapshot.progress.map((row) => `${row.scopeLabel}:${row.plannedPercent}:${row.actualPercent}:${row.variancePercentPoints}`),
    ["SB01.xlsx:18.13:20.4:2.27", "SB02.xlsx:14.25:6:-8.25"],
  );
  assert.equal(typed.snapshot.progressRuleApproved, false);
});

test("a project with no queue rows reads as none, never as an empty failure", async () => {
  const calls = [];
  const queries = load("src/features/dashboard/lib/queries.ts", {
    "@/features/projects/lib/queries": {
      requireProjectMembership: async () => ({
        supabase: membershipSupabase(calls, {
          project_id: projectId, cutoff: null, status: "none",
          pending_generation: false, snapshot: null, job: null,
        }),
      }),
    },
    "@/features/dashboard/lib/constants": { healthDimensions: [] },
  });
  const state = await queries.getAutomaticAssessmentSnapshot(
    projectId,
  );
  const typed = state;
  assert.equal(typed.status, "none");
  assert.equal(typed.snapshot, null);
});

test("a specific assessment cut-off is requested by cutoff, not guessed client-side", async () => {
  const calls = [];
  const queries = load("src/features/dashboard/lib/queries.ts", {
    "@/features/projects/lib/queries": {
      requireProjectMembership: async () => ({
        supabase: membershipSupabase(calls, {
          project_id: projectId, cutoff: "2026-10-09", status: "none",
          pending_generation: false, snapshot: null, job: null,
        }),
      }),
    },
    "@/features/dashboard/lib/constants": { healthDimensions: [] },
  });
  await queries.getAutomaticAssessmentSnapshot(
    projectId, "2026-10-09",
  );
  assert.deepEqual(calls[0].args, { p_project_id: projectId, p_cutoff: "2026-10-09" });
});

test("period navigation lists queued, stale, and failed states honestly", async () => {
  const calls = [];
  const queries = load("src/features/dashboard/lib/queries.ts", {
    "@/features/projects/lib/queries": {
      requireProjectMembership: async () => ({
        supabase: membershipSupabase(calls, [
          { cutoff: "2026-10-16", status: "complete", pending: false },
          { cutoff: "2026-10-09", status: "queued", pending: true },
          { cutoff: "2026-10-02", status: "stale", pending: true },
          { cutoff: "2026-09-25", status: "failed", pending: false },
        ]),
      }),
    },
    "@/features/dashboard/lib/constants": { healthDimensions: [] },
  });
  const periods = await queries.getAutomaticAssessmentPeriods(projectId);
  assert.deepEqual(calls, [{ name: "get_project_assessment_periods", args: { p_project_id: projectId } }]);
  assert.deepEqual(periods.map((period) => `${period.cutoff}:${period.status}:${period.pending}`), [
    "2026-10-16:complete:false",
    "2026-10-09:queued:true",
    "2026-10-02:stale:true",
    "2026-09-25:failed:false",
  ]);
});

test("dashboard renders the automatic snapshot above the review path without changing it", () => {
  const page = readFileSync("src/app/app/projects/[projectId]/dashboard/page.tsx", "utf8");
  assert.match(page, /getAutomaticAssessmentSnapshot/);
  assert.match(page, /getAutomaticAssessmentPeriods/);
  assert.match(page, /AutomaticSnapshotOverview/);
  assert.match(page, /AutomaticSnapshotPeriods/);
  // The review path keeps its own surface; the automatic surface is additive.
  assert.match(page, /UsableOverview/);
  assert.match(page, /selectedReview/);
});

test("the automatic overview component stays honest and accessible", () => {
  const component = readFileSync(
    "src/features/dashboard/components/automatic-snapshot-overview.tsx",
    "utf8",
  );
  // No combined project score, no fabricated health verdict.
  assert.doesNotMatch(component, /\bscore\b|\boverall\b|kondisi proyek sehat/gi);
  // Status is never color-only: text label plus dot icon.
  assert.match(component, /aria-label="Navigasi periode asesmen otomatis"/);
  assert.match(component, /aria-current/);
  assert.match(component, /role="status"/);
  // Pending re-derivation is visible, not silently served stale.
  assert.match(component, /Pembaruan berjalan/);
  // Gaps remain gaps.
  assert.match(component, /Kesenjangan bukti/);
});

test("a validation sentence before a filename never becomes a document title", () => {
  const gaps = load("src/features/dashboard/lib/gap-reasons.ts", {});
  const summary = gaps.summarizeEvidenceExplanation(
    "No milestone has both an approved baseline date and a reported forecast date. " +
    "assurance_observations.milestones[1].scope_label must be supported by a structural scope source. " +
    "Coverage gap: 02_Kamera_Pengawas_Subcontractor_Weekly.xlsx: " +
    "Source chunks 4-5: This group contains a candidate-only ambiguous worksheet interpretation.",
  );
  assert.deepEqual(summary.groups, [
    { documentTitle: "02_Kamera_Pengawas_Subcontractor_Weekly.xlsx", reason: "lembar kerja ambigu belum dikonfirmasi", count: 1 },
  ]);
});

test("validator gap text is summarized in Indonesian and grouped per document", () => {
  const gaps = load("src/features/dashboard/lib/gap-reasons.ts", {});
  const explanation =
    "No reviewer-accepted project cost baseline is active for this review. A source document's own approved label does not activate a baseline. " +
    "Coverage gap: KEGIATAN SMART BUILDING.xlsx: " +
    "Source chunks 0-0: This group contains a candidate-only ambiguous worksheet interpretation. " +
    "Source chunks 2-2: This group contains a candidate-only ambiguous worksheet interpretation. " +
    "Source chunks 3-3: A formula result in this source group is unavailable; this group cannot prove that the domain has no value.";
  const summary = gaps.summarizeEvidenceExplanation(explanation);
  assert.match(summary.summary, /baseline biaya proyek yang disetujui reviewer/i);
  assert.deepEqual(summary.groups, [
    { documentTitle: "KEGIATAN SMART BUILDING.xlsx", reason: "lembar kerja ambigu belum dikonfirmasi", count: 2 },
    { documentTitle: "KEGIATAN SMART BUILDING.xlsx", reason: "hasil formula tidak tersedia di grup sumber ini", count: 1 },
  ]);
  assert.equal(gaps.gapReasonLabel("conflicting_observations"), "Nilai sumber bertentangan; tidak ada yang dipilih");
  assert.equal(gaps.gapReasonLabel("some unknown engine reason"), gaps.FALLBACK_GAP_LABEL);
  assert.deepEqual(
    gaps.groupEvidenceGaps([
      { document_id: "d1", document_title: "A.xlsx", reason: "reporting_period_not_confirmed" },
      { document_id: "d1", document_title: "A.xlsx", reason: "reporting_period_not_confirmed" },
    ]),
    [{ documentTitle: "A.xlsx", reason: "Periode pelaporan belum dikonfirmasi", count: 2 }],
  );
});

test("document labels are cleaned for display without touching the stored title", () => {
  const { documentDisplayName } = load("src/features/dashboard/lib/document-display-name.ts", {});
  assert.equal(documentDisplayName("02_Kamera_Pengawas_Subcontractor_Weekly.xlsx"), "Kamera Pengawas");
  assert.equal(documentDisplayName("01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx"), "Alarm Kebencanaan");
  assert.equal(documentDisplayName("03_Kontrol_Akses_Subcontractor_Weekly.xlsx"), "Kontrol Akses");
  assert.equal(documentDisplayName("KEGIATAN SMART BUILDING.xlsx"), "KEGIATAN SMART BUILDING");
  assert.equal(
    documentDisplayName("Subcontractor_Weekly.xlsx"),
    "Subcontractor_Weekly.xlsx",
    "an empty result falls back to the original title",
  );
  assert.equal(documentDisplayName("Total proyek — Actual"), "Total proyek — Actual");
  assert.equal(documentDisplayName(null), null);
});

test("automatic snapshot lifts document title, delta progress, milestone summary, and risk summary", async () => {
  const calls = [];
  const payload = {
    project_id: projectId,
    cutoff: "2026-10-16",
    status: "complete",
    pending_generation: false,
    snapshot: {
      id: "snap-2",
      cutoff: "2026-10-16",
      generation: 1,
      status: "complete",
      attempt_id: "attempt-10",
      fingerprint: "e".repeat(64),
      findings: [],
      actions: [],
      evidence_gaps: [],
      source_versions: [{ document_id: "doc-1", role: "current", content_hash: "a".repeat(64) }],
      metadata: {
        results: {
          progress_rag_rule: {
            rule_version: "v1",
            approved_by: "user-1",
            approved_at: "2026-10-16T10:00:00Z",
          },
          progress_computed_statuses: [
            {
              scopeLevel: "wbs",
              scopeLabel: "Alarm Kebencanaan",
              asOfDate: "2026-10-16",
              periodLabel: "W5",
              planned: { percent: 18.13, sourceRef: { documentId: "doc-1", documentTitle: "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx" } },
              actual: { percent: 20.4, sourceRef: { documentId: "doc-1", documentTitle: "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx" } },
              variancePercentPoints: 2.27,
              condition: "on_track",
              reason: null,
            },
          ],
          progress_observations: [
            {
              scopeLevel: "wbs",
              scopeLabel: "Alarm Kebencanaan",
              measureKind: "actual",
              current: { percent: 20.4, asOfDate: "2026-10-16", sourceRef: { documentId: "doc-1" } },
              prior: { percent: 12.5, asOfDate: "2026-10-09", periodLabel: "W4" },
              deltaPercentPoints: 7.9,
            },
          ],
          schedule_milestone_comparisons: [
            { canonicalLabel: "Project Kick-off", condition: "on_track", delayDays: 0, baseline: { date: "2026-09-18" }, current: { date: "2026-09-18" } },
            { canonicalLabel: "Minimum 60% progress", condition: "needs_attention", delayDays: 5, baseline: { date: "2026-10-31" }, current: { date: "2026-11-05" } },
          ],
          risk_item_findings: [
            { changeType: "new", current: { status: "Open" } },
            { changeType: "closed", current: { status: "Closed (PO terbit)" } },
            { changeType: "rating_changed", current: { status: "Open" } },
          ],
          risk_unidentified_items: [
            { role: "current", snapshot: { status: "Open" } },
          ],
        },
      },
      published_at: "2026-10-16T12:00:00Z",
    },
  };
  const queries = load("src/features/dashboard/lib/queries.ts", {
    "@/features/projects/lib/queries": {
      requireProjectMembership: async () => ({
        supabase: membershipSupabase(calls, payload),
      }),
    },
    "@/features/dashboard/lib/constants": { healthDimensions: [] },
  });
  const state = await queries.getAutomaticAssessmentSnapshot(projectId);
  assert.equal(state.snapshot.progressRuleApproved, true);
  assert.equal(state.snapshot.progress[0].documentId, "doc-1");
  assert.equal(state.snapshot.progress[0].documentTitle, "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx");
  assert.equal(state.snapshot.progress[0].priorActualPercent, 12.5);
  assert.equal(state.snapshot.progress[0].deltaActualPercentPoints, 7.9);
  assert.equal(state.snapshot.progress[0].priorCutoff, "2026-10-09");
  assert.deepEqual(
    {
      total: state.snapshot.milestoneSummary.total,
      onTrack: state.snapshot.milestoneSummary.onTrack,
      delayed: state.snapshot.milestoneSummary.delayed,
      maxDelayDays: state.snapshot.milestoneSummary.maxDelayDays,
    },
    { total: 2, onTrack: 1, delayed: 1, maxDelayDays: 5 },
  );
  assert.deepEqual(state.snapshot.riskSummary, {
    total: 4,
    open: 3,
    newCount: 1,
    closedCount: 1,
    ratingChangedCount: 1,
    increasedCount: 0,
    unidentifiedCount: 1,
  });
});
