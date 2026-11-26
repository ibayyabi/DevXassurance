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
}: {
  value: string;
  source: ValueSource;
  projectId?: string;
  kind: "rencana" | "realisasi";
  subject: string;
}) {
  const href = evidenceHref(projectId, source);
  if (!href || !source) return <>{value}</>;
  const title = documentDisplayName(source.documentTitle) ?? "dokumen sumber";
  return (
    <>
      <a
        href={href}
        aria-label={`Bukti ${kind} ${subject}: ${title}${source.location ? `, ${source.location}` : ""}`}
        className="font-semibold underline underline-offset-2"
      >
        {value}
      </a>
      {source.location ? (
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

  // Without an approved rule nothing is decided here: the row stays unassessed
  // and the source's own RAG claim is shown separately as evidence.
  const enriched = visible.map((row) => ({
    row,
    effectiveBucket: (ruleApproved &&
    (row.condition === "on_track" || row.condition === "needs_attention" || row.condition === "critical")
      ? row.condition
      : "unassessed") as "on_track" | "needs_attention" | "critical" | "unassessed",
  }));

  const counts = {
    on_track: enriched.filter((entry) => entry.effectiveBucket === "on_track").length,
    needs_attention: enriched.filter((entry) => entry.effectiveBucket === "needs_attention").length,
    critical: enriched.filter((entry) => entry.effectiveBucket === "critical").length,
    unassessed: enriched.filter((entry) => entry.effectiveBucket === "unassessed").length,
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">Perbandingan progres antar dokumen &amp; subsistem</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {counts.on_track > 0 && (
            <StatusPill tone="ok" dot>
              {`${counts.on_track} sesuai rencana`}
            </StatusPill>
          )}
          {counts.needs_attention > 0 && (
            <StatusPill tone="warn" dot>
              {`${counts.needs_attention} perlu perhatian`}
            </StatusPill>
          )}
          {counts.critical > 0 && (
            <StatusPill tone="critical" dot>
              {`${counts.critical} kritis`}
            </StatusPill>
          )}
          {counts.unassessed > 0 && (
            <StatusPill tone="neutral" dot>
              {`${counts.unassessed} belum dinilai`}
            </StatusPill>
          )}
          {!ruleApproved && (
            <StatusPill tone="warn">Aturan RAG belum disetujui PM</StatusPill>
          )}
        </div>
      </div>
      <p className="mt-1 text-xs leading-5 text-ink-muted">
        Planned dan actual dilaporkan apa adanya per dokumen sumber pada cut-off{" "}
        {cutoffLabel}. Selisih = actual − planned dalam poin persentase; delta
        menunjukkan perubahan actual dari cut-off sebelumnya. Subsistem tanpa
        bukti aktual tetap kosong sebagai kesenjangan (bukan 0%).
      </p>
      {ruleApproved ? (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs font-medium leading-5 text-ink-muted">
          <span>Status dinilai dengan aturan RAG proyek yang disetujui.</span>
        </p>
      ) : (
        <p className="mt-2 rounded-lg border border-ui-border bg-base px-3 py-2 text-xs leading-5 text-ink-muted">
          Aturan RAG progres{" "}
          <span className="font-semibold text-ink">belum disetujui PM</span>, jadi status dihitung
          tetap Belum dinilai dan menunggu persetujuan PM. {"Label RAG ditampilkan langsung dari laporan sumber sebagai klaim, bukan hasil penilaian sistem."}
          {projectId ? (
            <>
              {" "}
              <a
                href={`/app/projects/${projectId}/assurance#progress-rag-rule`}
                className="font-semibold text-ink underline underline-offset-2"
              >
                Tinjau &amp; konfirmasi aturan di Assurance
              </a>
            </>
          ) : null}
        </p>
      )}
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
            {enriched.map(({ row }, index) => {
              const displayLabel =
                documentDisplayName(row.scopeLabel ?? row.documentTitle) ?? "Total proyek";
              const statusMeta = ruleApproved
                ? progressConditionLabels[row.condition] ?? progressConditionLabels.unassessed
                : progressConditionLabels.unassessed;
              const baseNote =
                !ruleApproved && (row.reason === null || row.reason === "no_approved_rule")
                  ? "Menunggu persetujuan aturan RAG oleh PM"
                  : row.reason
                    ? gapReasonLabel(row.reason)
                    : "";
              const sourceFreshnessNote =
                row.sourceRagLabel && row.sourceRagFreshness === "cached_formula_unverified"
                  ? "Klaim RAG sumber berasal dari cache formula yang belum diverifikasi"
                  : "";
              const noteText = [baseNote, sourceFreshnessNote].filter(Boolean).join(" · ");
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
                  <td className="px-3 py-2 text-right text-ink">
                    <EvidenceValue
                      value={percentLabel(row.plannedPercent)}
                      source={row.plannedSource}
                      projectId={projectId}
                      kind="rencana"
                      subject={displayLabel}
                    />
                  </td>
                  <td className="px-3 py-2 text-right text-ink">
                    <EvidenceValue
                      value={percentLabel(row.actualPercent)}
                      source={row.actualSource}
                      projectId={projectId}
                      kind="realisasi"
                      subject={displayLabel}
                    />
                  </td>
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
                    {row.sourceRagLabel && (
                      <span className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-muted">
                        Klaim sumber:{" "}
                        <StatusPill tone={sourceRagTone(row.sourceRagLabel)}>{row.sourceRagLabel}</StatusPill>
                      </span>
                    )}
                    {row.otherDateRagClaims.map((claim) => (
                      <span
                        key={`${claim.label}-${claim.asOfDate ?? ""}`}
                        className="mt-0.5 block text-[11px] text-ink-muted"
                      >
                        Klaim sumber lain ({claim.asOfDate ?? "tanggal tidak tercatat"}): {claim.label}
                      </span>
                    ))}
                  </td>
                  <td className="px-3 py-2 leading-5 text-ink-muted">
                    {noteText}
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
