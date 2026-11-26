import { NextResponse, type NextRequest } from "next/server";
import { createLeaseHeartbeat } from "@/features/documents/lib/lease-heartbeat";
import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isTransientDocumentWriteFailure, retryDocumentWrite } from "@/features/documents/lib/document-write-retry";
import { processDocumentJob } from "../../../../../worker/src/jobs/process-document";
import { documentSuggestionUpdateFields } from "../../../../../worker/src/services/document-extraction";
import type {
  DocumentExtractionGroupCacheRow,
  DocumentExtractionGroupStore,
  ExtractedCostObservation,
  ExtractedAssuranceObservationCoverage,
  ExtractedAssuranceObservations,
} from "../../../../../worker/src/services/document-extraction";

type WorkerRequest = {
  job_id?: string;
  claim_token?: string;
  project_id?: string;
  document_id?: string;
};

type StoredDocument = {
  id: string;
  project_id: string;
  title: string | null;
  file_name: string;
  storage_bucket: string;
  storage_path: string;
  document_type_hint: string | null;
  document_date_hint: string | null;
  reporting_period_hint: string | null;
  workstream_hint: string | null;
};

const CACHE_QUERY_BATCH_SIZE = 100;
const TRANSIENT_JOB_ERRORS: Record<string, true> = {
  assurance_observation_persistence_failed: true,
  cost_observation_persistence_failed: true,
  document_lookup_failed: true,
  extraction_group_cache_unavailable: true,
  extraction_group_checkpoint_failed: true,
  llm_provider_transient_failure: true,
  storage_download_transient_failure: true,
  suggestion_persistence_failed: true,
};

