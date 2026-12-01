/**
 * Internal drain for the parse_document queue (pure-PostgreSQL deployment).
 *
 * A scheduler (n8n) calls this route on an interval. It claims fenced document
 * jobs with claim_next_available_document_job and runs the parse-document
 * worker in process, so the deployment needs no loopback HTTP hop and no
 * second copy of the worker secret. Publication still goes through
 * complete_document_job, exactly like the legacy n8n completion workflow.
 *
 * The queue RPCs are worker/system authority: they fence on claim tokens, not
 * on the acting user, so the pg pool is used directly.
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { POST as parseDocument } from "@/app/api/workers/parse-document/route";
import { callRpc } from "@/lib/db/pool";

const DEFAULT_LIMIT = 1;
const MAX_LIMIT = 5;

type ClaimedJob = {
  id: string;
  project_id: string;
  document_id: string;
  claim_token: string;
};

type WorkerResult = {
  ok?: boolean;
  status?: string;
  errorCode?: string;
  errorMessage?: string;
};

function secretMatches(provided: string | null, expected: string) {
  if (!provided) return false;
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  return providedBytes.length === expectedBytes.length
    && timingSafeEqual(providedBytes, expectedBytes);
}

export async function POST(request: NextRequest) {
  const expectedSecret = process.env.XASS_WORKER_SECRET;
  if (!expectedSecret) {
    return NextResponse.json(
      { ok: false, error: "Document worker authentication is not configured." },
      { status: 503 },
    );
  }
  if (!secretMatches(request.headers.get("x-xass-worker-secret"), expectedSecret)) {
    return NextResponse.json({ ok: false, error: "Invalid worker secret." }, { status: 401 });
  }

  const payload = (await request.json().catch(() => ({}))) as { limit?: unknown };
  const requested = typeof payload.limit === "number" && Number.isFinite(payload.limit)
    ? Math.trunc(payload.limit)
    : DEFAULT_LIMIT;
  const limit = Math.min(Math.max(requested, 1), MAX_LIMIT);

  const outcomes: {
    jobId: string;
    documentId: string;
    status: string;
    httpStatus: number;
  }[] = [];

  for (let index = 0; index < limit; index += 1) {
    const job = await callRpc<ClaimedJob | undefined>("claim_next_available_document_job", []);
    if (!job) break;

    // Direct module call: the request never leaves this process.
    const response = await parseDocument(new Request(
      "http://xass.internal/api/workers/parse-document",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-xass-worker-secret": expectedSecret,
        },
        body: JSON.stringify({
          job_id: job.id,
          claim_token: job.claim_token,
          project_id: job.project_id,
          document_id: job.document_id,
        }),
      },
    ) as NextRequest);
    const result = (await response.json().catch(() => ({}))) as WorkerResult;

    let status: string;
    if (response.status === 200 && result.ok) {
      await callRpc("complete_document_job", [job.id, job.claim_token, result]);
      status = "completed";
    } else if (result.status === "retrying") {
      // The worker already queued a fenced retry; the next drain claims it.
      status = "retrying";
    } else {
      await callRpc("fail_document_job_attempt", [
        job.id,
        job.project_id,
        job.document_id,
        job.claim_token,
        result.errorCode ?? "worker_failed",
        result.errorMessage ?? "The worker failed.",
      ]).catch(() => undefined);
      status = "failed";
    }

    outcomes.push({
      jobId: job.id,
      documentId: job.document_id,
      status,
      httpStatus: response.status,
    });
  }

  return NextResponse.json({ processed: outcomes.length, outcomes });
}
