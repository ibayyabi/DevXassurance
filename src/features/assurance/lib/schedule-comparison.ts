import {
  dateDifferenceDays,
  missingFinding,
  severityFor,
  type EvaluatedFinding,
  type MilestoneObservation,
  type ProgressObservation,
  type ReviewCondition,
} from "./analysis";
import { canonicalWbsLabel } from "./wbs-comparison";
import type { WbsMapping } from "./cost-evidence";
import { DEFAULT_PROGRESS_RAG_THRESHOLDS } from "./progress-rag-defaults";

/**
 * A reviewer-accepted statement that a source milestone label is the same
 * milestone as a canonical label, scoped to the project. Structurally identical
 * to a WBS mapping but a distinct namespace: a WBS code and a milestone label
 * that share a string are never grouped together. Only `accepted` mappings are
 * applied; the model never pairs milestones itself (ADR 0004).
 */
export type MilestoneMapping = {
  id: string;
  sourceLabel: string;
  canonicalLabel: string;
  state: "proposed" | "accepted" | "rejected";
  proposedByModel: boolean;
  note: string | null;
  acceptedBy: string | null;
  acceptedAt: string | null;
};

/**
 * The canonical label a source milestone label compares under. Identical labels
 * match directly, so an unmapped label is its own canonical. A differing label
 * is grouped with another only through a reviewer-accepted mapping.
 */
export function canonicalMilestoneLabel(
  label: string | null,
  mappings: readonly MilestoneMapping[],
): string | null {
  if (label === null) return null;
  const accepted = mappings.find(
    (mapping) => mapping.state === "accepted" && mapping.sourceLabel === label,
  );
  return accepted ? accepted.canonicalLabel : label;
}

export type MilestoneGapReason = "forecast_not_reported" | "baseline_not_reported";

export type MilestoneComparison = {
  canonicalLabel: string;
  scopeLevel: "project" | "wbs" | "unknown";
  scopeLabel: string | null;
  condition: ReviewCondition;
  delayDays: number | null;
  baseline: MilestoneObservation | null;
  current: MilestoneObservation | null;
  gapReason: MilestoneGapReason | null;
};

function groupByCanonical(
  milestones: readonly MilestoneObservation[],
  mappings: readonly MilestoneMapping[],
  wbsMappings: readonly WbsMapping[],
  role: "baseline" | "current",
): Map<string, MilestoneObservation> {
  const grouped = new Map<string, MilestoneObservation>();
  milestones.forEach((milestone, index) => {
    const canonical = canonicalMilestoneLabel(milestone.label, mappings) as string;
    const canonicalScope = milestone.scopeLevel === "wbs"
      ? canonicalWbsLabel(milestone.scopeLabel, wbsMappings)
      : milestone.scopeLevel === "project" ? "project" : null;
    const key = canonicalScope
      ? `${milestone.scopeLevel}\0${canonicalScope}\0${canonical}`
      : `unscoped\0${role}\0${milestone.sourceRef?.observationId ?? index}`;
    const existing = grouped.get(key);
    if (existing && !(milestone.date !== null && existing.date === null)) return;
    grouped.set(key, milestone);
  });
  return grouped;
}

/**
 * One schedule comparison per milestone that can be matched: a baseline date
 * against a reported forecast date for the same milestone, grouped by the
 * reviewer-accepted canonical label. A milestone with a baseline date but no
 * reported forecast (or the reverse) is a schedule evidence gap — never a
 * comparison across differing milestone labels. Dates are compared with the
 * agreed thresholds: 0 days late is on track, 1–14 needs attention, > 14
 * critical.
 */
