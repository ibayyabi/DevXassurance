import { parseDocumentBuffer } from "../services/document-parser";
import {
  extractDocumentGroups,
  isGuardedBlankFormulaCell,
  normalizeWorkstreamLabel,
  type DocumentExtractionContext,
  type DocumentExtractionGroupStore,
  type DocumentSuggestions,
  type ExtractedAlert,
  type ExtractedFact,
} from "../services/document-extraction";

export type ProcessDocumentJob = DocumentExtractionContext & {
  jobId: string;
  fileBuffer: ArrayBuffer;
};
const MIN_READY_CLASSIFICATION_CONFIDENCE = 0.7;

const NON_BLOCKING_DOCUMENT_WARNING =
  /(?:sheet_interpretation was excluded because the group was not flagged ambiguous by the parser|\b(?:group_metadata_suggestions|Group metadata|header candidate|column role)\b|^Conflicting evidence groups disagreed on suggested_workstream; those metadata fields were left blank\.$)/i;
const FORMULA_PROVENANCE_WARNING = /\b(?:formula_result_unavailable|formula_cache_review_required)\b/i;

function isBlockingDocumentWarning(warning: string): boolean {
  return (
    FORMULA_PROVENANCE_WARNING.test(warning) ||
    !NON_BLOCKING_DOCUMENT_WARNING.test(warning)
  );
}

