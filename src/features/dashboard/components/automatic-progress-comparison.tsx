"use client";

import { useState } from "react";

import type { AutomaticSnapshotState } from "@/features/dashboard/lib/queries";
import { gapReasonLabel } from "@/features/dashboard/lib/gap-reasons";
import { documentDisplayName } from "@/features/dashboard/lib/document-display-name";
import {
  buildProgressSCurveSeries,
  buildProjectOutlook,
  type SCurvePackageSeries,
} from "@/features/dashboard/lib/progress-s-curve";
import {
  ProjectOutlook,
  outlookBucketLabels,
  type OutlookBucket,
} from "@/features/dashboard/components/project-outlook";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { DEFAULT_PROGRESS_RAG_THRESHOLDS } from "@/features/assurance/lib/progress-rag-defaults";

export { DEFAULT_PROGRESS_RAG_THRESHOLDS };

type ProgressRow = NonNullable<AutomaticSnapshotState["snapshot"]>["progress"][number];

const progressConditionLabels: Record<string, { label: string; tone: StatusTone }> = {
  on_track: { label: "Sesuai rencana", tone: "ok" },
  needs_attention: { label: "Di bawah rencana", tone: "warn" },
  critical: { label: "Jauh di bawah rencana", tone: "critical" },
  unassessed: { label: "Belum ada status", tone: "neutral" },
};

/**
 * Default RAG preview (-5 / -10 pp) on the Dashboard when the project has
 * not saved a custom rule yet. Applies only when Actual - Planned variance is
 * present and the sole reason is `no_approved_rule` (or null); real evidence
 * gaps remain `unassessed`. New snapshots already carry the computed default
 * condition, so this also covers pinned historical snapshots.
 */
export function evaluateDefaultProgressCondition(
  row: Pick<ProgressRow, "condition" | "variancePercentPoints" | "reason">,
): "on_track" | "needs_attention" | "critical" | "unassessed" {
  if (
    row.condition === "on_track" ||
    row.condition === "needs_attention" ||
    row.condition === "critical"
  ) {
    return row.condition;
  }
  if (
    row.variancePercentPoints === null ||
    (row.reason !== null && row.reason !== "no_approved_rule")
  ) {
    return "unassessed";
  }
  if (row.variancePercentPoints < DEFAULT_PROGRESS_RAG_THRESHOLDS.redBelowPp) {
    return "critical";
  }
  if (row.variancePercentPoints < DEFAULT_PROGRESS_RAG_THRESHOLDS.amberBelowPp) {
    return "needs_attention";
  }
  return "on_track";
}

type ValueSource = ProgressRow["plannedSource"];

/** Only a real value with a known document gets a link; the route anchors the document card, not a cell. */
export function evidenceHref(projectId: string | undefined, source: ValueSource): string | null {
  if (!projectId || !source?.documentId) return null;
  const id = encodeURIComponent(source.documentId);
  return `/app/projects/${encodeURIComponent(projectId)}/documents?document=${id}#document-${id}`;
}

function EvidenceValue({
  value,
  source,
  projectId,
  kind,
  subject,
  showLocation = true,
}: {
  value: string;
  source: ValueSource;
  projectId?: string;
  kind: "rencana" | "realisasi";
  subject: string;
  /** The exact-data table keeps one line per cell; the row detail shows the location. */
  showLocation?: boolean;
}) {
  const href = evidenceHref(projectId, source);
  if (!href || !source) return <>{value}</>;
  const title = documentDisplayName(source.documentTitle) ?? "dokumen sumber";
  return (
    <>
      <a
        href={href}
        aria-label={`Bukti ${kind} ${subject}: ${title}${source.location ? `, ${source.location}` : ""}`}
        className="font-semibold text-ink underline decoration-ui-border underline-offset-2 hover:text-brand hover:decoration-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
      >
        {value}
      </a>
      {showLocation && source.location ? (
        <span className="block text-[11px] font-normal text-ink-muted">{source.location}</span>
      ) : null}
    </>
  );
}

