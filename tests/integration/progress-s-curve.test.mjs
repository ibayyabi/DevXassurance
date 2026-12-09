import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function load(path) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", code)(
    (id) => {
      throw new Error(`Unexpected runtime dependency: ${id}`);
    },
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const read = (path) => readFileSync(path, "utf8");
const { buildProgressSCurveSeries, buildProjectOutlook, computeSCurveAxis, getSCurvePosition } = load(
  "src/features/dashboard/lib/progress-s-curve.ts",
);

const row = (overrides = {}) => ({
  scopeLevel: "project",
  scopeLabel: null,
  asOfDate: "2026-10-16",
  plannedPercent: null,
  actualPercent: null,
  plannedSource: null,
  actualSource: null,
  ...overrides,
});

const source = (documentTitle, documentId = "doc-1") => ({
  documentId,
  documentTitle,
  location: null,
});

const w5Rows = [
  ["SB01 Alarm", 18.13, 20.4],
  ["SB02 Kamera", 14.25, 6],
  ["SB03 Kontrol", 17.25, 8],
  ["SB04 Kelistrikan", 9.68, 5.1],
  ["SB05 AC", 6.9, 13],
  ["SB06 Sampah", 10.12, 10.2],
].map(([scopeLabel, plannedPercent, actualPercent]) =>
  row({
    scopeLevel: "wbs",
    scopeLabel,
    asOfDate: "2026-10-16",
    plannedPercent,
    actualPercent,
    plannedSource: source(`${scopeLabel}.xlsx`),
    actualSource: source(`${scopeLabel}.xlsx`),
  }),
);

const snapshots = [
  {
    cutoff: "2026-10-16",
    progress: [
      ...w5Rows,
      row({
        asOfDate: "2026-10-16",
        plannedPercent: 30,
        actualPercent: 31.5,
        plannedSource: source("Project weekly.xlsx", "doc-project"),
      }),
      // No number at all carries no curve.
      row({ scopeLevel: "wbs", scopeLabel: "Tanpa Angka", asOfDate: "2026-10-16" }),
    ],
  },
  {
    cutoff: "2026-10-09",
    progress: [
      row({
        scopeLevel: "wbs",
        scopeLabel: "Air Bersih",
        asOfDate: "2026-10-09",
        plannedPercent: 18,
        actualPercent: 14,
        plannedSource: source("Air Bersih weekly.xlsx", "doc-air"),
      }),
      // Older cut-off still reported an actual for an existing package.
      row({
        scopeLevel: "wbs",
        scopeLabel: "  SB01 ALARM  ",
        asOfDate: "2026-10-09",
        plannedPercent: 11.45,
        actualPercent: 10.5,
      }),
      // Stale duplicate of a date already covered by the newest cut-off.
      row({
        scopeLevel: "wbs",
        scopeLabel: "SB01 Alarm",
        asOfDate: "2026-10-16",
        plannedPercent: 99,
        actualPercent: 99,
      }),
      // Undated, malformed, unnamed and unknown rows never become points.
      row({ scopeLevel: "wbs", scopeLabel: "SB01 Alarm", asOfDate: null, plannedPercent: 1, actualPercent: 1 }),
      row({ scopeLevel: "wbs", scopeLabel: "SB01 Alarm", asOfDate: "2026-10-9", plannedPercent: 1, actualPercent: 1 }),
      row({ scopeLevel: "wbs", scopeLabel: "   ", asOfDate: "2026-10-09", plannedPercent: 1, actualPercent: 1 }),
      row({ scopeLevel: "unknown", scopeLabel: "SB01 Alarm", asOfDate: "2026-10-09", plannedPercent: 1, actualPercent: 1 }),
    ],
  },
  {
    cutoff: "2026-10-02",
    progress: [
      row({
        scopeLevel: "wbs",
        scopeLabel: "SB01 Alarm",
        asOfDate: "2026-10-02",
        plannedPercent: 7,
        actualPercent: null,
      }),
    ],
  },
];