export async function processDocumentJob(
  job: ProcessDocumentJob,
  groupStore: DocumentExtractionGroupStore,
) {
  const parseStarted = performance.now();
  const parsed = await parseDocumentBuffer(job.fileName, job.fileBuffer);
  console.info("Document processing stage completed", {
    stage: "parse",
    jobId: job.jobId,
    projectId: job.projectId,
    documentId: job.documentId,
    durationMs: Math.round(performance.now() - parseStarted),
    success: parsed.ok,
  });
  if (!parsed.ok) return failedJob(job, parsed.errorCode, parsed.errorMessage);

  const result = await extractDocumentGroups(
    job,
    parsed.chunks,
    parsed.parserMetadata,
    groupStore,
  );
  if (!result.ok) return failedJob(job, result.errorCode, result.errorMessage);

  const extraction = result.extraction;
  const classificationNeedsReview = suggestionsNeedReview(job, extraction.document_suggestions);
  const unresolvedFormulaCells = parsed.chunks.flatMap((chunk) =>
    (chunk.formulaCells ?? []).filter(
      (cell) =>
        ["missing_cache", "cached_empty", "cached_error", "unknown"].includes(cell.formulaCacheStatus) &&
        !isGuardedBlankFormulaCell(chunk, cell, parsed.chunks),
    ),
  );
  const formulaReviewMessages = unresolvedFormulaCells.length
    ? [`Formula results are unavailable for ${unresolvedFormulaCells.length} cell(s); examples: ${unresolvedFormulaCells.slice(0, 3).map((cell) => `${cell.sheetName}!${cell.cellReference} formula "${cell.formula}" (${cell.formulaCacheStatus})`).join("; ")}. Recalculate and save the workbook before relying on formula results.`]
    : [];
  const interpretationReviewMessages = extraction.sheet_interpretations.length
    ? [`${extraction.sheet_interpretations.length} candidate-only XLSX sheet interpretation(s) need reviewer confirmation before use as a mapping.`]
    : [];
  const parserWarnings = Array.isArray(parsed.parserMetadata.warnings)
    ? parsed.parserMetadata.warnings.filter((warning): warning is string => typeof warning === "string")
    : [];
  // Layout drift keeps row values visible but strips their column-role labels,
  // so the affected tables are surfaced for review the way formula caches are.
  const layoutDriftWarnings = parserWarnings.filter((warning) => warning.includes("(layout_drift)"));
  const blockingWarnings = extraction.quality_warnings.filter(isBlockingDocumentWarning);
  const needsReview =
    classificationNeedsReview ||
    blockingWarnings.length > 0 ||
    unresolvedFormulaCells.length > 0 ||
    extraction.sheet_interpretations.length > 0 ||
    layoutDriftWarnings.length > 0;
  const reviewMessages = [
    ...(classificationNeedsReview
      ? [`Review AI artifact type and evidence role; artifact-type confidence must be at least ${MIN_READY_CLASSIFICATION_CONFIDENCE} with no conflicting intake hints. ${extraction.document_suggestions.classification_reason ?? ""}`.trim()]
      : []),
    ...formulaReviewMessages,
    ...interpretationReviewMessages,
    ...layoutDriftWarnings,
    ...blockingWarnings,
  ];
  return {
    jobId: job.jobId,
    projectId: job.projectId,
    documentId: job.documentId,
    status: "completed" as const,
    processing_status: needsReview ? "needs_review" as const : "completed" as const,
    processing_error: needsReview ? [...new Set(reviewMessages)].join(" ").slice(0, 1000) : null,
    chunks: parsed.chunks.map((chunk) => ({
      chunk_index: chunk.chunkIndex,
      chunk_text: chunk.chunkText,
      page_number: chunk.pageNumber ?? null,
      section_label: chunk.sectionLabel ?? null,
      parser_metadata: {
        ...parsed.parserMetadata,
        sourceLocation: chunk.sourceLocation ?? null,
        warnings: parserWarnings.filter((warning) =>
          // A layout_drift warning is scoped to the chunks that carry a
          // drift-flagged row reference; other chunks see the table clean.
          (!warning.includes("(layout_drift)") ||
            (chunk.sourceReferences ?? []).some((reference) => reference.layoutDrift)) &&
          (!warning.includes(' has formula "') ||
            (chunk.formulaCells ?? []).some((cell) =>
              warning.startsWith(`Sheet "${cell.sheetName}" cell ${cell.cellReference} has formula "`),
            )),
        ),
        formulaCells: chunk.formulaCells ?? [],
        sheetInterpretations: extraction.sheet_interpretations.filter((interpretation) =>
          interpretation.source_ids[0] &&
          chunk.sourceReferences?.some((source) => source.sourceId === interpretation.source_ids[0]),
        ),
      },
    })),
    facts: extraction.facts,
    summary: extraction.summary,
    summary_sources: extraction.summary_sources,
    health_snapshots: extraction.health_snapshots,
    alerts: extraction.alerts,
    actions: extraction.actions,
    cost_observations: extraction.cost_observations,
    source_content_hash: extraction.source_content_hash,
    parser_version: extraction.parser_version,
    assurance_observation_contract_version: extraction.assurance_observation_contract_version,
    assurance_observations: extraction.assurance_observations,
    assurance_observation_coverage: extraction.assurance_observation_coverage,
    document_suggestions: extraction.document_suggestions,
    anomalies: buildAnomalies(extraction.alerts, extraction.facts),
    parserMetadata: {
      ...parsed.parserMetadata,
      llmProvider: extraction.provider,
      llmModel: extraction.model,
      sheetInterpretations: extraction.sheet_interpretations,
    },
  };
}

function suggestionsNeedReview(
  job: ProcessDocumentJob,
  suggestions: DocumentSuggestions,
) {
  if (
    !suggestions.suggested_document_type ||
    !suggestions.suggested_evidence_role ||
    suggestions.classification_confidence === null ||
    suggestions.classification_confidence < MIN_READY_CLASSIFICATION_CONFIDENCE
  ) {
    return true;
  }
  // The workstream comparison normalizes code prefixes ("SB01 - Alarm" vs
  // "Alarm" is the same workstream), so a presentation variant never forces a
  // classification review; date and type hints stay exact.
  return [
    [job.documentTypeHint, suggestions.suggested_document_type, false],
    [job.documentDateHint, suggestions.suggested_document_date, false],
    [job.reportingPeriodHint, suggestions.detected_reporting_period, false],
    [job.workstreamHint, suggestions.suggested_workstream, true],
  ].some(([hint, suggestion, isWorkstream]) => {
    if (
      typeof hint !== "string" ||
      typeof suggestion !== "string" ||
      hint.trim() === "" ||
      suggestion.trim() === "" ||
      hint.trim().toLowerCase() === suggestion.trim().toLowerCase()
    ) {
      return false;
    }
    return !(isWorkstream &&
      normalizeWorkstreamLabel(hint) !== "" &&
      normalizeWorkstreamLabel(hint) === normalizeWorkstreamLabel(suggestion));
  });
}

