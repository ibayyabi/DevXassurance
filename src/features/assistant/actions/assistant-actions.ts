"use server";

import { randomUUID } from "node:crypto";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import {
  ADVISOR_MESSAGES,
  ADVISOR_SYSTEM_PROMPT,
  GENERAL_METHOD_NOTES,
  type PublishedAssessmentSnapshotRow,
  advisorRetrievalQuery,
  advisorSearchFilters,
  boundedAdvisorTurns,
  buildSnapshotRecommendations,
  buildSnapshotSourceHref,
  buildSnapshotSources,
  formatCitedAnswer,
  localizeModelWarning,
  selectRelevantSnapshotSources,
  shouldUseActiveReview,
  validateAdvisorResponse,
} from "@/features/assistant/lib/advisor";
import type {
  AssistantAnswer,
  AssistantRecommendation,
  AssistantSource,
} from "@/features/assistant/lib/types";
import { runOllamaChat } from "@/lib/ai/ollama";
import { callRpc, callRpcRows, query, queryOne } from "@/lib/db/pool";

export type AssistantActionState = {
  conversationId: string;
  activeReviewId: string | null;
  latestSnapshotCutoff?: string | null;
  latestSnapshotStatus?: "complete" | "partial" | null;
  messages: AssistantAnswer[];
};

type RankedChunkRow = {
  chunk_id: string;
  project_id: string;
  document_id: string;
  chunk_index: number;
  chunk_text: string;
  page_number: number | null;
  section_label: string | null;
  parser_metadata: Record<string, unknown> | null;
  document_title: string | null;
  document_file_name: string | null;
  confirmed_evidence_role: string | null;
  confirmed_reporting_period: string | null;
  review_ids: string[] | null;
  rank: number;
};

type FindingRow = {
  domain: string;
  condition: string;
  headline: string;
  explanation: string;
  baseline_document_ids: string[] | null;
  current_document_ids: string[] | null;
};

type ActionRow = {
  id: string;
  title: string;
  owner_name: string | null;
  priority: "low" | "medium" | "high";
};

type InteractionRow = {
  question: string;
  answer: string;
  insufficient_evidence: boolean;
  evidence_links: unknown;
  inferred_claims: string[] | null;
  recommended_action_ids: string[] | null;
};

const MAX_RETRIEVED_SOURCES = 8;
const MAX_DISPLAY_TURNS = 20;
const MAX_QUESTION_CHARACTERS = 1000;
const MAX_RELATED_FINDINGS = 8;
const MAX_RELATED_ACTIONS = 5;
const MAX_SNAPSHOT_CANDIDATES = 12;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export async function loadLatestAssistantConversation(
  projectId: string,
): Promise<AssistantActionState> {
  const { user } = await requireProjectMembership(projectId);
  const [latestConversation, latestReview, latestSnapshotResult] = await Promise.all([
    queryOne<{ conversation_id: string }>(
      `select conversation_id
         from public.assistant_interactions
        where project_id = $1::uuid and user_id = $2::uuid and conversation_id is not null
        order by created_at desc
        limit 1`,
      [projectId, user.id],
    ).then(
      (row) => ({ data: row, error: null }),
      (error) => ({ data: null, error }),
    ),
    queryOne<{ id: string }>(
      `select id from public.assurance_reviews
        where project_id = $1::uuid
        order by reporting_period desc
        limit 1`,
      [projectId],
    ).then(
      (row) => ({ data: row, error: null }),
      (error) => ({ data: null, error }),
    ),
    loadLatestPublishedSnapshot(projectId, null),
  ]);
  if (latestConversation.error || latestReview.error || latestSnapshotResult.error) {
    throw new Error(ADVISOR_MESSAGES.loadContextError);
  }

  const conversationId = isUuid(latestConversation.data?.conversation_id)
    ? latestConversation.data.conversation_id
    : randomUUID();
  const activeReviewId = isUuid(latestReview.data?.id) ? latestReview.data.id : null;
  const { messages } = await loadConversationMessages(
    projectId,
    user.id,
    conversationId,
  );
  return {
    conversationId,
    activeReviewId,
    latestSnapshotCutoff: latestSnapshotResult.snapshot?.cutoff ?? null,
    latestSnapshotStatus: latestSnapshotResult.snapshot?.status ?? null,
    messages,
  };
}