test("series group scopes, merge cut-offs newest-first and keep every dated actual", () => {
  const series = buildProgressSCurveSeries(snapshots);
  assert.equal(series.length, 8);
  // Whole-project scope stays first with the honest fallback label.
  assert.deepEqual(series[0].key, "__project__");
  assert.deepEqual(series[0].label, "Proyek keseluruhan");
  assert.equal(series[0].points.length, 1);

  const alarm = series.find((item) => item.key === "sb01 alarm");
  assert.ok(alarm, "trimmed / lowercased WBS label keys the same scope");
  assert.equal(alarm.label, "SB01 Alarm");
  // Newest planned value on 2026-10-16 wins; the older duplicate is not used.
  assert.deepEqual(
    alarm.points.map((point) => [point.date, point.planned, point.actual]),
    [
      ["2026-10-02", 7, null],
      ["2026-10-09", 11.45, 10.5],
      ["2026-10-16", 18.13, 20.4],
    ],
  );
  assert.equal(alarm.latestCutoff, "2026-10-16");
  assert.equal(alarm.latestPlanned, 18.13);
  assert.equal(alarm.latestActual, 20.4);
  // IEEE-754 noise (20.4 - 18.13) rounds to 2.27.
  assert.equal(alarm.latestVariancePp, 2.27);
  assert.equal(alarm.sourceDocumentId, "doc-1");
  assert.equal(alarm.hasCurveData, true);

  const air = series.find((item) => item.key === "air bersih");
  assert.deepEqual(air.points, [{ date: "2026-10-09", planned: 18, actual: 14 }]);
  assert.equal(air.latestVariancePp, -4);
  assert.equal(air.sourceDocumentId, "doc-air");

  // A date without a reported actual stays null instead of becoming zero.
  assert.equal(
    alarm.points.find((point) => point.date === "2026-10-02").actual,
    null,
  );
  assert.ok(!series.some((item) => item.label.includes("Tanpa Angka")));
});

test("scopes without any number never produce an empty series or a fake value", () => {
  const series = buildProgressSCurveSeries([
    {
      cutoff: "2026-10-16",
      progress: [row({ scopeLevel: "wbs", scopeLabel: "Kosong", asOfDate: "2026-10-16" })],
    },
  ]);
  assert.deepEqual(series, []);
});

test("axis maps unequal week gaps to real UTC positions", () => {
  const points = [
    { date: "2026-09-18", planned: 0, actual: null },
    { date: "2026-09-25", planned: 2.55, actual: null },
    { date: "2026-10-16", planned: 18.13, actual: 20.4 },
  ];
  const axis = computeSCurveAxis(points);
  assert.equal(axis.minDate, "2026-09-18");
  assert.equal(axis.maxDate, "2026-10-16");
  assert.equal(axis.xPct("2026-09-18"), 0);
  assert.equal(axis.xPct("2026-09-25"), 25);
  assert.equal(axis.xPct("2026-10-16"), 100);
  assert.equal(axis.ticks[0].date, "2026-09-18");
  assert.equal(axis.ticks[0].xPct, 0);
  const last = axis.ticks.at(-1);
  assert.equal(last.date, "2026-10-16");
  assert.equal(last.xPct, 100);
  for (let index = 1; index < axis.ticks.length; index += 1) {
    assert.ok(axis.ticks[index].xPct > axis.ticks[index - 1].xPct);
    assert.notEqual(axis.ticks[index].date, axis.ticks[index - 1].date);
  }
});

test("axis keeps one date centred and stays monotonic for long series", () => {
  const single = computeSCurveAxis([
    { date: "2026-10-09", planned: 18, actual: 14 },
  ]);
  assert.equal(single.xPct("2026-10-09"), 50);
  assert.deepEqual(single.ticks, [
    { date: "2026-10-09", xPct: 50, hideOnMobile: false },
  ]);

  const dates = [
    "2026-09-18",
    "2026-09-25",
    "2026-10-02",
    "2026-10-09",
    "2026-10-16",
    "2026-10-23",
  ];
  const axis = computeSCurveAxis(
    dates.map((date) => ({ date, planned: 10, actual: null })),
  );
  assert.ok(axis.ticks.length >= 4 && axis.ticks.length <= 5);
  assert.equal(axis.ticks[0].date, "2026-09-18");
  assert.equal(axis.ticks.at(-1).date, "2026-10-23");
  for (let index = 1; index < axis.ticks.length; index += 1) {
    assert.ok(axis.ticks[index].xPct > axis.ticks[index - 1].xPct);
  }
  assert.ok(axis.ticks.some((tick) => tick.hideOnMobile));

  const empty = computeSCurveAxis([]);
  assert.deepEqual(empty.ticks, []);
  assert.equal(empty.xPct("2026-01-01"), 50);
});