function failedJob(job: ProcessDocumentJob, errorCode: string, errorMessage: string) {
  return {
    jobId: job.jobId,
    projectId: job.projectId,
    documentId: job.documentId,
    status: "failed" as const,
    errorCode,
    errorMessage,
  };
}

function buildAnomalies(alerts: ExtractedAlert[], facts: ExtractedFact[]) {
  const alertAnomalies = alerts.map((alert) => ({
    category: normalizeAnomalyCategory(alert.impacted_area),
    missing_field: null,
    severity: alert.severity,
    title: `${alert.impacted_area} signal requires review`,
    affected_item: alert.explanation.slice(0, 240),
    explanation: alert.explanation,
    impact:
      "Evidence indicates a potential assurance concern that should be reviewed against project controls.",
    impact_rating:
      alert.severity === "critical" || alert.severity === "high"
        ? "High"
        : alert.severity === "medium"
          ? "Medium"
          : "Low",
    recommended_action: alert.recommended_action,
    suggested_owners: [],
    evidence_count: alert.evidence_count,
    absence_type: "not_applicable",
    rationale:
      "Generated from document-processing alert output so dashboard and anomaly views use the same evidence signal.",
  }));

  const accountabilityAnomalies = facts
    .filter(shouldFlagMissingOwner)
    .slice(0, 3)
    .map((fact) => ({
      category: "accountability",
      missing_field: "owner",
      severity: "high" as const,
      title: `Missing owner for ${fact.fact_type}`,
      affected_item: fact.extracted_text.slice(0, 240),
      explanation:
        "The extracted risk or issue does not include a confirmed accountable owner.",
      impact:
        "An unowned project signal may delay mitigation, escalation, or management action.",
      impact_rating: "High",
      recommended_action:
        "Assign an owner and confirm the next mitigation or escalation step.",
      suggested_owners: [],
      evidence_count: 1,
      absence_type: "not_found_in_evidence",
      rationale:
        "Generated by document-processing accountability check for extracted risk and issue facts.",
    }));

  return [...alertAnomalies, ...accountabilityAnomalies].slice(0, 8);
}

function shouldFlagMissingOwner(fact: ExtractedFact) {
  if (fact.fact_type !== "risk" && fact.fact_type !== "issue") return false;

  const text = `${fact.extracted_text} ${fact.original_value} ${fact.excerpt}`.toLowerCase();
  if (
    /\b(owner|owned|assigned|responsible|closed|retired|resolved|complete|completed|approved|green|on track|within budget|under budget|low risk|no high risk|no open|passed)\b/.test(text)
  ) {
    return false;
  }
  return /\b(risk|issue|blocker|delay|overdue|critical|high|missing|unassigned|no owner|not assigned|blocked|failed|failure)\b/.test(text);
}

function normalizeAnomalyCategory(area: string) {
  if (/cost|budget|forecast|overrun|variance/i.test(area)) return "cost";
  if (/schedule|delay|late|milestone|timeline/i.test(area)) return "schedule";
  if (/scope|change/i.test(area)) return "scope";
  if (/governance|approval|audit|readiness/i.test(area)) return "governance";
  if (/owner|accountability|action/i.test(area)) return "accountability";
  return "risk";
}
