"use client";

import Link from "next/link";
import { useState } from "react";

import { documentDisplayName } from "@/features/dashboard/lib/document-display-name";
import {
  computeSCurveAxis,
  getSCurvePosition,
  type SCurvePackageSeries,
} from "@/features/dashboard/lib/progress-s-curve";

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
const decimalFormat = new Intl.NumberFormat("id-ID", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const levels = [100, 75, 50, 25, 0] as const;

function parseDay(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function percentLabel(value: number | null): string {
  return value === null ? "—" : `${decimalFormat.format(value)}%`;
}

/** Typographic minus for drops, explicit plus for gains, `0 pp` for parity. */
function varianceText(value: number | null): string {
  if (value === null) return "—";
  if (value === 0) return "0 pp";
  const magnitude = decimalFormat.format(Math.abs(value));
  return value < 0 ? `−${magnitude} pp` : `+${magnitude} pp`;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

export function ProgressSCurve({
  series,
  projectId,
  selectedCutoff = null,
  showTrendsLink = false,
  embedded = false,
}: {
  series: SCurvePackageSeries[];
  projectId?: string;
  selectedCutoff?: string | null;
  showTrendsLink?: boolean;
  /** Rendered inside another surface: no extra card border or outer padding. */
  embedded?: boolean;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const defaultKey = series.find((item) => item.hasCurveData)?.key ?? series[0]?.key ?? "";
  const activeKey =
    (series.some((item) => item.key === selectedKey) ? selectedKey : defaultKey) ??
    "";
  const active = series.find((item) => item.key === activeKey) ?? null;
  const points = active?.points ?? [];
  const position = active ? getSCurvePosition(active, selectedCutoff) : null;
  const axis = computeSCurveAxis(points);
  const multipleCutoffs =
    new Set(series.map((item) => item.latestCutoff).filter(Boolean)).size > 1;
  const hasData = Boolean(
    active && active.hasCurveData && active.points.length > 0,
  );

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
    plannedSegment.push(
      `${axis.xPct(point.date)},${100 - clampPercent(point.planned)}`,
    );
  }
  if (plannedSegment.length > 0) plannedSegments.push(plannedSegment.join(" "));
  const actualPoints = points.filter(
    (point) => point.actual !== null && (!selectedCutoff || point.date <= selectedCutoff),
  );

  return (
    <section
      aria-labelledby="s-curve-heading"
      className={embedded ? "" : "rounded-xl border border-ui-border bg-surface"}
    >
      <header
        className={`flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between ${
          embedded ? "" : "border-b border-ui-border p-4 sm:p-5"
        }`}
      >
        <div className="min-w-0">
          <h2
            id="s-curve-heading"
            className="text-balance text-lg font-semibold text-ink"
          >
            Progres kumulatif per paket (Kurva S)
          </h2>
          <p className="mt-1 max-w-prose text-pretty text-xs leading-5 text-ink-muted">
            Rencana dari laporan mingguan (Weekly Report) · belum disahkan sebagai
            baseline jadwal resmi. Aktual hanya diplot pada tanggal pelaporan.
          </p>
          {showTrendsLink && projectId && (
            <Link
              href={`/app/projects/${encodeURIComponent(projectId)}/trends`}
              className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-brand underline underline-offset-4"
            >
              Buka halaman Tren →
            </Link>
          )}
        </div>
        {series.length > 0 && (
          <label className="block min-w-0 text-sm font-medium text-ink sm:w-72 sm:shrink-0">
            Paket pekerjaan
            <select
              value={activeKey}
              onChange={(event) => setSelectedKey(event.target.value)}
              className="mt-1 block min-h-11 w-full rounded-md border border-status-neutral bg-surface px-3 text-base text-ink [color-scheme:light] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand sm:text-sm"
            >
              {series.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                  {multipleCutoffs && item.latestCutoff
                    ? ` · ${dateFormat.format(parseDay(item.latestCutoff))}`
                    : ""}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>

      <div className={embedded ? "mt-4" : "p-4 sm:p-5"}>
        {!hasData || !active ? (
          <div
            role="status"
            className="grid min-h-64 content-center justify-items-center gap-1 rounded-xl border border-dashed border-ui-border bg-base/40 px-4 text-center"
          >
            <p className="font-semibold text-ink">
              {active
                ? `Belum ada data kurva untuk ${active.label}`
                : "Belum ada data kurva"}
            </p>
            <p className="mt-1 max-w-prose text-pretty text-sm leading-6 text-ink-muted">
              Laporan mingguan yang diterbitkan belum memuat angka rencana atau
              aktual untuk paket ini. Pilih paket lain untuk melihat kurva.
            </p>
          </div>
        ) : (
          <>
            <div className="border-y border-ui-border py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 className="text-sm font-semibold text-ink">
                  Posisi per{" "}
                  {position?.latestCutoff ? (
                    <time dateTime={position.latestCutoff}>
                      {dateFormat.format(parseDay(position.latestCutoff))}
                    </time>
                  ) : (
                    "tanggal pelaporan terakhir"
                  )}
                </h3>
                <p className="text-xs tabular-nums text-ink-muted">
                  {actualPoints.length} dari{" "}
                  {selectedCutoff
                    ? points.filter((point) => point.date <= selectedCutoff).length
                    : points.length}{" "}
                  tanggal memiliki angka aktual
                </p>
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-3 tabular-nums sm:gap-6">
                <div>
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Rencana
                  </dt>
                  <dd className="mt-0.5 text-lg font-semibold leading-7 text-ink sm:text-xl">
                    {percentLabel(position?.latestPlanned ?? null)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Aktual
                  </dt>
                  <dd className="mt-0.5 text-lg font-semibold leading-7 text-ink sm:text-xl">
                    {percentLabel(position?.latestActual ?? null)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-muted">
                    Selisih
                  </dt>
                  <dd className="mt-0.5 text-lg font-semibold leading-7 text-ink sm:text-xl">
                    {varianceText(position?.latestVariancePp ?? null)}
                  </dd>
                </div>
              </dl>
              {projectId && active.sourceDocumentId && (
                <a
                  href={`/app/projects/${encodeURIComponent(projectId)}/documents?document=${encodeURIComponent(active.sourceDocumentId)}#document-${encodeURIComponent(active.sourceDocumentId)}`}
                  className="mt-2 inline-flex min-h-8 items-center text-xs font-semibold text-brand underline underline-offset-4"
                >
                  Sumber:{" "}
                  {documentDisplayName(active.sourceDocumentTitle) ??
                    "dokumen laporan"}{" "}
                  →
                </a>
              )}
            </div>

            <figure className="mt-5">
              <figcaption className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-ink-muted">
                <span className="inline-flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="w-7 border-t-2 border-dashed border-brand"
                  />
                  Rencana mingguan
                </span>
                <span className="inline-flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-3 rounded-full bg-ink"
                  />
                  Aktual dilaporkan
                </span>
                <span className="tabular-nums">
                  {dateFormat.format(parseDay(axis.minDate ?? points[0].date))} –{" "}
                  {dateFormat.format(parseDay(axis.maxDate ?? points[points.length - 1].date))}
                </span>
              </figcaption>

              <div
                role="img"
                aria-label={`Kurva S ${active.label}: garis rencana kumulatif dari ${dateFormat.format(parseDay(axis.minDate ?? points[0].date))} sampai ${dateFormat.format(parseDay(axis.maxDate ?? points[points.length - 1].date))}, dengan ${actualPoints.length} titik aktual pada tanggal pelaporan. Angka tersedia di tabel mingguan.`}
                className={`relative ml-11 mr-5 mt-6 ${embedded ? "h-44 sm:h-52" : "h-56 sm:h-72"}`}
              >
                {levels.map((level) => (
                  <div
                    key={level}
                    aria-hidden="true"
                    className="absolute inset-x-0 border-t border-ui-border"
                    style={{ top: `${100 - level}%` }}
                  >
                    <span className="absolute right-full mr-2 -translate-y-1/2 text-xs tabular-nums text-ink-muted">
                      {level}%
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
                      key={index}
                      points={segment}
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth="2.5"
                      strokeDasharray="7 4"
                      vectorEffect="non-scaling-stroke"
                      strokeLinejoin="round"
                    />
                  ))}
                </svg>
                {actualPoints.map((point) => (
                  <span
                    key={`actual-${point.date}`}
                    aria-hidden="true"
                    title={`${dateFormat.format(parseDay(point.date))}: ${decimalFormat.format(point.actual ?? 0)}%`}
                    className="absolute -translate-x-1/2 -translate-y-1/2"
                    style={{
                      left: `${axis.xPct(point.date)}%`,
                      top: `${100 - clampPercent(point.actual ?? 0)}%`,
                    }}
                  >
                    <span className="block size-3 rounded-full border-2 border-surface bg-ink" />
                    <span className="absolute bottom-full left-1/2 mb-1 -translate-x-1/2 whitespace-nowrap rounded bg-surface px-1 text-[10px] font-semibold leading-4 tabular-nums text-ink shadow-sm">
                      {decimalFormat.format(point.actual ?? 0)}%
                    </span>
                  </span>
                ))}
                {axis.ticks.map((tick) => (
                  <time
                    key={tick.date}
                    dateTime={tick.date}
                    className={`absolute top-full mt-2 -translate-x-1/2 whitespace-nowrap text-xs text-ink-muted ${tick.hideOnMobile ? "hidden sm:block" : ""}`}
                    style={{ left: `${tick.xPct}%` }}
                  >
                    {tickFormat.format(parseDay(tick.date))}
                  </time>
                ))}
              </div>

              <p className="mt-9 max-w-prose text-pretty text-xs leading-5 text-ink-muted">
                Jeda tanpa titik aktual berarti tidak ada angka yang dilaporkan pada
                tanggal itu, bukan 0%. Selisih = aktual − rencana pada tanggal yang
                sama, dalam poin persentase (pp).
              </p>
            </figure>

            <details className="mt-4 border-t border-ui-border pt-2">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-brand">
                Lihat angka mingguan
              </summary>
              <table className="w-full text-left text-sm tabular-nums">
                <caption className="sr-only">
                  Progres mingguan {active.label}
                </caption>
                <thead>
                  <tr className="border-b border-ui-border">
                    <th scope="col" className="py-2 pr-2">
                      Tanggal
                    </th>
                    <th scope="col" className="pr-2 text-right">
                      Rencana
                    </th>
                    <th scope="col" className="text-right">
                      Aktual
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((point) => {
                    const actual =
                      selectedCutoff && point.date > selectedCutoff ? null : point.actual;
                    return (
                      <tr
                        key={point.date}
                        className="border-b border-ui-border last:border-0"
                      >
                        <th scope="row" className="py-2 pr-2 font-normal">
                          <time dateTime={point.date}>
                            {dateFormat.format(parseDay(point.date))}
                          </time>
                        </th>
                        <td className="pr-2 text-right">
                          {point.planned === null
                            ? "—"
                            : `${decimalFormat.format(point.planned)}%`}
                        </td>
                        <td className="text-right">
                          {actual === null ? (
                            <span aria-label="Tidak dilaporkan">—</span>
                          ) : (
                            `${decimalFormat.format(actual)}%`
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </details>
          </>
        )}
      </div>
    </section>
  );
}