test("component keeps semantic tokens, typographic minus and no edge-only stripes", () => {
  const component = read(
    "src/features/dashboard/components/progress-s-curve.tsx",
  );
  assert.doesNotMatch(component, /border-l-4|border-t-4/);
  assert.match(component, /text-balance text-lg font-semibold text-ink/);
  assert.match(component, /Progres kumulatif per paket \(Kurva S\)/);
  assert.match(component, /Buka halaman Tren →/);
  assert.match(component, /min-h-11/);
  assert.match(component, /\[color-scheme:light\]/);
  assert.match(component, /role="status"/);
  assert.match(component, /border-dashed/);
  assert.match(component, /preserveAspectRatio="none"/);
  assert.match(component, /vectorEffect="non-scaling-stroke"/);
  assert.match(component, /strokeDasharray="7 4"/);
  assert.match(component, /aria-label="Tidak dilaporkan"/);
  assert.match(component, /−\$\{magnitude\} pp/);
  assert.match(component, /Lihat angka mingguan/);
});

test("dashboard and trends pages feed live snapshots into the curve", () => {
  const dashboard = read(
    "src/app/app/projects/[projectId]/dashboard/page.tsx",
  );
  assert.match(dashboard, /buildProgressSCurveSeries/);
  assert.match(dashboard, /sCurveSeries=\{sCurveSeries\}/);
  assert.match(dashboard, /Promise\.all/);

  const trends = read("src/app/app/projects/[projectId]/trends/page.tsx");
  assert.match(trends, /EmptyState/);
  assert.match(trends, /ProgressSCurve/);
  assert.match(trends, /buildProgressSCurveSeries/);
  assert.match(trends, /getAutomaticAssessmentSnapshot/);
  assert.doesNotMatch(trends, /Math\.round|\bscore\b|%/i);

  const overview = read(
    "src/features/dashboard/components/automatic-snapshot-overview.tsx",
  );
  assert.match(overview, /sCurveSeries\?: SCurvePackageSeries\[\]/);
  assert.match(overview, /<ProgressSCurve/);
  assert.doesNotMatch(overview, /\bscore\b|\boverall\b|kondisi proyek sehat/gi);
});

test("future weekly planned dates stay on the curve without hijacking the cut-off summary", () => {
  const series = buildProgressSCurveSeries([
    {
      cutoff: "2026-10-16",
      progress: [
        row({
          scopeLevel: "wbs",
          scopeLabel: "Alarm Kebencanaan",
          asOfDate: "2026-09-18",
          plannedPercent: 0,
        }),
        row({
          scopeLevel: "wbs",
          scopeLabel: "Alarm Kebencanaan",
          asOfDate: "2026-10-16",
          plannedPercent: 18.13,
          actualPercent: 20.4,
          plannedSource: source("Alarm Weekly.xlsx", "doc-alarm"),
          actualSource: source("Alarm Weekly.xlsx", "doc-alarm"),
        }),
        row({
          scopeLevel: "wbs",
          scopeLabel: "Alarm Kebencanaan",
          asOfDate: "2026-10-23",
          plannedPercent: 25,
        }),
        row({
          scopeLevel: "wbs",
          scopeLabel: "Alarm Kebencanaan",
          asOfDate: "2026-12-18",
          plannedPercent: 100,
        }),
        row({
          scopeLevel: "wbs",
          scopeLabel: "Planned Only",
          asOfDate: "2026-10-16",
          plannedPercent: 18.13,
          plannedSource: source("Planned Only.xlsx", "doc-planned"),
        }),
        row({
          scopeLevel: "wbs",
          scopeLabel: "Planned Only",
          asOfDate: "2026-12-18",
          plannedPercent: 100,
        }),
      ],
    },
  ]);

  const alarm = series.find((item) => item.key === "alarm kebencanaan");
  assert.ok(alarm);
  assert.deepEqual(
    alarm.points.map((point) => [point.date, point.planned, point.actual]),
    [
      ["2026-09-18", 0, null],
      ["2026-10-16", 18.13, 20.4],
      ["2026-10-23", 25, null],
      ["2026-12-18", 100, null],
    ],
  );
  assert.equal(alarm.latestCutoff, "2026-10-16");
  assert.equal(alarm.latestPlanned, 18.13);
  assert.equal(alarm.latestActual, 20.4);
  assert.equal(alarm.latestVariancePp, 2.27);
  assert.equal(alarm.sourceDocumentId, "doc-alarm");

  const plannedOnly = series.find((item) => item.key === "planned only");
  assert.ok(plannedOnly);
  assert.deepEqual(
    plannedOnly.points.map((point) => [point.date, point.planned, point.actual]),
    [
      ["2026-10-16", 18.13, null],
      ["2026-12-18", 100, null],
    ],
  );
  assert.equal(plannedOnly.latestCutoff, "2026-10-16");
  assert.equal(plannedOnly.latestPlanned, 18.13);
  assert.equal(plannedOnly.latestActual, null);
  assert.equal(plannedOnly.latestVariancePp, null);
});