export function buildMilestoneComparisons(input: {
  baselineMilestones: readonly MilestoneObservation[];
  currentMilestones: readonly MilestoneObservation[];
  mappings: readonly MilestoneMapping[];
  wbsMappings?: readonly WbsMapping[];
}): MilestoneComparison[] {
  const wbsMappings = input.wbsMappings ?? [];
  const baseline = groupByCanonical(input.baselineMilestones, input.mappings, wbsMappings, "baseline");
  const current = groupByCanonical(input.currentMilestones, input.mappings, wbsMappings, "current");
  const canonicals = new Set([...baseline.keys(), ...current.keys()]);
  return [...canonicals]
    .sort((first, second) => first.localeCompare(second))
    .map((key) => {
      const baselineObservation = baseline.get(key) ?? null;
      const currentObservation = current.get(key) ?? null;
      const canonicalLabel = canonicalMilestoneLabel(
        baselineObservation?.label ?? currentObservation?.label ?? null,
        input.mappings,
      ) ?? "";
      const scopeLevel = baselineObservation?.scopeLevel ?? currentObservation?.scopeLevel ?? "unknown";
      const sourceScopeLabel = baselineObservation?.scopeLabel ?? currentObservation?.scopeLabel ?? null;
      const scopeLabel = scopeLevel === "wbs"
        ? canonicalWbsLabel(sourceScopeLabel, wbsMappings)
        : null;
      const delayDays = dateDifferenceDays(
        baselineObservation?.date ?? null,
        currentObservation?.date ?? null,
      );

      if (delayDays === null) {
        return {
          canonicalLabel,
          scopeLevel,
          scopeLabel,
          condition: "more_evidence_required" as const,
          delayDays: null,
          baseline: baselineObservation,
          current: currentObservation,
          gapReason: currentObservation?.date
            ? ("baseline_not_reported" as const)
            : ("forecast_not_reported" as const),
        };
      }

      const condition: ReviewCondition =
        delayDays > 14 ? "critical" : delayDays > 0 ? "needs_attention" : "on_track";
      return {
        canonicalLabel,
        scopeLevel,
        scopeLabel,
        condition,
        delayDays,
        baseline: baselineObservation,
        current: currentObservation,
        gapReason: null,
      };
    });
}

/**
 * The single Schedule finding for the review: the worst comparable milestone
 * delay against the agreed thresholds, or a named evidence gap when no
 * milestone has both a baseline and a reported forecast date.
 *
 * When no comparable milestone date exists but an approved project progress
 * rule assessed a computed S-Curve condition, that condition assesses the
 * domain instead: the review then states transparently that per-milestone
 * forecast finish dates were not reported. Neither source leaves the finding
 * at `more_evidence_required`.
 */