export async function POST(request: NextRequest) {
  const expectedSecret = process.env.XASS_WORKER_SECRET;

  if (!expectedSecret) {
    return NextResponse.json(
      { ok: false, error: "Document worker authentication is not configured." },
      { status: 503 },
    );
  }

  const providedSecret = request.headers.get("x-xass-worker-secret");
  if (providedSecret !== expectedSecret) {
    return NextResponse.json(
      { ok: false, error: "Invalid worker secret." },
      { status: 401 },
    );
  }

  const payload = (await request.json()) as WorkerRequest;
  const jobId = payload.job_id;
  const claimToken = payload.claim_token;
  const projectId = payload.project_id;
  const documentId = payload.document_id;
  if (!jobId || !claimToken || !projectId || !documentId) {
    return NextResponse.json(
      { ok: false, error: "job_id, claim_token, project_id, and document_id are required." },
      { status: 400 },
    );
  }

  const supabase = createServiceRoleClient();
  const { data: claimedJob, error: claimError } = await supabase
    .from("ai_jobs")
    .select("id, project_id, document_id")
    .eq("id", jobId)
    .eq("claim_token", claimToken)
    .eq("job_type", "parse_document")
    .eq("status", "processing")
    .maybeSingle();
  if (claimError || !claimedJob) return notOwnedResponse();
  if (claimedJob.project_id !== projectId || claimedJob.document_id !== documentId) {
    return notOwnedResponse("document_project_mismatch");
  }
  const initialLeaseStartedAt = performance.now();
  const { error: initialLeaseError } = await supabase.rpc("extend_document_job_lease", {
    p_job_id: jobId,
    p_claim_token: claimToken,
    p_minutes: 30,
  });
  if (initialLeaseError) return notOwnedResponse();
  // Each worker invocation gets its own ownership check and abort signal.
  // Database fencing remains authoritative for every durable write.
  const heartbeat = createLeaseHeartbeat(supabase, jobId, claimToken, {
    initialLeaseStartedAt,
  });
  const workerStarted = performance.now();
  let workerOutcome = "failed";
  try {
    // Compare monotonic elapsed time to the last known lease deadline; timers
    // can be delayed beyond that deadline.
    if (!heartbeat.owns()) return notOwnedResponse();
    const { data, error } = await supabase
      .from("documents")
      .select(
        "id, project_id, title, file_name, storage_bucket, storage_path, document_type_hint, document_date_hint, reporting_period_hint, workstream_hint",
      )
      .eq("id", documentId)
      .eq("project_id", projectId)
      .maybeSingle();
    if (!heartbeat.owns()) return notOwnedResponse();

    if (error) {
      return retryableResponse(supabase, {
        jobId,
        claimToken,
        projectId,
        documentId,
        errorCode: "document_lookup_failed",
        errorMessage: "The stored document could not be verified for this project.",
      });
    }

    if (!data) {
      return terminalFailureResponse(supabase, {
        jobId,
        claimToken,
        projectId,
        documentId,
        errorCode: "document_project_mismatch",
        errorMessage: "The document was not found in the requested project.",
      }, 404);
    }

    const document = data as StoredDocument;
    const downloadStarted = performance.now();
    const { data: file, error: storageError } = await supabase.storage
      .from(document.storage_bucket)
      .download(document.storage_path);
    if (!heartbeat.owns()) return notOwnedResponse();
    console.info("Document worker stage completed", {
      stage: "download",
      jobId,
      projectId,
      documentId,
      durationMs: Math.round(performance.now() - downloadStarted),
      outcome: storageError || !file ? "failed" : "success",
    });

    if (storageError || !file) {
      const message = "The stored document could not be downloaded.";
      const status = Number(
        (storageError as { statusCode?: unknown; status?: unknown } | null)?.statusCode ??
        (storageError as { statusCode?: unknown; status?: unknown } | null)?.status,
      );
      const transient = status === 408 || status === 429 || status >= 500;
      const errorCode = transient ? "storage_download_transient_failure" : "storage_download_failed";
      const failure = { jobId, claimToken, projectId, documentId, errorCode, errorMessage: message };
      return transient
        ? retryableResponse(supabase, failure)
        : terminalFailureResponse(supabase, failure, 502);
    }

    const fileBuffer = await file.arrayBuffer();
    if (!heartbeat.owns()) return notOwnedResponse();
    const processingStarted = performance.now();
    const result = await processDocumentJob(
      {
        jobId,
        projectId,
        documentId,
        title: document.title,
        fileName: document.file_name,
        documentTypeHint: document.document_type_hint,
        documentDateHint: document.document_date_hint,
        reportingPeriodHint: document.reporting_period_hint,
        workstreamHint: document.workstream_hint,
        fileBuffer,
        ownsJob: () => heartbeat.owns(),
        ownershipSignal: heartbeat.ownershipSignal,
      },
      createExtractionGroupStore(supabase, jobId, claimToken),
    );
    if (!heartbeat.owns()) return notOwnedResponse();
    console.info("Document worker stage completed", {
      stage: "processing",
      jobId,
      projectId,
      documentId,
      durationMs: Math.round(performance.now() - processingStarted),
      outcome: result.status === "failed" ? "failed" : "success",
    });

    if (result.status === "failed") {
      if (
        result.errorCode === "extraction_group_checkpoint_rejected" ||
        result.errorCode === "llm_provider_ownership_lost"
      ) return notOwnedResponse();
      const failure = {
        jobId,
        claimToken,
        projectId,
        documentId,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
      };
      return TRANSIENT_JOB_ERRORS[result.errorCode]
        ? retryableResponse(supabase, failure)
        : terminalFailureResponse(supabase, failure, 422);
    }

    const chunkWriteStarted = performance.now();
    const chunkWrite = await saveDocumentChunks(supabase, {
      jobId,
      claimToken,
      chunks: result.chunks,
    });
    console.info("Document worker stage completed", {
      stage: "chunk_upsert",
      jobId,
      projectId,
      documentId,
      durationMs: Math.round(performance.now() - chunkWriteStarted),
      outcome: chunkWrite.error ? "failed" : "success",
    });
    if (chunkWrite.error) {
      if (isOwnershipRejection(chunkWrite.error)) return notOwnedResponse();
      const failure = {
        jobId, claimToken, projectId, documentId,
        errorCode: "document_chunk_checkpoint_failed",
        errorMessage: "Document chunks could not be persisted.",
      };
      return chunkWrite.transient
        ? retryableResponse(supabase, failure)
        : terminalFailureResponse(supabase, failure, 502);
    }
    const costWrite = await persistCostObservations(
      supabase,
      jobId,
      claimToken,
      result.cost_observations,
      result.chunks,
      result.source_content_hash,
      result.parser_version,
      result.assurance_observation_contract_version,
    );
    if (costWrite.error) {
      if (isOwnershipRejection(costWrite.error)) return notOwnedResponse();
      const failure = {
        jobId,
        claimToken,
        projectId,
        documentId,
        errorCode: "cost_observation_persistence_failed",
        errorMessage: "Validated cost evidence could not be persisted.",
      };
      return costWrite.transient
        ? retryableResponse(supabase, failure)
        : terminalFailureResponse(supabase, failure, 502);
    }

    const observationWrite = await persistAssuranceObservations(
      supabase,
      jobId,
      claimToken,
      result.source_content_hash,
      result.parser_version,
      result.assurance_observation_contract_version,
      result.assurance_observations,
      result.assurance_observation_coverage,
      result.chunks,
    );
    if (observationWrite.error) {
      if (isOwnershipRejection(observationWrite.error)) return notOwnedResponse();
      const failure = {
        jobId,
        claimToken,
        projectId,
        documentId,
        errorCode: "assurance_observation_persistence_failed",
        errorMessage: "Validated assurance observations and coverage could not be persisted.",
      };
      return observationWrite.transient
        ? retryableResponse(supabase, failure)
        : terminalFailureResponse(supabase, failure, 502);
    }

    const suggestionWrite = await retryDocumentWrite(async () =>
      await supabase.rpc("persist_document_suggestions", {
        p_job_id: jobId,
        p_claim_token: claimToken,
        p_suggestions: documentSuggestionUpdateFields(result.document_suggestions),
      }),
    );

    if (suggestionWrite.error) {
      if (isOwnershipRejection(suggestionWrite.error)) return notOwnedResponse();
      const failure = {
        jobId,
        claimToken,
        projectId,
        documentId,
        errorCode: "suggestion_persistence_failed",
        errorMessage: "Validated document suggestions could not be persisted.",
      };
      return suggestionWrite.transient
        ? retryableResponse(supabase, failure)
        : terminalFailureResponse(supabase, failure, 502);
    }

    // TODO(temporary-dev): Opsi B temporary auto-confirm for local testing only;
    // keep XASS_DEV_AUTO_CONFIRM_METADATA unset in production on Supabase.
    if (process.env.XASS_DEV_AUTO_CONFIRM_METADATA === "1") {
      await devAutoConfirmDocumentMetadata(supabase, projectId, document, result);
    }

    workerOutcome = "success";
    return NextResponse.json({
      ok: true,
      worker: "next_document_worker",
      processing_status: result.processing_status,
      processing_error: result.processing_error,
      chunks: result.chunks,
      facts: result.facts,
      summary: result.summary,
      summary_sources: result.summary_sources,
      health_snapshots: result.health_snapshots,
      alerts: result.alerts,
      actions: result.actions,
      cost_observations: result.cost_observations,
      source_content_hash: result.source_content_hash,
      parser_version: result.parser_version,
      assurance_observation_contract_version: result.assurance_observation_contract_version,
      assurance_observations: result.assurance_observations,
      assurance_observation_coverage: result.assurance_observation_coverage,
      document_suggestions: result.document_suggestions,
      anomalies: result.anomalies,
      parser_metadata: result.parserMetadata,
    });
  } catch (error) {
    if (!heartbeat.owns() || isOwnershipRejection(error)) return notOwnedResponse();
    const transient = isTransientDocumentWriteFailure(error);
    const failure = {
      jobId,
      claimToken,
      projectId,
      documentId,
      errorCode: transient ? "worker_transport_transient_failure" : "worker_unhandled_error",
      errorMessage: transient
        ? "A transient network failure interrupted document processing."
        : "The document worker could not complete processing.",
    };
    return transient
      ? retryableResponse(supabase, failure)
      : terminalFailureResponse(supabase, failure, 500);
  }
  finally {
    heartbeat.stop();
    console.info("Document worker stage completed", {
      stage: "worker_total",
      jobId,
      projectId,
      documentId,
      durationMs: Math.round(performance.now() - workerStarted),
      outcome: workerOutcome,
    });
}
}