test("selected cut-off keeps the S-curve position before later actual dates", () => {
  const series = buildProgressSCurveSeries([
    {
      cutoff: "2026-10-30",
      progress: [
        row({
          scopeLevel: "wbs",
          scopeLabel: "Selected package",
          asOfDate: "2026-10-30",
          plannedPercent: 30,
          actualPercent: 28,
        }),
      ],
    },
    {
      cutoff: "2026-10-16",
      progress: [
        row({
          scopeLevel: "wbs",
          scopeLabel: "Selected package",
          asOfDate: "2026-10-16",
          plannedPercent: 20,
          actualPercent: 18,
        }),
      ],
    },
  ]);
  const active = series[0];
  assert.equal(active.latestCutoff, "2026-10-30");

  const position = getSCurvePosition(active, "2026-10-16");
  assert.equal(position.latestCutoff, "2026-10-16");
  assert.equal(position.latestPlanned, 20);
  assert.equal(position.latestActual, 18);
  assert.notEqual(position.latestCutoff, "2026-10-30");
  assert.match(
    read("src/features/dashboard/components/progress-s-curve.tsx"),
    /getSCurvePosition\(active, selectedCutoff\)/,
  );
});

test("whole-project outlook counts reporting subsystems and never sums their percentages", () => {
  const series = buildProgressSCurveSeries([
    {
      cutoff: "2026-10-16",
      progress: [
        row({
          scopeLevel: "wbs",
          scopeLabel: "Alpha",
          asOfDate: "2026-10-16",
          plannedPercent: 30,
          actualPercent: 20,
        }),
        row({
          scopeLevel: "wbs",
          scopeLabel: "Beta",
          asOfDate: "2026-10-16",
          plannedPercent: 20,
          actualPercent: 10,
        }),
        // Planned only: known in the fixed cohort, but never reported an actual.
        row({
          scopeLevel: "wbs",
          scopeLabel: "Gamma",
          asOfDate: "2026-10-16",
          plannedPercent: 10,
        }),
      ],
    },
    {
      cutoff: "2026-10-09",
      progress: [
        row({
          scopeLevel: "wbs",
          scopeLabel: "Alpha",
          asOfDate: "2026-10-09",
          plannedPercent: 10,
          actualPercent: 8,
        }),
      ],
    },
  ]);

  const outlook = buildProjectOutlook(series, "2026-10-16");
  assert.equal(outlook.project, null, "no subsystem may stand in for a project total");
  assert.equal(outlook.coverage.cohortSize, 3);
  assert.deepEqual(
    outlook.coverage.points.map((point) => [
      point.date,
      point.cumulative,
      point.firstReporters,
    ]),
    [
      ["2026-10-09", 1, 1],
      ["2026-10-16", 2, 1],
    ],
  );
  assert.equal(outlook.coverage.latestCumulative, 2);
  // Units are subsystems. 20% + 10% would be 30 and must never appear here.
  assert.ok(outlook.coverage.points.every((point) => point.cumulative <= 3));
  assert.deepEqual(outlook.coverage.neverReported, ["Gamma"]);

  // Older cut-off: later reports are invisible and a later subsystem is not
  // part of the then-known cohort (no look-ahead).
  const earlier = buildProjectOutlook(series, "2026-10-09");
  assert.equal(earlier.coverage.cohortSize, 1);
  assert.deepEqual(
    earlier.coverage.points.map((point) => [point.date, point.cumulative]),
    [["2026-10-09", 1]],
  );
  assert.deepEqual(earlier.coverage.neverReported, []);

  const singleDate = buildProjectOutlook(
    buildProgressSCurveSeries([
      {
        cutoff: "2026-10-16",
        progress: [
          row({ scopeLevel: "wbs", scopeLabel: "Alpha", asOfDate: "2026-10-16", plannedPercent: 30, actualPercent: 20 }),
          row({ scopeLevel: "wbs", scopeLabel: "Beta", asOfDate: "2026-10-16", plannedPercent: 20, actualPercent: 10 }),
        ],
      },
    ]),
    "2026-10-16",
  );
  assert.equal(singleDate.coverage.points.length, 1);
  assert.equal(singleDate.coverage.points[0].cumulative, 2);
  assert.equal(singleDate.coverage.points[0].firstReporters, 2);

  // A later cut-off with no new reporter stays on the axis as a flat point.
  const flat = buildProjectOutlook(
    buildProgressSCurveSeries([
      {
        cutoff: "2026-10-16",
        progress: [
          row({ scopeLevel: "wbs", scopeLabel: "Alpha", asOfDate: "2026-10-09", plannedPercent: 10, actualPercent: 8 }),
          row({ scopeLevel: "wbs", scopeLabel: "Alpha", asOfDate: "2026-10-16", plannedPercent: 20, actualPercent: 16 }),
        ],
      },
    ]),
    "2026-10-16",
  );
  assert.deepEqual(
    flat.coverage.points.map((point) => [
      point.date,
      point.cumulative,
      point.firstReporters,
    ]),
    [
      ["2026-10-09", 1, 1],
      ["2026-10-16", 1, 0],
    ],
  );
});

