import { requireProjectMembership } from "@/features/projects/lib/queries";
import {
  healthDimensions,
  type ActionPriority,
  type AlertSeverity,
  type HealthDimension,
  type HealthStatus,
} from "@/features/dashboard/lib/constants";

export type SnapshotValueSource = {
  documentId: string;
  documentTitle: string | null;
  location: string | null;
};

export type RiskPriorityClass = "critical" | "high" | "other" | "unknown";

export type SnapshotRiskRow = {
  key: string;
  riskId: string | null;
  label: string;
  rating: string | null;
  ratingClass: RiskPriorityClass;
  status: string | null;
  owner: string | null;
  dueDate: string | null;
  changeType: string | null;
  documentTitle: string | null;
  /** Register namespace (WBS/package), so two local `R-001` rows stay distinguishable. */
  wbs: string | null;
  /** True for a current risk with no stable canonical ID. */
  unidentified: boolean;
};

/** Mirrors the assurance rating classification without importing it into this read model. */
export function riskPriorityClass(label: string | null): RiskPriorityClass {
  if (!label) return "unknown";
  const normalized = label.toLocaleLowerCase();
  if (/\b(?:not|non|below)\s+(?:high|critical)\b/iu.test(normalized)) return "other";
  if (/\b(?:critical|extreme|very high|kritis|sangat tinggi)\b/iu.test(normalized)) return "critical";
  if (/\b(?:high|tinggi)\b/iu.test(normalized)) return "high";
  if (/\b(?:medium|moderate|low|sedang|rendah)\b/iu.test(normalized)) return "other";
  return "unknown";
}

/** Live automatic-assessment snapshot for one cut-off, read through RLS. */
export type AutomaticSnapshotState = {
  cutoff: string | null;
  status: string;
  pending: boolean;
  snapshot: {
    id: string;
    cutoff: string;
    generation: number;
    status: "partial" | "complete" | "failed" | "stale";
    attemptId: string;
    fingerprint: string;
    findings: {
      domain: string;
      condition: string;
      headline: string;
      explanation: string | null;
      severity: string | null;
      baselineValue?: {
        amount?: number | null;
        currency?: string | null;
        measure?: string | null;
        effective_date?: string | null;
      } | null;
      currentValue?: {
        amount?: number | null;
        currency?: string | null;
        measure?: string | null;
        as_of_date?: string | null;
      } | null;
      variance?: {
        basis?: string | null;
        amount?: number | null;
        percent?: number | null;
        comparable?: boolean | null;
      } | null;
    }[];
    /** Planned/actual reported progress per document scope for this cut-off. */
    progress: {
      scopeLevel: "project" | "wbs" | "unknown";
      scopeLabel: string | null;
      documentId: string | null;
      documentTitle: string | null;
      asOfDate: string | null;
      periodLabel: string | null;
      plannedPercent: number | null;
      actualPercent: number | null;
      priorActualPercent: number | null;
      deltaActualPercentPoints: number | null;
      priorCutoff: string | null;
      variancePercentPoints: number | null;
      condition: string;
      reason: string | null;
      sourceRagLabel: string | null;
      sourceRagFreshness: string | null;
      /** Source RAG claims for the same document and scope stated for another date. Context only. */
      otherDateRagClaims: { label: string; asOfDate: string | null }[];
      /** Evidence behind the planned and actual values; each side keeps its own document. */
      plannedSource: SnapshotValueSource | null;
      actualSource: SnapshotValueSource | null;
    }[];
    budgetSummary: {
      baselineItems: {
        documentTitle: string | null;
        measure: string;
        scopeLabel: string | null;
        amount: number | null;
        currency: string | null;
        sourceValue: string;
      }[];
      currentObservationCount: number;
      currencies: string[];
    } | null;
    milestoneSummary: {
      total: number;
      onTrack: number;
      delayed: number;
      unassessed: number;
      maxDelayDays: number | null;
      items: {
        label: string;
        baselineDate: string | null;
        currentDate: string | null;
        delayDays: number | null;
        condition: string;
        kind: "milestone" | "task";
        code: string | null;
        gapReason: string | null;
        sourceSheet: string | null;
      }[];
    } | null;
    riskSummary: {
      total: number;
      open: number;
      inProgress: number;
      newCount: number;
      closedCount: number;
      ratingChangedCount: number;
      increasedCount: number;
      unidentifiedCount: number;
      /** Current-side risks only, Critical then High first. Rows are never merged by local ID. */
      items: SnapshotRiskRow[];
    } | null;
    /** True only when the project's progress RAG rule carries an approval. */
    progressRuleApproved: boolean;
    actions: { domain: string; title: string; priority: string | null; status: string | null }[];
    evidenceGaps: { document_id?: string; document_title?: string; reason: string }[];
    sourceVersions: { document_id?: string; role?: string; content_hash?: string | null }[];
    publishedAt: string;
  } | null;
};

