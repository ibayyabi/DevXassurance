import { documentDisplayName } from "@/features/dashboard/lib/document-display-name";
import {
  computeSCurveAxis,
  type ProjectOutlook as ProjectOutlookData,
  type SCurvePoint,
} from "@/features/dashboard/lib/progress-s-curve";
import { StatusPill } from "@/components/ui/status-pill";

export type OutlookBucket =
  | "on_track"
  | "needs_attention"
  | "critical"
  | "unassessed"
  | "incomplete";

export const outlookBucketLabels: Record<OutlookBucket, string> = {
  on_track: "Sesuai rencana",
  needs_attention: "Di bawah rencana",
  critical: "Jauh di bawah rencana",
  unassessed: "Belum ada status",
  incomplete: "Angka belum lengkap",
};

const bucketOrder: OutlookBucket[] = [
  "critical",
  "needs_attention",
  "on_track",
  "unassessed",
  "incomplete",
];

const bucketFill: Record<OutlookBucket, string> = {
  on_track: "fill-status-ok",
  needs_attention: "fill-status-warn",
  critical: "fill-status-critical",
  unassessed: "fill-status-neutral",
  incomplete: "fill-ink-muted/30",
};

const bucketSwatch: Record<OutlookBucket, string> = {
  on_track: "bg-status-ok",
  needs_attention: "bg-status-warn",
  critical: "bg-status-critical",
  unassessed: "bg-status-neutral",
  incomplete: "border border-dashed border-ink-muted/70 bg-transparent",
};

const dateFormat = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const tickFormat = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const numberFormat = new Intl.NumberFormat("id-ID");

