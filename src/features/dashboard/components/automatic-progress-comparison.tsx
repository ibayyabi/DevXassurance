import type { AutomaticSnapshotState } from "@/features/dashboard/lib/queries";
import { gapReasonLabel } from "@/features/dashboard/lib/gap-reasons";
import { documentDisplayName } from "@/features/dashboard/lib/document-display-name";

type ProgressRow = NonNullable<AutomaticSnapshotState["snapshot"]>["progress"][number];

function percentLabel(value: number | null): string {
  return value === null ? "—" : `${Number(value.toFixed(2))}%`;
}

function varianceLabel(value: number | null): string {
  if (value === null) return "—";
  const rounded = Number(value.toFixed(2));
  return `${rounded > 0 ? "+" : ""}${rounded} pp`;
}

/**
 * Planned/actual progress per reporting document for one cut-off. Values stay
 * source-reported per document (no WBS roll-up); the variance is actual minus
 * planned in percentage points. A row without both values shows an em dash and
 * the short Indonesian reason, never a zero.
 */
export function AutomaticProgressComparison({
  rows,
  cutoff,
  cutoffLabel,
  ruleApproved,
}: {
  rows: ProgressRow[];
  cutoff: string;
  cutoffLabel: string;
  ruleApproved: boolean;
}) {
  const visible = rows
    .filter((row) => row.scopeLevel === "project" && row.asOfDate === cutoff)
    .sort((first, second) => {
      if (first.variancePercentPoints === null && second.variancePercentPoints === null) {
        return (first.scopeLabel ?? "").localeCompare(second.scopeLabel ?? "");
      }
      if (first.variancePercentPoints === null) return 1;
      if (second.variancePercentPoints === null) return -1;
      return (
        first.variancePercentPoints - second.variancePercentPoints ||
        (first.scopeLabel ?? "").localeCompare(second.scopeLabel ?? "")
      );
    });

  if (visible.length === 0) return null;

  return (
    <div className="mt-4">
      <h3 className="text-sm font-semibold text-ink">Perbandingan progres antar dokumen</h3>
      <p className="mt-1 text-xs leading-5 text-ink-muted">
        Planned dan actual dilaporkan apa adanya per dokumen sumber pada cut-off{" "}
        {cutoffLabel}. Selisih = actual − planned dalam poin persentase; tidak ada
        rollup antardokumen.
      </p>
      <p className="mt-1 text-xs font-medium leading-5 text-ink-muted">
        {ruleApproved
          ? "Status dinilai dengan aturan RAG proyek yang disetujui."
          : "Status belum dinilai (aturan RAG belum disetujui)."}
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left text-xs">
          <caption className="sr-only">
            Perbandingan progres planned dan actual per dokumen pada cut-off {cutoffLabel}
          </caption>
          <thead className="bg-base text-xs font-medium text-ink-muted">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Dokumen</th>
              <th scope="col" className="px-3 py-2 font-medium">Periode</th>
              <th scope="col" className="px-3 py-2 font-medium">Tanggal</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Planned</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Actual</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Selisih</th>
              <th scope="col" className="px-3 py-2 font-medium">Keterangan</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row, index) => (
              <tr
                key={`${row.scopeLabel ?? "project"}-${row.asOfDate ?? ""}-${index}`}
                className="border-t border-ui-border first:border-t-0"
              >
                <th scope="row" className="px-3 py-2 font-medium text-ink">
                  {documentDisplayName(row.scopeLabel) ?? "Total proyek"}
                </th>
                <td className="px-3 py-2 text-ink-muted">{row.periodLabel ?? "—"}</td>
                <td className="px-3 py-2 text-ink-muted">{cutoffLabel}</td>
                <td className="px-3 py-2 text-right text-ink">{percentLabel(row.plannedPercent)}</td>
                <td className="px-3 py-2 text-right text-ink">{percentLabel(row.actualPercent)}</td>
                <td className="px-3 py-2 text-right font-semibold text-ink">
                  {varianceLabel(row.variancePercentPoints)}
                </td>
                <td className="px-3 py-2 leading-5 text-ink-muted">
                  {row.reason ? gapReasonLabel(row.reason) : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