/**
 * Replaces this document's cost evidence with the validated observations from
 * this run. Each row keeps the source wording and resolves its exact location
 * from the chunk it cited.
 */
async function persistCostObservations(
  supabase: SupabaseClient,
  jobId: string,
  claimToken: string,
  observations: ExtractedCostObservation[],
  chunks: {
    chunk_index: number;
    page_number: number | null;
    section_label: string | null;
    parser_metadata: Record<string, unknown>;
  }[],
  sourceContentHash: string,
  parserVersion: string,
  contractVersion: string,
) {
  const chunksByIndex = new Map(chunks.map((chunk) => [chunk.chunk_index, chunk]));
  return await retryDocumentWrite(async () =>
    await supabase.rpc("persist_cost_observations", {
      p_job_id: jobId,
      p_claim_token: claimToken,
      p_source_content_hash: sourceContentHash,
      p_parser_version: parserVersion,
      p_contract_version: contractVersion,
      p_observations: observations.map((observation) => {
        const chunk = chunksByIndex.get(observation.evidence_chunk_index);
        const sourceLocation = observation.source_location ?? chunk?.parser_metadata?.sourceLocation;
        return {
          measure: observation.measure,
          source_value: observation.source_value,
          normalized_amount: observation.normalized_amount,
          currency: observation.currency,
          scope_level: observation.scope_level,
          scope_label: observation.scope_label,
          scope_source_id: observation.scope_source_id ?? null,
          scope_provenance: observation.scope_provenance ?? null,
          wbs_code: observation.wbs_code,
          wbs_parent_code: observation.wbs_parent_code,
          wbs_name: observation.wbs_name,
          scope_description: observation.scope_description,
          period_label: observation.period_label,
          as_of_date: observation.as_of_date,
          status_label: observation.status_label,
          evidence_chunk_index: observation.evidence_chunk_index,
          excerpt: observation.excerpt,
          page_number: chunk?.page_number ?? null,
          section_label: chunk?.section_label ?? null,
          source_location:
            sourceLocation && typeof sourceLocation === "object" && !Array.isArray(sourceLocation)
              ? sourceLocation
              : null,
        };
      }),
    }),
  );
}