export async function askAssistant(
  previousState: AssistantActionState,
  formData: FormData,
): Promise<AssistantActionState> {
  const projectId = String(formData.get("projectId") ?? "");
  const question = String(formData.get("question") ?? "").trim();
  if (!projectId || !question) return previousState;
  const { user } = await requireProjectMembership(projectId);
  if (question.length > MAX_QUESTION_CHARACTERS) {
    const conversationId = isUuid(previousState.conversationId)
      ? previousState.conversationId
      : randomUUID();
    return {
      conversationId,
      activeReviewId: previousState.activeReviewId ?? null,
      latestSnapshotCutoff: previousState.latestSnapshotCutoff ?? null,
      latestSnapshotStatus: previousState.latestSnapshotStatus ?? null,
      messages: [
        ...previousState.messages,
        unavailableAnswer(
          ADVISOR_MESSAGES.questionTooLongTitle,
          ADVISOR_MESSAGES.questionTooLong(MAX_QUESTION_CHARACTERS),
        ),
      ].slice(-MAX_DISPLAY_TURNS),
    };
  }

  const requestedConversationId = String(
    formData.get("conversationId") ?? previousState.conversationId ?? "",
  );
  const conversationId = isUuid(requestedConversationId)
    ? requestedConversationId
    : randomUUID();
  const requestedReviewId = String(
    formData.get("activeReviewId") ?? previousState.activeReviewId ?? "",
  );
  const reviewScope = await resolveActiveReview(projectId, requestedReviewId);
  const historyResult = await loadConversationMessages(
    projectId,
    user.id,
    conversationId,
  );
  const history = historyResult.messages;
  const retrievalQuery = advisorRetrievalQuery(question, history.at(-1)?.question);
  const filters = advisorSearchFilters(retrievalQuery);
  const retrievalReviewId = shouldUseActiveReview(retrievalQuery)
    ? reviewScope.reviewId
    : null;

  const [retrievalResult, snapshotResult] =
    historyResult.error || reviewScope.error
      ? [
          { error: true as const, sources: [] as AssistantSource[] },
          { error: false as const, snapshot: null as PublishedAssessmentSnapshotRow | null },
        ]
      : await Promise.all([
          retrieveSources(
            projectId,
            retrievalQuery,
            retrievalReviewId,
            filters,
            user.id,
          ),
          loadLatestPublishedSnapshot(projectId, filters.reportingPeriod),
        ]);

  const relevantSnapshotSources =
    !snapshotResult.error && snapshotResult.snapshot
      ? selectRelevantSnapshotSources(
          retrievalQuery,
          buildSnapshotSources(snapshotResult.snapshot),
        )
      : [];
  const combinedSources = [...retrievalResult.sources, ...relevantSnapshotSources];

  let answer: AssistantAnswer;
  if (historyResult.error) {
    answer = unavailableAnswer(question, ADVISOR_MESSAGES.historyLoadError);
  } else if (reviewScope.error) {
    answer = unavailableAnswer(question, ADVISOR_MESSAGES.activeReviewUnverified);
  } else if (retrievalResult.error || snapshotResult.error) {
    answer = unavailableAnswer(question, ADVISOR_MESSAGES.evidenceSearchUnavailable);
  } else if (combinedSources.length === 0) {
    answer = unavailableAnswer(question, ADVISOR_MESSAGES.insufficientEvidence);
  } else {
    answer = await answerFromEvidence(
      question,
      history,
      combinedSources,
      projectId,
      snapshotResult.snapshot,
    );
  }

  const reviewIds = [...new Set(answer.sources.flatMap((source) => source.reviewIds))];
  let persistError: unknown = null;
  try {
    await queryOne(
      `insert into public.assistant_interactions
         (project_id, assurance_review_id, conversation_id, user_id, question, answer,
          insufficient_evidence, evidence_links, inferred_claims, recommended_action_ids)
       values ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8::jsonb, $9::text[], $10::uuid[])
       returning id`,
      [
        projectId,
        reviewIds.length === 1 ? reviewIds[0] : null,
        conversationId,
        user.id,
        question,
        answer.answer,
        answer.insufficientEvidence,
        JSON.stringify(answer.sources),
        // inferred_claims is a text[] column: pass the string array as-is
        // (JSON.stringify would send an invalid array literal).
        answer.inferredClaims,
        answer.recommendations
          .map((recommendation) => recommendation.id)
          .filter(isUuid),
      ],
    );
  } catch (error) {
    persistError = error;
  }

  const latestSnapshotCutoff =
    snapshotResult.snapshot?.cutoff ?? previousState.latestSnapshotCutoff ?? null;
  const latestSnapshotStatus =
    snapshotResult.snapshot?.status ?? previousState.latestSnapshotStatus ?? null;

  if (persistError) {
    return {
      conversationId,
      activeReviewId: reviewScope.reviewId,
      latestSnapshotCutoff,
      latestSnapshotStatus,
      messages: [
        ...history,
        unavailableAnswer(question, ADVISOR_MESSAGES.persistError),
      ].slice(-MAX_DISPLAY_TURNS),
    };
  }

  return {
    conversationId,
    activeReviewId: reviewScope.reviewId,
    latestSnapshotCutoff,
    latestSnapshotStatus,
    messages: [...history, answer].slice(-MAX_DISPLAY_TURNS),
  };
}

