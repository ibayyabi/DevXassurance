import { TriangleAlert } from "lucide-react";

import { Disclosure, Notice } from "@/components/ui/notice";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { AutomaticSnapshotState } from "@/features/dashboard/lib/queries";
import { AutomaticProgressComparison } from "@/features/dashboard/components/automatic-progress-comparison";
import { ProgressSCurve } from "@/features/dashboard/components/progress-s-curve";
import { documentDisplayName } from "@/features/dashboard/lib/document-display-name";
import { formatCutoffDate as formatCutoff } from "@/features/dashboard/lib/format";
import {
  buildProgressSCurveSeries,
  type SCurvePackageSeries,
} from "@/features/dashboard/lib/progress-s-curve";
import {
  actionableEvidenceGaps,
  findingHeadlineLabel,
  groupEvidenceGaps,
  summarizeEvidenceExplanation,
} from "@/features/dashboard/lib/gap-reasons";

const findingConditionLabels: Record<string, { label: string; tone: StatusTone }> = {
  on_track: { label: "Sesuai rencana", tone: "ok" },
  needs_attention: { label: "Perlu perhatian", tone: "warn" },
  critical: { label: "Kritis", tone: "critical" },
  more_evidence_required: { label: "Belum ada bukti", tone: "neutral" },
};

/** What is missing for a domain, stated as the fact the reader can act on. */
function missingEvidenceLabel(domain: string): string {
  if (domain === "budget") return "Baseline biaya belum ada";
  if (domain === "schedule") return "Tanggal proyeksi belum ada";
  if (domain === "risk") return "Daftar risiko belum lengkap";
  return "Belum ada bukti";
}

const domainLabels: Record<string, string> = {
  budget: "Anggaran",
  schedule: "Jadwal",
  risk: "Risiko",
  progress: "Progres",
};

const roleDisplayLabels: Record<string, string> = {
  baseline: "Acuan baseline",
  current: "Laporan berjalan",
  supporting: "Dokumen pendukung",
};

const milestoneConditionLabels: Record<string, { label: string; tone: StatusTone }> = {
  on_track: { label: "Sesuai jadwal", tone: "ok" },
  needs_attention: { label: "Terlambat ringan", tone: "warn" },
  critical: { label: "Terlambat berat", tone: "critical" },
  more_evidence_required: { label: "Belum ada proyeksi", tone: "neutral" },
};

const budgetMeasureLabels: Record<string, string> = {
  approved_baseline: "Acuan baseline biaya",
  actual_to_date: "Realisasi biaya",
  committed: "Komitmen pengadaan",
  eac: "Perkiraan biaya akhir (EAC)",
};

function translateRiskRating(rating: string | null, ratingClass: "critical" | "high" | "other" | "unknown"): string {
  if (ratingClass === "critical") return "Kritis";
  if (ratingClass === "high") return "Tinggi";
  if (!rating) return "Tanpa peringkat";
  const lower = rating.trim().toLocaleLowerCase();
  if (lower === "medium" || lower === "moderate") return "Sedang";
  if (lower === "low") return "Rendah";
  return rating;
}

function translateRiskStatus(status: string | null): string {
  if (!status) return "Tidak tercatat";
  const lower = status.trim().toLocaleLowerCase();
  if (lower === "open") return "Terbuka";
  if (lower === "in progress" || lower === "in_progress") return "Sedang ditangani";
  if (lower === "closed" || lower === "resolved") return "Ditutup";
  return status;
}