function parseDay(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function clampPercent(value: number, max: number): number {
  if (max <= 0) return 0;
  return Math.min(100, Math.max(0, (value / max) * 100));
}

function percentLabel(value: number | null): string {
  if (value === null) return "—";
  return `${numberFormat.format(Number(value.toFixed(2)))}%`;
}

function varianceLabel(value: number | null): string {
  if (value === null) return "—";
  if (value === 0) return "0 pp";
  const magnitude = numberFormat.format(Number(Math.abs(value).toFixed(2)));
  return value < 0 ? `−${magnitude} pp` : `+${magnitude} pp`;
}

function polar(radius: number, angle: number): [number, number] {
  const radians = ((angle - 90) * Math.PI) / 180;
  return [50 + radius * Math.cos(radians), 50 + radius * Math.sin(radians)];
}

/** Donut segment as a single SVG path; 0.001° keeps a lone slice from collapsing. */
function ringSlice(start: number, end: number): string {
  const outer = 45;
  const inner = 29;
  const safeEnd = Math.min(359.999, Math.max(start + 0.001, end));
  const [x1, y1] = polar(outer, start);
  const [x2, y2] = polar(outer, safeEnd);
  const [x3, y3] = polar(inner, safeEnd);
  const [x4, y4] = polar(inner, start);
  const large = safeEnd - start > 180 ? 1 : 0;
  return `M ${x1} ${y1} A ${outer} ${outer} 0 ${large} 1 ${x2} ${y2} L ${x3} ${y3} A ${inner} ${inner} 0 ${large} 0 ${x4} ${y4} Z`;
}

function CumulativePlot({
  points,
  max,
  levels,
  formatValue,
  plannedLabel,
  actualLabel,
  describe,
  labelEveryPoint = true,
}: {
  points: SCurvePoint[];
  max: number;
  levels: number[];
  formatValue: (value: number) => string;
  plannedLabel: string | null;
  actualLabel: string;
  describe: string;
  /** Coverage charts label only the latest dot; many equal labels add noise. */
  labelEveryPoint?: boolean;
}) {
  const axis = computeSCurveAxis(
    points.map((point) => ({ date: point.date, planned: null, actual: null })),
  );
  const position = (value: number) => 100 - clampPercent(value, max);
  const plannedSegments: string[] = [];
  let plannedSegment: string[] = [];
  for (const point of points) {
    if (point.planned === null) {
      if (plannedSegment.length > 0) {
        plannedSegments.push(plannedSegment.join(" "));
        plannedSegment = [];
      }
      continue;
    }
    plannedSegment.push(`${axis.xPct(point.date)},${position(point.planned)}`);
  }
  if (plannedSegment.length > 0) plannedSegments.push(plannedSegment.join(" "));

  const actualPoints = points.filter((point) => point.actual !== null);
  const actualLine = actualPoints
    .map((point) => `${axis.xPct(point.date)},${position(point.actual ?? 0)}`)
    .join(" ");

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-muted">
        {plannedLabel ? (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="w-6 border-t-2 border-dashed border-brand" />
            {plannedLabel}
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-full bg-ink" />
          {actualLabel}
        </span>
        <span className="tabular-nums">
          {axis.minDate ? dateFormat.format(parseDay(axis.minDate)) : "—"} –{" "}
          {axis.maxDate ? dateFormat.format(parseDay(axis.maxDate)) : "—"}
        </span>
      </div>

      <div
        role="img"
        aria-label={describe}
        className="relative ml-10 mr-3 mt-5 h-40 sm:h-44"
      >
        {levels.map((level) => (
          <div
            key={level}
            aria-hidden="true"
            className="absolute inset-x-0 border-t border-ui-border"
            style={{ top: `${position(level)}%` }}
          >
            <span className="absolute right-full mr-2 -translate-y-1/2 text-[11px] tabular-nums text-ink-muted">
              {formatValue(level)}
            </span>
          </div>
        ))}
        <svg
          aria-hidden="true"
          className="absolute inset-0 h-full w-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          {plannedSegments.map((segment, index) => (
            <polyline
              key={`planned-${index}`}
              points={segment}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.5"
              strokeDasharray="7 4"
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
            />
          ))}
          {!plannedLabel && actualPoints.length > 1 ? (
            <polyline
              points={actualLine}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
            />
          ) : null}
        </svg>
        {actualPoints.map((point, index) => (
          <span
            key={`dot-${point.date}`}
            title={`${dateFormat.format(parseDay(point.date))}: ${formatValue(point.actual ?? 0)}`}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{
              left: `${axis.xPct(point.date)}%`,
              top: `${position(point.actual ?? 0)}%`,
            }}
          >
            <span className="block size-2.5 rounded-full border-2 border-surface bg-ink" />
            {labelEveryPoint || index === actualPoints.length - 1 ? (
              <span className="absolute bottom-full left-1/2 mb-1 -translate-x-1/2 whitespace-nowrap rounded bg-surface px-1 text-[10px] font-semibold leading-4 tabular-nums text-ink shadow-sm">
                {formatValue(point.actual ?? 0)}
              </span>
            ) : null}
          </span>
        ))}
        {axis.ticks.map((tick) => (
          <time
            key={tick.date}
            dateTime={tick.date}
            className={`absolute top-full mt-2 whitespace-nowrap text-[11px] text-ink-muted ${
              tick.xPct <= 0
                ? "translate-x-0"
                : tick.xPct >= 100
                  ? "-translate-x-full"
                  : "-translate-x-1/2"
            } ${tick.hideOnMobile ? "hidden sm:block" : ""}`}
            style={{ left: `${tick.xPct}%` }}
          >
            {tickFormat.format(parseDay(tick.date))}
          </time>
        ))}
      </div>
    </div>
  );
}

/**
 * Whole-project outlook above the per-subsystem detail. It uses a genuine
 * project-scope progress series when a document reports one; otherwise it
 * shows reporting coverage as counted subsystems. It never adds up or plots a
 * subsystem percentage as the project.
 */