type SnapshotRow = {
  id: string;
  cutoff: string;
  generation: number;
  status: "partial" | "complete" | "failed" | "stale";
  attempt_id: string;
  fingerprint: string;
  findings: unknown;
  actions: unknown;
  evidence_gaps: unknown;
  source_versions: unknown;
  metadata?: unknown;
  published_at: string;
};

type LatestAssessmentPayload = {
  cutoff: string | null;
  status: string | null;
  pending_generation: boolean | null;
  snapshot: SnapshotRow | null;
};

type SnapshotFinding = NonNullable<AutomaticSnapshotState["snapshot"]>["findings"][number];
type SnapshotAction = NonNullable<AutomaticSnapshotState["snapshot"]>["actions"][number];
type SnapshotGap = NonNullable<AutomaticSnapshotState["snapshot"]>["evidenceGaps"][number];
type SnapshotSource = NonNullable<AutomaticSnapshotState["snapshot"]>["sourceVersions"][number];

type SnapshotProgressRow = NonNullable<AutomaticSnapshotState["snapshot"]>["progress"][number];

type RawValueSourceRef = {
  documentId?: unknown;
  documentTitle?: unknown;
  sourceLocation?: {
    sheetName?: unknown;
    rowStart?: unknown;
    rowEnd?: unknown;
    pageStart?: unknown;
    pageEnd?: unknown;
  } | null;
} | null;

type RawProgressStatus = {
  scopeLevel?: unknown;
  scopeLabel?: unknown;
  asOfDate?: unknown;
  periodLabel?: unknown;
  planned?: {
    percent?: unknown;
    sourceRef?: RawValueSourceRef;
  } | null;
  actual?: {
    percent?: unknown;
    sourceRef?: RawValueSourceRef;
  } | null;
  variancePercentPoints?: unknown;
  condition?: unknown;
  reason?: unknown;
};

type RawProgressScopeResult = {
  scopeLevel?: unknown;
  scopeLabel?: unknown;
  measureKind?: unknown;
  current?: {
    asOfDate?: unknown;
    sourceRef?: { documentId?: unknown } | null;
  } | null;
  prior?: {
    percent?: unknown;
    asOfDate?: unknown;
    periodLabel?: unknown;
  } | null;
  deltaPercentPoints?: unknown;
};

type RawMilestoneComparison = {
  canonicalLabel?: unknown;
  condition?: unknown;
  delayDays?: unknown;
  gapReason?: unknown;
  baseline?: {
    date?: unknown;
    excerpt?: unknown;
    sourceRef?: { sourceLocation?: { sheetName?: unknown } | null } | null;
  } | null;
  current?: {
    date?: unknown;
    excerpt?: unknown;
    sourceRef?: { sourceLocation?: { sheetName?: unknown } | null } | null;
  } | null;
};

type RawRiskSnapshot = {
  sourceId?: unknown;
  name?: unknown;
  description?: unknown;
  status?: unknown;
  ratingLabel?: unknown;
  owner?: unknown;
  dueDate?: unknown;
  wbs?: unknown;
  sourceRef?: { documentId?: unknown; documentTitle?: unknown } | null;
};

type RawRiskItemFinding = {
  changeType?: unknown;
  canonicalId?: unknown;
  comparisonKey?: unknown;
  current?: RawRiskSnapshot | null;
};

type RawUnidentifiedRisk = {
  role?: unknown;
  snapshot?: RawRiskSnapshot | null;
};

