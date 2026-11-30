// T09 — Risk Register vs Blocker narrative separation, and committed-vs-baseline
// Budget assessment (Option B).
//
// The Smart Building ITB workbooks state a 100% complete Risk Register on the
// `Issue Risk & Change` sheet, while `Weekly Report` carries a free-text
// `Critical Issue / Blocker` narrative with no risk ID, rating, or status. The
// narrative is real evidence but must not vote on register completeness.
//
// The same pack states an approved project baseline and a current committed
// procurement request, with no EAC anywhere. Option B assesses committed cost
// against the approved baseline and says so explicitly; EAC still wins whenever
// it is reported, and every missing-input case stays fail-closed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function load(path, dependencies) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", code)(
    (id) => {
      if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
      return dependencies[id];
    },
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}
const parse = (path) => load(path, {});
const analysis = parse("src/features/assurance/lib/analysis.ts");
const costEvidence = parse("src/features/assurance/lib/cost-evidence.ts");
const costQueries = parse("src/features/assurance/lib/cost-queries.ts");
const wbsComparison = load("src/features/assurance/lib/wbs-comparison.ts", {
  "./cost-evidence": costEvidence,
});
const progressRagDefaults = parse("src/features/assurance/lib/progress-rag-defaults.ts");
const scheduleComparison = load("src/features/assurance/lib/schedule-comparison.ts", {
  "./analysis": analysis,
  "./wbs-comparison": wbsComparison,
  "./progress-rag-defaults": progressRagDefaults,
});
const riskComparison = parse("src/features/assurance/lib/risk-comparison.ts");
const reviewPeriod = parse("src/features/assurance/lib/review-period.ts");
const analysisPipeline = load("src/features/assurance/lib/analysis-pipeline.ts", {
  "./analysis": analysis,
  "./cost-evidence": costEvidence,
  "./cost-queries": costQueries,
  "./risk-comparison": riskComparison,
  "./schedule-comparison": scheduleComparison,
  "./wbs-comparison": wbsComparison,
  "./review-period": reviewPeriod,
});

// ---------------------------------------------------------------------------
// Risk: register completeness vs free-text blocker notes
// ---------------------------------------------------------------------------

let observationSeq = 0;
function riskSnapshot(overrides = {}) {
  observationSeq += 1;
  return {
    sourceId: null,
    name: "Risk",
    description: null,
    status: null,
    ratingLabel: null,
    ratingValue: null,
    scaleLabel: null,
    owner: null,
    mitigation: null,
    dueDate: null,
    wbs: null,
    periodLabel: "2026-10-16",
    asOfDate: "2026-10-16",
    excerpt: `risk row ${observationSeq}`,
    sourceRef: {
      documentId: "doc-risk",
      documentTitle: "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx",
      pageNumber: null,
      sectionLabel: "Issue Risk & Change",
      sourceLocation: { sheetName: "Issue Risk & Change", row: observationSeq + 10 },
    },
    reviewDecision: null,
    sourceStatus: null,
    sourceRatingLabel: null,
    sourceRatingValue: null,
    ...overrides,
  };
}

function registerRow(id, status, ratingLabel, overrides = {}) {
  return riskSnapshot({
    sourceId: id,
    name: `${id} register risk`,
    description: `${id} register risk`,
    status,
    ratingLabel,
    scaleLabel: "Priority",
    owner: "Subcontractor PM",
    mitigation: "Weekly control review",
    dueDate: "2026-11-06",
    sourceStatus: status,
    sourceRatingLabel: ratingLabel,
    ...overrides,
  });
}

function blockerNote(overrides = {}) {
  return riskSnapshot({
    sourceId: null,
    name: "Critical Issue / Blocker: material approval pending",
    description: "Critical Issue / Blocker: material approval pending",
    status: null,
    ratingLabel: null,
    scaleLabel: null,
    sourceRef: {
      documentId: "doc-weekly",
      documentTitle: "01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx",
      pageNumber: null,
      sectionLabel: "Weekly Report",
      sourceLocation: { sheetName: "Weekly Report", cellReference: "C7" },
    },
    ...overrides,
  });
}