export function buildScheduleFinding(
  comparisons: readonly MilestoneComparison[],
  scheduleConfidence: number | null,
  progressStatuses: readonly ProgressComputedStatus[] = [],
): EvaluatedFinding {
  const comparable = comparisons.filter(
    (comparison): comparison is MilestoneComparison & { delayDays: number } =>
      comparison.delayDays !== null,
  );

  if (comparable.length === 0) {
    // Only an approved project rule (never the system default) and a computed
    // condition can assess the domain. A threshold default is not an approval,
    // so without one the finding stays an evidence gap.
    type AssessedProgress = ProgressComputedStatus & {
      condition: "on_track" | "needs_attention" | "critical";
      variancePercentPoints: number;
    };
    const assessed = progressStatuses.filter(
      (status): status is AssessedProgress =>
        status.condition !== "unassessed" &&
        typeof status.variancePercentPoints === "number" &&
        status.thresholdSource === "project_rule" &&
        Boolean(status.ruleVersion),
    );
    if (assessed.length) {
      const severityRank: Record<AssessedProgress["condition"], number> = {
        on_track: 0,
        needs_attention: 1,
        critical: 2,
      };
      const worst = assessed.reduce((current, candidate) =>
        severityRank[candidate.condition] > severityRank[current.condition] ? candidate : current,
      );
      const scope = worst.scopeLevel === "wbs" && worst.scopeLabel
        ? `WBS ${worst.scopeLabel}`
        : worst.scopeLevel === "project"
          ? "project"
          : "the reported scope";
      const varianceText = `${Math.abs(worst.variancePercentPoints)} percentage point${
        Math.abs(worst.variancePercentPoints) === 1 ? "" : "s"
      } ${worst.variancePercentPoints < 0 ? "below" : "above"} plan`;
      return {
        domain: "schedule",
        condition: worst.condition,
        severity: severityFor(worst.condition),
        headline:
          worst.condition === "on_track"
            ? "Approved progress S-Curve is on track"
            : `Approved progress S-Curve is ${
                worst.condition === "critical" ? "critically behind plan" : "behind plan"
              }`,
        explanation: `Per-milestone forecast finish dates were not reported, so the Schedule condition follows the approved progress rule ${
          worst.ruleVersion
        }: actual progress is ${varianceText} for ${scope}.`,
        baselineValue: {
          measure: "planned_progress_percent",
          percent: worst.planned?.percent ?? null,
          period_label: worst.planned?.periodLabel ?? null,
          as_of_date: worst.asOfDate,
          scope_level: worst.scopeLevel,
          scope_label: worst.scopeLabel,
          rule_version: worst.ruleVersion,
        },
        currentValue: {
          measure: "actual_progress_percent",
          percent: worst.actual?.percent ?? null,
          period_label: worst.actual?.periodLabel ?? null,
          as_of_date: worst.asOfDate,
          scope_level: worst.scopeLevel,
          scope_label: worst.scopeLabel,
          rule_version: worst.ruleVersion,
        },
        variance: { variance_percent_points: worst.variancePercentPoints },
        requiredEvidence: [],
        sourceExcerpts: [
          ...(worst.planned?.excerpt
            ? [{ ...(worst.planned.sourceRef ?? {}), role: "baseline" as const, excerpt: worst.planned.excerpt.slice(0, 500) }]
            : []),
          ...(worst.actual?.excerpt
            ? [{ ...(worst.actual.sourceRef ?? {}), role: "current" as const, excerpt: worst.actual.excerpt.slice(0, 500) }]
            : []),
        ],
        confidence: scheduleConfidence,
      };
    }
    const gapLabels = comparisons.map((comparison) =>
      comparison.scopeLabel
        ? `${comparison.canonicalLabel} (WBS ${comparison.scopeLabel})`
        : comparison.canonicalLabel,
    );
    const explanation = gapLabels.length
      ? `No milestone has both an approved baseline date and a reported forecast date in the same scope. Awaiting comparable dates for: ${gapLabels.join(", ")}.`
      : "At least one milestone needs both an approved baseline date and a reported forecast date.";
    return missingFinding(
      "schedule",
      "Schedule comparison needs more evidence",
      explanation,
      ["Approved milestone date", "Reported milestone forecast date"],
      [],
      scheduleConfidence,
    );
  }

  const worst = comparable.reduce((current, candidate) =>
    candidate.delayDays > current.delayDays ? candidate : current,
  );
  const condition = worst.condition;

  return {
    domain: "schedule",
    condition,
    severity: severityFor(condition),
    headline:
      condition === "on_track"
        ? "Compared milestones are on or ahead of baseline"
        : `${worst.canonicalLabel} is forecast ${worst.delayDays} day${worst.delayDays === 1 ? "" : "s"} late`,
    explanation: `${comparable.length} milestone${comparable.length === 1 ? " was" : "s were"} compared by matching label and scope. The largest forecast delay is ${worst.delayDays} calendar day${worst.delayDays === 1 ? "" : "s"} on ${worst.canonicalLabel}.`,
    baselineValue: {
      milestone: worst.canonicalLabel,
      scope_level: worst.scopeLevel,
      scope_label: worst.scopeLabel,
      date: worst.baseline?.date ?? null,
      period_label: worst.baseline?.periodLabel ?? null,
      as_of_date: worst.baseline?.asOfDate ?? null,
    },
    currentValue: {
      milestone: worst.canonicalLabel,
      scope_level: worst.scopeLevel,
      scope_label: worst.scopeLabel,
      date: worst.current?.date ?? null,
      period_label: worst.current?.periodLabel ?? null,
      as_of_date: worst.current?.asOfDate ?? null,
    },
    variance: { delay_days: worst.delayDays },
    requiredEvidence: [],
    sourceExcerpts: [
      ...(worst.baseline?.excerpt
        ? [{ ...(worst.baseline.sourceRef ?? {}), role: "baseline" as const, excerpt: worst.baseline.excerpt.slice(0, 500) }]
        : []),
      ...(worst.current?.excerpt
        ? [{ ...(worst.current.sourceRef ?? {}), role: "current" as const, excerpt: worst.current.excerpt.slice(0, 500) }]
        : []),
    ],
    confidence: scheduleConfidence,
  };
}

/** Distinct source milestone labels a reviewer can map, from both evidence groups. */
export function milestoneSourceLabels(input: {
  baselineMilestones: readonly MilestoneObservation[];
  currentMilestones: readonly MilestoneObservation[];
}): string[] {
  return [
    ...new Set(
      [...input.baselineMilestones, ...input.currentMilestones].map((milestone) => milestone.label),
    ),
  ].sort((first, second) => first.localeCompare(second));
}

export type ProgressComparisonGapReason =
  | "current_cutoff_unknown"
  | "current_cutoff_mismatch"
  | "snapshot_cutoff_unknown"
  | "snapshot_not_earlier"
  | "conflicting_observations";

export type ProgressComparisonGap = {
  reason: ProgressComparisonGapReason;
  observation: ProgressObservation;
};

