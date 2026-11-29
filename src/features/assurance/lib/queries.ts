import { resolveDocumentMetadata, type DocumentMetadataValues } from "@/features/documents/lib/metadata";
import { callRpc, query, queryOne } from "@/lib/db/pool";
import {
  costBaselineColumns,
  costObservationColumns,
  mapCostBaselineRow,
  mapCostObservationRow,
  mapMilestoneMappingRow,
  mapRiskMappingRow,
  mapWbsMappingRow,
  milestoneMappingColumns,
  riskMappingColumns,
  wbsMappingColumns,
  type CostBaselineRow,
  type CostObservationRow,
  type MilestoneMappingRow,
  type RiskMappingRow,
  type WbsMappingRow,
} from "@/features/assurance/lib/cost-queries";
import type { WbsMapping } from "@/features/assurance/lib/cost-evidence";
import type { MilestoneMapping } from "@/features/assurance/lib/schedule-comparison";
import type { RiskMapping } from "@/features/assurance/lib/risk-comparison";
import type {
  ReviewCondition,
  ReviewDomain,
} from "@/features/assurance/lib/analysis";
import type {
  DocumentType,
  ProcessingStatus,
} from "@/features/documents/lib/constants";
import { requireProjectMembership } from "@/features/projects/lib/queries";
import { fetchJobDiagnostics, type JobDiagnostic } from "@/features/documents/lib/job-diagnostics";

export type AssuranceDocument = {
  id: string;
  title: string;
  documentType: DocumentType;
  documentTypeHint: DocumentType | null;
  suggestedDocumentType: DocumentType | null;
  confirmedDocumentType: DocumentType | null;
  documentDate: string | null;
  suggestedDocumentDate: string | null;
  confirmedDocumentDate: string | null;
  processingStatus: ProcessingStatus;
  processingError: string | null;
  hasCurrentAssuranceCoverage: boolean;
  /** Original uploaded filename (documents.file_name), distinct from the editable title. */
  fileName: string | null;
  /** Content hash of the current file version, used to distinguish same-named files. */
  contentHash: string | null;
  evidenceRole: "baseline" | "current" | "supporting" | null;
  suggestedEvidenceRole: "baseline" | "current" | "supporting" | null;
  confirmedEvidenceRole: "baseline" | "current" | "supporting" | null;
  classificationConfidence: number | null;
  classificationReason: string | null;
  detectedReportingPeriod: string | null;
  confirmedReportingPeriod: string | null;
  workstreamHint: string | null;
  suggestedWorkstream: string | null;
  workstream: string | null;
  confirmedWorkstream: string | null;
  /** Latest parse job state for this document, read through RLS; null when unavailable. */
  jobDiagnostic: JobDiagnostic | null;
};

export type AssuranceReview = {
  id: string;
  reportingPeriod: string;
  /** Unknown precision never proves a date or month. */
  cutoffPrecision: "month" | "date" | "unknown";
  title: string;
  status: string;
  currentStep: "evidence" | "analysis" | "findings" | "actions" | "report";
  analysisError: string | null;
  analysisMetadata: Record<string, unknown>;
  /** Authoritative currentness from the DB (assurance_analysis_is_current), fail-closed to false. */
  isAnalysisCurrent: boolean;
  documents: { documentId: string; role: "baseline" | "current" }[];
  findings: AssuranceFinding[];
  actions: AssuranceAction[];
};

export type AssuranceFinding = {
  id: string;
  domain: ReviewDomain;
  condition: ReviewCondition;
  severity: string;
  headline: string;
  explanation: string;
  baselineValue: Record<string, unknown> | null;
  currentValue: Record<string, unknown> | null;
  variance: Record<string, unknown> | null;
  requiredEvidence: string[];
  sourceExcerpts: {
    role: "baseline" | "current";
    excerpt: string;
    documentId?: string;
    documentTitle?: string;
    pageNumber?: number | null;
    sectionLabel?: string | null;
    sourceLocation?: Record<string, string | number> | null;
  }[];
  confidence: number | null;
  confirmationState: string;
  correction: Record<string, unknown> | null;
  correctionReason: string | null;
  correctedAt: string | null;
};

