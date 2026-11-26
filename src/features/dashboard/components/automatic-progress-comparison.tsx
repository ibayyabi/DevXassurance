import Link from "next/link";

import type { AutomaticSnapshotState } from "@/features/dashboard/lib/queries";
import { gapReasonLabel } from "@/features/dashboard/lib/gap-reasons";
import { documentDisplayName } from "@/features/dashboard/lib/document-display-name";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";

type ProgressRow = NonNullable<AutomaticSnapshotState["snapshot"]>["progress"][number];

const progressConditionLabels: Record<string, { label: string; tone: StatusTone }> = {
  on_track: { label: "Sesuai rencana", tone: "ok" },
  needs_attention: { label: "Perlu perhatian", tone: "warn" },
  critical: { label: "Kritis", tone: "critical" },
  unassessed: { label: "Belum dinilai", tone: "neutral" },
};

function percentLabel(value: number | null): string {
  return value === null ? "—" : `${Number(value.toFixed(2))}%`;
}

function varianceLabel(value: number | null): string {
  if (value === null) return "—";
  const rounded = Number(value.toFixed(2));
  return `${rounded > 0 ? "+" : ""}${rounded} pp`;
}

/**
 * Planned/actual progress per reporting document or subsystem for one cut-off.
 * Values stay source-reported (no WBS roll-up); variance is actual minus
 * planned in percentage points, while delta shows week-over-week actual
 * movement when a prior cut-off exists.
 */
export function AutomaticProgressComparison({
  rows,
  cutoff,
  cutoffLabel,
  ruleApproved,
  projectId,
}: {
  rows: ProgressRow[];
  cutoff: string;
  cutoffLabel: string;
  ruleApproved: boolean;
  projectId?: string;
}) {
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

  const counts = {
    on_track: visible.filter((row) => row.condition === "on_track").length,
    needs_attention: visible.filter((row) => row.condition === "needs_attention").length,
    critical: visible.filter((row) => row.condition === "critical").length,
    unassessed: visible.filter(
      (row) =>
        row.condition !== "on_track" &&
        row.condition !== "needs_attention" &&
        row.condition !== "critical",
    ).length,
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">Perbandingan progres antar dokumen &amp; subsistem</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {counts.on_track > 0 && (
            <StatusPill tone="ok" dot>
              {counts.on_track} sesuai rencana
            </StatusPill>
          )}
          {counts.needs_attention > 0 && (
            <StatusPill tone="warn" dot>
              {counts.needs_attention} perlu perhatian
            </StatusPill>
          )}
          {counts.critical > 0 && (
            <StatusPill tone="critical" dot>
              {counts.critical} kritis
            </StatusPill>
          )}
          {counts.unassessed > 0 && (
            <StatusPill tone="neutral" dot>
              {counts.unassessed} belum dinilai
            </StatusPill>
          )}
        </div>
      </div>
      <p className="mt-1 text-xs leading-5 text-ink-muted">
        Planned dan actual dilaporkan apa adanya per dokumen sumber pada cut-off{" "}
        {cutoffLabel}. Selisih = actual − planned dalam poin persentase; delta
        menunjukkan perubahan actual dari cut-off sebelumnya.
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs font-medium leading-5 text-ink-muted">
        <span>
          {ruleApproved
            ? "Status dinilai dengan aturan RAG proyek yang disetujui."
            : "Status belum dinilai (aturan RAG proyek belum disetujui)."}
        </span>
        {!ruleApproved && projectId && (
          <Link
            href={`/app/projects/${projectId}/assurance#progress-rag-rule`}
            className="font-semibold text-brand underline underline-offset-4"
          >
            Setujui aturan RAG di Jaminan Mutu
          </Link>
        )}
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[760px] border-collapse text-left text-xs">
          <caption className="sr-only">
            Perbandingan progres planned, actual, dan delta per dokumen pada cut-off {cutoffLabel}
          </caption>
          <thead className="bg-base text-xs font-medium text-ink-muted">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Dokumen / Subsistem</th>
              <th scope="col" className="px-3 py-2 font-medium">Periode</th>
              <th scope="col" className="px-3 py-2 font-medium">Tanggal</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Planned</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Actual</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Delta</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Selisih</th>
              <th scope="col" className="px-3 py-2 font-medium">Status</th>
              <th scope="col" className="px-3 py-2 font-medium">Keterangan</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row, index) => {
              const displayLabel =
                documentDisplayName(row.scopeLabel ?? row.documentTitle) ?? "Total proyek";
              const statusMeta =
                progressConditionLabels[row.condition] ?? progressConditionLabels.unassessed;
              return (
                <tr
                  key={`${row.scopeLabel ?? row.documentTitle ?? "project"}-${row.asOfDate ?? ""}-${index}`}
                  className="border-t border-ui-border first:border-t-0"
                >
                  <th scope="row" className="px-3 py-2 font-medium text-ink">
                    {displayLabel}
                  </th>
                  <td className="px-3 py-2 text-ink-muted">{row.periodLabel ?? "—"}</td>
                  <td className="px-3 py-2 text-ink-muted">{cutoffLabel}</td>
                  <td className="px-3 py-2 text-right text-ink">{percentLabel(row.plannedPercent)}</td>
                  <td className="px-3 py-2 text-right text-ink">{percentLabel(row.actualPercent)}</td>
                  <td
                    className="px-3 py-2 text-right text-ink-muted"
                    title={row.priorCutoff ? `Dibandingkan dengan ${row.priorCutoff}` : undefined}
                  >
                    {varianceLabel(row.deltaActualPercentPoints)}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold text-ink">
                    {varianceLabel(row.variancePercentPoints)}
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill tone={statusMeta.tone} dot>
                      {statusMeta.label}
                    </StatusPill>
                  </td>
                  <td className="px-3 py-2 leading-5 text-ink-muted">
                    {row.reason ? gapReasonLabel(row.reason) : ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