export type ProgressScopeResult = {
  scopeLevel: "project" | "wbs" | "unknown";
  scopeLabel: string | null;
  measureKind: ProgressObservation["measureKind"];
  current: ProgressObservation | null;
  prior: ProgressObservation | null;
  baseline: ProgressObservation | null;
  deltaPercentPoints: number | null;
  deltaGapReason:
    | "no_current"
    | "current_cutoff_unknown"
    | "current_cutoff_mismatch"
    | "no_prior_snapshot"
    | "unproven_measure_kind"
    | "uncomparable_scope"
    | "unproven_measurement_basis"
    | "measurement_basis_mismatch"
    | "conflicting_observations"
    | null;
  gaps: ProgressComparisonGap[];
};

function progressKind(observation: ProgressObservation): "planned" | "actual" | "unspecified" {
  return observation.measureKind === "actual" || observation.measureKind === "planned"
    ? observation.measureKind
    : "unspecified";
}

/**
 * Project-scoped percentages reported by more than one document on the same
 * dated cut-off are separate reported totals (each workbook reports its own
 * work package), not one conflicting value. Splitting is allowed only when at
 * least two distinct documents report the same measure kind on that same
 * cut-off; a single document's two differing totals remain a conflict.
 */
function projectDocumentSplitGroups(
  observations: readonly ProgressObservation[],
): ReadonlySet<string> {
  const documents = new Map<string, Set<string>>();
  observations.forEach((observation) => {
    if (observation.scopeLevel !== "project" || !observation.asOfDate) return;
    const documentId = observation.sourceRef?.documentId;
    if (!documentId) return;
    const group = `${observation.asOfDate}::${progressKind(observation)}`;
    const ids = documents.get(group) ?? new Set<string>();
    ids.add(documentId);
    documents.set(group, ids);
  });
  return new Set(
    [...documents].filter(([, ids]) => ids.size > 1).map(([group]) => group),
  );
}

function projectDocumentScope(
  observation: ProgressObservation,
  kind: ProgressObservation["measureKind"],
  splitGroups: ReadonlySet<string>,
): { documentId: string; key: string; label: string } | null {
  if (observation.scopeLevel !== "project" || !observation.asOfDate) return null;
  const documentId = observation.sourceRef?.documentId;
  if (!documentId || !splitGroups.has(`${observation.asOfDate}::${kind}`)) return null;
  const title = observation.sourceRef?.documentTitle?.trim();
  return {
    documentId,
    key: `project::doc:${documentId}::${kind}`,
    // ponytail: scope label is the source document title; upgrade to an
    // explicit subsystem label when that concept exists in the domain.
    label: title || `Dokumen ${documentId.slice(0, 8)}`,
  };
}

function progressScopeKey(
  observation: ProgressObservation,
  wbsMappings: readonly WbsMapping[],
  index: number,
  splitGroups: ReadonlySet<string>,
): { key: string; label: string | null; documentId: string | null } {
  const kind = progressKind(observation);
  if (observation.scopeLevel === "project") {
    const documentScope = projectDocumentScope(observation, kind, splitGroups);
    return documentScope
      ? { key: documentScope.key, label: documentScope.label, documentId: documentScope.documentId }
      : { key: `project::${kind}`, label: null, documentId: null };
  }
  if (observation.scopeLevel === "unknown") {
    return {
      key: `unknown::${observation.role}::${observation.sourceRef?.observationId ?? index}`,
      label: null,
      documentId: null,
    };
  }
  if (!observation.scopeLabel) {
    return {
      key: `unlabeled-wbs::${observation.role}::${observation.sourceRef?.observationId ?? index}`,
      label: null,
      documentId: null,
    };
  }
  const canonical = canonicalWbsLabel(observation.scopeLabel, wbsMappings);
  return canonical
    ? { key: `wbs::${canonical}::${kind}`, label: canonical, documentId: null }
    : {
        key: `unmapped-wbs::${observation.role}::${observation.sourceRef?.observationId ?? index}`,
        label: null,
        documentId: null,
      };
}

type ProgressScopeEntry = {
  scopeLevel: "project" | "wbs" | "unknown";
  scopeLabel: string | null;
  measureKind: ProgressObservation["measureKind"];
  currentCandidates: ProgressObservation[];
  snapshots: ProgressObservation[];
  approvedBaselines: ProgressObservation[];
};