export type AssuranceAction = {
  id: string;
  findingId: string | null;
  title: string;
  ownerName: string | null;
  dueDate: string | null;
  priority: "low" | "medium" | "high";
  status: "open" | "in_progress" | "completed" | "deferred";
};

type ReviewRow = {
  id: string;
  reporting_period: string;
  cutoff_precision: "month" | "date" | null;
  title: string;
  status: string;
  current_step: AssuranceReview["currentStep"];
  analysis_error: string | null;
  analysis_metadata: Record<string, unknown> | null;
};

type DocumentLinkRow = {
  review_id: string;
  document_id: string;
  evidence_role: "baseline" | "current";
};

type FindingRow = {
  id: string;
  review_id: string;
  domain: ReviewDomain;
  condition: ReviewCondition;
  severity: string;
  headline: string;
  explanation: string;
  baseline_value: Record<string, unknown> | null;
  current_value: Record<string, unknown> | null;
  variance: Record<string, unknown> | null;
  required_evidence: string[] | null;
  source_excerpts: AssuranceFinding["sourceExcerpts"] | null;
  confidence: number | null;
  confirmation_state: string;
  correction: Record<string, unknown> | null;
  correction_reason: string | null;
  corrected_at: string | null;
};

type ActionRow = {
  id: string;
  review_id: string;
  finding_id: string | null;
  title: string;
  owner_name: string | null;
  due_date: string | null;
  priority: AssuranceAction["priority"];
  status: AssuranceAction["status"];
};

export type ObservationReviewRow = {
  id: string;
  documentId: string;
  domain: string;
  observationType: string;
  observation: Record<string, unknown>;
  observationFingerprint: string;
  excerpt: string;
  pageNumber: number | null;
  sectionLabel: string | null;
  sourceLocation: Record<string, string | number> | null;
};

export type CostObservationReviewRow = {
  id: string;
  documentId: string;
  measure: string;
  sourceValue: string;
  normalizedAmount: number | string | null;
  currency: string | null;
  scopeLevel: string;
  scopeLabel: string | null;
  scopeProvenance: {
    kind: string;
    sourceId: string;
    sheetName: string;
    cellReference: string;
    excerpt: string;
  }[] | null;
  /** Source-reported period label, when the source states one. */
  periodLabel: string | null;
  /** Source-reported as-of date; null is unknown, never "today". */
  asOfDate: string | null;
  excerpt: string;
  pageNumber: number | null;
  sectionLabel: string | null;
  observationFingerprint: string;
};

export type ObservationReviewDecisionRow = {
  targetType: "assurance" | "cost";
  observationFingerprint: string;
  decision: "accepted" | "corrected" | "rejected";
  correctedObservation: Record<string, unknown> | null;
  reason: string;
  decidedBy: string;
  decidedAt: string;
};

export type ObservationCoverageDisplayRow = {
  documentId: string;
  domain: string;
  state: string;
  totalGroups: number;
  processedGroups: number;
  reason: string | null;
};

export type ObservationReviewDocument = {
  documentId: string;
  title: string;
  /** Saved review link; "unlinked" documents are not selected in this review. */
  role: "baseline" | "current" | "unlinked";
  processingStatus: string;
  processingError: string | null;
  jobDiagnostic: JobDiagnostic | null;
  coverage: ObservationCoverageDisplayRow[];
  /**
   * Proven reporting period of the source (confirmed ?? detected ?? hint), raw
   * and unnormalized: an unproven period stays null and is never inferred from
   * upload date or file name.
   */
  reportingPeriod: string | null;
  /** Content hash of the source version the shown observations belong to. */
  contentHash: string | null;
};

export type AssuranceObservationReview = {
  documents: ObservationReviewDocument[];
  observations: ObservationReviewRow[];
  costObservations: CostObservationReviewRow[];
  decisions: ObservationReviewDecisionRow[];
};

const coverageDomains = ["budget", "schedule", "progress", "risk"] as const;