type RawSourceRagClaim = {
  role?: unknown;
  document_id?: unknown;
  scope_level?: unknown;
  scope_label?: unknown;
  rag_label?: unknown;
  freshness?: unknown;
  as_of_date?: unknown;
};

type RawBudgetBaselineObs = {
  document_title?: unknown;
  measure?: unknown;
  source_value?: unknown;
  normalized_amount?: unknown;
  currency?: unknown;
  scope_label?: unknown;
};

type RawBudgetEvidenceSummary = {
  baseline_observations?: unknown;
  current_observation_count?: unknown;
};

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function isRiskClosedStatus(status: string | null): boolean {
  if (!status) return false;
  const normalized = status.toLocaleLowerCase();
  if (/\b(?:not|no longer|never)\s+(?:closed|resolved|mitigated)\b/iu.test(normalized)) return false;
  return /\b(?:not|no longer|never)\s+open\b|\b(?:closed|resolved|mitigated|complete|completed|cancelled|inactive|ditutup|selesai|teratasi)\b/iu.test(
    normalized,
  );
}

function isRiskOpenStatus(status: string | null): boolean {
  if (!status) return false;
  const normalized = status.toLocaleLowerCase();
  if (isRiskClosedStatus(status)) return false;
  return /\b(?:open|active|ongoing|unmitigated|terbuka|aktif|berjalan)\b/iu.test(normalized);
}

function isRiskInProgressStatus(status: string | null): boolean {
  if (!status) return false;
  if (isRiskClosedStatus(status) || isRiskOpenStatus(status)) return false;
  return /\b(?:in[\s_-]?progress|sedang[\s_-]?berjalan|sedang[\s_-]?ditangani|ditangani|mitigating)\b/iu.test(
    status.toLocaleLowerCase(),
  );
}

function sourceLocationLabel(location: NonNullable<RawValueSourceRef>["sourceLocation"]): string | null {
  if (!location) return null;
  const sheet = textOrNull(location.sheetName);
  const rowStart = numberOrNull(location.rowStart);
  const rowEnd = numberOrNull(location.rowEnd);
  const pageStart = numberOrNull(location.pageStart);
  const pageEnd = numberOrNull(location.pageEnd);
  const rows = rowStart === null ? null : rowEnd !== null && rowEnd !== rowStart ? `baris ${rowStart}-${rowEnd}` : `baris ${rowStart}`;
  const pages = pageStart === null ? null : pageEnd !== null && pageEnd !== pageStart ? `halaman ${pageStart}-${pageEnd}` : `halaman ${pageStart}`;
  const label = [sheet, rows, pages].filter(Boolean).join(" · ");
  return label || null;
}

/** A value is only cited when it exists and names the document it was read from. */
function mapValueSource(value: unknown, ref: RawValueSourceRef | undefined): SnapshotValueSource | null {
  const documentId = textOrNull(ref?.documentId);
  if (numberOrNull(value) === null || !documentId) return null;
  return {
    documentId,
    documentTitle: textOrNull(ref?.documentTitle),
    location: sourceLocationLabel(ref?.sourceLocation),
  };
}