async function persistAssuranceObservations(
  supabase: SupabaseClient,
  jobId: string,
  claimToken: string,
  sourceContentHash: string,
  parserVersion: string,
  contractVersion: string,
  observations: ExtractedAssuranceObservations,
  coverage: ExtractedAssuranceObservationCoverage[],
  chunks: {
    chunk_index: number;
    page_number: number | null;
    section_label: string | null;
    parser_metadata: Record<string, unknown>;
  }[],
) {
  const chunksByIndex = new Map(chunks.map((chunk) => [chunk.chunk_index, chunk]));
  const rows = [
    ...observations.milestones.map((observation) => ({ domain: "schedule", observation_type: "milestone", observation })),
    ...observations.progress.map((observation) => ({ domain: "progress", observation_type: "progress", observation })),
    ...observations.risk_snapshots.map((observation) => ({ domain: "risk", observation_type: "risk_snapshot", observation })),
    ...observations.risk_register_statements.map((observation) => ({ domain: "risk", observation_type: "risk_register_statement", observation })),
  ].map(({ domain, observation_type, observation }) => {
    const chunk = chunksByIndex.get(observation.evidence_chunk_index);
    const sourceLocation = observation.source_location ?? chunk?.parser_metadata?.sourceLocation;
    return {
      domain,
      observation_type,
      observation,
      evidence_chunk_index: observation.evidence_chunk_index,
      excerpt: observation.excerpt,
      page_number: chunk?.page_number ?? null,
      section_label: chunk?.section_label ?? null,
      source_location:
        sourceLocation && typeof sourceLocation === "object" && !Array.isArray(sourceLocation)
          ? sourceLocation
          : null,
    };
  });
  return await retryDocumentWrite(async () =>
    await supabase.rpc("persist_assurance_observations", {
      p_job_id: jobId,
      p_claim_token: claimToken,
      p_source_content_hash: sourceContentHash,
      p_parser_version: parserVersion,
      p_contract_version: contractVersion,
      p_observations: rows,
      p_coverage: coverage,
    }),
  );
}