type ObservationEvidenceDocumentRow = {
  id: string;
  title: string;
  processing_status: string;
  processing_error: string | null;
  content_hash: string | null;
  assurance_observation_parser_version: string | null;
  assurance_observation_contract_version: string | null;
  confirmed_reporting_period: string | null;
  detected_reporting_period: string | null;
  reporting_period_hint: string | null;
};

const observationEvidenceDocumentColumns =
  "id, title, processing_status, processing_error, content_hash, assurance_observation_parser_version, assurance_observation_contract_version, confirmed_reporting_period::text as confirmed_reporting_period, detected_reporting_period::text as detected_reporting_period, reporting_period_hint::text as reporting_period_hint";

/**
 * Every project document that can contribute published observations:
 * completed and `needs_review` both count, and neither review linkage nor an
 * approved baseline is required. A needs-review document never hides the
 * current-version observations it already produced.
 */
async function fetchObservationEvidenceDocuments(
  projectId: string,
): Promise<ObservationEvidenceDocumentRow[]> {
  return query<ObservationEvidenceDocumentRow>(
    `select ${observationEvidenceDocumentColumns}
       from public.documents
      where project_id = $1::uuid and processing_status = any($2::public.document_processing_status[])`,
    [projectId, ["completed", "needs_review"]],
  );
}

/**
 * The per-observation review surface for one assurance review: current-version
 * observations of the selected evidence, their existing reviewer decisions, and
 * per-document coverage across all four domains. A domain without a stored
 * coverage row stays `unprocessed` with an explicit reason — it is never
 * absent, zero, or green by omission.
 */
export async function getAssuranceObservationReview(
  projectId: string,
  reviewId: string,
): Promise<AssuranceObservationReview> {
  await requireProjectMembership(projectId);

  const [linkRows, reviewRow, documentRows] = await Promise.all([
    query<{ document_id: string; evidence_role: "baseline" | "current" }>(
      `select document_id, evidence_role
         from public.assurance_review_documents
        where review_id = $1::uuid and project_id = $2::uuid`,
      [reviewId, projectId],
    ),
    queryOne<{ id: string }>(
      "select id from public.assurance_reviews where id = $1::uuid and project_id = $2::uuid limit 1",
      [reviewId, projectId],
    ),
    // Reviewable evidence is every project document whose processing allows
    // review, independent of review linkage: a PMO with one needs-review file
    // and no approved baseline can still inspect and decide its observations.
    fetchObservationEvidenceDocuments(projectId),
  ]);
  if (!reviewRow) throw new Error("Assurance review was not found in this project.");

  return loadPublishedObservationEvidence(
    projectId,
    documentRows,
    new Map(linkRows.map((link) => [link.document_id, link.evidence_role])),
  );
}

/**
 * The same published observation surface without requiring a review: current
 * version observations of every eligible project document plus per-domain
 * coverage. A PMO with no review still sees valid partial evidence, its
 * sources, and its gaps instead of an empty overview.
 */
export async function getProjectObservationEvidence(
  projectId: string,
): Promise<AssuranceObservationReview> {
  await requireProjectMembership(projectId);
  return loadPublishedObservationEvidence(
    projectId,
    await fetchObservationEvidenceDocuments(projectId),
    new Map(),
  );
}