async function retrieveSources(
  projectId: string,
  question: string,
  reviewId: string | null,
  filters: ReturnType<typeof advisorSearchFilters>,
  actorId: string,
) {
  let rows: RankedChunkRow[];
  try {
    rows = await callRpcRows<RankedChunkRow>(
      "search_project_document_chunks",
      [
        projectId,
        question,
        filters.evidenceRole,
        filters.reportingPeriod,
        reviewId,
        MAX_RETRIEVED_SOURCES,
      ],
      // The RPC guards on public.current_app_user_id(), which is only set when
      // the transaction carries the acting user.
      { actorId },
    );
  } catch {
    return { error: true as const, sources: [] as AssistantSource[] };
  }

  const sources = new Map<string, AssistantSource>();
  for (const row of rows) {
    if (
      row.project_id !== projectId ||
      typeof row.chunk_id !== "string" ||
      typeof row.document_id !== "string" ||
      !Number.isInteger(row.chunk_index) ||
      typeof row.chunk_text !== "string" ||
      !row.chunk_text.trim() ||
      typeof row.rank !== "number" ||
      !Number.isFinite(row.rank)
    ) {
      continue;
    }
    const sourceLocation = readSourceLocation(row.parser_metadata);
    sources.set(row.chunk_id, {
      id: row.chunk_id,
      documentId: row.document_id,
      chunkIndex: row.chunk_index,
      documentTitle:
        row.document_title ||
        row.document_file_name ||
        ADVISOR_MESSAGES.fallbackDocumentTitle,
      excerpt: row.chunk_text.slice(0, 1600),
      pageNumber: typeof row.page_number === "number" ? row.page_number : null,
      sectionLabel: typeof row.section_label === "string" ? row.section_label : null,
      sourceLocation,
      reportingPeriod:
        typeof row.confirmed_reporting_period === "string"
          ? row.confirmed_reporting_period
          : null,
      evidenceRole:
        typeof row.confirmed_evidence_role === "string"
          ? row.confirmed_evidence_role
          : null,
      reviewIds: Array.isArray(row.review_ids)
        ? row.review_ids.filter((value): value is string => typeof value === "string")
        : [],
      retrievalRank: row.rank,
      sourceKind: "document_chunk",
    });
    if (sources.size >= MAX_RETRIEVED_SOURCES) break;
  }
  return { error: false as const, sources: [...sources.values()] };
}