function mapProgressStatus(
  row: RawProgressStatus,
  actualScopes: readonly RawProgressScopeResult[],
  sourceRagClaims: readonly RawSourceRagClaim[],
): SnapshotProgressRow {
  const scopeLevel =
    row.scopeLevel === "project" || row.scopeLevel === "wbs" ? row.scopeLevel : "unknown";
  const scopeLabel = textOrNull(row.scopeLabel);
  const asOfDate = textOrNull(row.asOfDate);
  const plannedSource = mapValueSource(row.planned?.percent, row.planned?.sourceRef);
  const actualSource = mapValueSource(row.actual?.percent, row.actual?.sourceRef);
  const documentId = actualSource?.documentId ?? plannedSource?.documentId ?? null;
  const documentTitle = actualSource?.documentTitle ?? plannedSource?.documentTitle ?? null;
  // A delta or RAG claim is borrowed only when exactly one candidate shares the
  // document, scope and cut-off; an ambiguous or partial match stays unlinked.
  const deltaCandidates = actualScopes.filter(
    (entry) =>
      entry.scopeLevel === scopeLevel &&
      textOrNull(entry.scopeLabel) === scopeLabel &&
      textOrNull(entry.current?.asOfDate) === asOfDate &&
      (documentId === null || textOrNull(entry.current?.sourceRef?.documentId) === documentId),
  );
  const matchedDelta = deltaCandidates.length === 1 ? deltaCandidates[0] : null;
  const currentClaims = sourceRagClaims.filter(
    (claim) =>
      (typeof claim.role !== "string" || claim.role === "current") &&
      claim.scope_level === scopeLevel &&
      textOrNull(claim.scope_label) === scopeLabel &&
      (documentId === null || textOrNull(claim.document_id) === documentId),
  );
  const sameDateClaims = currentClaims.filter((claim) => textOrNull(claim.as_of_date) === asOfDate);
  const matchedRag = sameDateClaims.length === 1 ? sameDateClaims[0] : null;
  const otherDateRagClaims = currentClaims
    .filter((claim) => textOrNull(claim.as_of_date) !== asOfDate && textOrNull(claim.rag_label))
    .map((claim) => ({
      label: textOrNull(claim.rag_label) as string,
      asOfDate: textOrNull(claim.as_of_date),
    }));
  return {
    scopeLevel,
    scopeLabel,
    documentId,
    documentTitle,
    asOfDate,
    periodLabel: textOrNull(row.periodLabel),
    plannedPercent: numberOrNull(row.planned?.percent),
    actualPercent: numberOrNull(row.actual?.percent),
    priorActualPercent: numberOrNull(matchedDelta?.prior?.percent),
    deltaActualPercentPoints: numberOrNull(matchedDelta?.deltaPercentPoints),
    priorCutoff:
      textOrNull(matchedDelta?.prior?.asOfDate) ?? textOrNull(matchedDelta?.prior?.periodLabel),
    variancePercentPoints: numberOrNull(row.variancePercentPoints),
    condition: textOrNull(row.condition) ?? "unassessed",
    reason: textOrNull(row.reason),
    sourceRagLabel: textOrNull(matchedRag?.rag_label),
    sourceRagFreshness: textOrNull(matchedRag?.freshness),
    otherDateRagClaims,
    plannedSource,
    actualSource,
  };
}

function mapBudgetSummary(
  raw: unknown,
): NonNullable<AutomaticSnapshotState["snapshot"]>["budgetSummary"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const summary = raw as RawBudgetEvidenceSummary;
  const rawBaseline = Array.isArray(summary.baseline_observations)
    ? (summary.baseline_observations as RawBudgetBaselineObs[])
    : [];
  const baselineItems = rawBaseline.map((obs) => ({
    documentTitle: textOrNull(obs.document_title),
    measure: textOrNull(obs.measure) ?? "approved_baseline",
    scopeLabel: textOrNull(obs.scope_label),
    amount: numberOrNull(obs.normalized_amount),
    currency: textOrNull(obs.currency),
    sourceValue: textOrNull(obs.source_value) ?? "—",
  }));
  const currentObservationCount = numberOrNull(summary.current_observation_count) ?? 0;
  if (baselineItems.length === 0 && currentObservationCount === 0) return null;
  const currencies = [
    ...new Set(
      baselineItems.map((item) => item.currency).filter((code): code is string => code !== null),
    ),
  ];
  return { baselineItems, currentObservationCount, currencies };
}