function sourceRagBucket(label: string | null): "on_track" | "needs_attention" | "critical" | "missing" {
  if (!label) return "missing";
  if (/\b(?:green|hijau|on[\s_-]?track)\b/iu.test(label)) return "on_track";
  if (/\b(?:amber|yellow|kuning|warning|needs[\s_-]?attention)\b/iu.test(label)) return "needs_attention";
  if (/\b(?:red|merah|critical|kritis)\b/iu.test(label)) return "critical";
  return "missing";
}

function sourceRagTone(label: string): StatusTone {
  const bucket = sourceRagBucket(label);
  if (bucket === "on_track") return "ok";
  if (bucket === "needs_attention") return "warn";
  if (bucket === "critical") return "critical";
  return "neutral";
}

function percentLabel(value: number | null): string {
  if (value === null) return "—";
  const rounded = Number(value.toFixed(2));
  return `${rounded.toLocaleString("id-ID", { maximumFractionDigits: 2 })}%`;
}

function varianceLabel(value: number | null): string {
  if (value === null) return "—";
  const rounded = Number(value.toFixed(2));
  const formatted = Math.abs(rounded).toLocaleString("id-ID", { maximumFractionDigits: 2 });
  if (rounded > 0) return `+${formatted} pp`;
  if (rounded < 0) return `−${formatted} pp`;
  return "0 pp";
}

function formatShortCutoff(value: string): string {
  const MONTHS = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember",
  ];
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