async function loadLatestPublishedSnapshot(
  projectId: string,
  reportingPeriod: string | null,
): Promise<{ error: boolean; snapshot: PublishedAssessmentSnapshotRow | null }> {
  let data: unknown[];
  try {
    data = await query(
      `select id, project_id, cutoff::text as cutoff, generation, status, published_at::text as published_at,
              source_versions, evidence_gaps, coverage, findings, actions, metadata
         from public.assurance_assessment_snapshots
        where project_id = $1::uuid
          and superseded_at is null
          and status = any($2::text[])
        order by cutoff desc, generation desc
        limit ${MAX_SNAPSHOT_CANDIDATES}`,
      [projectId, ["complete", "partial"]],
    );
  } catch {
    return { error: true, snapshot: null };
  }

  const candidates = data
    .filter(isPublishedSnapshotRow)
    .filter((row) => row.project_id === projectId)
    .sort(
      (left, right) =>
        right.cutoff.localeCompare(left.cutoff) || right.generation - left.generation,
    );

  if (reportingPeriod) {
    const targetMonth = reportingPeriod.slice(0, 7);
    const matched =
      candidates.find((row) => row.cutoff.slice(0, 7) === targetMonth) ?? null;
    return { error: false, snapshot: matched };
  }

  return { error: false, snapshot: candidates[0] ?? null };
}

async function resolveActiveReview(
  projectId: string,
  reviewId: string,
): Promise<{ reviewId: string | null; error: boolean }> {
  if (!reviewId) return { reviewId: null, error: false };
  if (!isUuid(reviewId)) return { reviewId: null, error: true };
  try {
    const data = await queryOne<{ id: string }>(
      "select id from public.assurance_reviews where project_id = $1::uuid and id = $2::uuid limit 1",
      [projectId, reviewId],
    );
    return isUuid(data?.id)
      ? { reviewId: data.id, error: false }
      : { reviewId: null, error: true };
  } catch {
    return { reviewId: null, error: true };
  }
}

