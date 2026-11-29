import type {
  CostBaseline,
  CostMeasure,
  CostObservation,
  CostScopeProvenance,
  CostScopeLevel,
  WbsMapping,
} from "@/features/assurance/lib/cost-evidence";
import type { MilestoneMapping } from "@/features/assurance/lib/schedule-comparison";
import type { RiskMapping } from "@/features/assurance/lib/risk-comparison";

// Pure PostgreSQL: the owning document title is joined in (never the
// PostgREST embed syntax). Query sites must select from
// `public.cost_observations c left join public.documents d on d.id = c.document_id`.
export const costObservationColumns =
  "c.id, c.document_id, c.measure, c.source_value, c.normalized_amount, c.currency, c.scope_level, c.scope_label, c.scope_source_id, c.scope_provenance, c.wbs_code, c.wbs_parent_code, c.wbs_name, c.scope_description, c.period_label, c.as_of_date, c.status_label, c.evidence_chunk_index, c.excerpt, c.page_number, c.section_label, c.source_location, jsonb_build_object('title', d.title) as documents";

export const costBaselineColumns =
  "id, scope_level, scope_label, amount, currency, effective_date, state, observation_id, source_document_id, approval_note, approved_at";

export const wbsMappingColumns =
  "id, source_label, canonical_label, state, proposed_by_model, note, accepted_by, accepted_at";

export const milestoneMappingColumns =
  "id, source_label, canonical_label, state, proposed_by_model, note, accepted_by, accepted_at";

export const riskMappingColumns =
  "id, source_label, canonical_label, state, proposed_by_model, note, accepted_by, accepted_at";

export type CostObservationRow = {
  id: string;
  document_id: string;
  measure: CostMeasure;
  source_value: string;
  normalized_amount: number | string | null;
  currency: string | null;
  scope_level: CostScopeLevel;
  scope_label: string | null;
  scope_source_id: string | null;
  scope_provenance: {
    kind: CostScopeProvenance["kind"];
    source_id: string;
    sheet_name: string;
    cell_reference: string;
    excerpt: string;
  }[] | null;
  wbs_code: string | null;
  wbs_parent_code: string | null;
  wbs_name: string | null;
  scope_description: string | null;
  period_label: string | null;
  as_of_date: string | null;
  status_label: string | null;
  evidence_chunk_index: number;
  excerpt: string;
  page_number: number | null;
  section_label: string | null;
  source_location: Record<string, unknown> | null;
  source_content_hash?: string | null;
  parser_version?: string | null;
  contract_version?: string | null;
  documents?: {
    title: string;
    content_hash?: string | null;
    assurance_observation_parser_version?: string | null;
    assurance_observation_contract_version?: string | null;
  } | {
    title: string;
    content_hash?: string | null;
    assurance_observation_parser_version?: string | null;
    assurance_observation_contract_version?: string | null;
  }[] | null;
};

export type CostBaselineRow = {
  id: string;
  scope_level: CostScopeLevel;
  scope_label: string | null;
  amount: number | string;
  currency: string;
  effective_date: string;
  state: "accepted" | "superseded";
  observation_id: string | null;
  source_document_id: string | null;
  approval_note: string | null;
  approved_at: string;
};

export function mapCostObservationRow(row: CostObservationRow): CostObservation {
  const related = Array.isArray(row.documents) ? row.documents[0] : row.documents;
  return {
    id: row.id,
    documentId: row.document_id,
    documentTitle: related?.title ?? null,
    measure: row.measure,
    sourceValue: row.source_value,
    normalizedAmount: numeric(row.normalized_amount),
    currency: row.currency,
    scopeLevel: row.scope_level,
    scopeLabel: row.scope_label,
    scopeSourceId: row.scope_source_id,
    scopeProvenance: row.scope_provenance?.map((item) => ({
      kind: item.kind,
      sourceId: item.source_id,
      sheetName: item.sheet_name,
      cellReference: item.cell_reference,
      excerpt: item.excerpt,
    })) ?? null,
    wbsCode: row.wbs_code,
    wbsParentCode: row.wbs_parent_code,
    wbsName: row.wbs_name,
    scopeDescription: row.scope_description,
    periodLabel: row.period_label,
    asOfDate: row.as_of_date,
    statusLabel: row.status_label,
    evidenceChunkIndex: row.evidence_chunk_index,
    excerpt: row.excerpt,
    pageNumber: row.page_number,
    sectionLabel: row.section_label,
    sourceLocation: scalarRecord(row.source_location),
  };
}

export type WbsMappingRow = {
  id: string;
  source_label: string;
  canonical_label: string;
  state: WbsMapping["state"];
  proposed_by_model: boolean;
  note: string | null;
  accepted_by: string | null;
  accepted_at: string | null;
};

export function mapWbsMappingRow(row: WbsMappingRow): WbsMapping {
  return {
    id: row.id,
    sourceLabel: row.source_label,
    canonicalLabel: row.canonical_label,
    state: row.state,
    proposedByModel: row.proposed_by_model,
    note: row.note,
    acceptedBy: row.accepted_by,
    acceptedAt: row.accepted_at,
  };
}

export type MilestoneMappingRow = {
  id: string;
  source_label: string;
  canonical_label: string;
  state: MilestoneMapping["state"];
  proposed_by_model: boolean;
  note: string | null;
  accepted_by: string | null;
  accepted_at: string | null;
};

export function mapMilestoneMappingRow(row: MilestoneMappingRow): MilestoneMapping {
  return {
    id: row.id,
    sourceLabel: row.source_label,
    canonicalLabel: row.canonical_label,
    state: row.state,
    proposedByModel: row.proposed_by_model,
    note: row.note,
    acceptedBy: row.accepted_by,
    acceptedAt: row.accepted_at,
  };
}

export type RiskMappingRow = {
  id: string;
  source_label: string;
  canonical_label: string;
  state: RiskMapping["state"];
  proposed_by_model: boolean;
  note: string | null;
  accepted_by: string | null;
  accepted_at: string | null;
};

export function mapRiskMappingRow(row: RiskMappingRow): RiskMapping {
  return {
    id: row.id,
    sourceLabel: row.source_label,
    canonicalLabel: row.canonical_label,
    state: row.state,
    proposedByModel: row.proposed_by_model,
    note: row.note,
    acceptedBy: row.accepted_by,
    acceptedAt: row.accepted_at,
  };
}

export function mapCostBaselineRow(row: CostBaselineRow): CostBaseline {
  return {
    id: row.id,
    scopeLevel: row.scope_level,
    scopeLabel: row.scope_label,
    amount: numeric(row.amount) ?? 0,
    currency: row.currency,
    effectiveDate: row.effective_date,
    state: row.state,
    observationId: row.observation_id,
    sourceDocumentId: row.source_document_id,
    approvalNote: row.approval_note,
    approvedAt: row.approved_at,
  };
}

// Postgres numeric arrives as a string through PostgREST.
function numeric(value: number | string | null) {
  if (value === null || value === "") return null;
  const parsed = typeof value === "string" ? Number(value) : value;
  return Number.isFinite(parsed) ? parsed : null;
}

function scalarRecord(value: Record<string, unknown> | null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string | number] =>
      typeof entry[1] === "string" || typeof entry[1] === "number",
  );
  return entries.length ? Object.fromEntries(entries) : null;
}
