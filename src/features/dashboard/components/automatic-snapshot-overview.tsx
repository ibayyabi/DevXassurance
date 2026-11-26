import { RefreshCw, ShieldCheck, TriangleAlert } from "lucide-react";

import { SectionCard } from "@/components/ui/section-card";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { AutomaticSnapshotState } from "@/features/dashboard/lib/queries";
import { AutomaticProgressComparison } from "@/features/dashboard/components/automatic-progress-comparison";
import { documentDisplayName } from "@/features/dashboard/lib/document-display-name";
import {
  findingHeadlineLabel,
  groupEvidenceGaps,
  summarizeEvidenceExplanation,
} from "@/features/dashboard/lib/gap-reasons";

const MONTHS = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
] as const;

function formatCutoff(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

const snapshotStatusLabels: Record<
  NonNullable<AutomaticSnapshotState["snapshot"]>["status"],
  { label: string; tone: StatusTone; icon: typeof ShieldCheck }
> = {
  complete: { label: "Lengkap", tone: "ok", icon: ShieldCheck },
  partial: { label: "Sebagian", tone: "warn", icon: TriangleAlert },
  stale: { label: "Tidak mutakhir", tone: "warn", icon: TriangleAlert },
  failed: { label: "Gagal", tone: "critical", icon: TriangleAlert },
};

const findingConditionLabels: Record<string, { label: string; tone: StatusTone }> = {
  on_track: { label: "Sesuai bukti", tone: "ok" },
  needs_attention: { label: "Perlu perhatian", tone: "warn" },
  critical: { label: "Kritis", tone: "critical" },
  more_evidence_required: { label: "Perlu bukti tambahan", tone: "neutral" },
};

const domainLabels: Record<string, string> = {
  budget: "Anggaran",
  schedule: "Jadwal",
  risk: "Risiko",
  progress: "Progres",
};

const documentProcessingLabels: Record<string, { label: string; tone: StatusTone }> = {
  completed: { label: "Siap dipantau", tone: "ok" },
  needs_review: { label: "Perlu diperiksa", tone: "warn" },
  queued: { label: "Dalam antrean", tone: "neutral" },
  uploaded: { label: "Menunggu proses", tone: "neutral" },
  processing: { label: "Sedang diproses", tone: "neutral" },
  failed: { label: "Gagal diproses", tone: "critical" },
};

const milestoneConditionLabels: Record<string, { label: string; tone: StatusTone }> = {
  on_track: { label: "Sesuai jadwal", tone: "ok" },
  needs_attention: { label: "Terlambat ringan", tone: "warn" },
  critical: { label: "Terlambat berat", tone: "critical" },
  more_evidence_required: { label: "Belum dinilai", tone: "neutral" },
};

const budgetMeasureLabels: Record<string, string> = {
  approved_baseline: "Baseline disetujui",
  actual_to_date: "Realisasi",
  committed: "Komitmen",
  eac: "Perkiraan akhir (EAC)",
};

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

type SubmittedDocumentSummary = {
  id: string;
  title: string;
  fileName?: string | null;
  processingStatus: string;
};

/**
 * Published automatic assessment for the project: one result per cut-off,
 * computed from eligible published evidence without any user action. Every
 * domain stays separate, a gap is never zero or healthy, and a pending
 * re-derivation is shown instead of silently serving stale output.
 */
export function AutomaticSnapshotOverview({
  assessment,
  projectId,
  documents = [],
}: {
  assessment: AutomaticSnapshotState;
  projectId?: string;
  documents?: SubmittedDocumentSummary[];
}) {
  const snapshot = assessment.snapshot;
  const status = snapshot ? snapshotStatusLabels[snapshot.status] : null;
  const StatusIcon = status?.icon ?? ShieldCheck;

  return (
    <SectionCard
      icon={StatusIcon}
      iconTone={status?.tone === "critical" || status?.tone === "warn" ? "analysis" : "brand"}
      title="Asesmen otomatis dari bukti terpublikasi"
      subtitle="Hasil ini dihitung sistem dari observasi yang memenuhi syarat pada cut-off berikut, tanpa membuat Tinjauan Assurance. Setiap domain dinilai terpisah; kesenjangan tetap kesenjangan, bukan nol atau kondisi sehat."
      aside={
        assessment.pending ? (
          <span
            role="status"
            className="inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-xl border border-ui-border px-3 text-xs font-semibold text-ink-muted"
          >
            <RefreshCw className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
            Pembaruan berjalan
          </span>
        ) : null
      }
    >
      <p className="rounded-xl bg-base p-3 text-xs leading-5 text-ink-muted">
        Cut-off {assessment.cutoff ? formatCutoff(assessment.cutoff) : "tidak diketahui"}
        {snapshot ? ` · versi ${snapshot.generation} · diterbitkan ${formatCutoff(snapshot.publishedAt.slice(0, 10))}` : ""}
        {snapshot?.status === "stale"
          ? " · masukan berubah sejak penerbitan; versi baru sedang atau akan dihitung"
          : ""}
        {assessment.status === "failed"
          ? " · percobaan terakhir gagal; pemulihan otomatis berjalan tanpa memanggil model"
          : ""}
      </p>

      {snapshot && snapshot.findings.length > 0 ? (
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {snapshot.findings.map((finding) => {
            const condition =
              findingConditionLabels[finding.condition] ??
              { label: finding.condition, tone: "neutral" as StatusTone };
            const explanation = summarizeEvidenceExplanation(finding.explanation);
            return (
              <li key={`${finding.domain}-${finding.headline}`} className="rounded-xl border border-ui-border bg-base p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-ink">
                    {domainLabels[finding.domain] ?? finding.domain}
                  </h3>
                  <StatusPill tone={condition.tone} dot>
                    {condition.label}
                  </StatusPill>
                </div>
                <p className="mt-2 text-sm font-medium text-ink">
                  {findingHeadlineLabel(finding.headline)}
                </p>
                {explanation.summary && (
                  <p className="mt-1 text-xs leading-5 text-ink-muted">{explanation.summary}</p>
                )}
                {explanation.groups.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-xs leading-5 text-ink-muted">
                    {explanation.groups.map((group) => (
                      <li key={`${group.documentTitle ?? "gap"}-${group.reason}`}>
                        {group.documentTitle ? <span className="font-medium text-ink">{group.documentTitle}: </span> : null}
                        {group.count} grup · {group.reason}
                      </li>
                    ))}
                  </ul>
                )}
                {finding.explanation && (
                  <details className="mt-1 text-xs text-ink-muted">
                    <summary className="min-h-9 cursor-pointer font-medium text-ink">
                      Rincian teknis
                    </summary>
                    <p className="mt-1 break-words leading-5">{finding.explanation}</p>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-4 text-sm text-ink-muted">
          Belum ada temuan yang dapat diterbitkan untuk cut-off ini. Bukti yang memenuhi syarat
          akan dinilai begitu tersedia; bagian yang belum didukung bukti tetap kesenjangan.
        </p>
      )}

      {snapshot && (
        <AutomaticProgressComparison
          rows={snapshot.progress}
          cutoff={snapshot.cutoff}
          cutoffLabel={formatCutoff(snapshot.cutoff)}
          ruleApproved={snapshot.progressRuleApproved}
          projectId={projectId}
        />
      )}

      {snapshot?.budgetSummary && snapshot.budgetSummary.baselineItems.length > 0 && (
        <div className="mt-4 rounded-xl border border-ui-border bg-base/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">Ringkasan Anggaran Baseline</h3>
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusPill tone="neutral" dot>
                {snapshot.budgetSummary.baselineItems.length} acuan baseline
              </StatusPill>
              {snapshot.budgetSummary.currentObservationCount === 0 && (
                <StatusPill tone="neutral">Belum ada realisasi/EAC di laporan mingguan</StatusPill>
              )}
            </div>
          </div>
          <ul className="mt-2 grid gap-2 sm:grid-cols-2">
            {snapshot.budgetSummary.baselineItems.slice(0, 12).map((item, idx) => {
              const docLabel = documentDisplayName(item.documentTitle) ?? "Dokumen baseline";
              const measureLabel = budgetMeasureLabels[item.measure] ?? item.measure;
              return (
                <li
                  key={`${docLabel}-${item.measure}-${item.scopeLabel ?? "root"}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-ui-border bg-surface px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink">{docLabel}</p>
                    <p className="truncate text-ink-muted">
                      {measureLabel}
                      {item.scopeLabel ? ` · ${item.scopeLabel}` : ""}
                    </p>
                  </div>
                  <span className="shrink-0 font-semibold text-ink">
                    {formatBudgetMoney(item.amount, item.currency, item.sourceValue)}
                  </span>
                </li>
              );
            })}
          </ul>
          {snapshot.budgetSummary.currentObservationCount === 0 && (
            <p className="mt-2 text-xs leading-5 text-ink-muted">
              Nilai di atas tercatat dari dokumen baseline; laporan mingguan subkontraktor belum memuat kolom realisasi/EAC biaya.
            </p>
          )}
        </div>
      )}

      {snapshot?.milestoneSummary && (() => {
        const primaryMilestones = snapshot.milestoneSummary.items.filter((item) => item.kind !== "task");
        const baselineTasks = snapshot.milestoneSummary.items.filter((item) => item.kind === "task");
        const renderScheduleItem = (
          item: NonNullable<AutomaticSnapshotState["snapshot"]>["milestoneSummary"] extends infer T
            ? T extends { items: (infer U)[] }
              ? U
              : never
            : never,
          idx: number,
        ) => {
          const tone =
            milestoneConditionLabels[item.condition] ?? milestoneConditionLabels.more_evidence_required;
          const baselineText = item.baselineDate
            ? `Baseline ${formatCutoff(item.baselineDate)}`
            : item.gapReason === "baseline_not_reported"
              ? "Tanpa baseline"
              : "Baseline —";
          const currentText = item.currentDate
            ? `Saat ini ${formatCutoff(item.currentDate)}`
            : item.gapReason === "forecast_not_reported"
              ? "Forecast belum dilaporkan"
              : "Belum ada tanggal aktual";
          return (
            <li
              key={`${item.kind}-${item.code ?? item.label}-${idx}`}
              className="flex items-center justify-between gap-2 rounded-lg border border-ui-border bg-surface px-3 py-2 text-xs"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">
                  {item.code ? `${item.code} · ` : ""}
                  {item.label}
                </p>
                <p className="text-ink-muted">
                  {baselineText} · {currentText}
                  {item.delayDays !== null && item.delayDays !== 0
                    ? ` (${item.delayDays > 0 ? `+${item.delayDays}` : item.delayDays}h)`
                    : ""}
                </p>
              </div>
              <StatusPill tone={tone.tone}>{tone.label}</StatusPill>
            </li>
          );
        };
        return (
          <div className="mt-4 rounded-xl border border-ui-border bg-base/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">Ringkasan Tonggak Jadwal</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusPill tone="ok" dot>{snapshot.milestoneSummary.onTrack} sesuai jadwal</StatusPill>
                {snapshot.milestoneSummary.delayed > 0 && (
                  <StatusPill tone="warn" dot>
                    {snapshot.milestoneSummary.delayed} terlambat
                    {snapshot.milestoneSummary.maxDelayDays !== null
                      ? ` (maks ${snapshot.milestoneSummary.maxDelayDays} hari)`
                      : ""}
                  </StatusPill>
                )}
                {snapshot.milestoneSummary.unassessed > 0 && (
                  <StatusPill tone="neutral" dot>{snapshot.milestoneSummary.unassessed} belum dinilai</StatusPill>
                )}
              </div>
            </div>
            {primaryMilestones.length > 0 && (
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {primaryMilestones.map(renderScheduleItem)}
              </ul>
            )}
            {baselineTasks.length > 0 && (
              <details className="mt-3 text-xs text-ink-muted" open={primaryMilestones.length === 0}>
                <summary className="min-h-9 cursor-pointer font-medium text-ink">
                  Daftar tugas baseline ({baselineTasks.length} item · Task Register)
                </summary>
                <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                  {baselineTasks.map(renderScheduleItem)}
                </ul>
              </details>
            )}
          </div>
        );
      })()}

      {snapshot?.riskSummary && (
        <div className="mt-4 rounded-xl border border-ui-border bg-base/40 p-4">
          <h3 className="text-sm font-semibold text-ink">Ringkasan Risiko &amp; Kendala</h3>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <StatusPill tone="neutral" dot>{snapshot.riskSummary.total} tercatat</StatusPill>
            <StatusPill tone={snapshot.riskSummary.open > 0 ? "warn" : "ok"} dot>
              {snapshot.riskSummary.open} terbuka
            </StatusPill>
            {snapshot.riskSummary.newCount > 0 && (
              <StatusPill tone="warn" dot>{snapshot.riskSummary.newCount} baru</StatusPill>
            )}
            {snapshot.riskSummary.closedCount > 0 && (
              <StatusPill tone="ok" dot>{snapshot.riskSummary.closedCount} ditutup</StatusPill>
            )}
            {snapshot.riskSummary.ratingChangedCount > 0 && (
              <StatusPill tone="warn" dot>{snapshot.riskSummary.ratingChangedCount} peringkat berubah</StatusPill>
            )}
            {snapshot.riskSummary.unidentifiedCount > 0 && (
              <StatusPill tone="critical" dot>{snapshot.riskSummary.unidentifiedCount} tanpa ID baku</StatusPill>
            )}
          </div>
          {(() => {
            const items = snapshot.riskSummary.items;
            const priority = items.filter((item) => item.ratingClass === "critical" || item.ratingClass === "high");
            const others = items.filter((item) => item.ratingClass !== "critical" && item.ratingClass !== "high");
            const renderRisk = (item: (typeof items)[number], index: number) => {
              const meta = [item.riskId, item.wbs, documentDisplayName(item.documentTitle)].filter(Boolean).join(" · ");
              return (
                <li
                  key={`${item.key}-${index}`}
                  className="flex items-start justify-between gap-2 rounded-lg border border-ui-border bg-surface px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="break-words font-medium text-ink">{item.label}</p>
                    {meta ? <p className="break-words text-ink-muted">{meta}</p> : null}
                    <p className="text-ink-muted">
                      Status: {item.status ?? "tidak tercatat"}
                      {item.owner ? ` · PIC ${item.owner}` : ""}
                      {item.dueDate ? ` · jatuh tempo ${item.dueDate}` : ""}
                    </p>
                  </div>
                  <StatusPill
                    tone={item.ratingClass === "critical" ? "critical" : item.ratingClass === "high" ? "warn" : "neutral"}
                  >
                    {item.rating ?? "Tanpa peringkat"}
                  </StatusPill>
                </li>
              );
            };
            return (
              <>
                {priority.length > 0 && (
                  <ul aria-label="Risiko prioritas" className="mt-3 grid gap-2 sm:grid-cols-2">
                    {priority.map(renderRisk)}
                  </ul>
                )}
                {others.length > 0 && (
                  <details className="mt-3 text-xs text-ink-muted">
                    <summary className="min-h-9 cursor-pointer font-medium text-ink">
                      Lihat risiko lainnya ({others.length})
                    </summary>
                    <ul className="mt-2 grid gap-2 sm:grid-cols-2">{others.map(renderRisk)}</ul>
                  </details>
                )}
              </>
            );
          })()}
        </div>
      )}

      {documents.length > 0 && (
        <details className="mt-4 text-xs text-ink-muted" open>
          <summary className="min-h-9 cursor-pointer font-semibold text-ink">
            Status Dokumen Terkirim ({documents.length} file)
          </summary>
          <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {documents.map((doc) => {
              const sourceMatch = snapshot?.sourceVersions.find((src) => src.document_id === doc.id);
              const meta = documentProcessingLabels[doc.processingStatus] ?? {
                label: doc.processingStatus,
                tone: "neutral" as StatusTone,
              };
              const label = documentDisplayName(doc.title) ?? doc.fileName ?? doc.title;
              return (
                <li
                  key={doc.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-ui-border bg-surface px-3 py-2"
                >
                  <span className="truncate font-medium text-ink" title={doc.fileName ?? doc.title}>
                    {label}
                    {sourceMatch?.role ? ` (${sourceMatch.role === "baseline" ? "Baseline" : "Berjalan"})` : ""}
                  </span>
                  <StatusPill tone={meta.tone} dot>
                    {meta.label}
                  </StatusPill>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {snapshot && snapshot.evidenceGaps.length > 0 && (
        <details className="mt-4 text-xs text-ink-muted">
          <summary className="min-h-9 cursor-pointer font-medium text-ink">
            Kesenjangan bukti ({snapshot.evidenceGaps.length})
          </summary>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {groupEvidenceGaps(snapshot.evidenceGaps).map((gap) => (
              <li key={`${gap.documentTitle ?? ""}::${gap.reason}`}>
                {gap.documentTitle ? <span className="font-semibold">{gap.documentTitle}: </span> : null}
                {gap.count} grup · {gap.reason}
              </li>
            ))}
          </ul>
          <details className="mt-1">
            <summary className="min-h-9 cursor-pointer font-medium text-ink">
              Rincian teknis (teks asli)
            </summary>
            <ul className="mt-1 list-disc space-y-1 pl-4">
              {snapshot.evidenceGaps.map((gap, index) => (
                <li key={`${gap.document_id ?? "gap"}-${index}`} className="break-words">
                  {gap.document_title ? <span className="font-semibold">{gap.document_title}: </span> : null}
                  {gap.reason}
                </li>
              ))}
            </ul>
          </details>
        </details>
      )}

      {snapshot && snapshot.actions.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-semibold text-ink">Tindakan tercatat pada sumber</h3>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-ink-muted">
            {snapshot.actions.map((action, index) => (
              <li key={`${action.title}-${index}`}>
                {action.title}
                {action.status ? ` · status: ${action.status}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {snapshot && (
        <p className="mt-4 text-xs text-ink-muted">
          Keterlacakan: sidik jari bukti{" "}
          <code className="rounded bg-base px-1 py-0.5 font-mono text-[11px]">
            {snapshot.fingerprint.slice(0, 12)}
          </code>{" "}
          · percobaan {snapshot.attemptId.slice(0, 8)}
        </p>
      )}
    </SectionCard>
  );
}

/** Period navigation across published automatic cut-offs. */
export function AutomaticSnapshotPeriods({
  projectId,
  selectedCutoff,
  periods,
}: {
  projectId: string;
  selectedCutoff: string | null;
  periods: { cutoff: string; status: string; pending: boolean }[];
}) {
  if (periods.length === 0) return null;
  return (
    <nav aria-label="Navigasi periode asesmen otomatis" className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold uppercase tracking-[0.14em] text-ink-muted">Periode:</span>
      <ul className="flex flex-wrap gap-2">
        {periods.map((period) => {
          const selected = period.cutoff === selectedCutoff;
          return (
            <li key={period.cutoff}>
              <a
                href={`/app/projects/${projectId}/dashboard?assessment=${period.cutoff}`}
                aria-current={selected ? "page" : undefined}
                className={`inline-flex min-h-9 items-center gap-1 rounded-xl border px-3 text-xs font-semibold ${
                  selected
                    ? "border-brand bg-brand/10 text-ink"
                    : "border-ui-border text-ink-muted hover:bg-plan-track"
                } focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-base`}
              >
                {formatCutoff(period.cutoff)}
                {period.pending ? " · pembaruan berjalan" : ""}
                {period.status === "failed" ? " · gagal" : ""}
                {period.status === "stale" ? " · tidak mutakhir" : ""}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