function formatBudgetMoney(
  amount: number | null,
  currency: string | null,
  fallback: string,
): string {
  if (amount === null || !currency) return fallback;
  try {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString("id-ID")}`;
  }
}

type Snapshot = NonNullable<AutomaticSnapshotState["snapshot"]>;
type MilestoneItem = NonNullable<Snapshot["milestoneSummary"]>["items"][number];

/** A target whose date passed without a reported new date cannot be compared. */
export function isMilestoneTargetOverdue(
  item: Pick<MilestoneItem, "condition" | "baselineDate" | "currentDate">,
  cutoff: string,
): boolean {
  return (
    item.condition !== "on_track" &&
    item.condition !== "needs_attention" &&
    item.condition !== "critical" &&
    Boolean(item.baselineDate) &&
    (item.baselineDate as string) < cutoff &&
    !item.currentDate
  );
}

/** Counts behind the schedule distribution; tasks are passed in by the caller. */
export function summarizeScheduleDistribution(
  items: readonly MilestoneItem[],
  cutoff: string,
) {
  const onTrack = items.filter((item) => item.condition === "on_track").length;
  const delayed = items.filter(
    (item) => item.condition === "needs_attention" || item.condition === "critical",
  ).length;
  const overdueUnupdated = items.filter((item) => isMilestoneTargetOverdue(item, cutoff)).length;
  return {
    total: items.length,
    onTrack,
    delayed,
    overdueUnupdated,
    notComparable: items.length - onTrack - delayed - overdueUnupdated,
  };
}

export type SubmittedDocumentSummary = {
  id: string;
  title: string;
  fileName?: string | null;
  processingStatus: string;
  confirmedEvidenceRole?: string | null;
  confirmedReportingPeriod?: string | null;
  detectedReportingPeriod?: string | null;
  hasCurrentAssuranceCoverage?: boolean;
};

/**
 * Published automatic assessment for the project: one result per cut-off,
 * computed from eligible published evidence without any user action. Every
 * domain stays separate, a gap is never zero or healthy, and a pending
 * re-derivation is shown instead of silently serving stale output.
 *
 * Layout: one surface with flat divisions. Period status and exceptions lead;
 * each domain, table and list is a section, not a card inside a card.
 */
export function AutomaticSnapshotOverview({
  assessment,
  projectId,
  documents = [],
  sCurveSeries,
}: {
  assessment: AutomaticSnapshotState;
  projectId?: string;
  documents?: SubmittedDocumentSummary[];
  sCurveSeries?: SCurvePackageSeries[];
}) {
  const snapshot = assessment.snapshot;
  const curves =
    sCurveSeries ??
    (snapshot
      ? buildProgressSCurveSeries([
          { cutoff: snapshot.cutoff, progress: snapshot.progress },
        ])
      : []);
  const primaryMilestones = snapshot?.milestoneSummary?.items.filter((item) => item.kind !== "task") ?? [];
  const baselineTasks = snapshot?.milestoneSummary?.items.filter((item) => item.kind === "task") ?? [];

  const failedDocCount = documents.filter((doc) => doc.processingStatus === "failed").length;

  // The documents this period's numbers were computed from, with the role and
  // period a reader can check. Traceability, not a project file inventory.
  const sourceRows = (snapshot?.sourceVersions ?? []).map((source) => {
    const doc = documents.find((candidate) => candidate.id === source.document_id);
    const role = source.role ?? doc?.confirmedEvidenceRole ?? null;
    const rawTitle = doc?.title ?? null;
    return {
      id: doc?.id ?? source.document_id ?? "source",
      title: (rawTitle ? documentDisplayName(rawTitle) : null) ?? doc?.fileName ?? "Dokumen sumber",
      roleLabel: (role ? roleDisplayLabels[role] : null) ?? "Dokumen sumber",
      period: doc?.confirmedReportingPeriod ?? doc?.detectedReportingPeriod ?? null,
    };
  });

  const unassessedFindings =
    snapshot?.findings.filter((finding) => finding.condition === "more_evidence_required") ?? [];
  // Supporting documents and superseded reports are normal outcomes, not
  // exceptions: they stay out of the warning banner and its technical list.
  const actionableGaps = actionableEvidenceGaps(snapshot?.evidenceGaps ?? []);
  const gapGroups = snapshot ? groupEvidenceGaps(actionableGaps) : [];
  // Lead with the names of the domains that cannot be assessed; the reasons and
  // next steps stay behind one disclosure.
  const unassessedDomains = [
    ...new Set(
      unassessedFindings.map((finding) => domainLabels[finding.domain] ?? finding.domain),
    ),
  ];
  const gapReasonOrder = [...new Set(gapGroups.map((gap) => gap.reason))];
  const hasExceptions = unassessedDomains.length > 0 || gapGroups.length > 0 || failedDocCount > 0;

  /** A reason is shown once, with the documents it applies to. */
  const gapDocumentTitles = (reason: string): string[] => {
    const titles = new Map<string, number>();
    for (const group of gapGroups) {
      if (group.reason !== reason || !group.documentTitle) continue;
      titles.set(group.documentTitle, (titles.get(group.documentTitle) ?? 0) + group.count);
    }
    return [...titles.entries()].map(([title, count]) =>
      count > 1 ? `${title} (${count})` : title,
    );
  };
  const sourceDocumentCount = new Set(sourceRows.map((source) => source.id)).size;

  return (
    <div className="min-w-0 space-y-4 sm:space-y-6">
      {hasExceptions ? (
        <Notice
          tone={failedDocCount > 0 ? "critical" : "warn"}
          icon={TriangleAlert}
          title={
            unassessedDomains.length > 0
              ? `Belum bisa dinilai: ${unassessedDomains.join(", ")}.`
              : "Asesmen periode ini belum lengkap"
          }
        >
          {failedDocCount > 0 ? (
            <p className="mt-0.5 text-pretty">{failedDocCount} berkas gagal diproses.</p>
          ) : null}
          <p className="mt-0.5 text-pretty">
            Angka yang ada tetap dilaporkan apa adanya; bagian tanpa bukti tidak dihitung nol.
          </p>
          {gapGroups.length > 0 ? (
            <Disclosure
              className="mt-1.5"
              summary="Lihat alasan dan langkah berikutnya"
              count={gapReasonOrder.length}
            >
              <ul className="space-y-2">
                {gapReasonOrder.map((reason) => {
                  const documents = gapDocumentTitles(reason);
                  const action = gapGroups.find((gap) => gap.reason === reason)?.action;
                  return (
                    <li key={reason} className="break-words">
                      <p className="font-semibold text-ink">{reason}.</p>
                      {action ? <p className="text-ink-muted">{action}</p> : null}
                      {documents.length > 0 ? (
                        <p className="text-ink-muted">{documents.join(" · ")}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              <Disclosure className="mt-2" summary="Rincian teknis (teks asli)">
                <ul className="list-disc space-y-1 ps-4">
                  {(actionableGaps).map((gap, index) => (
                    <li key={`${gap.document_id ?? "gap"}-${index}`} className="break-words">
                      {gap.document_title ? (
                        <span className="font-semibold">{gap.document_title}: </span>
                      ) : null}
                      {gap.reason}
                    </li>
                  ))}
                </ul>
              </Disclosure>
            </Disclosure>
          ) : null}
        </Notice>
      ) : null}

      <div className="space-y-4">
        {snapshot && (
          <AutomaticProgressComparison
            rows={snapshot.progress}
            cutoff={snapshot.cutoff}
            cutoffLabel={formatCutoff(snapshot.cutoff)}
            ruleApproved={snapshot.progressRuleApproved}
            projectId={projectId}
            documents={documents}
            outlookSeries={curves}
          />
        )}

        {snapshot && snapshot.findings.length > 0 ? (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {snapshot.findings.map((finding) => {
              const explanation = summarizeEvidenceExplanation(finding.explanation);
              const isRiskWithExtracted =
                finding.domain === "risk" &&
                finding.condition === "more_evidence_required" &&
                Boolean(snapshot.riskSummary && snapshot.riskSummary.total > 0);
              const riskItems = isRiskWithExtracted ? snapshot.riskSummary!.items : [];
              const riskCriticalCount = riskItems.filter((item) => item.ratingClass === "critical").length;
              const riskHighCount = riskItems.filter((item) => item.ratingClass === "high").length;

              const scheduleHasForecast = primaryMilestones.some((item) => Boolean(item.currentDate));
              const scheduleHasBaseline = primaryMilestones.some((item) => Boolean(item.baselineDate));
              const isScheduleWithMilestones =
                finding.domain === "schedule" &&
                finding.condition === "more_evidence_required" &&
                primaryMilestones.length > 0;
              // Only claim missing forecasts when the domain truly reports none.
              const isScheduleMissingForecast = isScheduleWithMilestones && !scheduleHasForecast;

              const budgetBaselineAmount =
                finding.domain === "budget" && typeof finding.baselineValue?.amount === "number" && Number.isFinite(finding.baselineValue.amount)
                  ? finding.baselineValue.amount
                  : null;
              const budgetCurrentAmount =
                finding.domain === "budget" && typeof finding.currentValue?.amount === "number" && Number.isFinite(finding.currentValue.amount)
                  ? finding.currentValue.amount
                  : null;
              const budgetCurrency =
                finding.currentValue?.currency ?? finding.baselineValue?.currency ?? null;
              const budgetCurrentMeasure = finding.currentValue?.measure ?? null;
              const budgetBasis = finding.variance?.basis ?? null;
              const hasComparableBudgetFigures =
                finding.domain === "budget" &&
                budgetBaselineAmount !== null &&
                budgetCurrentAmount !== null &&
                budgetBaselineAmount > 0;
              const isCommittedBudgetBasis =
                hasComparableBudgetFigures &&
                (budgetBasis === "committed_vs_approved_baseline" || budgetCurrentMeasure === "committed");
              const budgetVarianceAmount =
                hasComparableBudgetFigures
                  ? (typeof finding.variance?.amount === "number" && Number.isFinite(finding.variance.amount)
                    ? finding.variance.amount
                    : budgetCurrentAmount - budgetBaselineAmount)
                  : null;
              const budgetVariancePercent =
                hasComparableBudgetFigures
                  ? (typeof finding.variance?.percent === "number" && Number.isFinite(finding.variance.percent)
                    ? finding.variance.percent
                    : ((budgetCurrentAmount - budgetBaselineAmount) / budgetBaselineAmount) * 100)
                  : null;
              const budgetUtilizationPercent =
                hasComparableBudgetFigures
                  ? Math.max(0, (budgetCurrentAmount / budgetBaselineAmount) * 100)
                  : null;

              const isBudgetWithCandidates =
                finding.domain === "budget" &&
                finding.condition === "more_evidence_required" &&
                !hasComparableBudgetFigures &&
                Boolean(snapshot.budgetSummary && snapshot.budgetSummary.baselineItems.length > 0);
              // Baseline items exist but no current-period cost/EAC figures yet.
              const budgetMissingCurrent =
                isBudgetWithCandidates && snapshot.budgetSummary!.currentObservationCount === 0;

              // Show the domain's evaluated status pill on every card (ok / warn / critical),
              // plus a transparent "Perlu EAC" indicator when budget is committed-only.
              const condition =
                finding.condition === "on_track" ||
                finding.condition === "needs_attention" ||
                finding.condition === "critical"
                  ? findingConditionLabels[finding.condition]
                  : isCommittedBudgetBasis
                    ? { label: "Perlu EAC", tone: "warn" as StatusTone }
                    : null;

              const headline = isRiskWithExtracted
                ? `${snapshot.riskSummary!.total} risiko tercatat (${riskCriticalCount} kritis, ${riskHighCount} tinggi)`
                : isScheduleMissingForecast
                  ? "Laporan mingguan belum mencantumkan proyeksi tanggal selesai"
                  : isScheduleWithMilestones
                    ? "Belum bisa dinilai dari bukti periode ini"
                    : isCommittedBudgetBasis
                      ? "Komitmen pengadaan dalam batas acuan (EAC belum dilaporkan)"
                      : isBudgetWithCandidates
                        ? budgetMissingCurrent
                          ? `${snapshot.budgetSummary!.baselineItems.length} pos acuan biaya tercatat — belum ada laporan realisasi/EAC`
                          : `${snapshot.budgetSummary!.baselineItems.length} pos acuan biaya tercatat — belum dapat dibandingkan`
                        : (findingHeadlineLabel(finding.headline) ??
                          "Belum bisa dinilai dari bukti periode ini");

              const limitation = isRiskWithExtracted
                ? "Daftar risiko dari laporan mingguan telah terbaca; beberapa dokumen atau paket lain masih memiliki catatan cakupan."
                : isScheduleMissingForecast && scheduleHasBaseline
                  ? "Target jadwal baseline sudah tercatat, namun belum ada tanggal proyeksi selesai untuk dibandingkan."
                  : isCommittedBudgetBasis
                    ? "Angka acuan baseline dan komitmen pengadaan sudah terbaca dari bukti. Status akhir tetap ditahan sampai estimasi biaya penyelesaian (EAC) dilaporkan dan catatan cakupan diselesaikan."
                    : isBudgetWithCandidates
                      ? budgetMissingCurrent
                        ? "Rincian acuan biaya dari dokumen baseline sudah terbaca, namun laporan periode berjalan belum mencantumkan angka realisasi atau estimasi biaya penyelesaian (EAC) untuk dibandingkan."
                        : "Pastikan dokumen baseline mencantumkan total acuan biaya proyek beserta mata uangnya dan laporan berjalan memuat EAC dengan mata uang yang sama, lalu klik Hitung ulang."
                      : isScheduleWithMilestones
                        ? null
                        : explanation.summary && explanation.summary !== headline
                          ? explanation.summary
                          : finding.condition === "more_evidence_required"
                            ? missingEvidenceLabel(finding.domain)
                            : null;

              // One line per distinct source reason, then the documents it applies to.
              const basisReasons = new Map<string, string[]>();
              for (const group of explanation.groups) {
                const sources = basisReasons.get(group.reason) ?? [];
                if (group.documentTitle) {
                  sources.push(
                    group.count > 1 ? `${group.documentTitle} (${group.count})` : group.documentTitle,
                  );
                }
                basisReasons.set(group.reason, sources);
              }

              return (
                <li
                  key={`${finding.domain}-${finding.headline}`}
                  className="min-w-0 space-y-2 rounded-xl border border-ui-border bg-surface p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-balance text-sm font-semibold text-ink">
                      {domainLabels[finding.domain] ?? finding.domain}
                    </h3>
                    {condition ? (
                      <StatusPill tone={condition.tone} dot>
                        {condition.label}
                      </StatusPill>
                    ) : null}
                  </div>
                  <p className="text-sm font-medium leading-snug text-ink tabular-nums">
                    {headline}
                  </p>
                  {hasComparableBudgetFigures && budgetBaselineAmount !== null && budgetCurrentAmount !== null && (
                    <div className="space-y-2.5 rounded-lg border border-ui-border bg-base p-3">
                      <dl className="space-y-1.5 text-xs tabular-nums">
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="shrink-0 text-ink-muted">Acuan baseline</dt>
                          <dd className="text-right font-semibold text-ink">
                            {formatBudgetMoney(budgetBaselineAmount, budgetCurrency, "—")}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="shrink-0 text-ink-muted">
                            {(budgetCurrentMeasure && budgetMeasureLabels[budgetCurrentMeasure]) ?? "Biaya tercatat"}
                          </dt>
                          <dd className="text-right font-semibold text-ink">
                            {formatBudgetMoney(budgetCurrentAmount, budgetCurrency, "—")}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3 border-t border-ui-border/60 pt-1.5">
                          <dt className="shrink-0 text-ink-muted">Selisih acuan</dt>
                          <dd className="text-right font-semibold text-ink">
                            {budgetVarianceAmount !== null
                              ? `${budgetVarianceAmount < 0 ? "−" : budgetVarianceAmount > 0 ? "+" : ""}${formatBudgetMoney(Math.abs(budgetVarianceAmount), budgetCurrency, "—")}`
                              : "—"}
                            {budgetVariancePercent !== null && (
                              <span className="ml-1 font-normal text-ink-muted">
                                ({budgetVariancePercent > 0 ? "+" : ""}{budgetVariancePercent.toFixed(1).replace(".", ",")}%)
                              </span>
                            )}
                          </dd>
                        </div>
                      </dl>
                      {budgetUtilizationPercent !== null && (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-ink-muted">
                            <span>
                              {budgetUtilizationPercent.toFixed(1).replace(".", ",")}%{" "}
                              {isCommittedBudgetBasis ? "terkomitmen dari acuan" : "dari acuan baseline"}
                            </span>
                            {isCommittedBudgetBasis && (
                              <span className="font-medium text-status-warn-text">EAC belum dilaporkan</span>
                            )}
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-ui-border/60">
                            <div
                              className={`h-full rounded-full ${budgetUtilizationPercent > 100 ? "bg-status-critical" : "bg-brand"}`}
                              style={{ width: `${Math.min(100, Math.max(2, budgetUtilizationPercent))}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {limitation ? (
                    <p className="text-pretty text-sm leading-5 text-ink-muted">{limitation}</p>
                  ) : null}
                  {finding.domain === "budget" && finding.condition === "more_evidence_required" && projectId && (
                    <a
                      href={`/app/projects/${encodeURIComponent(projectId)}/documents`}
                      className="inline-flex min-h-8 items-center text-xs font-semibold text-brand underline underline-offset-2 hover:text-ink"
                    >
                      Periksa dokumen acuan di Dokumen Bukti →
                    </a>
                  )}
                  {basisReasons.size > 0 ? (
                    <Disclosure
                      className="text-sm leading-5 text-ink-muted"
                      summary="Lihat dasar penilaian"
                      count={basisReasons.size}
                    >
                      <ul className="space-y-2">
                        {[...basisReasons.entries()].map(([reason, sources]) => (
                          <li key={reason} className="break-words">
                            <p className="text-sm leading-5 text-ink">{reason}</p>
                            {sources.length > 0 ? (
                              <p className="text-sm leading-5">{sources.join(" · ")}</p>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </Disclosure>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-xl border border-ui-border bg-surface p-4 text-sm leading-relaxed text-ink-muted">
            Belum ada temuan yang dapat diterbitkan untuk cut-off ini. Data dari dokumen yang sudah terkonfirmasi akan tampil otomatis di sini.
          </p>
        )}

        {curves.length > 0 && (
          <section className="min-w-0 rounded-xl border border-ui-border bg-surface p-4 sm:p-5">
            <ProgressSCurve
              series={curves}
              projectId={projectId}
              selectedCutoff={assessment.cutoff}
              showTrendsLink
              embedded
            />
          </section>
        )}

        {snapshot?.budgetSummary && (
          <section className="min-w-0 rounded-xl border border-ui-border bg-surface p-4 sm:p-5">
            <h3 className="text-balance text-sm font-semibold text-ink">Anggaran baseline</h3>
            <dl className="mt-2 grid gap-3 text-xs sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-ink-muted">Angka acuan tercatat</dt>
                <dd className="text-sm font-semibold tabular-nums text-ink">
                  {snapshot.budgetSummary.baselineItems.length}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-muted">Observasi biaya periode ini</dt>
                <dd className="text-sm font-semibold tabular-nums text-ink">
                  {snapshot.budgetSummary.currentObservationCount}
                </dd>
              </div>
            </dl>
            {snapshot.budgetSummary.baselineItems.length > 0 && (
              <Disclosure
                className="mt-2 text-xs text-ink-muted"
                summary="Lihat angka dan sumber"
                count={snapshot.budgetSummary.baselineItems.length}
              >
              <ul className="grid gap-2 sm:grid-cols-2">
                {snapshot.budgetSummary.baselineItems.map((item, idx) => {
                  const docLabel = documentDisplayName(item.documentTitle) ?? "Dokumen baseline";
                  const measureLabel = budgetMeasureLabels[item.measure] ?? item.measure;
                  return (
                    <li
                      key={`${docLabel}-${item.measure}-${item.scopeLabel ?? "root"}-${idx}`}
                      className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-ui-border px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink" title={docLabel}>{docLabel}</p>
                        <p
                          className="truncate text-ink-muted"
                          title={`${measureLabel}${item.scopeLabel ? ` · ${item.scopeLabel}` : ""}`}
                        >
                          {measureLabel}
                          {item.scopeLabel ? ` · ${item.scopeLabel}` : ""}
                        </p>
                      </div>
                      <span className="shrink-0 whitespace-nowrap tabular-nums font-semibold text-ink">
                        {formatBudgetMoney(item.amount, item.currency, item.sourceValue)}
                      </span>
                    </li>
                  );
                })}
              </ul>
              </Disclosure>
            )}
          </section>
        )}

        {snapshot?.milestoneSummary && (() => {
          const distribution = summarizeScheduleDistribution(primaryMilestones, snapshot.cutoff);
          const segments = [
            { key: "on_track", label: "Sesuai jadwal", count: distribution.onTrack, color: "bg-status-ok" },
            { key: "delayed", label: "Terlambat berdasarkan proyeksi", count: distribution.delayed, color: "bg-status-warn" },
            { key: "overdue", label: "Target terlewat tanpa pembaruan", count: distribution.overdueUnupdated, color: "bg-status-critical" },
            { key: "not_comparable", label: "Belum dapat dibandingkan", count: distribution.notComparable, color: "bg-status-neutral" },
          ];

          const renderScheduleItem = (item: MilestoneItem, idx: number) => {
            const isOverdueTarget = isMilestoneTargetOverdue(item, snapshot.cutoff);

            const tone: { label: string; tone: StatusTone } = isOverdueTarget
              ? { label: "Target terlewat", tone: "warn" }
              : milestoneConditionLabels[item.condition] ?? milestoneConditionLabels.more_evidence_required;

            const baselineText = item.baselineDate
              ? `Target ${formatCutoff(item.baselineDate)}`
              : item.gapReason === "baseline_not_reported"
                ? "Tanpa tanggal target"
                : "Target —";
            const currentText = item.currentDate
              ? `Proyeksi ${formatCutoff(item.currentDate)}`
              : isOverdueTarget
                ? "Belum ada pembaruan status"
                : "Belum ada proyeksi selesai";

            return (
              <li
                key={`${item.kind}-${item.code ?? item.label}-${idx}`}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-ui-border px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-medium text-ink">
                    {item.code ? <span className="tabular-nums text-ink-muted">{item.code} · </span> : null}
                    {item.label}
                  </p>
                  <p className="mt-0.5 tabular-nums text-ink-muted">
                    {baselineText} · {currentText}
                    {item.delayDays !== null && item.delayDays !== 0
                      ? ` (${item.delayDays > 0 ? `+${item.delayDays}` : `−${Math.abs(item.delayDays)}`} hari)`
                      : ""}
                  </p>
                </div>
                <StatusPill tone={tone.tone} dot={isOverdueTarget}>
                  {tone.label}
                </StatusPill>
              </li>
            );
          };

          return (
            <section className="min-w-0 rounded-xl border border-ui-border bg-surface p-4 sm:p-5">
              <h3 className="text-balance text-sm font-semibold text-ink">Ringkasan Milestone Jadwal</h3>
              {distribution.total > 0 && (
                <div className="mt-3">
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-plan-track" aria-hidden="true">
                    {segments
                      .filter((segment) => segment.count > 0)
                      .map((segment) => (
                        <span
                          key={segment.key}
                          className={`basis-0 ${segment.color}`}
                          style={{ flexGrow: segment.count }}
                        />
                      ))}
                  </div>
                  <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                    {segments
                      .filter((segment) => segment.count > 0)
                      .map((segment) => (
                        <li key={segment.key} className="inline-flex items-center gap-1.5">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${segment.color}`}
                            aria-hidden="true"
                          />
                          <span className="text-ink-muted">{segment.label}</span>
                          <span className="font-semibold tabular-nums text-ink">{segment.count}</span>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
              {primaryMilestones.length > 0 && (
                <Disclosure
                  className="mt-2 text-xs text-ink-muted"
                  summary="Lihat milestone"
                  count={primaryMilestones.length}
                >
                  <ul className="space-y-2">
                    {primaryMilestones.map(renderScheduleItem)}
                  </ul>
                </Disclosure>
              )}
              {baselineTasks.length > 0 && (
                <Disclosure
                  className="mt-3 text-xs text-ink-muted"
                  summary="Daftar tugas baseline (Task Register)"
                  count={baselineTasks.length}
                  defaultOpen={primaryMilestones.length === 0}
                >
                  <ul className="space-y-2">
                    {baselineTasks.map(renderScheduleItem)}
                  </ul>
                </Disclosure>
              )}
            </section>
          );
        })()}

        {snapshot?.riskSummary && (() => {
          const summary = snapshot.riskSummary;
          const items = summary.items;
          const criticalCount = items.filter((item) => item.ratingClass === "critical").length;
          const highCount = items.filter((item) => item.ratingClass === "high").length;
          // Source order already ranks Critical then High; preview the first of either.
          const preview =
            items.find((item) => item.ratingClass === "critical") ??
            items.find((item) => item.ratingClass === "high") ??
            null;
          const priority = items.filter((item) => item.ratingClass === "critical" || item.ratingClass === "high");
          const others = items.filter((item) => item.ratingClass !== "critical" && item.ratingClass !== "high");
          const renderRisk = (item: (typeof items)[number], index: number) => {
            const docName = documentDisplayName(item.documentTitle);
            const meta = [item.riskId, item.wbs, docName].filter(Boolean).join(" · ");
            return (
              <li
                key={`${item.key}-${index}`}
                className="flex min-w-0 items-start justify-between gap-2 rounded-lg border border-ui-border px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <p className="break-words font-medium leading-snug text-ink">{item.label}</p>
                  {meta ? <p className="mt-0.5 break-words text-ink-muted">{meta}</p> : null}
                  <p className="mt-1 tabular-nums text-ink-muted">
                    Status: {translateRiskStatus(item.status)}
                    {item.owner ? ` · PIC ${item.owner}` : ""}
                    {item.dueDate ? ` · tenggat ${formatCutoff(item.dueDate)}` : ""}
                  </p>
                </div>
                <StatusPill
                  tone={item.ratingClass === "critical" ? "critical" : item.ratingClass === "high" ? "warn" : "neutral"}
                >
                  {translateRiskRating(item.rating, item.ratingClass)}
                </StatusPill>
              </li>
            );
          };
          return (
            <section className="min-w-0 rounded-xl border border-ui-border bg-surface p-4 sm:p-5">
              <h3 className="text-balance text-sm font-semibold text-ink">Risiko &amp; kendala</h3>
              <dl className="mt-2 grid grid-cols-3 gap-3 text-xs">
                <div className="min-w-0">
                  <dt className="text-ink-muted">Tercatat</dt>
                  <dd className="text-sm font-semibold tabular-nums text-ink">{summary.total}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink-muted">Kritis</dt>
                  <dd className="text-sm font-semibold tabular-nums text-ink">{criticalCount}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink-muted">Tinggi</dt>
                  <dd className="text-sm font-semibold tabular-nums text-ink">{highCount}</dd>
                </div>
              </dl>
              {preview ? (
                <div className="mt-3 min-w-0 rounded-lg border border-ui-border px-3.5 py-2.5">
                  <p className="break-words text-sm font-medium leading-snug text-ink">
                    {preview.label}
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-ink-muted">
                    Status: {translateRiskStatus(preview.status)}
                  </p>
                </div>
              ) : null}
              <Disclosure
                className="mt-2 text-xs text-ink-muted"
                summary="Lihat daftar risiko dan kendala"
                count={items.length}
              >
                <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                  <StatusPill tone={summary.open > 0 ? "warn" : "ok"} dot>
                    {summary.open} terbuka
                  </StatusPill>
                  {summary.inProgress > 0 && (
                    <StatusPill tone="brand" dot>
                      {summary.inProgress} sedang ditangani
                    </StatusPill>
                  )}
                  {summary.newCount > 0 && (
                    <StatusPill tone="warn" dot>{summary.newCount} baru</StatusPill>
                  )}
                  {summary.closedCount > 0 && (
                    <StatusPill tone="ok" dot>{summary.closedCount} ditutup</StatusPill>
                  )}
                  {summary.ratingChangedCount > 0 && (
                    <StatusPill tone="warn" dot>{summary.ratingChangedCount} peringkat berubah</StatusPill>
                  )}
                  {summary.unidentifiedCount > 0 && (
                    <StatusPill tone="critical" dot>{summary.unidentifiedCount} tanpa ID baku</StatusPill>
                  )}
                </div>
                {priority.length > 0 && (
                  <ul aria-label="Risiko prioritas" className="mt-2 grid gap-2 sm:grid-cols-2">
                    {priority.map(renderRisk)}
                  </ul>
                )}
                {others.length > 0 && (
                  <>
                    <p className="mt-2 font-semibold text-ink">
                      Lihat risiko lainnya ({others.length})
                    </p>
                    <ul className="mt-1 grid gap-2 sm:grid-cols-2">{others.map(renderRisk)}</ul>
                  </>
                )}
              </Disclosure>
            </section>
          );
        })()}

        {snapshot && snapshot.actions.length > 0 && (
          <section className="min-w-0 rounded-xl border border-ui-border bg-surface p-4 sm:p-5">
            <h3 className="text-balance text-sm font-semibold text-ink">Tindakan tercatat pada sumber</h3>
            <ul className="mt-2 list-disc space-y-1 ps-4 text-xs leading-5 text-ink-muted">
              {snapshot.actions.map((action, index) => (
                <li key={`${action.title}-${index}`}>
                  {action.title}
                  {action.status ? ` · status: ${translateRiskStatus(action.status)}` : ""}
                </li>
              ))}
            </ul>
          </section>
        )}

        {snapshot && (
          <section
            aria-labelledby="assessment-sources-heading"
            className="min-w-0 rounded-xl border border-ui-border bg-surface p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
              <h3
                id="assessment-sources-heading"
                className="text-balance text-sm font-semibold text-ink"
              >
                Sumber asesmen
              </h3>
              {projectId ? (
                <a
                  href={`/app/projects/${encodeURIComponent(projectId)}/documents`}
                  className="inline-flex min-h-8 items-center text-xs font-semibold text-brand underline underline-offset-2 hover:text-ink"
                >
                  Buka dokumen proyek
                </a>
              ) : null}
            </div>
            <p className="mt-1 text-xs leading-5 tabular-nums text-ink-muted">
              {sourceDocumentCount > 0
                ? `${sourceDocumentCount} dokumen dipilih untuk periode ini.`
                : "Belum ada dokumen yang dipilih untuk periode ini."}
            </p>
            {sourceRows.length > 0 ? (
              <ul className="mt-3 divide-y divide-ui-border">
                {sourceRows.map((source, index) => (
                  <li
                    key={`${source.id}-${source.roleLabel}-${index}`}
                    className="grid min-w-0 gap-1 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-baseline sm:gap-4"
                  >
                    <p className="break-words text-sm font-medium text-ink">{source.title}</p>
                    <p className="text-xs tabular-nums text-ink-muted sm:text-end">
                      {source.roleLabel}
                      {source.period ? ` · ${formatCutoff(source.period)}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            ) : null}
            <Disclosure className="mt-2.5" summary="Identitas teknis asesmen">
              <p className="tabular-nums leading-5">
                Versi asesmen #{snapshot.generation} · sidik jari bukti{" "}
                <code className="rounded bg-base px-1 py-0.5 font-mono text-[11px]">
                  {snapshot.fingerprint.slice(0, 12)}
                </code>{" "}
                · percobaan {snapshot.attemptId.slice(0, 8)}
              </p>
            </Disclosure>
          </section>
        )}
      </div>
    </div>
  );
}