export function ProjectOutlook({
  outlook,
  cutoffLabel,
  counts,
  total,
  selected,
  onSelect,
  projectId,
}: {
  outlook: ProjectOutlookData;
  cutoffLabel: string;
  counts: Record<OutlookBucket, number>;
  total: number;
  selected: OutlookBucket | "all";
  onSelect: (bucket: OutlookBucket | "all") => void;
  projectId?: string;
}) {
  const project = outlook.project;
  const coverage = outlook.coverage;
  const hasProject = Boolean(project && project.points.length > 0);
  const hasCoverage = coverage.points.length > 0;
  const historySpan = hasProject
    ? project?.latestDate
      ? dateFormat.format(parseDay(project.latestDate))
      : "—"
    : coverage.latestDate
      ? dateFormat.format(parseDay(coverage.latestDate))
      : "—";

  const slices = bucketOrder
    .map((bucket) => ({ bucket, count: counts[bucket] }))
    .filter((slice) => slice.count > 0);
  const sliceTotal = slices.reduce((sum, slice) => sum + slice.count, 0);
  const gap = slices.length > 1 ? 1.4 : 0;
  let cursor = 0;
  const arcs = slices.map((slice) => {
    const start = cursor;
    cursor += (slice.count / Math.max(1, sliceTotal)) * 360;
    return { ...slice, start: start + gap / 2, end: cursor - gap / 2 };
  });

  return (
    <section aria-labelledby="project-outlook-heading" className="min-w-0">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-muted">
            Kedudukan proyek
          </p>
          <h3
            id="project-outlook-heading"
            className="mt-0.5 text-balance text-sm font-semibold text-ink"
          >
            {hasProject ? "Progres kumulatif proyek" : "Cakupan pelaporan proyek"}
          </h3>
          <p className="mt-0.5 text-pretty text-xs leading-5 tabular-nums text-ink-muted">
            Cut-off {cutoffLabel}
            {hasProject
              ? ` · sampai ${historySpan} · total proyek dari dokumen`
              : ` · ${coverage.points.length} tanggal laporan · ${coverage.cohortSize} subsistem dalam riwayat`}
          </p>
        </div>
        <StatusPill tone="neutral">
          {hasProject
            ? "Angka total proyek"
            : `${coverage.latestCumulative} dari ${coverage.cohortSize} subsistem pernah melapor`}
        </StatusPill>
      </header>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:gap-6">
        <figure className="min-w-0">
          {hasProject && project ? (
            <>
              <dl className="grid grid-cols-3 gap-2 border-y border-ui-border py-2 tabular-nums">
                <div className="min-w-0">
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Rencana
                  </dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {percentLabel(project.latestPlanned)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Realisasi
                  </dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {percentLabel(project.latestActual)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Selisih
                  </dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {varianceLabel(project.latestVariancePp)}
                  </dd>
                </div>
              </dl>
              <CumulativePlot
                points={project.points}
                max={100}
                levels={[100, 75, 50, 25, 0]}
                formatValue={(value) => `${numberFormat.format(value)}%`}
                plannedLabel="Rencana dilaporkan"
                actualLabel="Realisasi dilaporkan"
                describe={`Progres kumulatif total proyek yang dilaporkan dokumen, ${project.points.length} tanggal, sampai ${historySpan}.`}
              />
              <figcaption className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-4 text-ink-muted">
                <span>
                  Jeda tanpa titik aktual berarti tidak ada angka yang dilaporkan, bukan 0%.
                </span>
                {project.points.filter((point) => point.actual !== null).length <= 1 ? (
                  <span>
                    Baru satu tanggal pelaporan; tren kumulatif muncul setelah ada cut-off
                    berikutnya.
                  </span>
                ) : null}
                {projectId && project.sourceDocumentId ? (
                  <a
                    href={`/app/projects/${encodeURIComponent(projectId)}/documents?document=${encodeURIComponent(project.sourceDocumentId)}#document-${encodeURIComponent(project.sourceDocumentId)}`}
                    className="font-semibold text-brand underline underline-offset-2"
                  >
                    Sumber total proyek:{" "}
                    {documentDisplayName(project.sourceDocumentTitle) ?? "dokumen laporan"} →
                  </a>
                ) : null}
              </figcaption>
            </>
          ) : hasCoverage ? (
            <>
              <dl className="grid grid-cols-3 gap-2 border-y border-ui-border py-2 tabular-nums">
                <div className="min-w-0">
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Sudah melapor
                  </dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {coverage.latestCumulative}/{coverage.cohortSize}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Belum pernah
                  </dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {coverage.neverReported.length}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Tanggal laporan
                  </dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {coverage.points.length}
                  </dd>
                </div>
              </dl>
              <CumulativePlot
                points={coverage.points.map((point) => ({
                  date: point.date,
                  planned: null,
                  actual: point.cumulative,
                }))}
                max={Math.max(1, coverage.cohortSize)}
                levels={
                  coverage.cohortSize > 2
                    ? [
                        coverage.cohortSize,
                        Math.round(coverage.cohortSize / 2),
                        0,
                      ]
                    : [coverage.cohortSize, 0]
                }
                formatValue={(value) => numberFormat.format(value)}
                plannedLabel={null}
                actualLabel="Subsistem dengan realisasi"
                labelEveryPoint={false}
                describe={`Cakupan pelaporan: ${coverage.latestCumulative} dari ${coverage.cohortSize} subsistem sudah melaporkan realisasi sampai ${historySpan}. Satuan subsistem, bukan persentase progres.`}
              />
              <figcaption className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-4 text-ink-muted">
                <span>
                  Bukan persentase progres proyek. Satuan: subsistem; satu subsistem dihitung
                  sekali. Tanggal = as-of baris sumber.
                </span>
                {coverage.points.length <= 1 ? (
                  <span>
                    Baru satu tanggal pelaporan; tren kumulatif muncul setelah ada cut-off
                    berikutnya.
                  </span>
                ) : null}
                {coverage.neverReported.length > 0 ? (
                  <span title={coverage.neverReported.join(", ")}>
                    Belum pernah melapor:{" "}
                    {coverage.neverReported.slice(0, 4).join(", ")}
                    {coverage.neverReported.length > 4
                      ? ` +${coverage.neverReported.length - 4}`
                      : ""}
                  </span>
                ) : null}
              </figcaption>
            </>
          ) : (
            <div
              role="status"
              className="grid min-h-40 content-center justify-items-center gap-1 rounded-lg border border-dashed border-ui-border bg-base/40 px-4 text-center"
            >
              <p className="text-sm font-semibold text-ink">
                Belum ada angka proyek yang dilaporkan
              </p>
              <p className="max-w-prose text-pretty text-xs leading-5 text-ink-muted">
                Dokumen cut-off ini belum memuat total proyek maupun realisasi subsistem.
                Tidak ada nilai yang diisi nol.
              </p>
            </div>
          )}

          {hasProject || hasCoverage ? (
            <details className="mt-2 border-t border-ui-border pt-1 text-xs">
              <summary className="min-h-9 cursor-pointer py-2 font-medium text-brand">
                Lihat angka kumulatif
              </summary>
              <table className="w-full text-left text-xs tabular-nums">
                <caption className="sr-only">
                  Angka kumulatif {hasProject ? "total proyek" : "cakupan subsistem"} cut-off{" "}
                  {cutoffLabel}
                </caption>
                <thead className="text-[11px] uppercase tracking-[0.04em] text-ink-muted">
                  <tr className="border-b border-ui-border">
                    <th scope="col" className="py-1.5 pr-2 font-semibold">
                      Tanggal
                    </th>
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">
                      {hasProject ? "Rencana" : "Kumulatif"}
                    </th>
                    <th scope="col" className="py-1.5 pl-2 text-right font-semibold">
                      {hasProject ? "Realisasi" : "+Baru"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {hasProject && project
                    ? project.points.map((point) => (
                        <tr key={point.date} className="border-b border-ui-border last:border-0">
                          <th scope="row" className="py-1.5 pr-2 font-normal">
                            <time dateTime={point.date}>
                              {dateFormat.format(parseDay(point.date))}
                            </time>
                          </th>
                          <td className="px-2 py-1.5 text-right">
                            {percentLabel(point.planned)}
                          </td>
                          <td className="py-1.5 pl-2 text-right">
                            {percentLabel(point.actual)}
                          </td>
                        </tr>
                      ))
                    : coverage.points.map((point) => (
                        <tr key={point.date} className="border-b border-ui-border last:border-0">
                          <th scope="row" className="py-1.5 pr-2 font-normal">
                            <time dateTime={point.date}>
                              {dateFormat.format(parseDay(point.date))}
                            </time>
                          </th>
                          <td className="px-2 py-1.5 text-right">{point.cumulative}</td>
                          <td className="py-1.5 pl-2 text-right">
                            {point.firstReporters > 0 ? `+${point.firstReporters}` : "—"}
                          </td>
                        </tr>
                      ))}
                </tbody>
              </table>
            </details>
          ) : null}
        </figure>

        <div className="min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h4 className="text-xs font-semibold text-ink">Sebaran status subsistem</h4>
              <p className="mt-0.5 text-[11px] leading-4 tabular-nums text-ink-muted">
                {cutoffLabel} · {total} subsistem
              </p>
            </div>
            {selected !== "all" ? (
              <button
                type="button"
                onClick={() => onSelect("all")}
                className="min-h-8 rounded text-[11px] font-semibold text-brand underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                Tampilkan semua
              </button>
            ) : null}
          </div>

          {slices.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-3 sm:flex-nowrap">
              <svg
                viewBox="0 0 100 100"
                role="group"
                aria-label={`Sebaran status ${total} subsistem pada cut-off ${cutoffLabel}. Pilih irisan untuk menyaring daftar.`}
                className="size-32 shrink-0 sm:size-36"
              >
                {arcs.map((arc) => (
                  <path
                    key={arc.bucket}
                    d={ringSlice(arc.start, arc.end)}
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected === arc.bucket}
                    aria-label={`${outlookBucketLabels[arc.bucket]}: ${arc.count} subsistem`}
                    onClick={() =>
                      onSelect(selected === arc.bucket ? "all" : arc.bucket)
                    }
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      onSelect(selected === arc.bucket ? "all" : arc.bucket);
                    }}
                    className={`${bucketFill[arc.bucket]} cursor-pointer outline-none transition-opacity hover:opacity-80 focus-visible:stroke-ink focus-visible:stroke-2 ${
                      selected !== "all" && selected !== arc.bucket ? "opacity-35" : ""
                    }`}
                  />
                ))}
              </svg>
              <ul className="min-w-0 flex-1 space-y-0.5">
                <li>
                  <button
                    type="button"
                    onClick={() => onSelect("all")}
                    aria-pressed={selected === "all"}
                    className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-md border px-2 py-0.5 text-left text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                      selected === "all"
                        ? "border-ink bg-surface font-semibold text-ink"
                        : "border-transparent text-ink-muted hover:border-ui-border hover:bg-surface"
                    }`}
                  >
                    <span>Semua status</span>
                    <span className="tabular-nums font-semibold">{total}</span>
                  </button>
                </li>
                {bucketOrder.map((bucket) => {
                  const count = counts[bucket];
                  return (
                    <li key={bucket}>
                      <button
                        type="button"
                        onClick={() =>
                          onSelect(selected === bucket ? "all" : bucket)
                        }
                        aria-pressed={selected === bucket}
                        disabled={count === 0}
                        title={
                          count === 0
                            ? `${outlookBucketLabels[bucket]}: tidak ada subsistem`
                            : `${outlookBucketLabels[bucket]}: ${count} subsistem. Pilih untuk menyaring daftar.`
                        }
                        className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-md border px-2 py-0.5 text-left text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-default disabled:opacity-50 ${
                          selected === bucket
                            ? "border-ink bg-surface font-semibold text-ink"
                            : "border-transparent text-ink-muted hover:border-ui-border hover:bg-surface"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            aria-hidden="true"
                            className={`size-2.5 shrink-0 rounded-sm ${bucketSwatch[bucket]}`}
                          />
                          <span className="truncate">{outlookBucketLabels[bucket]}</span>
                        </span>
                        <span className="shrink-0 tabular-nums font-semibold">{count}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="mt-2 text-[11px] leading-4 text-ink-muted">
              Tidak ada subsistem yang bisa dikelompokkan pada cut-off ini.
            </p>
          )}

          <p className="mt-2 text-[11px] leading-4 text-ink-muted">
            Pilih irisan atau legenda untuk menyaring daftar di bawah. Status mengikuti aturan
            RAG proyek bila sudah disetujui; angka yang belum lengkap dipisahkan, bukan 0%.
          </p>
          {counts.incomplete > 0 ? (
            <p className="mt-1 text-[11px] leading-4 text-ink-muted">
              {counts.incomplete} subsistem belum melaporkan rencana dan realisasi secara
              lengkap pada cut-off ini.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