function addProgressCandidate(
  scopes: Map<string, ProgressScopeEntry>,
  observation: ProgressObservation,
  key: string,
  label: string | null,
  cutoffDate: string | null,
): void {
  const kind = observation.measureKind === "planned" || observation.measureKind === "actual"
    ? observation.measureKind
    : "unspecified";
  const entry = scopes.get(key) ?? {
    scopeLevel: observation.scopeLevel,
    scopeLabel: label,
    measureKind: kind,
    currentCandidates: [],
    snapshots: [],
    approvedBaselines: [],
  };
  if (observation.role === "baseline") {
    entry.approvedBaselines.push(observation);
  } else if (
    cutoffDate &&
    observation.asOfDate &&
    observation.asOfDate < cutoffDate
  ) {
    entry.snapshots.push(observation);
  } else {
    entry.currentCandidates.push(observation);
  }
  scopes.set(key, entry);
}

function hasConflictingPercentages(observations: readonly ProgressObservation[]): boolean {
  return new Set(observations.map((observation) => observation.percent)).size > 1;
}

/**
 * Progress stays source-reported and per scope/measurement kind. Earlier
 * dated current-role observations are snapshots; baseline-role evidence stays
 * in its separate approved-baseline slot regardless of date. A delta needs a
 * source-backed earlier snapshot and comparable percentage measurement basis.
 * Unknown or conflicting evidence is returned as a cited gap, never chosen.
 */
export function buildProgressComparison(input: {
  observations: readonly ProgressObservation[];
  wbsMappings: readonly WbsMapping[];
  cutoffDate?: string | null;
}): ProgressScopeResult[] {
  const scopes = new Map<string, ProgressScopeEntry>();
  const splitGroups = projectDocumentSplitGroups(input.observations);
  input.observations.forEach((observation, index) => {
    const { key, label } = progressScopeKey(observation, input.wbsMappings, index, splitGroups);
    addProgressCandidate(scopes, observation, key, label, input.cutoffDate ?? null);
  });

  return [...scopes.values()]
    .sort((first, second) => {
      const order = { project: 0, wbs: 1, unknown: 2 };
      return order[first.scopeLevel] - order[second.scopeLevel] ||
        (first.scopeLabel ?? "").localeCompare(second.scopeLabel ?? "") ||
        first.measureKind.localeCompare(second.measureKind);
    })
    .map((entry) => {
      const gaps: ProgressComparisonGap[] = [];
      const cutoffDate = input.cutoffDate ?? null;
      const matchingCurrent = cutoffDate
        ? entry.currentCandidates.filter((observation) => observation.asOfDate === cutoffDate)
        : entry.currentCandidates;
      const currentOutsideCutoff = cutoffDate
        ? entry.currentCandidates.filter((observation) => observation.asOfDate !== cutoffDate)
        : [];
      gaps.push(...currentOutsideCutoff.map((observation) => ({
        reason: observation.asOfDate ? "current_cutoff_mismatch" as const : "current_cutoff_unknown" as const,
        observation,
      })));

      const currentConflict = hasConflictingPercentages(matchingCurrent);
      if (currentConflict) {
        gaps.push(...matchingCurrent.map((observation) => ({
          reason: "conflicting_observations" as const,
          observation,
        })));
      }
      const current = matchingCurrent.length && !currentConflict
        ? matchingCurrent[0]
        : !cutoffDate && entry.currentCandidates.length === 1
          ? entry.currentCandidates[0]
          : null;
      if (!cutoffDate && entry.currentCandidates.length > 1 && !currentConflict) {
        gaps.push(...entry.currentCandidates.map((observation) => ({
          reason: "conflicting_observations" as const,
          observation,
        })));
      }
      if (cutoffDate && matchingCurrent.length === 0 && !currentOutsideCutoff.length && entry.currentCandidates.length) {
        gaps.push(...entry.currentCandidates.map((observation) => ({
          reason: observation.asOfDate ? "current_cutoff_mismatch" as const : "current_cutoff_unknown" as const,
          observation,
        })));
      }
      const baselineConflict = hasConflictingPercentages(entry.approvedBaselines);
      if (baselineConflict) {
        gaps.push(...entry.approvedBaselines.map((observation) => ({
          reason: "conflicting_observations" as const,
          observation,
        })));
      }
      const baseline = entry.approvedBaselines.length && !baselineConflict
        ? entry.approvedBaselines[0]
        : null;

      let prior: ProgressObservation | null = null;
      let priorConflict = false;
      const snapshotCutoff = current ? current.asOfDate : cutoffDate;
      if (snapshotCutoff) {
        const earlier = entry.snapshots.filter(
          (observation) => observation.asOfDate && observation.asOfDate < snapshotCutoff,
        );
        const latestDate = earlier.reduce<string | null>(
          (latest, observation) => !latest || observation.asOfDate! > latest
            ? observation.asOfDate
            : latest,
          null,
        );
        const latest = latestDate
          ? earlier.filter((observation) => observation.asOfDate === latestDate)
          : [];
        priorConflict = hasConflictingPercentages(latest);
        if (priorConflict) {
          gaps.push(...latest.map((observation) => ({
            reason: "conflicting_observations" as const,
            observation,
          })));
        } else if (latest.length) {
          prior = latest[0];
        }
        gaps.push(...entry.snapshots
          .filter((observation) => !observation.asOfDate)
          .map((observation) => ({ reason: "snapshot_cutoff_unknown" as const, observation })));
        gaps.push(...entry.snapshots
          .filter((observation) => observation.asOfDate && observation.asOfDate >= snapshotCutoff)
          .map((observation) => ({ reason: "snapshot_not_earlier" as const, observation })));
      } else {
        gaps.push(...entry.snapshots.map((observation) => ({
          reason: "snapshot_cutoff_unknown" as const,
          observation,
        })));
      }

      const comparableScope = entry.scopeLevel === "project" ||
        (entry.scopeLevel === "wbs" && entry.scopeLabel !== null);
      const deltaGapReason: ProgressScopeResult["deltaGapReason"] =
        currentConflict || priorConflict
          ? "conflicting_observations"
          : cutoffDate && currentOutsideCutoff.some((observation) => !observation.asOfDate)
            ? "current_cutoff_unknown"
            : cutoffDate && currentOutsideCutoff.length
              ? "current_cutoff_mismatch"
              : !current
                ? "no_current"
                : entry.measureKind === "unspecified"
                  ? "unproven_measure_kind"
                  : !cutoffDate || !current.asOfDate
                    ? "current_cutoff_unknown"
                  : !comparableScope
                    ? "uncomparable_scope"
                    : !prior || !prior.asOfDate || prior.asOfDate >= current.asOfDate
                      ? "no_prior_snapshot"
                      : !current.periodBasis || !prior.periodBasis
                        ? "unproven_measurement_basis"
                        : current.periodBasis !== prior.periodBasis
                          ? "measurement_basis_mismatch"
                          : null;
      const deltaPercentPoints = deltaGapReason === null &&
        current?.percent !== null &&
        current?.percent !== undefined &&
        prior?.percent !== null &&
        prior?.percent !== undefined
          ? current.percent - prior.percent
          : null;
      return {
        scopeLevel: entry.scopeLevel,
        scopeLabel: entry.scopeLabel,
        measureKind: entry.measureKind,
        current,
        prior,
        baseline,
        deltaPercentPoints,
        deltaGapReason,
        gaps,
      };
    });
}