function barWidth(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

function actualBarClass(bucket: string): string {
  if (bucket === "on_track") return "bg-status-ok";
  if (bucket === "needs_attention") return "bg-status-warn";
  if (bucket === "critical") return "bg-status-critical";
  return "bg-brand";
}

/** Disclosure chevron; rotates when the parent <details> is open. */
function RowChevron() {
  return (
    <svg
      viewBox="0 0 20 20"
      className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted transition-transform group-open:rotate-90 motion-reduce:transition-none"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
    >
      <path d="M7.5 4.5 13 10l-5.5 5.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function varianceTextClass(bucket: string): string {
  if (bucket === "on_track") return "text-status-ok-text";
  if (bucket === "needs_attention") return "text-status-warn-text";
  if (bucket === "critical") return "text-status-critical-text";
  return "text-ink-muted";
}

export type CoverageReportDoc = {
  id: string;
  title: string;
  fileName?: string | null;
  confirmedEvidenceRole?: string | null;
  confirmedReportingPeriod?: string | null;
};

/**
 * Planned/actual progress per reporting document or subsystem for one cut-off.
 * Values stay source-reported (no WBS roll-up); variance is actual minus
 * planned in percentage points, while delta shows week-over-week actual
 * movement when a prior cut-off exists.
 *
 * The whole-project outlook leads the Ringkasan, then one disclosure row per
 * subsystem. The row itself is the keyboard/pointer target; the panel behind
 * it carries the exact period, values, sources and the reason a value is
 * missing. A full table stays one disclosure away as the accessible data
 * fallback.
 */
export function AutomaticProgressComparison({
  rows,
  cutoff,
  cutoffLabel,
  ruleApproved,
  projectId,
  documents = [],
  outlookSeries,
}: {
  rows: ProgressRow[];
  cutoff: string;
  cutoffLabel: string;
  ruleApproved: boolean;
  projectId?: string;
  documents?: CoverageReportDoc[];
  /** Published history across cut-offs; the dashboard may provide several. */
  outlookSeries?: SCurvePackageSeries[];
}) {
  const [statusFilter, setStatusFilter] = useState<OutlookBucket | "all">("all");
  const visible = rows
    .filter(
      (row) =>
        (row.scopeLevel === "project" || (row.scopeLevel === "wbs" && Boolean(row.scopeLabel))) &&
        row.asOfDate === cutoff,
    )
    .sort((first, second) => {
      if (first.variancePercentPoints === null && second.variancePercentPoints === null) {
        return (first.scopeLabel ?? first.documentTitle ?? "").localeCompare(
          second.scopeLabel ?? second.documentTitle ?? "",
        );
      }
      if (first.variancePercentPoints === null) return 1;
      if (second.variancePercentPoints === null) return -1;
      return (
        first.variancePercentPoints - second.variancePercentPoints ||
        (first.scopeLabel ?? first.documentTitle ?? "").localeCompare(
          second.scopeLabel ?? second.documentTitle ?? "",
        )
      );
    });

  if (visible.length === 0) return null;

  const enriched = visible.map((row) => {
    const approvedCondition =
      ruleApproved &&
      (row.condition === "on_track" ||
        row.condition === "needs_attention" ||
        row.condition === "critical")
        ? row.condition
        : null;
    const effectiveBucket = ruleApproved
      ? approvedCondition ?? "unassessed"
      : evaluateDefaultProgressCondition(row);
    const isDefaultPreview = !ruleApproved && effectiveBucket !== "unassessed";
    const bucket = (
      row.plannedPercent === null || row.actualPercent === null
        ? "incomplete"
        : effectiveBucket
    ) as OutlookBucket;
    return { row, effectiveBucket, isDefaultPreview, bucket };
  });

  const hasDeltaColumn = enriched.some(({ row }) => row.deltaActualPercentPoints !== null);
  const missingActualCount = enriched.filter(({ row }) => row.actualPercent === null).length;
  const missingPlannedCount = enriched.filter(({ row }) => row.plannedPercent === null).length;

  const bucketCounts: Record<OutlookBucket, number> = {
    on_track: 0,
    needs_attention: 0,
    critical: 0,
    unassessed: 0,
    incomplete: 0,
  };
  for (const entry of enriched) bucketCounts[entry.bucket] += 1;

  // A client-side filter can outlive the rows when the cut-off changes; fall
  // back to the unfiltered list rather than showing an empty "filtered" view.
  const activeFilter: OutlookBucket | "all" =
    statusFilter !== "all" && bucketCounts[statusFilter] === 0 ? "all" : statusFilter;
  const shown =
    activeFilter === "all"
      ? enriched
      : enriched.filter((entry) => entry.bucket === activeFilter);

  const outlook = buildProjectOutlook(
    outlookSeries && outlookSeries.length > 0
      ? outlookSeries
      : buildProgressSCurveSeries([{ cutoff, progress: rows }]),
    cutoff,
  );

  const otherCutoffCurrentDocs = documents.filter(
    (doc) =>
      doc.confirmedEvidenceRole === "current" &&
      Boolean(doc.confirmedReportingPeriod) &&
      doc.confirmedReportingPeriod !== cutoff,
  );

  return (
    <div className="min-w-0 space-y-4 sm:space-y-6">
      <div className="min-w-0 rounded-xl border border-ui-border bg-surface p-4 sm:p-5">
        <ProjectOutlook
          outlook={outlook}
          cutoffLabel={cutoffLabel}
          counts={bucketCounts}
          total={enriched.length}
          selected={activeFilter}
          onSelect={setStatusFilter}
          projectId={projectId}
        />
      </div>

      <section
        aria-labelledby="progress-compare-heading"
        className="min-w-0 rounded-xl border border-ui-border bg-surface p-4 sm:p-5"
      >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 id="progress-compare-heading" className="text-balance text-sm font-semibold text-ink">
            Rencana vs realisasi per subsistem
          </h3>
          <p className="mt-0.5 text-pretty text-xs leading-5 tabular-nums text-ink-muted">
            {cutoffLabel} · {visible.length} subsistem
            {missingActualCount > 0 ? ` · ${missingActualCount} belum lapor realisasi` : ""}
            {missingPlannedCount > 0 ? ` · ${missingPlannedCount} tanpa angka rencana` : ""} · selisih =
            realisasi − rencana (pp)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
          {bucketCounts.on_track > 0 && (
            <StatusPill tone="ok" dot>
              {`${bucketCounts.on_track} sesuai rencana`}
            </StatusPill>
          )}
          {bucketCounts.needs_attention > 0 && (
            <StatusPill tone="warn" dot>
              {`${bucketCounts.needs_attention} di bawah rencana`}
            </StatusPill>
          )}
          {bucketCounts.critical > 0 && (
            <StatusPill tone="critical" dot>
              {`${bucketCounts.critical} jauh di bawah rencana`}
            </StatusPill>
          )}
          {bucketCounts.unassessed > 0 && (
            <StatusPill tone="neutral" dot>
              {`${bucketCounts.unassessed} belum ada status`}
            </StatusPill>
          )}
          {bucketCounts.incomplete > 0 && (
            <StatusPill tone="neutral" dot>
              {`${bucketCounts.incomplete} belum lengkap`}
            </StatusPill>
          )}
        </div>
      </div>

      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-ink-muted">
        <span className="inline-flex items-center gap-1">
          <span aria-hidden="true" className="h-2 w-3 rounded-sm bg-ink-muted/45" />
          Rencana
        </span>
        <span className="inline-flex items-center gap-1">
          <span aria-hidden="true" className="h-2 w-3 rounded-sm bg-brand" />
          Realisasi
        </span>
        {ruleApproved ? (
          <span>Status memakai aturan RAG proyek yang disetujui.</span>
        ) : (
          <span>
            Menggunakan ambang default PMO (−5 pp perlu perhatian, −10 pp kritis) karena aturan RAG
            proyek belum disetujui.
          </span>
        )}
      </p>

      {activeFilter !== "all" ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-brand/30 bg-brand-soft/40 px-2.5 py-1.5">
          <p role="status" aria-live="polite" className="text-xs tabular-nums text-ink">
            Menampilkan <span className="font-semibold">{shown.length}</span> dari {visible.length}{" "}
            subsistem · {outlookBucketLabels[activeFilter]}
          </p>
          <button
            type="button"
            onClick={() => setStatusFilter("all")}
            className="min-h-8 rounded text-xs font-semibold text-brand underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            Tampilkan semua
          </button>
        </div>
      ) : null}

      {shown.length === 0 ? (
        <div className="mt-2 rounded-lg border border-dashed border-ui-border bg-base/40 px-4 py-6 text-center">
          <p className="text-sm font-semibold text-ink">
            Tidak ada subsistem pada saringan ini
          </p>
          <button
            type="button"
            onClick={() => setStatusFilter("all")}
            className="mt-2 min-h-9 rounded text-xs font-semibold text-brand underline underline-offset-2"
          >
            Tampilkan semua subsistem
          </button>
        </div>
      ) : (
        <>
      <ul className="mt-2 divide-y divide-ui-border rounded-lg border border-ui-border bg-surface">
        {shown.map(({ row, effectiveBucket, isDefaultPreview }, index) => {
          const docTitle = documentDisplayName(
            row.actualSource?.documentTitle ?? row.plannedSource?.documentTitle ?? row.documentTitle,
          );
          const rawScope = documentDisplayName(row.scopeLabel ?? row.documentTitle) ?? "Total proyek";
          const displayLabel =
            docTitle &&
            row.scopeLabel &&
            docTitle.toLocaleLowerCase() !== row.scopeLabel.toLocaleLowerCase()
              ? `${rawScope} (${docTitle})`
              : rawScope;
          const statusMeta =
            progressConditionLabels[effectiveBucket] ?? progressConditionLabels.unassessed;
          const plannedWidth = barWidth(row.plannedPercent);
          const actualWidth = barWidth(row.actualPercent);
          const baseNote =
            !isDefaultPreview &&
            row.reason &&
            !(!ruleApproved && row.reason === "no_approved_rule")
              ? gapReasonLabel(row.reason)
              : "";
          const sourceFreshnessNote =
            row.sourceRagLabel && row.sourceRagFreshness === "cache_formula_unverified"
              ? "Klaim RAG sumber berasal dari cache formula yang belum diverifikasi"
              : "";
          const noteText = [baseNote, sourceFreshnessNote].filter(Boolean).join(" · ") || "—";
          const limitations = [
            row.plannedPercent === null
              ? "Angka rencana tidak ditemukan pada dokumen cut-off ini."
              : null,
            row.actualPercent === null
              ? "Realisasi belum dilaporkan pada cut-off ini; tidak dihitung 0%."
              : null,
            row.plannedPercent !== null &&
            row.actualPercent !== null &&
            row.variancePercentPoints === null
              ? gapReasonLabel(row.reason)
              : null,
            row.deltaActualPercentPoints === null
              ? "Tidak ada pembanding periode sebelumnya dengan dokumen, lingkup, dan tanggal yang sama."
              : null,
            isDefaultPreview ? "Status dari ambang default PMO, bukan aturan proyek yang disetujui." : null,
            row.sourceRagLabel && row.sourceRagFreshness === "cache_formula_unverified"
              ? "Klaim RAG sumber berasal dari cache formula yang belum diverifikasi."
              : null,
          ].filter((item): item is string => Boolean(item));

          return (
            <li key={`${row.scopeLabel ?? row.documentTitle ?? "project"}-${row.asOfDate ?? ""}-${index}`} className="min-w-0">
              <details className="group min-w-0">
                <summary className="flex cursor-pointer list-none flex-col gap-2 px-3 py-2.5 outline-none transition-colors hover:bg-base/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand [&::-webkit-details-marker]:hidden">
                  <span className="flex min-w-0 items-start justify-between gap-3">
                    <span className="flex min-w-0 items-start gap-1.5">
                      <RowChevron />
                      <span className="min-w-0">
                        <span className="block break-words text-sm font-medium text-ink">
                          {displayLabel}
                        </span>
                        <span className="mt-0.5 block text-[11px] tabular-nums text-ink-muted">
                          {row.periodLabel ?? "Periode tidak tercatat"} ·{" "}
                          <span className={`font-semibold ${varianceTextClass(effectiveBucket)}`}>
                            {varianceLabel(row.variancePercentPoints)}
                          </span>
                          {noteText !== "—" ? ` · ${noteText}` : ""}
                        </span>
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <StatusPill tone={statusMeta.tone} dot>
                        {statusMeta.label}
                      </StatusPill>
                      <span className="text-[11px] tabular-nums text-ink-muted">
                        {row.plannedPercent === null
                          ? "rencana tidak ada"
                          : `${percentLabel(row.plannedPercent)} rencana`}{" "}
                        ·{" "}
                        {row.actualPercent === null
                          ? "belum lapor realisasi"
                          : `${percentLabel(row.actualPercent)} realisasi`}
                      </span>
                    </span>
                  </span>
                  <span aria-hidden="true" className="grid gap-1">
                    <span className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-[10px] uppercase tracking-[0.06em] text-ink-muted">
                        Rencana
                      </span>
                      <span className="relative h-1.5 min-w-0 flex-1 rounded-full bg-plan-track">
                        {plannedWidth === null ? (
                          <span className="absolute inset-0 rounded-full border border-dashed border-ink-muted/40" />
                        ) : (
                          <span
                            className="absolute inset-y-0 left-0 rounded-full bg-ink-muted/45"
                            style={{ width: `${plannedWidth}%` }}
                          />
                        )}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-[10px] uppercase tracking-[0.06em] text-ink-muted">
                        Realisasi
                      </span>
                      <span className="relative h-1.5 min-w-0 flex-1 rounded-full bg-plan-track">
                        {actualWidth === null ? (
                          <span className="absolute inset-0 rounded-full border border-dashed border-ink-muted/40" />
                        ) : (
                          <span
                            className={`absolute inset-y-0 left-0 rounded-full ${actualBarClass(effectiveBucket)}`}
                            style={{ width: `${actualWidth}%` }}
                          />
                        )}
                      </span>
                    </span>
                  </span>
                </summary>

                <div className="border-t border-ui-border bg-base/50 px-3 pb-3 pt-2.5">
                  <dl className="grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
                    <div className="min-w-0">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                        Periode
                      </dt>
                      <dd className="mt-0.5 tabular-nums text-ink">
                        {row.periodLabel ?? "Tidak tercatat"}
                        {row.asOfDate ? ` · ${formatShortCutoff(row.asOfDate)}` : ""}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                        Selisih
                      </dt>
                      <dd className={`mt-0.5 font-semibold tabular-nums ${varianceTextClass(effectiveBucket)}`}>
                        {varianceLabel(row.variancePercentPoints)}
                      </dd>
                    </div>
                    {hasDeltaColumn ? (
                      <div className="min-w-0">
                        <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                          Perubahan aktual
                        </dt>
                        <dd className="mt-0.5 tabular-nums text-ink">
                          {varianceLabel(row.deltaActualPercentPoints)}
                          {row.priorCutoff ? ` · dari ${formatShortCutoff(row.priorCutoff)}` : ""}
                        </dd>
                      </div>
                    ) : null}
                    <div className="min-w-0">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                        Status
                      </dt>
                      <dd className="mt-0.5 text-ink">
                        {statusMeta.label}
                        {isDefaultPreview ? " · Ambang default PMO" : ""}
                      </dd>
                    </div>
                  </dl>

                  <dl className="mt-2.5 grid gap-2 sm:grid-cols-2">
                    <div className="min-w-0 rounded-md border border-ui-border bg-surface px-2.5 py-2">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                        Sumber rencana
                      </dt>
                      <dd className="mt-0.5 break-words text-xs text-ink">
                        <EvidenceValue
                          value={percentLabel(row.plannedPercent)}
                          source={row.plannedSource}
                          projectId={projectId}
                          kind="rencana"
                          subject={displayLabel}
                        />
                        <span className="mt-0.5 block text-[11px] text-ink-muted">
                          {row.plannedSource
                            ? (documentDisplayName(row.plannedSource.documentTitle) ??
                              "Dokumen sumber")
                            : "Belum ada dokumen sumber"}
                        </span>
                      </dd>
                    </div>
                    <div className="min-w-0 rounded-md border border-ui-border bg-surface px-2.5 py-2">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                        Sumber realisasi
                      </dt>
                      <dd className="mt-0.5 break-words text-xs text-ink">
                        <EvidenceValue
                          value={percentLabel(row.actualPercent)}
                          source={row.actualSource}
                          projectId={projectId}
                          kind="realisasi"
                          subject={displayLabel}
                        />
                        <span className="mt-0.5 block text-[11px] text-ink-muted">
                          {row.actualSource
                            ? (documentDisplayName(row.actualSource.documentTitle) ??
                              "Dokumen sumber")
                            : "Belum ada dokumen sumber"}
                        </span>
                      </dd>
                    </div>
                  </dl>

                  {limitations.length > 0 ? (
                    <ul className="mt-2 list-disc space-y-0.5 ps-4 text-[11px] leading-4 text-ink-muted">
                      {limitations.map((limitation) => (
                        <li key={limitation}>{limitation}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-2 text-[11px] leading-4 text-ink-muted">
                      Nilai dilaporkan apa adanya per subsistem, tidak dijumlahkan menjadi satu skor
                      proyek.
                    </p>
                  )}

                  {row.sourceRagLabel || row.otherDateRagClaims.length > 0 ? (
                    <p className="mt-2 flex flex-wrap items-center gap-1 text-[11px] text-ink-muted">
                      Klaim sumber:
                      {row.sourceRagLabel ? (
                        <StatusPill tone={sourceRagTone(row.sourceRagLabel)}>
                          {row.sourceRagLabel}
                        </StatusPill>
                      ) : null}
                      {row.otherDateRagClaims.map((claim) => (
                        <span key={`${claim.label}-${claim.asOfDate ?? ""}`}>
                          Klaim sumber lain (
                          {claim.asOfDate ? formatShortCutoff(claim.asOfDate) : "tanggal tidak tercatat"}):{" "}
                          {claim.label}
                        </span>
                      ))}
                    </p>
                  ) : null}

                  {row.reason ? (
                    <p className="mt-1 break-words text-[11px] leading-4 text-ink-muted">
                      {gapReasonLabel(row.reason)}.
                    </p>
                  ) : null}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
        </>
      )}

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs leading-5 text-ink-muted">
        <p>Subsistem tanpa laporan mingguan ditandai belum melapor, tidak dihitung 0%.</p>
        {otherCutoffCurrentDocs.length > 0 && projectId && (
          <div className="flex flex-wrap items-center gap-2">
            {otherCutoffCurrentDocs.map((doc) => {
              const name = documentDisplayName(doc.title) ?? doc.fileName ?? doc.title;
              const period = doc.confirmedReportingPeriod as string;
              return (
                <a
                  key={doc.id}
                  href={`/app/projects/${encodeURIComponent(projectId)}/dashboard?assessment=${encodeURIComponent(period)}`}
                  className="font-medium text-brand underline underline-offset-2"
                >
                  {name} melapor pada {formatShortCutoff(period)} →
                </a>
              );
            })}
          </div>
        )}
      </div>

      <details className="group mt-3">
        <summary className="inline-flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md px-1 text-sm font-medium text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand [&::-webkit-details-marker]:hidden">
          <RowChevron />
          Lihat angka dalam tabel
        </summary>
        <p id="progress-table-scroll-hint" className="mt-1 text-xs leading-5 text-ink-muted md:hidden">
          Geser tabel ke samping untuk melihat realisasi, selisih, dan status.
        </p>
        <div
          role="region"
          aria-label={`Tabel progres per subsistem, cut-off ${cutoffLabel}`}
          aria-describedby="progress-table-scroll-hint"
          tabIndex={0}
          className="mt-1 overflow-x-auto rounded-lg border border-ui-border bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <caption className="sr-only">
              Perbandingan progres rencana dan realisasi per subsistem pada cut-off {cutoffLabel}
            </caption>
            <thead className="bg-base text-[11px] uppercase tracking-[0.04em] text-ink-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">Subsistem</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 font-semibold">Periode</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-end font-semibold tabular-nums">Rencana</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-end font-semibold tabular-nums">Realisasi</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-end font-semibold tabular-nums">Selisih</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-end font-semibold tabular-nums">Perubahan dari periode lalu</th>
                <th scope="col" className="px-3 py-2 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ row, effectiveBucket, isDefaultPreview }, index) => {
                const docTitle = documentDisplayName(
                  row.actualSource?.documentTitle ?? row.plannedSource?.documentTitle ?? row.documentTitle,
                );
                const rawScope = documentDisplayName(row.scopeLabel ?? row.documentTitle) ?? "Total proyek";
                const displayLabel =
                  docTitle &&
                  row.scopeLabel &&
                  docTitle.toLocaleLowerCase() !== row.scopeLabel.toLocaleLowerCase()
                    ? `${rawScope} (${docTitle})`
                    : rawScope;
                const statusMeta =
                  progressConditionLabels[effectiveBucket] ?? progressConditionLabels.unassessed;
                return (
                  <tr
                    key={`table-${row.scopeLabel ?? row.documentTitle ?? "project"}-${row.asOfDate ?? ""}-${index}`}
                    className="border-t border-ui-border first:border-t-0"
                  >
                    <th scope="row" className="px-3 py-2.5 align-top font-medium text-ink">
                      <span className="block min-w-0 break-words">{displayLabel}</span>
                    </th>
                    <td className="whitespace-nowrap px-3 py-2.5 align-top tabular-nums text-ink-muted">{row.periodLabel ?? "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-end align-top tabular-nums text-ink">
                      <EvidenceValue
                        value={percentLabel(row.plannedPercent)}
                        source={row.plannedSource}
                        projectId={projectId}
                        kind="rencana"
                        subject={displayLabel}
                        showLocation={false}
                      />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-end align-top tabular-nums text-ink">
                      <EvidenceValue
                        value={percentLabel(row.actualPercent)}
                        source={row.actualSource}
                        projectId={projectId}
                        kind="realisasi"
                        subject={displayLabel}
                        showLocation={false}
                      />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-end align-top tabular-nums font-semibold text-ink">
                      {varianceLabel(row.variancePercentPoints)}
                    </td>
                    <td
                      className="whitespace-nowrap px-3 py-2.5 text-end align-top tabular-nums text-ink-muted"
                      title={row.priorCutoff ? `Dibandingkan dengan ${row.priorCutoff}` : undefined}
                    >
                      {varianceLabel(row.deltaActualPercentPoints)}
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <StatusPill tone={statusMeta.tone} dot>
                        {statusMeta.label}
                      </StatusPill>
                      {isDefaultPreview && (
                        <span className="mt-1 block text-[11px] text-ink-muted">Ambang default PMO</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
      </section>
    </div>
  );
}
