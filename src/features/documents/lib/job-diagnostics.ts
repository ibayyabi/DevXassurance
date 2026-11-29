// Project-scoped job diagnostics for the document library. Reads the latest
// parse job per document through the pg pool: project scoping is enforced by
// the caller's membership check before any row is returned. All jobs of a
// project are read in ascending order so the latest job per document is never
// silently missed; a failed read returns null, distinct from a successful
// query with no job rows.
import { query } from "@/lib/db/pool";

export type JobDiagnosticRow = {
  id: string;
  document_id: string;
  status: string;
  error_code: string | null;
  error_message: string | null;
  attempt_count: number | null;
  max_attempts: number | null;
  lease_expires_at: string | null;
  available_at: string | null;
  claimed_at: string | null;
};

export type JobDiagnostic = {
  jobId: string;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  attemptCount: number;
  maxAttempts: number | null;
  /** True while a retry backoff is pending; the job is not lost. */
  retryPending: boolean;
  /** True while the lease is still live — the attempt is being worked on. */
  leaseActive: boolean;
  /** True only when a recorded lease expiry has passed. */
  leaseExpired: boolean;
  /** True when a processing job has no valid lease expiry to assess. */
  leaseUnknown: boolean;
};

export function mapJobDiagnostic(row: JobDiagnosticRow, now: Date = new Date()): JobDiagnostic {
  const leaseExpiry = row.lease_expires_at ? new Date(row.lease_expires_at) : null;
  const leaseExpiryMs = leaseExpiry?.getTime();
  const leaseKnown = leaseExpiryMs !== undefined && Number.isFinite(leaseExpiryMs);
  return {
    jobId: row.id,
    status: row.status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    attemptCount: row.attempt_count ?? 0,
    maxAttempts: row.max_attempts,
    retryPending:
      row.status === "queued" && row.available_at !== null && new Date(row.available_at).getTime() > now.getTime(),
    leaseActive:
      row.status === "processing" &&
      leaseKnown &&
      leaseExpiryMs! > now.getTime(),
    leaseExpired:
      row.status === "processing" &&
      leaseKnown &&
      leaseExpiryMs! <= now.getTime(),
    leaseUnknown: row.status === "processing" && !leaseKnown,
  };
}

export async function fetchJobDiagnostics(
  projectId: string,
  documentIds: string[],
): Promise<Map<string, JobDiagnostic> | null> {
  const byDocument = new Map<string, JobDiagnostic>();
  if (!documentIds.length) return byDocument;
  const now = new Date();
  // Ascending created_at then ID order plus overwrite-on-repeat keeps the
  // latest job per document deterministic across equal timestamps.
  try {
    const rows = await query<JobDiagnosticRow>(
      `select id, document_id, status, error_code, error_message,
              attempt_count, max_attempts,
              lease_expires_at::text as lease_expires_at,
              available_at::text as available_at,
              claimed_at::text as claimed_at
         from public.ai_jobs
        where job_type = 'parse_document'
          and project_id = $1::uuid
          and document_id = any($2::uuid[])
        order by created_at asc, id asc`,
      [projectId, documentIds],
    );
    for (const row of rows) {
      byDocument.set(row.document_id, mapJobDiagnostic(row, now));
    }
  } catch {
    return null;
  }
  return byDocument;
}