async function loadPublishedObservationEvidence(
  projectId: string,
  documentRows: ObservationEvidenceDocumentRow[],
  roleByDocument: Map<string, "baseline" | "current">,
): Promise<AssuranceObservationReview> {
  const documentIds = documentRows.map((row) => row.id);
  if (documentIds.length === 0) {
    return { documents: [], observations: [], costObservations: [], decisions: [] };
  }

  const [observationRows, costRows, coverageRows, decisionRows, jobDiagnostics] = await Promise.all([
    query(
      `select id, document_id, source_content_hash, parser_version, contract_version, domain, observation_type, observation, observation_fingerprint, evidence_chunk_index, excerpt, page_number, section_label, source_location
         from public.assurance_observations
        where project_id = $1::uuid and document_id = any($2::uuid[])
        order by domain, observation_type, evidence_chunk_index, id`,
      [projectId, documentIds],
    ),
    query(
      `select id, document_id, source_content_hash, parser_version, contract_version, measure, source_value, normalized_amount, currency, scope_level, scope_label, scope_provenance, period_label, as_of_date, evidence_chunk_index, excerpt, page_number, section_label, observation_fingerprint
         from public.cost_observations
        where project_id = $1::uuid and document_id = any($2::uuid[])
        order by measure, evidence_chunk_index, id`,
      [projectId, documentIds],
    ),
    query(
      `select document_id, source_content_hash, parser_version, contract_version, domain, state, total_groups, processed_groups, reason
         from public.assurance_observation_coverage
        where project_id = $1::uuid and document_id = any($2::uuid[])`,
      [projectId, documentIds],
    ),
    query(
      `select target_type, document_id, source_content_hash, parser_version, contract_version, observation_fingerprint, decision, corrected_observation, reason, decided_by, decided_at
         from public.assurance_observation_decisions
        where project_id = $1::uuid and document_id = any($2::uuid[])
        order by decided_at`,
      [projectId, documentIds],
    ),
    fetchJobDiagnostics(projectId, documentIds),
  ]);

  const coverageData = coverageRows as {
    document_id: string;
    source_content_hash: string;
    parser_version: string;
    contract_version: string;
    domain: string;
    state: string;
    total_groups: number;
    processed_groups: number;
    reason: string | null;
  }[];
  const versionKey = (row: {
    content_hash: string | null;
    assurance_observation_parser_version: string | null;
    assurance_observation_contract_version: string | null;
  }) =>
    JSON.stringify([
      row.content_hash,
      row.assurance_observation_parser_version,
      row.assurance_observation_contract_version,
    ]);
  const currentVersion = new Map(documentRows.map((row) => [row.id, versionKey(row)]));

  const documents: ObservationReviewDocument[] = documentRows
    .map((row) => ({
      documentId: row.id,
      title: row.title,
      // "unlinked" means the document is not selected in this review; the
      // baseline/current label is reserved for saved links only.
      role: roleByDocument.get(row.id) ?? "unlinked",
      processingStatus: row.processing_status,
      processingError: row.processing_error,
      jobDiagnostic: jobDiagnostics?.get(row.id) ?? null,
      reportingPeriod:
        row.confirmed_reporting_period ??
        row.detected_reporting_period ??
        row.reporting_period_hint ??
        null,
      contentHash: row.content_hash,
      coverage: coverageDomains.map((domain) => {
        const stored = coverageData.find((coverage) =>
          coverage.document_id === row.id &&
          coverage.domain === domain &&
          versionKey({
            content_hash: coverage.source_content_hash,
            assurance_observation_parser_version: coverage.parser_version,
            assurance_observation_contract_version: coverage.contract_version,
          }) === versionKey(row));
        return stored
          ? {
              documentId: row.id,
              domain,
              state: stored.state,
              totalGroups: stored.total_groups,
              processedGroups: stored.processed_groups,
              reason: stored.reason,
            }
          : {
              documentId: row.id,
              domain,
              state: "unprocessed",
              totalGroups: 0,
              processedGroups: 0,
              reason: "No validated observation coverage exists for this source version; re-run extraction.",
            };
      }),
    }));

  const observations: ObservationReviewRow[] = (observationRows as {
    id: string;
    document_id: string;
    source_content_hash: string;
    parser_version: string;
    contract_version: string;
    domain: string;
    observation_type: string;
    observation: Record<string, unknown>;
    observation_fingerprint: string;
    excerpt: string;
    page_number: number | null;
    section_label: string | null;
    source_location: Record<string, unknown> | null;
  }[])
    .filter((row) =>
      currentVersion.get(row.document_id) ===
        JSON.stringify([row.source_content_hash, row.parser_version, row.contract_version]))
    .map((row) => ({
      id: row.id,
      documentId: row.document_id,
      domain: row.domain,
      observationType: row.observation_type,
      observation: row.observation,
      observationFingerprint: row.observation_fingerprint,
      excerpt: row.excerpt,
      pageNumber: row.page_number,
      sectionLabel: row.section_label,
      sourceLocation: sourceLocationRecord(row.source_location),
    }));

  const costObservations: CostObservationReviewRow[] = (costRows as {
    id: string;
    document_id: string;
    source_content_hash: string;
    parser_version: string;
    contract_version: string;
    measure: string;
    source_value: string;
    normalized_amount: number | string | null;
    currency: string | null;
    scope_level: string;
    scope_label: string | null;
    scope_provenance: {
      kind: string;
      source_id: string;
      sheet_name: string;
      cell_reference: string;
      excerpt: string;
    }[] | null;
    period_label: string | null;
    as_of_date: string | null;
    excerpt: string;
    page_number: number | null;
    section_label: string | null;
    observation_fingerprint: string;
  }[])
    .filter((row) =>
      currentVersion.get(row.document_id) ===
        JSON.stringify([row.source_content_hash, row.parser_version, row.contract_version]))
    .map((row) => ({
      id: row.id,
      documentId: row.document_id,
      measure: row.measure,
      sourceValue: row.source_value,
      normalizedAmount: row.normalized_amount,
      currency: row.currency,
      scopeLevel: row.scope_level,
      scopeLabel: row.scope_label,
      scopeProvenance: row.scope_provenance?.map((item) => ({
        kind: item.kind,
        sourceId: item.source_id,
        sheetName: item.sheet_name,
        cellReference: item.cell_reference,
        excerpt: item.excerpt,
      })) ?? null,
      periodLabel: row.period_label,
      asOfDate: row.as_of_date,
      excerpt: row.excerpt,
      pageNumber: row.page_number,
      sectionLabel: row.section_label,
      observationFingerprint: row.observation_fingerprint,
    }));

  const observationFingerprints = new Set(observations.map((row) => row.observationFingerprint));
  const costFingerprints = new Set(costObservations.map((row) => row.observationFingerprint));
  const decisions: ObservationReviewDecisionRow[] = (decisionRows as {
    target_type: "assurance" | "cost";
    document_id: string;
    source_content_hash: string;
    parser_version: string;
    contract_version: string;
    observation_fingerprint: string;
    decision: ObservationReviewDecisionRow["decision"];
    corrected_observation: Record<string, unknown> | null;
    reason: string;
    decided_by: string;
    decided_at: string;
  }[])
    .filter((row) =>
      currentVersion.get(row.document_id) ===
        JSON.stringify([row.source_content_hash, row.parser_version, row.contract_version]) &&
      (row.target_type === "assurance"
        ? observationFingerprints.has(row.observation_fingerprint)
        : costFingerprints.has(row.observation_fingerprint)))
    .map((row) => ({
      targetType: row.target_type,
      observationFingerprint: row.observation_fingerprint,
      decision: row.decision,
      correctedObservation: row.corrected_observation,
      reason: row.reason,
      decidedBy: row.decided_by,
      decidedAt: row.decided_at,
    }));

  return { documents, observations, costObservations, decisions };
}