async function answerFromEvidence(
  question: string,
  history: AssistantAnswer[],
  sources: AssistantSource[],
  projectId: string,
  snapshot: PublishedAssessmentSnapshotRow | null,
): Promise<AssistantAnswer> {
  const assessment = await loadRelatedAssessment(projectId, sources);
  const priorTurns = boundedAdvisorTurns(
    history.map(({ question: priorQuestion, answer: priorAnswer }) => ({
      question: priorQuestion,
      answer: priorAnswer,
    })),
  );
  const modelResult = await runOllamaChat({
    scope: "assistant",
    system: ADVISOR_SYSTEM_PROMPT,
    user: JSON.stringify({
      question,
      prior_conversation_context_only: priorTurns,
      current_verified_sources: sources.map((source) => ({
        source_id: source.id,
        source_kind: source.sourceKind ?? "document_chunk",
        document_id: source.documentId || null,
        document_title: source.documentTitle,
        location: source.sourceLocation,
        page_number: source.pageNumber,
        section_label: source.sectionLabel,
        confirmed_reporting_period: source.reportingPeriod,
        confirmed_evidence_role: source.evidenceRole,
        snapshot_status: source.snapshotStatus ?? null,
        excerpt: source.excerpt,
      })),
      latest_automatic_snapshot_meta: snapshot
        ? {
            snapshot_id: snapshot.id,
            cutoff: snapshot.cutoff,
            status: snapshot.status,
            generation: snapshot.generation,
          }
        : null,
      related_assessment_findings: assessment.findings,
      related_open_actions: assessment.actions,
    }),
    temperature: 0.1,
    format: "json",
  });

  if (!modelResult.ok) {
    return unavailableAnswer(
      question,
      ADVISOR_MESSAGES.modelUnavailable(localizeModelWarning(modelResult.warning)),
    );
  }

  const validated = validateAdvisorResponse(modelResult.content, sources);
  if (!validated || validated.claims.length === 0) {
    return unavailableAnswer(question, ADVISOR_MESSAGES.unverifiedCitation);
  }

  const usedIds = new Set(validated.claims.flatMap((claim) => claim.sourceIds));
  const citedSources = sources.filter((source) => usedIds.has(source.id));
  const citedPartialSnapshot = citedSources.find(
    (source) =>
      source.sourceKind === "assessment_snapshot" &&
      source.snapshotStatus === "partial" &&
      source.snapshotCutoff,
  );
  const inferredClaims = [...GENERAL_METHOD_NOTES];
  if (citedPartialSnapshot?.snapshotCutoff) {
    inferredClaims.push(
      ADVISOR_MESSAGES.partialSnapshotNote(citedPartialSnapshot.snapshotCutoff),
    );
  }
  if (validated.rejectedClaimCount > 0) {
    inferredClaims.push(ADVISOR_MESSAGES.omittedClaimsNote);
  }

  const manualRecommendations: AssistantRecommendation[] = assessment.actions.map(
    (action) => ({
      id: action.id,
      title: action.title,
      ownerName: action.owner_name,
      priority: action.priority,
      sourcePath: buildSnapshotSourceHref(projectId),
    }),
  );
  const citedSnapshotSource = citedSources.some(
    (source) => source.sourceKind === "assessment_snapshot",
  );
  const recommendations =
    manualRecommendations.length > 0
      ? manualRecommendations
      : citedSnapshotSource && snapshot
        ? buildSnapshotRecommendations(snapshot, projectId)
        : [];

  return {
    question,
    answer: formatCitedAnswer(validated.claims, citedSources),
    insufficientEvidence: false,
    sources: citedSources,
    inferredClaims,
    recommendations,
  };
}

async function loadRelatedAssessment(
  projectId: string,
  sources: AssistantSource[],
) {
  const reviewIds = [...new Set(sources.flatMap((source) => source.reviewIds))];
  if (reviewIds.length === 0) {
    return { findings: [] as FindingRow[], actions: [] as ActionRow[] };
  }

  const [findingRows, actionRows] = await Promise.all([
    query<FindingRow>(
      `select domain, condition, headline, explanation, baseline_document_ids, current_document_ids
         from public.assurance_findings
        where project_id = $1::uuid and review_id = any($2::uuid[])
        limit ${MAX_RELATED_FINDINGS}`,
      [projectId, reviewIds],
    ),
    query<ActionRow>(
      `select id, title, owner_name, priority
         from public.assurance_actions
        where project_id = $1::uuid and review_id = any($2::uuid[]) and status <> 'completed'
        limit ${MAX_RELATED_ACTIONS}`,
      [projectId, reviewIds],
    ),
  ]);
  const relevantDocumentIds = new Set(
    sources.map((source) => source.documentId).filter(Boolean),
  );
  const findings = findingRows.filter(
    (finding) =>
      [
        ...(finding.baseline_document_ids ?? []),
        ...(finding.current_document_ids ?? []),
      ].some((documentId) => relevantDocumentIds.has(documentId)),
  );
  return {
    findings,
    actions: actionRows,
  };
}