async function saveDocumentChunks(
  supabase: SupabaseClient,
  {
    jobId,
    claimToken,
    chunks,
  }: {
    jobId: string;
    claimToken: string;
    chunks: {
      chunk_index: number;
      chunk_text: string;
      page_number: number | null;
      section_label: string | null;
      parser_metadata: Record<string, unknown>;
    }[];
  },
) {
  return await retryDocumentWrite(async () =>
    await supabase.rpc("save_document_chunks", {
      p_job_id: jobId,
      p_claim_token: claimToken,
      p_chunks: chunks.map((chunk) => ({
        chunk_index: chunk.chunk_index,
        chunk_text: chunk.chunk_text,
        page_number: chunk.page_number,
        section_label: chunk.section_label,
        parser_metadata: chunk.parser_metadata,
      })),
    }),
  );
}
function createExtractionGroupStore(
  supabase: SupabaseClient,
  jobId: string,
  claimToken: string,
): DocumentExtractionGroupStore {
  return {
    async loadGroups(projectId, documentId, groupKeys) {
      // Project-scoped on purpose: group keys are content-addressed (chunk
      // texts + locators + parser/schema versions), so a next-week workbook's
      // unchanged groups may reuse a sibling document's completed results.
      // Same-document rows take precedence in the extraction layer; failed
      // rows from other documents are never reusable.
      const rows: DocumentExtractionGroupCacheRow[] = [];
      for (let offset = 0; offset < groupKeys.length; offset += CACHE_QUERY_BATCH_SIZE) {
        const keys = groupKeys.slice(offset, offset + CACHE_QUERY_BATCH_SIZE);
        const { data, error } = await supabase
          .from("document_extraction_groups")
          .select(
            "project_id, document_id, group_key, status, result, attempt_count, provider, model",
          )
          .eq("project_id", projectId)
          .in("group_key", keys);

        if (error) throw new Error("The extraction-group cache could not be read.");
        for (const row of data ?? []) {
          if (row.status !== "completed" && row.status !== "failed") {
            throw new Error("The extraction-group cache contains an invalid status.");
          }
          rows.push({
            projectId: row.project_id,
            documentId: row.document_id,
            groupKey: row.group_key,
            status: row.status,
            result: row.result,
            attemptCount: row.attempt_count,
            provider: row.provider,
            model: row.model,
          });
        }
      }
      return rows;
    },

    async saveGroup(group) {
      const started = performance.now();
      const write = await retryDocumentWrite(async () =>
        await supabase.rpc("save_extraction_group", {
          p_job_id: jobId,
          p_claim_token: claimToken,
          p_group: {
            group_key: group.groupKey,
            content_hash: group.contentHash,
            parser_version: group.parserVersion,
            schema_version: group.schemaVersion,
            group_index: group.groupIndex,
            chunk_start_index: group.chunkStartIndex,
            chunk_end_index: group.chunkEndIndex,
            status: group.status,
            result: group.result,
            attempt_count: group.attemptCount,
            provider: group.provider,
            model: group.model,
            last_error: group.lastError,
          },
        }),
      );
      console.info("Document worker stage completed", {
        stage: "group_checkpoint",
        jobId,
        projectId: group.projectId,
        documentId: group.documentId,
        groupIndex: group.groupIndex,
        durationMs: Math.round(performance.now() - started),
        outcome: write.error ? "failed" : "success",
      });
      if (write.error) {
        throw Object.assign(
          new Error(write.error.message ?? "The extraction-group cache could not be written."),
          { code: write.error.code, retryable: write.transient },
        );
      }
    },
  };
}
function isOwnershipRejection(error: unknown) {
  return Boolean(
    error &&
      typeof error === "object" &&
      "message" in error &&
      typeof error.message === "string" &&
      (error.message.includes("Ownership rejected") ||
        error.message.includes("Lease extension rejected")),
  );
}

function notOwnedResponse(errorCode = "stale_claim_token") {
  return NextResponse.json(
    {
      ok: false,
      status: "not_owned",
      errorCode,
      errorMessage: "This attempt lost ownership of the job; no durable write was committed.",
    },
    { status: 409 },
  );
}


function failedResponse(errorCode: string, errorMessage: string, status: number) {
  return NextResponse.json(
    { ok: false, status: "failed", errorCode, errorMessage },
    { status },
  );
}

async function terminalFailureResponse(
  supabase: SupabaseClient,
  failure: {
    jobId: string;
    claimToken: string;
    projectId: string;
    documentId: string;
    errorCode: string;
    errorMessage: string;
  },
  status: number,
) {
  const persisted = await markJobFailed(supabase, failure);
  if (!persisted) {
    return failedResponse(
      "failure_status_persistence_failed",
      "Failure status could not be recorded; lease recovery will reconcile the job.",
      500,
    );
  }
  return failedResponse(failure.errorCode, failure.errorMessage, status);
}

async function retryableResponse(
  supabase: SupabaseClient,
  failure: {
    jobId: string;
    claimToken: string;
    projectId: string;
    documentId: string;
    errorCode: string;
    errorMessage: string;
  },
) {
  const persisted = await markJobForRetry(supabase, failure);
  if (!persisted) {
    return failedResponse(
      "retry_status_persistence_failed",
      "Retry state could not be recorded because the job is no longer active or the database write failed.",
      500,
    );
  }
  if (persisted === "failed") {
    return failedResponse(
      "retry_limit_exceeded",
      "Document processing failed after the maximum number of attempts.",
      422,
    );
  }
  return NextResponse.json(
    {
      ok: false,
      status: "retrying",
      errorCode: failure.errorCode,
      errorMessage: failure.errorMessage,
    },
    { status: 503 },
  );
}