function sourceLocationRecord(value: Record<string, unknown> | null): Record<string, string | number> | null {
  if (!value) return null;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string | number] =>
      typeof entry[1] === "string" || typeof entry[1] === "number",
  );
  return entries.length ? Object.fromEntries(entries) : null;
}

export type ActiveProgressRagRule = {
  id: string;
  ruleVersion: string;
  amberBelowPp: number;
  redBelowPp: number;
  note: string | null;
  approvedBy: string;
  approvedAt: string;
};

type ProgressRagRuleRow = {
  id: string;
  rule_version: string;
  thresholds: { amber_below_pp?: unknown; red_below_pp?: unknown } | null;
  note: string | null;
  approved_by: string;
  approved_at: string;
};

export async function getAssuranceWorkspace(projectId: string) {
  const { user, membership } = await requireProjectMembership(projectId);
  const [
    costRows,
    baselineRows,
    wbsLabelRows,
    mappingRows,
    milestoneMappingRows,
    riskIdentityRows,
    riskScaleRows,
    ragRow,
  ] = await Promise.all([
    query<CostObservationRow>(
      `select ${costObservationColumns}
         from public.cost_observations c
         left join public.documents d on d.id = c.document_id
        where c.project_id = $1::uuid and c.scope_level = 'project'
        order by c.as_of_date desc nulls last`,
      [projectId],
    ),
    query<CostBaselineRow>(
      `select ${costBaselineColumns}
         from public.cost_baselines
        where project_id = $1::uuid
        order by effective_date desc`,
      [projectId],
    ),
    // Distinct WBS source labels captured in evidence, so a reviewer can map
    // differing codes before comparison.
    query<{ scope_label: string | null }>(
      `select distinct scope_label
         from public.cost_observations
        where project_id = $1::uuid and scope_level = 'wbs' and scope_label is not null`,
      [projectId],
    ),
    query<WbsMappingRow>(
      `select ${wbsMappingColumns}
         from public.wbs_mappings
        where project_id = $1::uuid
        order by created_at desc`,
      [projectId],
    ),
    query<MilestoneMappingRow>(
      `select ${milestoneMappingColumns}
         from public.milestone_mappings
        where project_id = $1::uuid
        order by created_at desc`,
      [projectId],
    ),
    query<RiskMappingRow>(
      `select ${riskMappingColumns}
         from public.risk_identity_mappings
        where project_id = $1::uuid
        order by created_at desc`,
      [projectId],
    ),
    query<RiskMappingRow>(
      `select ${riskMappingColumns}
         from public.risk_scale_mappings
        where project_id = $1::uuid
        order by created_at desc`,
      [projectId],
    ),
    queryOne<ProgressRagRuleRow>(
      `select id, rule_version, thresholds, note, approved_by, approved_at
         from public.progress_rag_rules
        where project_id = $1::uuid and state = 'active'
        limit 1`,
      [projectId],
    ),
  ]);

  const amberThreshold = Number(ragRow?.thresholds?.amber_below_pp);
  const redThreshold = Number(ragRow?.thresholds?.red_below_pp);
  const activeProgressRagRule: ActiveProgressRagRule | null =
    ragRow && Number.isFinite(amberThreshold) && Number.isFinite(redThreshold)
      ? {
          id: ragRow.id,
          ruleVersion: ragRow.rule_version,
          amberBelowPp: amberThreshold,
          redBelowPp: redThreshold,
          note: ragRow.note,
          approvedBy: ragRow.approved_by,
          approvedAt: ragRow.approved_at,
        }
      : null;

  const costObservations = costRows.map(mapCostObservationRow);
  const costBaselines = baselineRows.map(mapCostBaselineRow);
  const wbsScopeLabels = [
    ...new Set(
      wbsLabelRows
        .map((row) => row.scope_label)
        .filter((label): label is string => Boolean(label)),
    ),
  ].sort((first, second) => first.localeCompare(second));
  const wbsMappings: WbsMapping[] = mappingRows.map(mapWbsMappingRow);
  const milestoneMappings: MilestoneMapping[] = milestoneMappingRows.map(mapMilestoneMappingRow);
  const riskIdentityMappings: RiskMapping[] = riskIdentityRows.map(mapRiskMappingRow);
  const riskScaleMappings: RiskMapping[] = riskScaleRows.map(mapRiskMappingRow);
  const [documentRows, reviewRowsRaw] = await Promise.all([
    query<DocumentMetadataValues & {
      id: string;
      title: string;
      file_name: string;
      processing_status: ProcessingStatus;
      processing_error: string | null;
      content_hash: string | null;
      assurance_observation_parser_version: string | null;
      assurance_observation_contract_version: string | null;
      classification_confidence: number | null;
      classification_reason: string | null;
      document_date: string | null;
      document_date_hint: string | null;
      suggested_document_date: string | null;
      confirmed_document_date: string | null;
      detected_reporting_period: string | null;
      reporting_period_hint: string | null;
      confirmed_reporting_period: string | null;
      workstream_hint: string | null;
      suggested_workstream: string | null;
      workstream: string | null;
      confirmed_workstream: string | null;
    }>(
      `select id, title, file_name, document_type, document_type_hint, suggested_document_type, confirmed_document_type, document_date::text as document_date, document_date_hint::text as document_date_hint, suggested_document_date::text as suggested_document_date, confirmed_document_date::text as confirmed_document_date, processing_status, processing_error, content_hash, assurance_observation_parser_version, assurance_observation_contract_version, evidence_role, suggested_evidence_role, confirmed_evidence_role, classification_confidence, classification_reason, detected_reporting_period::text as detected_reporting_period, reporting_period_hint::text as reporting_period_hint, confirmed_reporting_period::text as confirmed_reporting_period, workstream_hint, suggested_workstream, workstream, confirmed_workstream
         from public.documents
        where project_id = $1::uuid
        order by document_date desc nulls last, created_at desc`,
      [projectId],
    ),
    query<ReviewRow>(
      `select id, reporting_period::text as reporting_period, cutoff_precision, title, status, current_step, analysis_error, analysis_metadata
         from public.assurance_reviews
        where project_id = $1::uuid
        order by reporting_period desc`,
      [projectId],
    ),
  ]);

  const reviewRows = reviewRowsRaw as ReviewRow[];

  // Authoritative currentness per review from the DB (no client fingerprint
  // reimplementation). Fail closed: an RPC error or missing function marks
  // every review as not current so stale verdicts never render as current.
  const currentByReview = new Map<string, boolean>();
  const reviewIdsForCurrentness = reviewRows.map((row) => row.id);
  if (reviewIdsForCurrentness.length > 0) {
    const currentnessResults = await Promise.all(reviewIdsForCurrentness.map(async (id) => {
      try {
        const data = await callRpc<{ current?: unknown } | null>(
          "get_assurance_analysis_state",
          [projectId, id],
          { actorId: user.id },
        );
        const current = typeof data === "object" && data !== null && data.current === true;
        return [id, current] as const;
      } catch {
        return [id, false] as const;
      }
    }));
    for (const [id, current] of currentnessResults) currentByReview.set(id, current);
  }
  const needsReviewDocuments = documentRows.filter(
    (row) => row.processing_status === "needs_review",
  );
  let currentCoverageDocumentIds = new Set<string>();
  if (needsReviewDocuments.length) {
    const coverageRows = await query<{
      document_id: string;
      source_content_hash: string;
      parser_version: string;
      contract_version: string;
    }>(
      `select document_id, source_content_hash, parser_version, contract_version
         from public.assurance_observation_coverage
        where project_id = $1::uuid and document_id = any($2::uuid[])`,
      [projectId, needsReviewDocuments.map((document) => document.id)],
    );
    const versions = new Map(needsReviewDocuments.map((document) => [
      document.id,
      JSON.stringify([
        document.content_hash,
        document.assurance_observation_parser_version,
        document.assurance_observation_contract_version,
      ]),
    ]));
    currentCoverageDocumentIds = new Set(coverageRows.flatMap((coverage) =>
      versions.get(coverage.document_id) === JSON.stringify([
        coverage.source_content_hash,
        coverage.parser_version,
        coverage.contract_version,
      ]) ? [coverage.document_id] : [],
    ));
  }

  const jobDiagnostics = await fetchJobDiagnostics(
    projectId,
    documentRows.map((row) => row.id),
  );
  const documents: AssuranceDocument[] = documentRows.map(
    (row) => {
      const effective = resolveDocumentMetadata(row);
      return {
        id: row.id,
        title: row.title,
        documentType: effective.documentType,
        documentTypeHint: row.document_type_hint,
        suggestedDocumentType: row.suggested_document_type,
        confirmedDocumentType: row.confirmed_document_type,
        documentDate: effective.documentDate,
        suggestedDocumentDate: row.suggested_document_date,
        confirmedDocumentDate: row.confirmed_document_date,
        processingStatus: row.processing_status,
        processingError: row.processing_error,
        hasCurrentAssuranceCoverage: currentCoverageDocumentIds.has(row.id),
        fileName: row.file_name ?? null,
        contentHash: row.content_hash ?? null,
        evidenceRole: effective.evidenceRole,
        suggestedEvidenceRole: row.suggested_evidence_role,
        confirmedEvidenceRole: row.confirmed_evidence_role,
        classificationConfidence: row.classification_confidence,
        classificationReason: row.classification_reason,
        detectedReportingPeriod: effective.reportingPeriod,
        confirmedReportingPeriod: row.confirmed_reporting_period,
        workstreamHint: row.workstream_hint,
        suggestedWorkstream: row.suggested_workstream,
        workstream: effective.workstream,
        confirmedWorkstream: row.confirmed_workstream,
        jobDiagnostic: jobDiagnostics?.get(row.id) ?? null,
      };
    },
  );

  if (reviewRows.length === 0) {
    return {
      membership,
      documents,
      review: null,
      reviews: [] as AssuranceReview[],
      costObservations,
      costBaselines,
      wbsScopeLabels,
      wbsMappings,
      milestoneMappings,
      riskIdentityMappings,
      riskScaleMappings,
      activeProgressRagRule,
    };
  }

  const reviewIds = reviewRows.map((row) => row.id);
  const [linkRows, findingRows, actionRows] = await Promise.all([
    query<{ review_id: string; document_id: string; evidence_role: string }>(
      `select review_id, document_id, evidence_role
         from public.assurance_review_documents
        where review_id = any($1::uuid[])`,
      [reviewIds],
    ),
    query(
      `select id, review_id, domain, condition, severity, headline, explanation, baseline_value, current_value, variance, required_evidence, source_excerpts, confidence, confirmation_state, correction, correction_reason, corrected_at
         from public.assurance_findings
        where review_id = any($1::uuid[])
        order by domain`,
      [reviewIds],
    ),
    query(
      `select id, review_id, finding_id, title, owner_name, due_date, priority, status
         from public.assurance_actions
        where review_id = any($1::uuid[])
        order by priority desc`,
      [reviewIds],
    ),
  ]);

  const links = linkRows as DocumentLinkRow[];
  const findings = findingRows as FindingRow[];
  const actions = actionRows as ActionRow[];
  const reviews = reviewRows.map((row): AssuranceReview => ({
    id: row.id,
    isAnalysisCurrent: currentByReview.get(row.id) ?? false,
    reportingPeriod: row.reporting_period,
    cutoffPrecision: row.cutoff_precision === "date" || row.cutoff_precision === "month"
      ? row.cutoff_precision
      : "unknown",
    title: row.title,
    status: row.status,
    currentStep: row.current_step,
    analysisError: row.analysis_error,
    analysisMetadata: row.analysis_metadata ?? {},
    documents: links
      .filter((link) => link.review_id === row.id)
      .map((link) => ({
        documentId: link.document_id,
        role: link.evidence_role,
      })),
    findings: findings
      .filter((finding) => finding.review_id === row.id)
      .map((finding) => ({
        id: finding.id,
        domain: finding.domain,
        condition: finding.condition,
        severity: finding.severity,
        headline: finding.headline,
        explanation: finding.explanation,
        baselineValue: finding.baseline_value,
        currentValue: finding.current_value,
        variance: finding.variance,
        requiredEvidence: finding.required_evidence ?? [],
        sourceExcerpts: finding.source_excerpts ?? [],
        confidence: finding.confidence,
        confirmationState: finding.confirmation_state,
        correction: finding.correction,
        correctionReason: finding.correction_reason,
        correctedAt: finding.corrected_at,
      })),
    actions: actions
      .filter((action) => action.review_id === row.id)
      .map((action) => ({
        id: action.id,
        findingId: action.finding_id,
        title: action.title,
        ownerName: action.owner_name,
        dueDate: action.due_date,
        priority: action.priority,
        status: action.status,
      })),
  }));

  return {
    membership,
    documents,
    review: reviews[0],
    reviews,
    costObservations,
    costBaselines,
    wbsScopeLabels,
    wbsMappings,
    milestoneMappings,
    riskIdentityMappings,
    riskScaleMappings,
    activeProgressRagRule,
  };
}