export type ProgressRagRule = {
  rule_version: string;
  thresholds: Record<string, unknown>;
  note: string | null;
  approved_by: string | null;
  approved_at: string | null;
};

export type ProgressComputedStatus = {
  scopeLevel: "project" | "wbs" | "unknown";
  scopeLabel: string | null;
  asOfDate: string | null;
  periodLabel: string | null;
  planned: ProgressObservation | null;
  actual: ProgressObservation | null;
  variancePercentPoints: number | null;
  condition: "on_track" | "needs_attention" | "critical" | "unassessed";
  ruleVersion: string | null;
  /** Where the thresholds came from. A system default is never a project approval. */
  thresholdSource: "project_rule" | "system_default";
  reason:
    /** Kept for pinned historical snapshots; new computations use the default instead. */
    | "no_approved_rule"
    | "invalid_rule"
    | "unknown_scope"
    | "cutoff_unknown"
    | "cutoff_mismatch"
    | "unproven_measure_kind"
    | "missing_planned_or_actual"
    | "unproven_period"
    | "period_mismatch"
    | "unproven_measurement_basis"
    | "measurement_basis_mismatch"
    | "conflicting_observations"
    | null;
};

type ProgressStatusEntry = {
  scopeLevel: "project" | "wbs" | "unknown";
  scopeLabel: string | null;
  asOfDate: string | null;
  periodLabel: string | null;
  planned: ProgressObservation[];
  actual: ProgressObservation[];
  unspecified: ProgressObservation[];
};

