import type { AutomaticSnapshotState } from "@/features/dashboard/lib/queries";

export type SnapshotProgressRow = NonNullable<
  AutomaticSnapshotState["snapshot"]
>["progress"][number];

export type SnapshotValueSource = SnapshotProgressRow["plannedSource"];

/** One published assessment cut-off with the progress rows it reported. */
export type SCurveSnapshot = {
  cutoff: string;
  progress: SnapshotProgressRow[];
};

/** One reporting date. A missing side stays null; it is never zero-filled. */
export type SCurvePoint = {
  /** ISO `YYYY-MM-DD`, taken from the source row's `asOfDate`. */
  date: string;
  planned: number | null;
  actual: number | null;
};

export type SCurvePackageSeries = {
  key: string;
  label: string;
  points: SCurvePoint[];
  latestCutoff: string | null;
  latestPlanned: number | null;
  latestActual: number | null;
  latestVariancePp: number | null;
  sourceDocumentId: string | null;
  sourceDocumentTitle: string | null;
  hasCurveData: boolean;
};

export type SCurveAxisTick = {
  date: string;
  xPct: number;
  /** Middle ticks are dropped on narrow screens so labels never collide. */
  hideOnMobile: boolean;
};

export type SCurveAxis = {
  minDate: string | null;
  maxDate: string | null;
  /** Position of a reporting date on the horizontal axis, `0`–`100`. */
  xPct: (date: string) => number;
  ticks: SCurveAxisTick[];
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROJECT_KEY = "__project__";
const FALLBACK_LABEL = "Proyek keseluruhan";

function timestamp(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

/** A date must be a real calendar day, not just shaped like one. */
function isValidIsoDate(value: string | null): value is string {
  if (!value || !ISO_DATE.test(value)) return false;
  const parsed = timestamp(value);
  return (
    Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
  );
}

function roundTo2(value: number): number {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Rows without a real date, an unnamed WBS scope, or any number are not curves. */
function isCurveRow(row: SnapshotProgressRow): boolean {
  if (!isValidIsoDate(row.asOfDate)) return false;
  if (row.scopeLevel === "project") return true;
  return row.scopeLevel === "wbs" && Boolean(row.scopeLabel?.trim());
}

function canonicalKey(row: SnapshotProgressRow): string {
  return row.scopeLevel === "project"
    ? PROJECT_KEY
    : (row.scopeLabel ?? "").trim().toLowerCase();
}

type Draft = {
  key: string;
  label: string;
  plannedByDate: Map<string, number>;
  actualByDate: Map<string, number>;
  plannedSourceByDate: Map<string, NonNullable<SnapshotValueSource>>;
  actualSourceByDate: Map<string, NonNullable<SnapshotValueSource>>;
  cutoffs: Set<string>;
};

/**
 * Merge every published snapshot into one cumulative series per package.
 * Snapshots arrive newest cut-off first: the newest value on a date wins for
 * both plan and actual, older cut-offs still contribute their own dated dots,
 * and gaps between reporting dates stay gaps.
 */
export function buildProgressSCurveSeries(
  snapshots: SCurveSnapshot[],
): SCurvePackageSeries[] {
  const drafts = new Map<string, Draft>();
  const ordered = [...snapshots].sort((first, second) =>
    second.cutoff.localeCompare(first.cutoff),
  );

  for (const snapshot of ordered) {
    for (const row of snapshot.progress) {
      if (!isCurveRow(row) || !row.asOfDate) continue;
      if (row.plannedPercent === null && row.actualPercent === null) continue;
      const date = row.asOfDate;
      const key = canonicalKey(row);
      let draft = drafts.get(key);
      if (!draft) {
        draft = {
          key,
          label: row.scopeLabel?.trim() || FALLBACK_LABEL,
          plannedByDate: new Map(),
          actualByDate: new Map(),
          plannedSourceByDate: new Map(),
          actualSourceByDate: new Map(),
          cutoffs: new Set(),
        };
        drafts.set(key, draft);
      }
      if (row.plannedPercent !== null) {
        if (!draft.plannedByDate.has(date)) {
          draft.plannedByDate.set(date, row.plannedPercent);
        }
        if (row.plannedSource && !draft.plannedSourceByDate.has(date)) {
          draft.plannedSourceByDate.set(date, row.plannedSource);
        }
      }
      if (row.actualPercent !== null) {
        if (!draft.actualByDate.has(date)) {
          draft.actualByDate.set(date, row.actualPercent);
        }
        if (row.actualSource && !draft.actualSourceByDate.has(date)) {
          draft.actualSourceByDate.set(date, row.actualSource);
        }
      }
      draft.cutoffs.add(snapshot.cutoff);
    }
  }

  const series: SCurvePackageSeries[] = [];

  for (const draft of drafts.values()) {
    const dates = [
      ...new Set([...draft.plannedByDate.keys(), ...draft.actualByDate.keys()]),
    ].sort();
    const points: SCurvePoint[] = dates.map((date) => ({
      date,
      planned: draft.plannedByDate.get(date) ?? null,
      actual: draft.actualByDate.get(date) ?? null,
    }));
    if (points.length === 0) continue;

    const latestPointDate = dates[dates.length - 1];
    const latestActualDate = [...draft.actualByDate.keys()].sort().at(-1) ?? null;
    const latestSnapshotCutoff =
      [...draft.cutoffs].filter(isValidIsoDate).sort().at(-1) ?? null;
    // Never let future weekly planned rows hijack the summary position box:
    // prioritize the latest reported actual date, then the snapshot cut-off.
    const latestCutoff =
      latestActualDate ??
      (latestSnapshotCutoff && dates.includes(latestSnapshotCutoff)
        ? latestSnapshotCutoff
        : latestSnapshotCutoff
          ? [...dates].reverse().find((date) => date <= latestSnapshotCutoff) ??
            latestPointDate
          : latestPointDate);
    const cutPoint =
      (latestCutoff ? points.find((point) => point.date === latestCutoff) : null) ??
      null;

    const latestPlanned = cutPoint?.planned ?? null;
    const latestActual = cutPoint?.actual ?? null;
    const latestVariancePp =
      latestPlanned !== null && latestActual !== null
        ? roundTo2(latestActual - latestPlanned)
        : null;

    const sourceDate =
      latestCutoff &&
      (draft.actualSourceByDate.has(latestCutoff) ||
        draft.plannedSourceByDate.has(latestCutoff))
        ? latestCutoff
        : [...dates]
            .reverse()
            .find(
              (date) =>
                draft.actualSourceByDate.has(date) ||
                draft.plannedSourceByDate.has(date),
            ) ?? latestPointDate;
    const source =
      draft.actualSourceByDate.get(sourceDate) ??
      draft.plannedSourceByDate.get(sourceDate) ??
      null;

    series.push({
      key: draft.key,
      label: draft.label,
      points,
      latestCutoff,
      latestPlanned,
      latestActual,
      latestVariancePp,
      sourceDocumentId: source?.documentId ?? null,
      sourceDocumentTitle: source?.documentTitle ?? null,
      hasCurveData: points.some(
        (point) => point.planned !== null || point.actual !== null,
      ),
    });
  }

  return series.sort((first, second) => {
    if (first.key === PROJECT_KEY && second.key !== PROJECT_KEY) return -1;
    if (second.key === PROJECT_KEY && first.key !== PROJECT_KEY) return 1;
    return first.label.localeCompare(second.label);
  });
}
/** Summary values as of a selected cut-off, without trimming planned context. */
export function getSCurvePosition(
  series: SCurvePackageSeries,
  selectedCutoff?: string | null,
) {
  if (!selectedCutoff) {
    return {
      latestCutoff: series.latestCutoff,
      latestPlanned: series.latestPlanned,
      latestActual: series.latestActual,
      latestVariancePp: series.latestVariancePp,
    };
  }

  const points = series.points.filter((point) => point.date <= selectedCutoff);
  const latestCutoff =
    [...points].reverse().find((point) => point.actual !== null)?.date ??
    points.at(-1)?.date ??
    null;
  const position = points.find((point) => point.date === latestCutoff);
  const latestPlanned = position?.planned ?? null;
  const latestActual = position?.actual ?? null;
  return {
    latestCutoff,
    latestPlanned,
    latestActual,
    latestVariancePp:
      latestPlanned !== null && latestActual !== null
        ? roundTo2(latestActual - latestPlanned)
        : null,
  };
}

/** One reporting date in the whole-project reporting coverage. */
export type ProjectOutlookCoveragePoint = {
  date: string;
  /** Distinct subsystems with at least one reported actual on or before this date. */
  cumulative: number;
  /** Subsystems whose first reported actual is exactly this date. */
  firstReporters: number;
};

/**
 * A whole-project outlook built only from reported data.
 *
 * `project` is a genuine project-scope series (the document itself reports a
 * project total). Subsystem percentages are never added up or averaged into a
 * project total. When no such series exists, `coverage` counts distinct
 * subsystems with dated reports instead: a count, not a progress percentage.
 */
export type ProjectOutlook = {
  project: {
    points: SCurvePoint[];
    latestDate: string | null;
    latestPlanned: number | null;
    latestActual: number | null;
    latestVariancePp: number | null;
    sourceDocumentId: string | null;
    sourceDocumentTitle: string | null;
  } | null;
  coverage: {
    /** Subsystems known in the selected history, deduplicated by canonical scope. */
    cohortSize: number;
    points: ProjectOutlookCoveragePoint[];
    latestDate: string | null;
    latestCumulative: number;
    /** Known subsystems that never reported an actual in this history. */
    neverReported: string[];
  };
};

const EMPTY_COVERAGE: ProjectOutlook["coverage"] = {
  cohortSize: 0,
  points: [],
  latestDate: null,
  latestCumulative: 0,
  neverReported: [],
};

/**
 * Build the project outlook from dated cut-offs without inventing a total.
 *
 * `cutoff` clamps every point to the selected assessment cut-off so an older
 * cut-off never shows later reports. Date semantics: each point's date is the
 * source row's `asOfDate` (reporting date), not the upload or publication date.
 */
export function buildProjectOutlook(
  series: SCurvePackageSeries[],
  cutoff?: string | null,
): ProjectOutlook {
  const limit = isValidIsoDate(cutoff ?? null) ? (cutoff as string) : null;
  const clipped = series
    .map((item) => ({
      ...item,
      points: item.points.filter((point) => !limit || point.date <= limit),
    }))
    .filter((item) => item.points.length > 0);

  const projectSeries = clipped.find((item) => item.key === PROJECT_KEY) ?? null;
  let project: ProjectOutlook["project"] = null;
  if (projectSeries) {
    const points = projectSeries.points;
    const latestActualPoint =
      [...points].filter((point) => point.actual !== null).at(-1) ?? null;
    const latestDate = latestActualPoint?.date ?? points.at(-1)?.date ?? null;
    const anchor = points.find((point) => point.date === latestDate) ?? null;
    const latestPlanned = anchor?.planned ?? null;
    const latestActual = anchor?.actual ?? null;
    const trustedSource = projectSeries.latestCutoff === latestDate;
    project = {
      points,
      latestDate,
      latestPlanned,
      latestActual,
      latestVariancePp:
        latestPlanned !== null && latestActual !== null
          ? roundTo2(latestActual - latestPlanned)
          : null,
      sourceDocumentId: trustedSource ? projectSeries.sourceDocumentId : null,
      sourceDocumentTitle: trustedSource ? projectSeries.sourceDocumentTitle : null,
    };
  }

  const subsystems = clipped.filter((item) => item.key !== PROJECT_KEY);
  const firstReport = new Map<string, string>();
  const reportedDates = new Set<string>();
  for (const item of subsystems) {
    for (const point of item.points) {
      if (point.actual !== null) reportedDates.add(point.date);
    }
    const first = item.points
      .filter((point) => point.actual !== null)
      .map((point) => point.date)
      .sort()[0];
    if (first) firstReport.set(item.key, first);
  }
  // Every dated report stays on the axis, even when nobody reports for the
  // first time on that date: a flat line is the honest coverage reading.
  const coverageDates = [...reportedDates].sort();
  const coveragePoints: ProjectOutlookCoveragePoint[] = coverageDates.map((date) => ({
    date,
    cumulative: [...firstReport.values()].filter((first) => first <= date).length,
    firstReporters: [...firstReport.values()].filter((first) => first === date).length,
  }));

  return {
    project,
    coverage:
      subsystems.length === 0
        ? EMPTY_COVERAGE
        : {
            cohortSize: subsystems.length,
            points: coveragePoints,
            latestDate: coveragePoints.at(-1)?.date ?? null,
            latestCumulative: coveragePoints.at(-1)?.cumulative ?? 0,
            neverReported: subsystems
              .filter((item) => !firstReport.has(item.key))
              .map((item) => item.label),
          },
  };
}

/** Horizontal axis over real UTC day distances, with non-overlapping ticks. */
export function computeSCurveAxis(points: SCurvePoint[]): SCurveAxis {
  const dates = [...new Set(points.map((point) => point.date))].sort();
  if (dates.length === 0) {
    return { minDate: null, maxDate: null, xPct: () => 50, ticks: [] };
  }

  const minDate = dates[0];
  const maxDate = dates[dates.length - 1];
  const min = timestamp(minDate);
  const max = timestamp(maxDate);
  const span = max - min;

  const xPct = (date: string): number => {
    if (span <= 0) return 50;
    const position = ((timestamp(date) - min) / span) * 100;
    return Math.min(100, Math.max(0, Number.isFinite(position) ? position : 0));
  };

  if (dates.length === 1) {
    return {
      minDate,
      maxDate,
      xPct,
      ticks: [{ date: minDate, xPct: 50, hideOnMobile: false }],
    };
  }

  let tickDates: string[] = dates;
  if (dates.length > 4) {
    const targetCount = 5;
    const chosen: string[] = [minDate];
    for (let index = 1; index < targetCount - 1; index += 1) {
      const target = min + (span * index) / (targetCount - 1);
      let nearest = dates[0];
      for (const date of dates) {
        if (
          Math.abs(timestamp(date) - target) <
          Math.abs(timestamp(nearest) - target)
        ) {
          nearest = date;
        }
      }
      chosen.push(nearest);
    }
    chosen.push(maxDate);
    tickDates = chosen;
  }

  const ticks: SCurveAxisTick[] = [];
  for (const date of tickDates) {
    const position = xPct(date);
    const previous = ticks.at(-1);
    // Skip the last date here when it would collide; it is re-added below.
    if (date === maxDate) continue;
    if (previous && (date === previous.date || position - previous.xPct < 4)) {
      continue;
    }
    ticks.push({ date, xPct: position, hideOnMobile: false });
  }
  const lastTick = ticks.at(-1);
  if (!lastTick || 100 - lastTick.xPct >= 4) {
    ticks.push({ date: maxDate, xPct: 100, hideOnMobile: false });
  } else if (lastTick.date !== maxDate) {
    ticks[ticks.length - 1] = { date: maxDate, xPct: 100, hideOnMobile: false };
  }

  return {
    minDate,
    maxDate,
    xPct,
    ticks: ticks.map((tick, index) => ({
      ...tick,
      hideOnMobile:
        index > 0 && index < ticks.length - 1 && index % 2 === 1,
    })),
  };
}