async function loadConversationMessages(
  projectId: string,
  userId: string,
  conversationId: string,
) {
  let rows: InteractionRow[];
  try {
    const data = await query<InteractionRow>(
      `select question, answer, insufficient_evidence, evidence_links, inferred_claims, recommended_action_ids
         from public.assistant_interactions
        where project_id = $1::uuid and user_id = $2::uuid and conversation_id = $3
        order by created_at desc
        limit ${MAX_DISPLAY_TURNS}`,
      [projectId, userId, conversationId],
    );
    rows = [...data].reverse();
  } catch {
    return { error: true as const, messages: [] as AssistantAnswer[] };
  }

  const actionIds = [
    ...new Set(rows.flatMap((row) => row.recommended_action_ids ?? [])),
  ].filter(isUuid);
  const recommendations = new Map<string, AssistantRecommendation>();
  if (actionIds.length > 0) {
    const actions = await query<ActionRow>(
      `select id, title, owner_name, priority
         from public.assurance_actions
        where project_id = $1::uuid and id = any($2::uuid[])`,
      [projectId, actionIds],
    );
    for (const action of actions) {
      recommendations.set(action.id, {
        id: action.id,
        title: action.title,
        ownerName: action.owner_name,
        priority: action.priority,
        sourcePath: buildSnapshotSourceHref(projectId),
      });
    }
  }

  return {
    error: false as const,
    messages: rows
      .filter((row) => typeof row.question === "string" && typeof row.answer === "string")
      .map((row) => ({
        question: row.question,
        answer: row.answer,
        insufficientEvidence: row.insufficient_evidence === true,
        sources: parseStoredSources(row.evidence_links),
        inferredClaims: Array.isArray(row.inferred_claims)
          ? row.inferred_claims.filter((claim): claim is string => typeof claim === "string")
          : [],
        recommendations: (row.recommended_action_ids ?? [])
          .map((id) => recommendations.get(id))
          .filter((recommendation): recommendation is AssistantRecommendation =>
            Boolean(recommendation),
          ),
      })),
  };
}

function isPublishedSnapshotRow(
  value: unknown,
): value is PublishedAssessmentSnapshotRow {
  return (
    isRecord(value) &&
    isUuid(value.id) &&
    isUuid(value.project_id) &&
    typeof value.cutoff === "string" &&
    value.cutoff.trim().length > 0 &&
    typeof value.generation === "number" &&
    Number.isFinite(value.generation) &&
    (value.status === "complete" || value.status === "partial") &&
    (value.superseded_at === undefined || value.superseded_at === null)
  );
}

function parseStoredSources(value: unknown): AssistantSource[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isAssistantSource);
}

function isAssistantSource(value: unknown): value is AssistantSource {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.documentId === "string" &&
    Number.isInteger(value.chunkIndex) &&
    typeof value.documentTitle === "string" &&
    typeof value.excerpt === "string" &&
    (value.pageNumber === null || typeof value.pageNumber === "number") &&
    (value.sectionLabel === null || typeof value.sectionLabel === "string") &&
    Array.isArray(value.reviewIds) &&
    typeof value.retrievalRank === "number" &&
    (value.sourceKind === undefined ||
      value.sourceKind === "document_chunk" ||
      value.sourceKind === "assessment_snapshot") &&
    (value.snapshotId === undefined ||
      value.snapshotId === null ||
      typeof value.snapshotId === "string") &&
    (value.snapshotCutoff === undefined ||
      value.snapshotCutoff === null ||
      typeof value.snapshotCutoff === "string") &&
    (value.snapshotStatus === undefined ||
      value.snapshotStatus === null ||
      value.snapshotStatus === "complete" ||
      value.snapshotStatus === "partial")
  );
}

function readSourceLocation(
  parserMetadata: Record<string, unknown> | null,
): Record<string, string | number> | null {
  if (!isRecord(parserMetadata?.sourceLocation)) return null;
  const location: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(parserMetadata.sourceLocation)) {
    if (typeof value === "string" || typeof value === "number") location[key] = value;
  }
  return location;
}

function unavailableAnswer(question: string, answer: string): AssistantAnswer {
  return {
    question,
    answer,
    insufficientEvidence: true,
    sources: [],
    inferredClaims: [],
    recommendations: [],
  };
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