function sameProgressVarianceFormulaRow(
  planned: ProgressObservation,
  actual: ProgressObservation,
): boolean {
  const plannedRef = planned.sourceRef;
  const actualRef = actual.sourceRef;
  const plannedRow = plannedRef?.sourceLocation;
  const actualRow = actualRef?.sourceLocation;
  const plannedCell = plannedRef?.valueSourceLocation;
  const actualCell = actualRef?.valueSourceLocation;
  return Boolean(
    plannedRef &&
      actualRef &&
      plannedRef.documentId === actualRef.documentId &&
      plannedRef.sourceContentHash &&
      plannedRef.sourceContentHash === actualRef.sourceContentHash &&
      plannedRow?.kind === "xlsx" &&
      actualRow?.kind === "xlsx" &&
      typeof plannedRow.sheetName === "string" &&
      plannedRow.sheetName === actualRow.sheetName &&
      typeof plannedRow.rowStart === "number" &&
      plannedRow.rowStart === plannedRow.rowEnd &&
      plannedRow.rowStart === actualRow.rowStart &&
      plannedRow.rowStart === actualRow.rowEnd &&
      plannedCell?.kind === "xlsx" &&
      actualCell?.kind === "xlsx" &&
      plannedCell.sheetName === plannedRow.sheetName &&
      actualCell.sheetName === plannedRow.sheetName &&
      plannedCell.rowStart === plannedRow.rowStart &&
      plannedCell.rowEnd === plannedRow.rowStart &&
      actualCell.rowStart === plannedRow.rowStart &&
      actualCell.rowEnd === plannedRow.rowStart &&
      typeof plannedCell.cellRangeStart === "string" &&
      plannedCell.cellRangeStart === plannedCell.cellRangeEnd &&
      typeof actualCell.cellRangeStart === "string" &&
      actualCell.cellRangeStart === actualCell.cellRangeEnd &&
      plannedCell.cellRangeStart !== actualCell.cellRangeStart,
  );
}

/** Case/whitespace-insensitive identity for the same reported subsystem. */
function normalizedScopeLabel(label: string): string {
  return label.normalize("NFKC").toLocaleLowerCase().replace(/\s+/gu, " ").trim();
}

/**
 * A subsystem already shown with a period-dated observation at the selected
 * cut-off must not also produce a second, phantom row whose period label is
 * missing (rendered as "Periode tidak tercatat"). Suppress only that duplicate;
 * a subsystem with no dated observation keeps its undated row.
 */
function dedupeUndatedWbsStatuses(
  statuses: ProgressComputedStatus[],
  cutoffDate: string | null,
): ProgressComputedStatus[] {
  const datedLabels = new Set(
    statuses
      .filter(
        (status) =>
          status.scopeLevel === "wbs" &&
          status.scopeLabel &&
          status.periodLabel &&
          (!cutoffDate || status.asOfDate === cutoffDate),
      )
      .map((status) => normalizedScopeLabel(status.scopeLabel as string)),
  );
  if (datedLabels.size === 0) return statuses;
  return statuses.filter(
    (status) =>
      !(
        status.scopeLevel === "wbs" &&
        status.scopeLabel &&
        !status.periodLabel &&
        (!cutoffDate || status.asOfDate === cutoffDate) &&
        datedLabels.has(normalizedScopeLabel(status.scopeLabel))
      ),
  );
}

/**
 * Computed progress RAG is an actual-minus-planned variance for one proven
 * scope, exact current cut-off, equal source period labels, and matching proven
 * measurement bases. Thresholds come from the approved project rule when one
 * applies, otherwise from the documented system default (-5 / -10 pp). The
 * default is not an approval: missing evidence still leaves the status
 * unassessed with its reason, and `progress_rag_rule` stays null.
 */