function mapMilestoneSummary(
  raw: unknown,
): NonNullable<AutomaticSnapshotState["snapshot"]>["milestoneSummary"] {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const items = (raw as RawMilestoneComparison[])
    .map((entry) => {
      const sourceSheet =
        textOrNull(entry.baseline?.sourceRef?.sourceLocation?.sheetName) ??
        textOrNull(entry.current?.sourceRef?.sourceLocation?.sheetName);
      const excerpt =
        textOrNull(entry.baseline?.excerpt) ?? textOrNull(entry.current?.excerpt);
      const codeMatch = excerpt ? /^ID:\s*(M\d+)\b/i.exec(excerpt) : null;
      const kind: "milestone" | "task" =
        sourceSheet && /\btask\b/i.test(sourceSheet) ? "task" : "milestone";
      return {
        label: textOrNull(entry.canonicalLabel) ?? "Milestone",
        baselineDate: textOrNull(entry.baseline?.date),
        currentDate: textOrNull(entry.current?.date),
        delayDays: numberOrNull(entry.delayDays),
        condition: textOrNull(entry.condition) ?? "more_evidence_required",
        kind,
        code: codeMatch ? codeMatch[1].toUpperCase() : null,
        gapReason: textOrNull(entry.gapReason),
        sourceSheet,
      };
    })
    .sort((first, second) => {
      const firstDate = first.baselineDate ?? first.currentDate ?? "9999-12-31";
      const secondDate = second.baselineDate ?? second.currentDate ?? "9999-12-31";
      return (
        firstDate.localeCompare(secondDate) ||
        (first.code ?? "").localeCompare(second.code ?? "", undefined, { numeric: true }) ||
        first.label.localeCompare(second.label)
      );
    });
  const delays = items
    .map((item) => item.delayDays)
    .filter((days): days is number => days !== null && days > 0);
  return {
    total: items.length,
    onTrack: items.filter((item) => item.condition === "on_track").length,
    delayed: items.filter(
      (item) => item.condition === "needs_attention" || item.condition === "critical",
    ).length,
    unassessed: items.filter(
      (item) =>
        item.condition !== "on_track" &&
        item.condition !== "needs_attention" &&
        item.condition !== "critical",
    ).length,
    maxDelayDays: delays.length ? Math.max(...delays) : null,
    items,
  };
}

function mapRiskSummary(
  rawFindings: unknown,
  rawUnidentified: unknown,
): NonNullable<AutomaticSnapshotState["snapshot"]>["riskSummary"] {
  const findings = Array.isArray(rawFindings) ? (rawFindings as RawRiskItemFinding[]) : [];
  const unidentified = Array.isArray(rawUnidentified)
    ? (rawUnidentified as RawUnidentifiedRisk[])
    : [];
  const unidentifiedCurrent = unidentified.filter((entry) => entry.role === "current");
  if (findings.length === 0 && unidentifiedCurrent.length === 0) return null;
  const openFindings = findings.filter((item) => {
    const status = textOrNull(item.current?.status);
    return item.current && isRiskOpenStatus(status);
  }).length;
  const openUnidentified = unidentifiedCurrent.filter((entry) =>
    isRiskOpenStatus(textOrNull(entry.snapshot?.status)),
  ).length;
  const inProgressFindings = findings.filter((item) => {
    const status = textOrNull(item.current?.status);
    return item.current && isRiskInProgressStatus(status);
  }).length;
  const inProgressUnidentified = unidentifiedCurrent.filter((entry) =>
    isRiskInProgressStatus(textOrNull(entry.snapshot?.status)),
  ).length;
  const rows: SnapshotRiskRow[] = [
    ...findings
      .filter((item) => item.current !== null && item.current !== undefined)
      .map((item, index) =>
        mapRiskRow(item.current as RawRiskSnapshot, {
          key: textOrNull(item.comparisonKey) ?? `finding-${index}`,
          riskId: textOrNull(item.canonicalId),
          changeType: textOrNull(item.changeType),
          unidentified: false,
        }),
      ),
    ...unidentifiedCurrent
      .filter((entry) => entry.snapshot)
      .map((entry, index) =>
        mapRiskRow(entry.snapshot as RawRiskSnapshot, {
          key: `unidentified-${index}`,
          riskId: null,
          changeType: null,
          unidentified: true,
        }),
      ),
  ].sort(
    (first, second) =>
      riskClassRank(first.ratingClass) - riskClassRank(second.ratingClass) ||
      (first.dueDate ?? "9999-12-31").localeCompare(second.dueDate ?? "9999-12-31") ||
      first.key.localeCompare(second.key),
  );
  return {
    total: findings.filter((item) => item.current !== null && item.current !== undefined).length + unidentifiedCurrent.length,
    open: openFindings + openUnidentified,
    inProgress: inProgressFindings + inProgressUnidentified,
    newCount: findings.filter((item) => item.changeType === "new").length,
    closedCount: findings.filter((item) => item.changeType === "closed").length,
    ratingChangedCount: findings.filter((item) => item.changeType === "rating_changed").length,
    increasedCount: findings.filter((item) => item.changeType === "increased").length,
    unidentifiedCount: unidentifiedCurrent.length,
    items: rows,
  };
}