const coverage = (state = "processed") => ({
  baseline: {
    budget: { domain: "budget", state, total_groups: 1, processed_groups: 1, reason: null },
    schedule: { domain: "schedule", state, total_groups: 1, processed_groups: 1, reason: null },
    progress: { domain: "progress", state, total_groups: 1, processed_groups: 1, reason: null },
    risk: { domain: "risk", state, total_groups: 1, processed_groups: 1, reason: null },
  },
  current: {
    budget: { domain: "budget", state, total_groups: 1, processed_groups: 1, reason: null },
    schedule: { domain: "schedule", state, total_groups: 1, processed_groups: 1, reason: null },
    progress: { domain: "progress", state, total_groups: 1, processed_groups: 1, reason: null },
    risk: { domain: "risk", state, total_groups: 1, processed_groups: 1, reason: null },
  },
});

function assessRisk(snapshots) {
  const comparison = riskComparison.buildRiskComparison({
    previousSnapshots: [],
    currentSnapshots: snapshots,
    identityMappings: [],
    scaleMappings: [],
    previousCoverageComplete: false,
    previousCutoffComplete: false,
    currentCoverageComplete: true,
  });
  const assessment = analysisPipeline.buildRiskAssessment(
    { riskItems: { baselineSnapshots: [] } },
    comparison,
    { current: [], baseline: [] },
    coverage(),
    "2026-10-16",
  );
  return { comparison, assessment };
}

test("a complete register with parenthetical statuses plus status-less blocker notes evaluates cleanly", () => {
  const snapshots = [
    registerRow("R-SB01-001", "Open", "High"),
    registerRow("R-SB01-002", "Open", "Medium"),
    registerRow("R-SB01-003", "Closed (datasheet diterima 29-Okt)", "High"),
    blockerNote(),
    blockerNote({ name: "Critical Issue / Blocker: access to level 3 delayed" }),
  ];

  // A parenthetical note is context on the status, never a second status.
  assert.equal(riskComparison.riskStatusIsOpen("Closed (datasheet diterima 29-Okt)"), false);
  assert.equal(riskComparison.riskStatusIsOpen("Open (menunggu approval)"), true);

  const { comparison, assessment } = assessRisk(snapshots);
  assert.equal(
    comparison.unidentified.length,
    2,
    "blocker notes stay visible as unidentified evidence",
  );
  assert.equal(assessment.hasCurrentEvidence, true, "register completeness ignores blocker notes");
  assert.equal(assessment.openHighCount, 1);
  assert.equal(assessment.openCriticalCount, 0);
});

test("status-less notes alone stay fail-closed even when they carry a risk ID", () => {
  const narrativeOnly = assessRisk([blockerNote(), blockerNote()]);
  assert.equal(narrativeOnly.assessment.hasCurrentEvidence, false);
  assert.equal(narrativeOnly.comparison.unidentified.length, 2);

  const incompleteRegister = assessRisk([
    riskSnapshot({
      sourceId: "R-SB01-009",
      name: "Register row missing status and rating",
      sourceRef: {
        documentId: "doc-risk",
        sectionLabel: "Issue Risk & Change",
        sourceLocation: { sheetName: "Issue Risk & Change", row: 30 },
      },
    }),
  ]);
  assert.equal(
    incompleteRegister.assessment.hasCurrentEvidence,
    false,
    "an identified but incomplete register row still fails closed",
  );
});

// ---------------------------------------------------------------------------
// Budget: committed-vs-baseline (Option B)
// ---------------------------------------------------------------------------

const BASELINE_AMOUNT = 6_852_481_794;
const COMMITTED_AMOUNT = 1_375_170_793;

function baseline(overrides = {}) {
  return {
    id: "baseline-project",
    scopeLevel: "project",
    scopeLabel: null,
    amount: BASELINE_AMOUNT,
    currency: "IDR",
    effectiveDate: "2026-09-18",
    state: "accepted",
    observationId: null,
    sourceDocumentId: "doc-baseline",
    approvalNote: null,
    approvedAt: "2026-09-18T00:00:00.000Z",
    ...overrides,
  };
}

function costObservation(measure, amount, overrides = {}) {
  observationSeq += 1;
  return {
    id: `${measure}-${amount}-${observationSeq}`,
    documentId: "doc-current",
    documentTitle: "02_Kamera_Pengawasan_Subcontractor_Weekly.xlsx",
    measure,
    sourceValue: `Rp ${amount}`,
    normalizedAmount: amount,
    currency: "IDR",
    scopeLevel: "project",
    scopeLabel: null,
    scopeSourceId: null,
    scopeProvenance: null,
    wbsCode: null,
    wbsParentCode: null,
    wbsName: null,
    scopeDescription: null,
    periodLabel: "2026-10-16",
    asOfDate: "2026-10-16",
    statusLabel: null,
    evidenceChunkIndex: 0,
    excerpt: `${measure} Rp ${amount}`,
    pageNumber: 1,
    sectionLabel: "Purchase Request",
    sourceLocation: null,
    ...overrides,
  };
}