test("project outlook uses a reported project total and leaves subsystem percentages out", () => {
  const series = buildProgressSCurveSeries([
    {
      cutoff: "2026-10-16",
      progress: [
        row({
          scopeLevel: "project",
          asOfDate: "2026-10-09",
          plannedPercent: 10,
          actualPercent: 8,
        }),
        row({
          scopeLevel: "project",
          asOfDate: "2026-10-16",
          plannedPercent: 20,
          actualPercent: 18,
          plannedSource: source("Project total.xlsx", "doc-total"),
          actualSource: source("Project total.xlsx", "doc-total"),
        }),
        row({
          scopeLevel: "wbs",
          scopeLabel: "Alpha",
          asOfDate: "2026-10-16",
          plannedPercent: 30,
          actualPercent: 22,
        }),
      ],
    },
  ]);

  const outlook = buildProjectOutlook(series, "2026-10-16");
  assert.ok(outlook.project);
  assert.deepEqual(
    outlook.project.points.map((point) => [point.date, point.planned, point.actual]),
    [
      ["2026-10-09", 10, 8],
      ["2026-10-16", 20, 18],
    ],
  );
  assert.equal(outlook.project.latestDate, "2026-10-16");
  assert.equal(outlook.project.latestPlanned, 20);
  assert.equal(outlook.project.latestActual, 18);
  assert.equal(outlook.project.latestVariancePp, -2);
  assert.equal(outlook.project.sourceDocumentId, "doc-total");
  // The project scope is not counted as one of its own subsystems.
  assert.equal(outlook.coverage.cohortSize, 1);
  assert.equal(outlook.coverage.latestCumulative, 1);

  const earlier = buildProjectOutlook(series, "2026-10-09");
  assert.ok(earlier.project);
  assert.equal(earlier.project.latestDate, "2026-10-09");
  assert.equal(earlier.project.latestPlanned, 10);
  assert.equal(earlier.project.latestActual, 8);
  assert.equal(earlier.project.latestVariancePp, -2);
  assert.equal(earlier.project.sourceDocumentId, null, "no later source is attributed to an older cut-off");
  assert.equal(earlier.coverage.cohortSize, 0);
  assert.deepEqual(earlier.coverage.points, []);
});

test("Ringkasan renders the project outlook above the per-subsystem drill-down", () => {
  const outlook = read(
    "src/features/dashboard/components/project-outlook.tsx",
  );
  assert.match(outlook, /Cakupan pelaporan proyek/);
  assert.match(outlook, /Progres kumulatif proyek/);
  assert.match(outlook, /Bukan persentase progres proyek/);
  assert.match(outlook, /Satuan subsistem/);
  assert.match(outlook, /role="button"/);
  assert.match(outlook, /aria-pressed/);
  assert.match(outlook, /onKeyDown/);
  assert.match(outlook, /Tampilkan semua/);
  assert.doesNotMatch(outlook, /rata-rata|average/i);

  const comparison = read(
    "src/features/dashboard/components/automatic-progress-comparison.tsx",
  );
  assert.match(comparison, /"use client"/);
  assert.match(comparison, /<ProjectOutlook/);
  assert.match(comparison, /outlookSeries/);
  assert.match(comparison, /buildProjectOutlook/);
  assert.match(comparison, /aria-live="polite"/);
  assert.match(comparison, /activeFilter/);
  assert.match(comparison, /shown\.map/);
  assert.match(comparison, /Rencana vs realisasi per subsistem/);

  const overview = read(
    "src/features/dashboard/components/automatic-snapshot-overview.tsx",
  );
  assert.match(overview, /outlookSeries=\{curves\}/);
});