function riskClassRank(value: RiskPriorityClass): number {
  return value === "critical" ? 0 : value === "high" ? 1 : value === "other" ? 2 : 3;
}

function mapRiskRow(
  snapshot: RawRiskSnapshot,
  meta: { key: string; riskId: string | null; changeType: string | null; unidentified: boolean },
): SnapshotRiskRow {
  const rating = textOrNull(snapshot.ratingLabel);
  return {
    key: meta.key,
    riskId: meta.riskId ?? textOrNull(snapshot.sourceId),
    label: textOrNull(snapshot.name) ?? textOrNull(snapshot.description) ?? "Risiko tanpa judul",
    rating,
    ratingClass: riskPriorityClass(rating),
    status: textOrNull(snapshot.status),
    owner: textOrNull(snapshot.owner),
    dueDate: textOrNull(snapshot.dueDate),
    changeType: meta.changeType,
    documentTitle: textOrNull(snapshot.sourceRef?.documentTitle),
    wbs: textOrNull(snapshot.wbs),
    unidentified: meta.unidentified,
  };
}

function mapSnapshot(row: SnapshotRow): NonNullable<AutomaticSnapshotState["snapshot"]> {
  const results = (
    row.metadata as { results?: Record<string, unknown> } | null | undefined
  )?.results ?? {};
  const actualScopes = Array.isArray(results.progress_observations)
    ? (results.progress_observations as RawProgressScopeResult[]).filter(
        (entry) => entry.measureKind === "actual",
      )
    : [];
  const sourceRagClaims = Array.isArray(results.progress_source_rag_claims)
    ? (results.progress_source_rag_claims as RawSourceRagClaim[])
    : [];
  const progressStatuses = Array.isArray(results.progress_computed_statuses)
    ? (results.progress_computed_statuses as RawProgressStatus[]).map((entry) =>
        mapProgressStatus(entry, actualScopes, sourceRagClaims),
      )
    : [];
  const rule = results.progress_rag_rule as
    | { rule_version?: unknown; approved_by?: unknown; approved_at?: unknown }
    | null
    | undefined;
  return {
    id: row.id,
    cutoff: row.cutoff,
    generation: row.generation,
    status: row.status,
    attemptId: row.attempt_id,
    fingerprint: row.fingerprint,
    findings: Array.isArray(row.findings) ? (row.findings as SnapshotFinding[]) : [],
    progress: progressStatuses,
    budgetSummary: mapBudgetSummary(results.budget_evidence_summary),
    milestoneSummary: mapMilestoneSummary(results.schedule_milestone_comparisons),
    riskSummary: mapRiskSummary(results.risk_item_findings, results.risk_unidentified_items),
    progressRuleApproved: Boolean(
      rule &&
        textOrNull(rule.rule_version) &&
        textOrNull(rule.approved_by) &&
        textOrNull(rule.approved_at),
    ),
    actions: Array.isArray(row.actions) ? (row.actions as SnapshotAction[]) : [],
    evidenceGaps: Array.isArray(row.evidence_gaps) ? (row.evidence_gaps as SnapshotGap[]) : [],
    sourceVersions: Array.isArray(row.source_versions)
      ? (row.source_versions as SnapshotSource[])
      : [],
    publishedAt: row.published_at,
  };
}

/**
 * Live automatic assessment for a project, through the member-gated read RPC.
 * `cutoff` selects a specific cut-off (the `?assessment=` navigation); null
 * means the latest known one. The queue row comes back alongside the snapshot
 * so a pending re-derivation is visible instead of silently served stale.
 */
export async function getAutomaticAssessmentSnapshot(
  projectId: string,
  cutoff?: string | null,
): Promise<AutomaticSnapshotState> {
  const { supabase } = await requireProjectMembership(projectId);
  const { data, error } = await supabase.rpc("get_latest_assessment_snapshot", {
    p_project_id: projectId,
    ...(cutoff ? { p_cutoff: cutoff } : {}),
  });
  if (error) throw new Error(error.message);
  const payload = (data ?? null) as LatestAssessmentPayload | null;
  if (!payload) {
    return { cutoff: null, status: "none", pending: false, snapshot: null };
  }
  return {
    cutoff: payload.cutoff,
    status: payload.status ?? "none",
    pending: payload.pending_generation === true,
    snapshot: payload.snapshot ? mapSnapshot(payload.snapshot) : null,
  };
}

