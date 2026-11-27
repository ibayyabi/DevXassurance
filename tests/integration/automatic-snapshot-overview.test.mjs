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
  // One header owns the title, the status and the period selection.
  assert.match(page, /DashboardHeader/);
  assert.match(page, /archivedPeriods=\{archivedPeriods\}/);
  // The review path keeps its own surface; the automatic surface is additive.
  assert.match(page, /UsableOverview/);
  assert.match(page, /selectedReview/);
});

test("the automatic overview component stays honest and accessible", () => {
  const component = readFileSync(
    "src/features/dashboard/components/automatic-snapshot-overview.tsx",
    "utf8",
  );
  const header = readFileSync(
    "src/features/dashboard/components/dashboard-header.tsx",
    "utf8",
  );
  // No combined project score, no fabricated health verdict.
  assert.doesNotMatch(component, /\bscore\b|\boverall\b|kondisi proyek sehat/gi);
  // Period navigation is a labelled control that never relies on color alone.
  assert.match(header, /aria-label="Navigasi periode asesmen otomatis"/);
  assert.match(header, /aria-current/);
  assert.match(header, /DropdownMenuTrigger/);
  // The header names the view and the period, nothing else.
  assert.match(header, /<h1/);
  assert.match(header, /Ringkasan proyek/);
  assert.doesNotMatch(header, /Pemantauan proyek/);
  assert.doesNotMatch(header, /dokumen terbaca/);
  // Pending re-derivation is visible, not silently served stale.
  assert.match(header, /role="status"/);
  assert.match(header, /Asesmen sedang diperbarui\./);
  assert.match(header, /Asesmen periode ini gagal diproses\./);
  // Blocked domains lead, with reasons behind a disclosure.
  assert.match(component, /Belum bisa dinilai: \$\{unassessedDomains\.join/);
  assert.match(component, /Lihat alasan dan langkah berikutnya/);
  // The warning band is the first visible band, before the outlook chart.
  const noticeIndex = component.indexOf("Belum bisa dinilai");
  const chartIndex = component.indexOf("<AutomaticProgressComparison");
  assert.ok(noticeIndex > 0 && noticeIndex < chartIndex, "notice precedes the outlook chart");
  // One period summary line: the duplicate "this period" card is gone.
  assert.doesNotMatch(component, /Kondisi periode ini/);
  assert.doesNotMatch(component, /Jejak audit periode/);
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
    {
      documentTitle: "02_Kamera_Pengawas_Subcontractor_Weekly.xlsx",
      reason: "Isi lembar kerja belum terkonfirmasi",
      action: "Cocokkan judul kolom dan nilainya dengan berkas asli.",
      count: 1,
    },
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
  assert.equal(summary.summary, "Acuan biaya belum disetujui");
  assert.deepEqual(summary.groups, [
    {
      documentTitle: "KEGIATAN SMART BUILDING.xlsx",
      reason: "Isi lembar kerja belum terkonfirmasi",
      action: "Cocokkan judul kolom dan nilainya dengan berkas asli.",
      count: 2,
    },
    {
      documentTitle: "KEGIATAN SMART BUILDING.xlsx",
      reason: "Hasil rumus tidak tersedia",
      action: "Periksa nilai hasil perhitungan di lembar kerja asli.",
      count: 1,
    },
  ]);
  assert.equal(
    gaps.gapReasonLabel("conflicting_observations"),
    "Sumber memberikan angka berbeda untuk pengukuran yang sama",
  );
  assert.equal(gaps.gapReasonLabel("some unknown engine reason"), gaps.FALLBACK_GAP_LABEL);
  assert.doesNotMatch(gaps.gapReasonLabel("some unknown engine reason"), /some unknown engine reason/);
  assert.deepEqual(
    gaps.groupEvidenceGaps([
      { document_id: "d1", document_title: "A.xlsx", reason: "reporting_period_not_confirmed" },
      { document_id: "d1", document_title: "A.xlsx", reason: "reporting_period_not_confirmed" },
    ]),
    [
      {
        documentTitle: "A.xlsx",
        reason: "Periode laporan belum dikonfirmasi",
        action: "Periksa tanggal pada dokumen, lalu konfirmasi periodenya.",
        count: 2,
      },
    ],
  );
  assert.deepEqual(
    gaps.groupEvidenceGaps([
      { document_id: "d1", reason: "unknown engine code 1" },
      { document_id: "d2", reason: "unknown engine code 2" },
    ]),
    [
      {
        documentTitle: null,
        reason: gaps.FALLBACK_GAP_LABEL,
        action: gaps.FALLBACK_GAP_ACTION,
        count: 2,
      },
    ],
  );
});

test("every evidence-selection reason states what happened and the step that closes it", () => {
  const gaps = load("src/features/dashboard/lib/gap-reasons.ts", {});
  const selectionReasons = [
    "reporting_period_not_confirmed",
    "evidence_role_not_confirmed",
    "evidence_role_supporting",
    "requires_review_without_current_coverage",
    "superseded_by_newer_confirmed_period",
    "baseline_evidence_not_confirmed",
    "current_evidence_not_confirmed",
  ];
  for (const reason of selectionReasons) {
    const label = gaps.gapReasonLabel(reason);
    const action = gaps.gapReasonAction(reason);
    assert.notEqual(label, gaps.FALLBACK_GAP_LABEL, `${reason} keeps its own label`);
    assert.doesNotMatch(label, new RegExp(reason), `${reason} never shows the raw code`);
    assert.notEqual(action, gaps.FALLBACK_GAP_ACTION, `${reason} states its own next step`);
    assert.doesNotMatch(action, /semua|seluruh|semua domain/i, `${reason} does not promise an unrelated fix`);
  }
  // A supporting document is never described as a missing current report.
  assert.match(gaps.gapReasonLabel("evidence_role_supporting"), /referensi/i);
  assert.doesNotMatch(
    gaps.gapReasonAction("evidence_role_supporting"),
    /konfirmasi periode|setujui baseline/i,
  );
});

test("every reason key, validator phrase, and unmatched text stays inside the dictionary", () => {
  const gaps = load("src/features/dashboard/lib/gap-reasons.ts", {});
  const reasonKeys = [
    "reporting_period_not_confirmed",
    "evidence_role_not_confirmed",
    "evidence_role_supporting",
    "requires_review_without_current_coverage",
    "superseded_by_newer_confirmed_period",
    "baseline_evidence_not_confirmed",
    "current_evidence_not_confirmed",
    "no_approved_rule",
    "invalid_rule",
    "conflicting_observations",
    "current_cutoff_mismatch",
    "current_cutoff_unknown",
    "snapshot_cutoff_unknown",
    "snapshot_not_earlier",
    "no_current",
    "no_prior_snapshot",
    "unproven_measure_kind",
    "uncomparable_scope",
    "unproven_measurement_basis",
    "measurement_basis_mismatch",
    "missing_planned_or_actual",
    "unproven_period",
    "period_mismatch",
    "unknown_scope",
    "cutoff_unknown",
    "cutoff_mismatch",
    "baseline_not_accepted",
    "baseline_not_positive",
    "currency_mismatch",
    "eac_conflicting",
    "eac_not_reported",
    "forecast_not_reported",
    "baseline_not_reported",
    "no_prior_current_review",
    "current_review_cutoff_not_provable",
    "evidence_changed",
  ];
  const unmatchedLabel = { id: gaps.gapReasonLabel("__unmatched__"), en: gaps.gapReasonLabel("__unmatched__", "en") };
  for (const reason of reasonKeys) {
    const idLabel = gaps.gapReasonLabel(reason);
    const enLabel = gaps.gapReasonLabel(reason, "en");
    assert.notEqual(idLabel, unmatchedLabel.id, `${reason} keeps its own Indonesian label`);
    assert.notEqual(enLabel, unmatchedLabel.en, `${reason} keeps its own English label`);
    assert.notEqual(idLabel, enLabel, `${reason} is translated, never doubled`);
    assert.doesNotMatch(idLabel, new RegExp(reason), `${reason} never shows the raw code`);
    assert.doesNotMatch(enLabel, new RegExp(reason), `${reason} never shows the raw code`);
  }
  // One locale renders at a time; the app locale is Indonesian.
  assert.equal(unmatchedLabel.id, gaps.FALLBACK_GAP_LABEL);
  assert.equal(unmatchedLabel.en, "No specific reason is available");
  assert.equal(gaps.gapReasonLabel("Some new engine sentence", "en"), "No specific reason is available");
  // Recognized validator sentences are finished pairs, never partial rewrites.
  assert.equal(
    gaps.gapReasonLabel("A current risk register or current-period risk statement is required"),
    "Belum ada bukti risiko yang dapat digunakan untuk periode ini",
  );
  assert.equal(
    gaps.gapReasonAction("A current risk register or current-period risk statement is required"),
    "Periksa daftar risiko atau pernyataan risiko dalam laporan.",
  );
  assert.equal(
    gaps.gapReasonLabel("Reporting period not confirmed for 02_Kamera.xlsx."),
    "Periode laporan belum dikonfirmasi",
  );
  assert.equal(
    gaps.gapReasonLabel("No reviewer-accepted project cost baseline is active for this review."),
    "Acuan biaya belum disetujui",
  );
  assert.equal(
    gaps.gapReasonLabel("No milestone has both an approved baseline date and a reported forecast date."),
    "Belum ada milestone dengan target yang disetujui dan perkiraan tanggal selesai",
  );
  // Two deliberate corrections: no deletion advice, no promised recalculation.
  assert.doesNotMatch(gaps.gapReasonAction("conflicting_observations"), /hapus|delete/i);
  assert.doesNotMatch(gaps.gapReasonAction("evidence_changed"), /otomatis|automatic/i);
});

test("a finding headline never reaches the surface in raw engine English", () => {
  const gaps = load("src/features/dashboard/lib/gap-reasons.ts", {});
  assert.equal(gaps.findingHeadlineLabel("2 of 4 subsystems are behind plan"), "2 dari 4 subsistem di bawah rencana");
  assert.equal(
    gaps.findingHeadlineLabel("Kamera Pengawas is forecast 14 days late"),
    "Kamera Pengawas diperkirakan terlambat 14 hari",
  );
  assert.equal(
    gaps.findingHeadlineLabel("Reported EAC is 4.2% above the accepted baseline"),
    "EAC 4.2% di atas baseline biaya",
  );
  assert.equal(gaps.findingHeadlineLabel("Some new engine sentence"), null);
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
  const { items: legacyRiskItems, ...legacyRiskCounts } = state.snapshot.riskSummary;
  assert.deepEqual(legacyRiskCounts, {
    total: 4,
    open: 3,
    inProgress: 0,
    newCount: 1,
    closedCount: 1,
    ratingChangedCount: 1,
    increasedCount: 0,
    unidentifiedCount: 1,
  });
  assert.equal(legacyRiskItems.length, 4);
});

test("automatic snapshot lifts source RAG without approval rule and baseline IDR budget summary", async () => {
  const calls = [];
  const payload = {
    project_id: projectId,
    cutoff: "2026-10-09",
    status: "partial",
    pending_generation: false,
    snapshot: {
      id: "snap-3",
      cutoff: "2026-10-09",
      generation: 1,
      status: "partial",
      attempt_id: "attempt-11",
      fingerprint: "f".repeat(64),
      findings: [],
      actions: [],
      evidence_gaps: [],
      source_versions: [{ document_id: "doc-base", role: "baseline", content_hash: "a".repeat(64) }],
      metadata: {
        results: {
          progress_rag_rule: null,
          progress_source_rag_claims: [
            {
              document_id: "doc-w4",
              scope_level: "wbs",
              scope_label: "Kamera Pengawasan",
              rag_label: "Amber",
              freshness: "cached_formula_unverified",
              as_of_date: "2026-10-09",
            },
          ],
          progress_computed_statuses: [
            {
              scopeLevel: "wbs",
              scopeLabel: "Kamera Pengawasan",
              asOfDate: "2026-10-09",
              periodLabel: "W4",
              planned: { percent: 10.09, sourceRef: { documentId: "doc-w4", documentTitle: "02_Kamera_Pengawasan_Subcontractor_Weekly.xlsx" } },
              actual: { percent: 4.5, sourceRef: { documentId: "doc-w4", documentTitle: "02_Kamera_Pengawasan_Subcontractor_Weekly.xlsx" } },
              variancePercentPoints: -5.59,
              condition: "unassessed",
              reason: "no_approved_rule",
            },
          ],
          progress_observations: [],
          budget_evidence_summary: {
            baseline_observations: [
              {
                id: "cost-1",
                document_id: "doc-base",
                document_title: "Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx",
                measure: "approved_baseline",
                source_value: "Rp 1.375.170.793",
                normalized_amount: 1375170793,
                currency: "IDR",
                scope_level: "project",
                scope_label: null,
              },
            ],
            current_observation_count: 0,
          },
        },
      },
      published_at: "2026-10-09T12:00:00Z",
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
  assert.equal(state.snapshot.progressRuleApproved, false);
  assert.equal(state.snapshot.progress[0].sourceRagLabel, "Amber");
  assert.equal(state.snapshot.progress[0].sourceRagFreshness, "cached_formula_unverified");
  assert.deepEqual(state.snapshot.budgetSummary, {
    baselineItems: [
      {
        documentTitle: "Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx",
        measure: "approved_baseline",
        scopeLabel: null,
        amount: 1375170793,
        currency: "IDR",
        sourceValue: "Rp 1.375.170.793",
      },
    ],
    currentObservationCount: 0,
    currencies: ["IDR"],
  });

  const comparisonUi = readFileSync("src/features/dashboard/components/automatic-progress-comparison.tsx", "utf8");
  assert.match(comparisonUi, /Menggunakan ambang default/);
  assert.doesNotMatch(comparisonUi, /Setujui aturan RAG/);
  assert.match(comparisonUi, /Klaim sumber:/);
  assert.match(comparisonUi, /cache formula yang belum diverifikasi/);
  const overviewUi = readFileSync("src/features/dashboard/components/automatic-snapshot-overview.tsx", "utf8");
  assert.match(overviewUi, /Anggaran baseline/);
  assert.match(overviewUi, /Belum ada proyeksi selesai/);
  assert.match(overviewUi, /Target terlewat/);
  assert.match(overviewUi, /Task Register/);
});

test("schedule milestone summary separates Milestones from Task Register and preserves gap reasons", async () => {
  const calls = [];
  const payload = {
    project_id: projectId,
    cutoff: "2026-10-16",
    status: "partial",
    pending_generation: false,
    snapshot: {
      id: "snap-sched",
      cutoff: "2026-10-16",
      generation: 1,
      status: "partial",
      attempt_id: "attempt-12",
      fingerprint: "a".repeat(64),
      findings: [],
      actions: [],
      evidence_gaps: [],
      source_versions: [],
      metadata: {
        results: {
          schedule_milestone_comparisons: [
            {
              canonicalLabel: "Project closeout",
              condition: "more_evidence_required",
              delayDays: null,
              gapReason: "forecast_not_reported",
              baseline: {
                date: "2026-12-31",
                excerpt: "ID: 94.0 | Aktivitas: Project closeout",
                sourceRef: { sourceLocation: { sheetName: "Task Register" } },
              },
              current: null,
            },
            {
              canonicalLabel: "Minimum 60% progress",
              condition: "more_evidence_required",
              delayDays: null,
              gapReason: "forecast_not_reported",
              baseline: {
                date: "2026-10-31",
                excerpt: "ID: M3 | Milestone: Minimum 60% progress",
                sourceRef: { sourceLocation: { sheetName: "Milestones" } },
              },
              current: null,
            },
            {
              canonicalLabel: "Project Kick-off",
              condition: "more_evidence_required",
              delayDays: null,
              gapReason: "forecast_not_reported",
              baseline: {
                date: "2026-09-18",
                excerpt: "ID: M1 | Milestone: Project Kick-off",
                sourceRef: { sourceLocation: { sheetName: "Milestones" } },
              },
              current: null,
            },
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
  assert.deepEqual(
    state.snapshot.milestoneSummary.items.map((item) => ({
      code: item.code,
      kind: item.kind,
      label: item.label,
      baselineDate: item.baselineDate,
      gapReason: item.gapReason,
      sourceSheet: item.sourceSheet,
    })),
    [
      {
        code: "M1",
        kind: "milestone",
        label: "Project Kick-off",
        baselineDate: "2026-09-18",
        gapReason: "forecast_not_reported",
        sourceSheet: "Milestones",
      },
      {
        code: "M3",
        kind: "milestone",
        label: "Minimum 60% progress",
        baselineDate: "2026-10-31",
        gapReason: "forecast_not_reported",
        sourceSheet: "Milestones",
      },
      {
        code: null,
        kind: "task",
        label: "Project closeout",
        baselineDate: "2026-12-31",
        gapReason: "forecast_not_reported",
        sourceSheet: "Task Register",
      },
    ],
  );
});

function loadComparison() {
  const path = "src/features/dashboard/components/automatic-progress-comparison.tsx";
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const dependencies = {
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null, Fragment: "Fragment" },
    react: { useState: () => [null, () => {}] },
    "@/features/dashboard/lib/gap-reasons": { gapReasonLabel: (v) => v },
    "@/features/dashboard/lib/document-display-name": { documentDisplayName: (v) => v },
    "@/features/dashboard/lib/progress-s-curve": {
      buildProgressSCurveSeries: () => [],
      buildProjectOutlook: () => ({
        project: null,
        coverage: {
          cohortSize: 0,
          points: [],
          latestDate: null,
          latestCumulative: 0,
          neverReported: [],
        },
      }),
    },
    "@/features/dashboard/components/project-outlook": {
      ProjectOutlook: () => null,
      outlookBucketLabels: {},
    },
    "@/features/assurance/lib/progress-rag-defaults": load(
      "src/features/assurance/lib/progress-rag-defaults.ts",
      {},
    ),
    "@/components/ui/status-pill": { StatusPill: () => null },
  };
  new Function("require", "module", "exports", code)((id) => {
    if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
    return dependencies[id];
  }, loaded, loaded.exports);
  return { exports: loaded.exports, source: readFileSync(path, "utf8") };
}

function loadQueries(results, cutoff = "2026-10-16") {
  const payload = {
    project_id: projectId, cutoff, status: "complete", pending_generation: false,
    snapshot: {
      id: "snap-x", cutoff, generation: 1, status: "complete", attempt_id: "attempt-x",
      fingerprint: "f".repeat(64), findings: [], actions: [], evidence_gaps: [], source_versions: [],
      metadata: { results }, published_at: `${cutoff}T12:00:00Z`,
    },
  };
  return load("src/features/dashboard/lib/queries.ts", {
    "@/features/projects/lib/queries": { requireProjectMembership: async () => ({ supabase: membershipSupabase([], payload) }) },
    "@/features/dashboard/lib/constants": { healthDimensions: [] },
  }).getAutomaticAssessmentSnapshot(projectId);
}

test("without an approved RAG rule, dashboard uses default -5/-10 pp preview without a PM approval warning and keeps source claims separate", async () => {
  const { source, exports } = loadComparison();
  assert.deepEqual(exports.DEFAULT_PROGRESS_RAG_THRESHOLDS, {
    amberBelowPp: -5,
    redBelowPp: -10,
  });
  assert.equal(
    exports.evaluateDefaultProgressCondition({
      condition: "unassessed",
      variancePercentPoints: 2.27,
      reason: "no_approved_rule",
    }),
    "on_track",
  );
  assert.equal(
    exports.evaluateDefaultProgressCondition({
      condition: "unassessed",
      variancePercentPoints: -5,
      reason: "no_approved_rule",
    }),
    "on_track",
  );
  assert.equal(
    exports.evaluateDefaultProgressCondition({
      condition: "unassessed",
      variancePercentPoints: -5.01,
      reason: null,
    }),
    "needs_attention",
  );
  assert.equal(
    exports.evaluateDefaultProgressCondition({
      condition: "unassessed",
      variancePercentPoints: -10,
      reason: "no_approved_rule",
    }),
    "needs_attention",
  );
  assert.equal(
    exports.evaluateDefaultProgressCondition({
      condition: "unassessed",
      variancePercentPoints: -10.01,
      reason: "no_approved_rule",
    }),
    "critical",
  );
  assert.equal(
    exports.evaluateDefaultProgressCondition({
      condition: "unassessed",
      variancePercentPoints: -4,
      reason: "cutoff_mismatch",
    }),
    "unassessed",
  );
  assert.equal(
    exports.evaluateDefaultProgressCondition({
      condition: "unassessed",
      variancePercentPoints: null,
      reason: "no_approved_rule",
    }),
    "unassessed",
  );
  assert.doesNotMatch(source, /Aturan RAG belum disetujui PM|Menunggu persetujuan aturan RAG/);
  assert.match(source, /Ambang default PMO/);
  assert.doesNotMatch(source, /assurance#progress-rag-rule/);
  assert.match(source, /Menggunakan ambang default PMO/);
  assert.match(source, /Klaim sumber lain/);
});

test("risk list keeps all 19 current rows, never merges equal local IDs, and sorts Critical then High", async () => {
  const findings = Array.from({ length: 18 }, (_, i) => ({
    changeType: "present",
    canonicalId: i < 2 ? "R-001" : `R-${100 + i}`,
    comparisonKey: `pkg-${i}::R-001`,
    current: {
      sourceId: "R-001", name: `Risk ${i}`, status: "Open",
      ratingLabel: i === 3 ? "Critical" : i === 1 ? "High" : i % 2 ? "Medium" : "Low",
      dueDate: i === 1 ? "2026-11-01" : i === 5 ? "2026-10-20" : null,
      wbs: `WBS-${i}`, owner: null, sourceRef: { documentId: `d${i}`, documentTitle: `Doc ${i}` },
    },
  }));
  findings.push({ changeType: "closed", canonicalId: "R-900", comparisonKey: "prev-only", current: null });
  const state = await loadQueries({
    risk_item_findings: findings,
    risk_unidentified_items: [
      { role: "current", snapshot: { name: "Tanpa ID", status: "Open", ratingLabel: "High", sourceRef: { documentId: "u1", documentTitle: "Doc U" } } },
      { role: "previous", snapshot: { name: "Lama", status: "Open", ratingLabel: "Critical" } },
    ],
  });
  const items = state.snapshot.riskSummary.items;
  assert.equal(items.length, 19);
  assert.equal(new Set(items.map((item) => item.key)).size, 19);
  assert.equal(items.filter((item) => item.riskId === "R-001").length, 2);
  assert.equal(items[0].ratingClass, "critical");
  assert.deepEqual(items.slice(1, 3).map((item) => item.label), ["Risk 1", "Tanpa ID"]);
  assert.equal(items.find((item) => item.label === "Tanpa ID").unidentified, true);
  assert.ok(!items.some((item) => item.label === "Lama" || item.key === "prev-only"));
  assert.ok(items.findIndex((item) => item.ratingClass === "other") > items.findLastIndex((item) => item.ratingClass === "high"));
  const overview = readFileSync("src/features/dashboard/components/automatic-snapshot-overview.tsx", "utf8");
  assert.match(overview, /Lihat risiko lainnya \(\{others\.length\}\)/);
  assert.match(overview, /others\.length > 0 &&/);
  assert.match(overview, /Status: \{translateRiskStatus\(item\.status\)\}/);
});

test("dashboard consolidates single view, separates ghost periods, tracks inProgress risks, and avoids risk card contradiction", async () => {
  const page = readFileSync("src/app/app/projects/[projectId]/dashboard/page.tsx", "utf8");
  assert.match(page, /partitionPeriods/);
  assert.match(page, /archivedPeriods/);
  assert.match(page, /showManualReview = Boolean\(reviewParam\) \|\| automatic\.status === "none"/);
  assert.match(page, /Buka tinjauan manual/);

  const overview = readFileSync("src/features/dashboard/components/automatic-snapshot-overview.tsx", "utf8");
  assert.match(overview, /summarizeScheduleDistribution\(primaryMilestones, snapshot\.cutoff\)/);
  assert.match(overview, /Daftar risiko dari laporan mingguan telah terbaca/);
  assert.match(overview, /Lihat daftar risiko dan kendala/);
  assert.match(overview, /summary="Lihat milestone"/);
  assert.doesNotMatch(overview, /risiko terbaca/);
  assert.doesNotMatch(overview, /<details[^>]*\bopen>\s*<summary[^>]*>Status Dokumen/);

  const state = await loadQueries({
    risk_item_findings: [
      { changeType: "present", canonicalId: "R-001", comparisonKey: "sb04::R-001", current: { status: "Open", ratingLabel: "High" } },
      { changeType: "present", canonicalId: "R-007", comparisonKey: "sb04::R-007", current: { status: "In Progress", ratingLabel: "High" } },
      { changeType: "present", canonicalId: "R-002", comparisonKey: "sb05::R-002", current: { status: "Closed", ratingLabel: "Low" } },
    ],
  });
  assert.equal(state.snapshot.riskSummary.total, 3);
  assert.equal(state.snapshot.riskSummary.open, 1);
  assert.equal(state.snapshot.riskSummary.inProgress, 1);
});

test("progress values cite their own planned and actual documents, only when value and document exist", async () => {
  const progress = (planned, actual, extra = {}) => ({
    scopeLevel: "wbs", scopeLabel: "Kamera", asOfDate: "2026-10-16", periodLabel: "W5",
    planned, actual, variancePercentPoints: -1, condition: "unassessed", reason: "no_approved_rule", ...extra,
  });
  const state = await loadQueries({
    progress_computed_statuses: [
      progress(
        { percent: 10, sourceRef: { documentId: "plan-doc", documentTitle: "Plan", sourceLocation: { sheetName: "Weekly", rowStart: 6, rowEnd: 6 } } },
        { percent: 0, sourceRef: { documentId: "act doc/1", documentTitle: "Actual" } },
      ),
      progress({ percent: null, sourceRef: { documentId: "plan-doc" } }, { percent: 5, sourceRef: null }, { scopeLabel: "Alarm" }),
    ],
  });
  const [camera, alarm] = state.snapshot.progress;
  assert.deepEqual(camera.plannedSource, { documentId: "plan-doc", documentTitle: "Plan", location: "Weekly · baris 6" });
  assert.equal(camera.actualSource.documentId, "act doc/1");
  assert.equal(camera.actualPercent, 0);
  assert.equal(alarm.plannedSource, null);
  assert.equal(alarm.actualSource, null);
  const { exports } = loadComparison();
  assert.equal(
    exports.evidenceHref("p 1", camera.actualSource),
    "/app/projects/p%201/documents?document=act%20doc%2F1#document-act%20doc%2F1",
  );
  assert.equal(exports.evidenceHref(undefined, camera.actualSource), null);
  assert.equal(exports.evidenceHref("p", null), null);
  const { source } = loadComparison();
  assert.match(source, /Bukti \$\{kind\} \$\{subject\}/);
});

test("delta and RAG claims require one document + scope + cut-off match and the current role", async () => {
  const row = (docId) => ({
    scopeLevel: "wbs", scopeLabel: "Kamera", asOfDate: "2026-10-16", periodLabel: "W5",
    planned: { percent: 10, sourceRef: { documentId: docId, documentTitle: "T" } },
    actual: { percent: 5, sourceRef: { documentId: docId, documentTitle: "T" } },
    variancePercentPoints: -5, condition: "unassessed", reason: "no_approved_rule",
  });
  const scope = (docId, delta) => ({
    scopeLevel: "wbs", scopeLabel: "Kamera", measureKind: "actual",
    current: { asOfDate: "2026-10-16", sourceRef: { documentId: docId } },
    prior: { percent: 1, asOfDate: "2026-10-09" }, deltaPercentPoints: delta,
  });
  const claim = (docId, label, date, role = "current") => ({
    document_id: docId, scope_level: "wbs", scope_label: "Kamera", rag_label: label, as_of_date: date, role, freshness: "reported",
  });
  const unique = await loadQueries({
    progress_computed_statuses: [row("doc-a")],
    progress_observations: [scope("doc-b", 99), scope("doc-a", 4)],
    progress_source_rag_claims: [claim("doc-b", "Red", "2026-10-16"), claim("doc-a", "Green", "2026-10-16"), claim("doc-a", "Amber", "2026-10-09"), claim("doc-a", "Red", "2026-10-16", "baseline")],
  });
  assert.equal(unique.snapshot.progress[0].deltaActualPercentPoints, 4);
  assert.equal(unique.snapshot.progress[0].sourceRagLabel, "Green");
  assert.deepEqual(unique.snapshot.progress[0].otherDateRagClaims, [{ label: "Amber", asOfDate: "2026-10-09" }]);

  const ambiguous = await loadQueries({
    progress_computed_statuses: [row("doc-a")],
    progress_observations: [scope("doc-a", 4), scope("doc-a", 7)],
    progress_source_rag_claims: [claim("doc-a", "Green", "2026-10-16"), claim("doc-a", "Red", "2026-10-16")],
  });
  assert.equal(ambiguous.snapshot.progress[0].deltaActualPercentPoints, null);
  assert.equal(ambiguous.snapshot.progress[0].sourceRagLabel, null);

  const otherDocOnly = await loadQueries({
    progress_computed_statuses: [row("doc-a")],
    progress_observations: [scope("doc-b", 99)],
    progress_source_rag_claims: [claim("doc-b", "Green", "2026-10-16")],
  });
  assert.equal(otherDocOnly.snapshot.progress[0].deltaActualPercentPoints, null);
  assert.equal(otherDocOnly.snapshot.progress[0].sourceRagLabel, null);
});

function loadOverview() {
  const path = "src/features/dashboard/components/automatic-snapshot-overview.tsx";
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const dependencies = {
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null, Fragment: "Fragment" },
    "lucide-react": { TriangleAlert: () => null },
    "@/components/ui/notice": { Disclosure: () => null, Notice: () => null },
    "@/components/ui/status-pill": { StatusPill: () => null },
    "@/features/dashboard/lib/queries": {},
    "@/features/dashboard/components/automatic-progress-comparison": {
      AutomaticProgressComparison: () => null,
    },
    "@/features/dashboard/components/progress-s-curve": { ProgressSCurve: () => null },
    "@/features/dashboard/lib/document-display-name": { documentDisplayName: (value) => value },
    "@/features/dashboard/lib/format": { formatCutoffDate: (value) => value },
    "@/features/dashboard/lib/progress-s-curve": { buildProgressSCurveSeries: () => [] },
    "@/features/dashboard/lib/gap-reasons": {
      findingHeadlineLabel: () => null,
      groupEvidenceGaps: () => [],
      summarizeEvidenceExplanation: () => ({ summary: null, groups: [] }),
    },
  };
  new Function("require", "module", "exports", code)((id) => {
    if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
    return dependencies[id];
  }, loaded, loaded.exports);
  return { exports: loaded.exports, source: readFileSync(path, "utf8") };
}

test("schedule distribution counts forecast delay, passed targets, and uncomparable milestones separately", () => {
  const { exports, source } = loadOverview();
  const items = [
    { condition: "on_track", baselineDate: "2026-10-01", currentDate: "2026-10-01" },
    { condition: "needs_attention", baselineDate: "2026-10-02", currentDate: "2026-10-09" },
    { condition: "critical", baselineDate: "2026-10-03", currentDate: "2026-10-20" },
    { condition: "more_evidence_required", baselineDate: "2026-09-18", currentDate: null },
    { condition: "more_evidence_required", baselineDate: "2026-12-31", currentDate: null },
  ];
  assert.deepEqual(exports.summarizeScheduleDistribution(items, "2026-10-16"), {
    total: 5,
    onTrack: 1,
    delayed: 2,
    overdueUnupdated: 1,
    notComparable: 1,
  });
  assert.deepEqual(exports.summarizeScheduleDistribution([], "2026-10-16"), {
    total: 0,
    onTrack: 0,
    delayed: 0,
    overdueUnupdated: 0,
    notComparable: 0,
  });
  // The graphic is guarded by a zero total, so it never divides by zero.
  assert.match(source, /distribution\.total > 0 &&/);

  const taskOnly = [
    { condition: "more_evidence_required", baselineDate: "2026-09-18", currentDate: null, kind: "task" },
  ];
  assert.equal(exports.summarizeScheduleDistribution(taskOnly, "2026-10-16").total, 1);
  assert.match(source, /items\.filter\(\(item\) => item\.kind !== "task"\)/);
});

test("domain cards state one fact and one limitation, and only localized basis reasons remain", () => {
  const { source } = loadOverview();
  assert.match(source, /<ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">/);
  assert.match(source, /className="min-w-0 space-y-2 rounded-xl border border-ui-border bg-surface p-4"/);
  assert.match(source, /summary="Lihat dasar penilaian"/);
  assert.doesNotMatch(source, /summary="Rincian teknis"/);
  assert.doesNotMatch(source, /finding\.explanation &&/);
  assert.doesNotMatch(source, /summaryText/);
  // A verdict pill only survives for a distinct severity.
  assert.doesNotMatch(source, /risiko terbaca|Acuan belum disetujui/);
  // A missing forecast is never claimed while milestones report one.
  assert.match(source, /const isScheduleMissingForecast = isScheduleWithMilestones && !scheduleHasForecast/);
  // Budget candidates point at their source documents, never at a review queue.
  assert.match(source, /Periksa dokumen acuan di Dokumen Bukti/);
  // Baseline items with no current cost/EAC report say so instead of implying failure.
  assert.match(
    source,
    /const budgetMissingCurrent =\s*isBudgetWithCandidates && snapshot\.budgetSummary!\.currentObservationCount === 0/,
  );
  assert.match(source, /pos acuan biaya tercatat — belum ada laporan realisasi\/EAC/);
  assert.match(source, /pos acuan biaya tercatat — belum dapat dibandingkan/);
  assert.match(source, /Rincian acuan biaya dari dokumen baseline sudah terbaca/);
  assert.match(source, /belum mencantumkan angka realisasi atau estimasi biaya penyelesaian \(EAC\)/);
  assert.match(source, /lalu klik Hitung ulang/);
  assert.doesNotMatch(source, /kandidat angka biaya belum dapat dibandingkan/);
});

test("lower sections expose counts without sums, a stacked schedule distribution, and a risk preview", () => {
  const { source } = loadOverview();
  assert.match(source, /Angka acuan tercatat/);
  assert.match(source, /Observasi biaya periode ini/);
  assert.match(source, /summary="Lihat angka dan sumber"/);
  assert.doesNotMatch(source, /baselineItems\.slice/);
  for (const label of [
    "Sesuai jadwal",
    "Terlambat berdasarkan proyeksi",
    "Target terlewat tanpa pembaruan",
    "Belum dapat dibandingkan",
  ]) {
    assert.match(source, new RegExp(label));
  }
  assert.match(source, /Tercatat/);
  assert.match(source, /Kritis/);
  assert.match(source, /Tinggi/);
  assert.match(source, /items\.find\(\(item\) => item\.ratingClass === "critical"\)/);
  assert.match(source, /summary="Lihat daftar risiko dan kendala"/);
});

test("informational evidence gaps never raise the overview warning banner alone", () => {
  const gaps = load("src/features/dashboard/lib/gap-reasons.ts", {});
  const informational = [
    { document_id: "doc-support", document_title: "Lampiran.pdf", reason: "evidence_role_supporting" },
    { document_id: "doc-old", document_title: "W40.xlsx", reason: "superseded_by_newer_confirmed_period" },
  ];
  // Normal supporting docs and older superseded reports are not exceptions.
  assert.deepEqual(gaps.actionableEvidenceGaps(informational), []);
  assert.deepEqual(gaps.groupEvidenceGaps(gaps.actionableEvidenceGaps(informational)), []);

  // Actionable gaps survive next to them.
  const actionable = [
    { document_id: "doc-1", document_title: "A.xlsx", reason: "reporting_period_not_confirmed" },
    { document_id: "doc-2", document_title: "B.xlsx", reason: "evidence_role_not_confirmed" },
  ];
  assert.deepEqual(
    gaps.actionableEvidenceGaps([...informational, ...actionable]).map((gap) => gap.reason),
    ["reporting_period_not_confirmed", "evidence_role_not_confirmed"],
  );

  // The banner and its technical list read only the actionable gaps.
  const component = readFileSync(
    "src/features/dashboard/components/automatic-snapshot-overview.tsx",
    "utf8",
  );
  assert.match(component, /const actionableGaps = actionableEvidenceGaps\(snapshot\?\.evidenceGaps/);
  assert.match(component, /groupEvidenceGaps\(actionableGaps\)/);
  assert.match(component, /\{\(actionableGaps\)\.map\(/);
  assert.doesNotMatch(component, /groupEvidenceGaps\(snapshot\.evidenceGaps\)/);
});