async function markJobFailed(
  supabase: SupabaseClient,
  {
    jobId,
    claimToken,
    projectId,
    documentId,
    errorCode,
    errorMessage,
  }: {
    jobId: string;
    claimToken: string;
    projectId: string;
    documentId: string;
    errorCode: string;
    errorMessage: string;
  },
) {
  try {
    const { data, error } = await supabase.rpc("fail_document_job_attempt", {
      fail_claim_token: claimToken,
      fail_job_id: jobId,
      fail_project_id: projectId,
      fail_document_id: documentId,
      fail_error_code: errorCode,
      fail_error_message: errorMessage.slice(0, 1000),
    });
    return !error && data === true;
  } catch {
    return false;
  }
}

async function markJobForRetry(
  supabase: SupabaseClient,
  {
    jobId,
    claimToken,
    projectId,
    documentId,
    errorCode,
    errorMessage,
  }: {
    jobId: string;
    claimToken: string;
    projectId: string;
    documentId: string;
    errorCode: string;
    errorMessage: string;
  },
) {
  try {
    const { data, error } = await supabase.rpc("retry_document_job_attempt", {
      retry_claim_token: claimToken,
      retry_job_id: jobId,
      retry_project_id: projectId,
      retry_document_id: documentId,
      retry_error_code: errorCode,
      retry_error_message: errorMessage.slice(0, 1000),
    });
    return !error && (data === "queued" || data === "failed") ? data : null;
  } catch {
    return null;
  }
}

const DEV_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEV_MONTH_MAP: Record<string, string> = {
  januari: "01", january: "01", jan: "01",
  februari: "02", february: "02", feb: "02",
  maret: "03", march: "03", mar: "03",
  april: "04", apr: "04",
  mei: "05", may: "05",
  juni: "06", june: "06", jun: "06",
  juli: "07", july: "07", jul: "07",
  agustus: "08", august: "08", ags: "08", aug: "08",
  september: "09", sept: "09", sep: "09",
  oktober: "10", october: "10", okt: "10", oct: "10",
  nopember: "11", november: "11", nov: "11",
  desember: "12", december: "12", des: "12", dec: "12",
};

function isValidIsoDateString(value: unknown): value is string {
  if (typeof value !== "string" || !DEV_ISO_DATE_RE.test(value.trim())) return false;
  const trimmed = value.trim();
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === trimmed;
}

function extractFilenameDate(fileName: string): string | null {
  const isoMatch = /(?:^|[^\d])(20\d{2}-\d{2}-\d{2})(?:[^\d]|$)/.exec(fileName);
  if (isoMatch && isValidIsoDateString(isoMatch[1])) return isoMatch[1];
  const monthMatch = new RegExp(
    `(?:^|[^\\da-z])(\\d{1,2})\\s+(${Object.keys(DEV_MONTH_MAP).join("|")})[a-z]*\\s+(20\\d{2})(?:$|[^\\da-z])`,
    "i",
  ).exec(fileName);
  if (monthMatch) {
    const day = monthMatch[1].padStart(2, "0");
    const month = DEV_MONTH_MAP[monthMatch[2].toLowerCase()];
    const candidate = `${monthMatch[3]}-${month}-${day}`;
    if (isValidIsoDateString(candidate)) return candidate;
  }
  return null;
}