function evaluateBudget({ baselineValue = baseline(), eac = [], separateMeasures = [] } = {}) {
  return costEvidence.evaluateProjectBudget({
    baseline: baselineValue,
    baselineObservation: costObservation("approved_baseline", BASELINE_AMOUNT, {
      documentId: "doc-baseline",
      documentTitle: "Baseline RAB",
    }),
    eac: costEvidence.selectReportedEac(eac),
    separateMeasures,
  });
}

test("committed cost below the approved baseline is on track with explicit no-EAC wording", () => {
  const finding = evaluateBudget({
    separateMeasures: [costObservation("committed", COMMITTED_AMOUNT)],
  });

  assert.equal(finding.condition, "on_track");
  assert.equal(finding.severity, "information");
  assert.equal(finding.currentValue.measure, "committed");
  assert.equal(finding.variance.basis, "committed_vs_approved_baseline");
  assert.match(finding.headline, /Committed cost/i);
  assert.match(finding.headline, /EAC not reported/i);
  assert.match(finding.explanation, /committed\/procurement cost/i);
  assert.match(finding.explanation, /No estimate at completion \(EAC\) has been reported/i);
  assert.match(finding.explanation, /not an EAC forecast/i);
  assert.doesNotMatch(finding.explanation, /Kept separate, not compared: Committed cost/i);
});

test("committed overrun uses the existing budget variance thresholds", () => {
  // CONTEXT.md: > 0% through 5% needs attention, above 5% critical.
  const needsAttention = evaluateBudget({
    separateMeasures: [costObservation("committed", Math.round(BASELINE_AMOUNT * 1.03))],
  });
  assert.equal(needsAttention.condition, "needs_attention");
  assert.equal(needsAttention.severity, "high");
  assert.match(needsAttention.headline, /above the approved baseline/i);

  const critical = evaluateBudget({
    separateMeasures: [costObservation("committed", Math.round(BASELINE_AMOUNT * 1.06))],
  });
  assert.equal(critical.condition, "critical");
  assert.equal(critical.severity, "critical");
  assert.match(critical.headline, /exceeds the approved baseline/i);
});

test("a reported EAC still takes precedence over committed cost", () => {
  const finding = evaluateBudget({
    eac: [costObservation("eac", BASELINE_AMOUNT)],
    separateMeasures: [costObservation("committed", Math.round(BASELINE_AMOUNT * 1.2))],
  });

  assert.equal(finding.condition, "on_track");
  assert.equal(finding.currentValue.measure, "eac");
  assert.match(finding.explanation, /reported EAC/i);
  assert.doesNotMatch(finding.explanation, /EAC has been reported/i);
});

test("committed cost cannot stand alone without an approved baseline or a current cost", () => {
  const noBaseline = evaluateBudget({
    baselineValue: null,
    separateMeasures: [costObservation("committed", COMMITTED_AMOUNT)],
  });
  assert.equal(noBaseline.condition, "more_evidence_required");
  assert.equal(noBaseline.variance.reason, "baseline_not_accepted");

  const noCurrentCost = evaluateBudget({ separateMeasures: [] });
  assert.equal(noCurrentCost.condition, "more_evidence_required");
  assert.equal(noCurrentCost.variance.reason, "eac_not_reported");

  const actualOnly = evaluateBudget({
    separateMeasures: [costObservation("actual_to_date", COMMITTED_AMOUNT)],
  });
  assert.equal(actualOnly.condition, "more_evidence_required");
  assert.equal(actualOnly.variance.reason, "eac_not_reported");
});

test("conflicting committed totals stay a review gap instead of picking one", () => {
  const finding = evaluateBudget({
    separateMeasures: [
      costObservation("committed", COMMITTED_AMOUNT),
      costObservation("committed", COMMITTED_AMOUNT + 1),
    ],
  });

  assert.equal(finding.condition, "more_evidence_required");
  assert.equal(finding.variance.reason, "committed_conflicting");
});