/** Available automatic cut-offs for navigation, newest first. */
export async function getAutomaticAssessmentPeriods(
  projectId: string,
): Promise<{ cutoff: string; status: string; pending: boolean }[]> {
  const { supabase } = await requireProjectMembership(projectId);
  const { data, error } = await supabase.rpc("get_project_assessment_periods", {
    p_project_id: projectId,
  });
  if (error) throw new Error(error.message);
  return ((data ?? []) as { cutoff: string; status: string | null; pending: boolean | null }[]).map(
    (row) => ({
      cutoff: row.cutoff,
      status: row.status ?? "none",
      pending: row.pending === true,
    }),
  );
}

export type HealthCardMetric = {
  dimension: HealthDimension;
  score: number | null;
  status: HealthStatus;
  evidenceCoverage: number | null;
  statusText: string;
  sourceSummary: string | null;
  snapshotDate: string | null;
};

export type HealthTrendPoint = {
  date: string;
  label: string;
  score: number;
  status: Exclude<HealthStatus, "insufficient_evidence">;
  evidenceCoverage: number | null;
};

export type CriticalAlert = {
  id: string;
  severity: AlertSeverity;
  impactedArea: string;
  explanation: string;
  evidenceCount: number;
  recommendedAction: string;
  sourcePath: string;
  createdAt: string;
};

export type RecommendedAction = {
  id: string;
  title: string;
  ownerName: string | null;
  dueDate: string | null;
  priority: ActionPriority;
  status: string;
  sourcePath: string;
};

export type DashboardEvidenceStats = {
  documents: number;
  chunks: number;
  facts: number;
  summaries: number;
};

type HealthSnapshotRow = {
  dimension: HealthDimension;
  score: number | null;
  status: HealthStatus;
  evidence_coverage: number | null;
  status_text: string;
  source_summary: string | null;
  snapshot_date: string;
};

type AlertRow = {
  id: string;
  severity: AlertSeverity;
  impacted_area: string;
  explanation: string;
  evidence_count: number;
  recommended_action: string;
  source_path: string | null;
  created_at: string;
};

type ActionRow = {
  id: string;
  title: string;
  owner_name: string | null;
  due_date: string | null;
  priority: ActionPriority;
  status: string;
  source_path: string | null;
};