export function buildProgressComputedStatuses(input: {
  observations: readonly ProgressObservation[];
  wbsMappings: readonly WbsMapping[];
  cutoffDate: string | null;
  rule: ProgressRagRule | null;
}): ProgressComputedStatus[] {
  const rule = input.rule;
  const thresholds = rule?.thresholds;
  const amberBelow = rule === null
    ? DEFAULT_PROGRESS_RAG_THRESHOLDS.amberBelowPp
    : thresholds?.amber_below_pp;
  const redBelow = rule === null
    ? DEFAULT_PROGRESS_RAG_THRESHOLDS.redBelowPp
    : thresholds?.red_below_pp;
  const hasApproval = rule !== null &&
    typeof rule.rule_version === "string" &&
    rule.rule_version.trim().length > 0 &&
    typeof rule.approved_by === "string" &&
    rule.approved_by.trim().length > 0 &&
    typeof rule.approved_at === "string" &&
    rule.approved_at.trim().length > 0;
  const validRule = rule === null || (
    hasApproval &&
    typeof amberBelow === "number" && Number.isFinite(amberBelow) &&
    amberBelow >= -100 && amberBelow <= 100 &&
    typeof redBelow === "number" && Number.isFinite(redBelow) &&
    redBelow >= -100 && redBelow <= 100 && redBelow < amberBelow
  );
  const entries = new Map<string, ProgressStatusEntry>();
  const splitGroups = projectDocumentSplitGroups(input.observations);
  input.observations.forEach((observation, index) => {
    if (observation.role !== "current") return;
    const scope = progressScopeKey(observation, input.wbsMappings, index, splitGroups);
    const scopeKey = observation.scopeLevel === "project"
      ? scope.documentId
        ? `project::doc:${scope.documentId}`
        : "project"
      : observation.scopeLevel === "wbs" && scope.label
        ? `wbs::${scope.label}`
        : `unknown::${observation.role}::${observation.sourceRef?.observationId ?? index}`;
    const dateKey = observation.asOfDate ??
      `unknown::${observation.sourceRef?.observationId ?? index}`;
    const key = `${scopeKey}::${dateKey}`;
    const entry = entries.get(key) ?? {
      scopeLevel: observation.scopeLevel,
      scopeLabel: scope.label,
      asOfDate: observation.asOfDate,
      periodLabel: observation.periodLabel,
      planned: [],
      actual: [],
      unspecified: [],
    };
    if (observation.measureKind === "planned") entry.planned.push(observation);
    else if (observation.measureKind === "actual") entry.actual.push(observation);
    else entry.unspecified.push(observation);
    entries.set(key, entry);
  });

  const statuses = [...entries.values()].map((entry): ProgressComputedStatus => {
    const plannedConflict = entry.planned.length > 1;
    const actualConflict = entry.actual.length > 1;
    const planned = entry.planned.length === 1 ? entry.planned[0] : null;
    const actual = entry.actual.length === 1 ? entry.actual[0] : null;
    const basisPairProven = Boolean(
      planned?.periodBasis &&
      actual?.periodBasis &&
      planned.periodBasis === actual.periodBasis &&
      (planned.periodBasis !== "paired_variance_formula" ||
        sameProgressVarianceFormulaRow(planned, actual)),
    );
    const periodComparable = Boolean(
      planned?.periodLabel &&
      actual?.periodLabel &&
      planned.periodLabel === actual.periodLabel &&
      basisPairProven,
    );
    const variancePercentPoints =
      periodComparable &&
      planned?.percent !== null && planned?.percent !== undefined &&
      actual?.percent !== null && actual?.percent !== undefined
        ? actual.percent - planned.percent
        : null;
    const reason: ProgressComputedStatus["reason"] =
      rule !== null && !validRule
        ? "invalid_rule"
        : entry.scopeLevel === "unknown" ||
              (entry.scopeLevel === "wbs" && !entry.scopeLabel)
            ? "unknown_scope"
            : !entry.asOfDate || !input.cutoffDate
              ? "cutoff_unknown"
              : entry.asOfDate !== input.cutoffDate
                ? "cutoff_mismatch"
                : plannedConflict || actualConflict
                  ? "conflicting_observations"
                  : !planned || !actual
                    ? entry.unspecified.length
                      ? "unproven_measure_kind"
                      : "missing_planned_or_actual"
                    : !planned.periodLabel || !actual.periodLabel
                      ? "unproven_period"
                      : planned.periodLabel !== actual.periodLabel
                        ? "period_mismatch"
                        : !planned.periodBasis || !actual.periodBasis
                          ? "unproven_measurement_basis"
                          : planned.periodBasis !== actual.periodBasis
                            ? "measurement_basis_mismatch"
                            : !basisPairProven
                              ? "unproven_measurement_basis"
                              : null;
    const condition = reason || variancePercentPoints === null
      ? "unassessed"
      : variancePercentPoints < (redBelow as number)
        ? "critical"
        : variancePercentPoints < (amberBelow as number)
          ? "needs_attention"
          : "on_track";
    return {
      scopeLevel: entry.scopeLevel,
      scopeLabel: entry.scopeLabel,
      asOfDate: entry.asOfDate,
      periodLabel: planned && actual && planned.periodLabel !== actual.periodLabel
        ? null
        : planned?.periodLabel ?? actual?.periodLabel ?? entry.periodLabel,
      planned,
      actual,
      variancePercentPoints,
      condition,
      ruleVersion: rule?.rule_version ?? null,
      thresholdSource: rule === null ? "system_default" : "project_rule",
      reason,
    };
  });
  return dedupeUndatedWbsStatuses(statuses, input.cutoffDate);
}