// TODO(temporary-dev): Opsi B temporary auto-confirm for local development testing.
// Populates only missing confirmed_evidence_role and confirmed_reporting_period so
// bulk uploads automatically flow into automatic snapshots without per-file clicks.
// Never overwrites human-confirmed fields; keep disabled (unset) in production.
async function devAutoConfirmDocumentMetadata(
  supabase: SupabaseClient,
  projectId: string,
  document: StoredDocument,
  result: {
    parserMetadata?: Record<string, unknown> | null;
    document_suggestions?: {
      suggested_evidence_role?: unknown;
      detected_reporting_period?: unknown;
      suggested_document_date?: unknown;
    } | null;
    assurance_observations?: {
      progress?: Array<{ as_of_date?: string | null }>;
      risk_snapshots?: Array<{ as_of_date?: string | null }>;
      milestones?: Array<{ date?: string | null }>;
    } | null;
  },
) {
  const { data: existing, error: readError } = await supabase
    .from("documents")
    .select("confirmed_evidence_role, confirmed_reporting_period")
    .eq("id", document.id)
    .eq("project_id", projectId)
    .maybeSingle();
  if (readError || !existing) return;

  const existingRow = existing as {
    confirmed_evidence_role: string | null;
    confirmed_reporting_period: string | null;
  };
  if (existingRow.confirmed_evidence_role && existingRow.confirmed_reporting_period) return;

  const nameAndTitle = `${document.file_name} ${document.title ?? ""}`;
  const rawCutoffs = Array.isArray(result.parserMetadata?.reportingCutoffs)
    ? result.parserMetadata.reportingCutoffs
    : [];
  const uniqueParserCutoffs = [
    ...new Set(
      rawCutoffs
        .map((entry) => (entry && typeof entry === "object" ? (entry as { dateIso?: unknown }).dateIso : null))
        .filter(isValidIsoDateString),
    ),
  ];

  let role = existingRow.confirmed_evidence_role;
  if (!role) {
    const suggestedRole = result.document_suggestions?.suggested_evidence_role;
    if (/\b(?:mom|minutes\s+of\s+meeting|notulen)\b/iu.test(nameAndTitle)) {
      role = "supporting";
    } else if (
      uniqueParserCutoffs.length > 0 ||
      /\b(?:weekly|mingguan|subcontractor|progress\s*report|w[1-9]\d?)\b/iu.test(nameAndTitle)
    ) {
      role = "current";
    } else if (
      /\b(?:baseline|kegiatan|rab|spesifikasi\s*teknis|perhitungan|pengajuan\s+pembelian|master\s+schedule|kontrak)\b/iu.test(
        nameAndTitle,
      )
    ) {
      role = "baseline";
    } else if (
      suggestedRole === "baseline" ||
      suggestedRole === "current" ||
      suggestedRole === "supporting"
    ) {
      role = suggestedRole;
    }
  }

  let cutoff = existingRow.confirmed_reporting_period;
  if (!cutoff && role) {
    const suggestions = result.document_suggestions;
    const progressDates = [
      ...(result.assurance_observations?.progress ?? []),
      ...(result.assurance_observations?.risk_snapshots ?? []),
    ]
      .map((row) => row.as_of_date)
      .filter(isValidIsoDateString);
    const uniqueProgressDates = [...new Set(progressDates)];

    if (uniqueParserCutoffs.length === 1) {
      cutoff = uniqueParserCutoffs[0];
    } else if (role === "baseline") {
      // Keep baseline documents aligned on the same anchor period so a later
      // baseline cost/meeting date does not supersede KEGIATAN or RAB scopes.
      cutoff = isValidIsoDateString(suggestions?.detected_reporting_period)
        ? suggestions!.detected_reporting_period.trim()
        : `${new Date().getUTCFullYear()}-01-01`;
    } else if (isValidIsoDateString(suggestions?.detected_reporting_period)) {
      cutoff = suggestions!.detected_reporting_period.trim();
    } else if (isValidIsoDateString(suggestions?.suggested_document_date)) {
      cutoff = suggestions!.suggested_document_date.trim();
    } else if (uniqueProgressDates.length === 1) {
      cutoff = uniqueProgressDates[0];
    } else {
      cutoff = extractFilenameDate(document.file_name);
    }
  }

  const patch: Record<string, string> = {};
  if (!existingRow.confirmed_evidence_role && role) {
    patch.confirmed_evidence_role = role;
  }
  if (!existingRow.confirmed_reporting_period && cutoff) {
    patch.confirmed_reporting_period = cutoff;
  }
  if (Object.keys(patch).length === 0) return;

  patch.confirmed_at = new Date().toISOString();
  const { error: updateError } = await supabase
    .from("documents")
    .update(patch)
    .eq("id", document.id)
    .eq("project_id", projectId);
  if (updateError) {
    console.warn("[TEMP DEV] Failed to auto-confirm document metadata", {
      documentId: document.id,
      error: updateError.message,
    });
    return;
  }
  console.warn("[TEMP DEV] Auto-confirmed document metadata", {
    documentId: document.id,
    patch,
  });
}