export async function getDashboardOverview(projectId: string) {
  const { supabase, membership } = await requireProjectMembership(projectId);

  const [
    { data: healthData, error: healthError },
    { data: alertData, error: alertError },
    { data: actionData, error: actionError },
    { count: documentCount, error: documentCountError },
    { count: chunkCount, error: chunkCountError },
    { count: factCount, error: factCountError },
    { count: summaryCount, error: summaryCountError },
  ] =
    await Promise.all([
      supabase
        .from("dashboard_health_snapshots")
        .select("dimension, score, status, evidence_coverage, status_text, source_summary, snapshot_date")
        .eq("project_id", projectId)
        .order("snapshot_date", { ascending: false }),
      supabase
        .from("dashboard_critical_alerts")
        .select("id, severity, impacted_area, explanation, evidence_count, recommended_action, source_path, created_at")
        .eq("project_id", projectId)
        .in("severity", ["high", "critical"])
        .order("created_at", { ascending: false })
        .limit(5),
      supabase
        .from("recommended_actions")
        .select("id, title, owner_name, due_date, priority, status, source_path")
        .eq("project_id", projectId)
        .order("priority", { ascending: false })
        .order("due_date", { ascending: true })
        .limit(5),
      supabase
        .from("documents")
        .select("id", { count: "exact", head: true })
        .eq("project_id", projectId),
      supabase
        .from("document_chunks")
        .select("id", { count: "exact", head: true })
        .eq("project_id", projectId),
      supabase
        .from("extracted_facts")
        .select("id", { count: "exact", head: true })
        .eq("project_id", projectId),
      supabase
        .from("document_summaries")
        .select("id", { count: "exact", head: true })
        .eq("project_id", projectId),
    ]);

  if (healthError) throw new Error(healthError.message);
  if (alertError) throw new Error(alertError.message);
  if (actionError) throw new Error(actionError.message);
  if (documentCountError) throw new Error(documentCountError.message);
  if (chunkCountError) throw new Error(chunkCountError.message);
  if (factCountError) throw new Error(factCountError.message);
  if (summaryCountError) throw new Error(summaryCountError.message);

  const snapshots = (healthData ?? []) as unknown as HealthSnapshotRow[];
  const latestByDimension = new Map<HealthDimension, HealthSnapshotRow>();

  for (const row of snapshots) {
    if (!latestByDimension.has(row.dimension)) {
      latestByDimension.set(row.dimension, row);
    }
  }

  return {
    membership,
    healthCards: healthDimensions.map((dimension) => {
      const row = latestByDimension.get(dimension);
      return row
        ? mapHealthCard(row)
        : ({
            dimension,
            score: null,
            status: "insufficient_evidence",
            evidenceCoverage: null,
            statusText: "Insufficient evidence",
            sourceSummary: null,
            snapshotDate: null,
          } satisfies HealthCardMetric);
    }),
    trend: buildTrendPoints(snapshots),
    alerts: ((alertData ?? []) as unknown as AlertRow[]).map((row) => ({
      id: row.id,
      severity: row.severity,
      impactedArea: row.impacted_area,
      explanation: row.explanation,
      evidenceCount: row.evidence_count,
      recommendedAction: row.recommended_action,
      sourcePath: row.source_path ?? `/app/projects/${projectId}/anomalies`,
      createdAt: row.created_at,
    })),
    actions: ((actionData ?? []) as unknown as ActionRow[]).map((row) => ({
      id: row.id,
      title: row.title,
      ownerName: row.owner_name,
      dueDate: row.due_date,
      priority: row.priority,
      status: row.status,
      sourcePath: row.source_path ?? `/app/projects/${projectId}/anomalies`,
    })),
    evidenceStats: {
      documents: documentCount ?? 0,
      chunks: chunkCount ?? 0,
      facts: factCount ?? 0,
      summaries: summaryCount ?? 0,
    } satisfies DashboardEvidenceStats,
  };
}

function buildTrendPoints(snapshots: HealthSnapshotRow[]): HealthTrendPoint[] {
  const latestByMonth = new Map<string, HealthSnapshotRow>();

  for (const row of snapshots
    .filter((snapshot) => snapshot.dimension === "overall" && snapshot.score !== null)
    .sort((a, b) => a.snapshot_date.localeCompare(b.snapshot_date))) {
    latestByMonth.set(row.snapshot_date.slice(0, 7), row);
  }

  return [...latestByMonth.values()]
    .slice(-12)
    .map((row) => ({
      date: row.snapshot_date,
      label: formatMonthLabel(row.snapshot_date),
      score: normalizeScoreForStatus(row.score, row.status) ?? 0,
      status: row.status === "insufficient_evidence" ? "red" : row.status,
      evidenceCoverage: row.evidence_coverage,
    }));
}

function formatMonthLabel(value: string) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    year: "numeric",
  }).format(new Date(`${value}T00:00:00`));
}

function mapHealthCard(row: HealthSnapshotRow): HealthCardMetric {
  return {
    dimension: row.dimension,
    score: normalizeScoreForStatus(row.score, row.status),
    status: row.status,
    evidenceCoverage: row.evidence_coverage,
    statusText: row.status_text,
    sourceSummary: row.source_summary,
    snapshotDate: row.snapshot_date,
  };
}

function normalizeScoreForStatus(score: number | null, status: HealthStatus) {
  if (status === "insufficient_evidence") return null;

  if (status === "green") {
    return Math.max(80, Math.min(100, Math.round(score ?? 88)));
  }

  if (status === "amber") {
    return Math.max(50, Math.min(79, Math.round(score ?? 68)));
  }

  return Math.max(0, Math.min(49, Math.round(score ?? 42)));
}
