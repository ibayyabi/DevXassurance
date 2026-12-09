import { callRpc, query } from "@/lib/db/pool";

import { reportingPeriodEnd } from "@/features/assurance/lib/review-period";

import {
  formatReportPeriod,
  type ReportSnapshot,
  type ReportSnapshotRef,
  type ReportSnapshotAction,
  type ReportSnapshotGap,
  type ReportSnapshotSource,
  type ReportSnapshotValue,
} from "./snapshot";

/**
 * Single integration seam between the assessment stream and the report.
 *
 * A report may only be pinned to a *published* snapshot. Today the assessment
 * stream publishes one version per successful assurance analysis, so the
 * snapshot identity is the review covering the cut-off plus its successful
 * analysis attempt. When the assessment stream starts publishing cut-off
 * snapshots independently of a manually selected review, only this module
 * changes: `listPublishedSnapshots` must read the published snapshot rows and
 * `resolveReportSnapshot` must read their values, gaps, actions and sources.
 *
 * The snapshot *content* is never derived here. `assurance_report_operation`
 * with p_operation 'context' returns the same server-derived snapshot that
 * 'create' persists, so the rendered text and the stored manifest cannot
 * disagree and no caller can supply the sources.
 */

type ReviewRow = {
  id: string;
  reporting_period: string;
  cutoff_precision: string | null;
  analysis_metadata: { last_success?: { id?: string; completed_at?: string } } | null;
};

type SnapshotPayload = {
  snapshotId: string;
  snapshotVersion: string;
  snapshotCutoff: string;
  cutoffLabel: string;
  reviewId: string;
  evidenceCount: number;
  values: ReportSnapshotValue[];
  gaps: ReportSnapshotGap[];
  actions: ReportSnapshotAction[];
  sources: ReportSnapshotSource[];
};

/**
 * Published snapshots for a project, newest cut-off first. Includes both the
 * review-bound analyses and the automatic assessment queue's published
 * snapshots — a report must not require a manual review. A review without a
 * successful analysis has published nothing and is not offered.
 */
export async function listPublishedSnapshots(
  projectId: string,
  actorId: string,
): Promise<ReportSnapshotRef[]> {
  const [reviewRows, periods] = await Promise.all([
    query<ReviewRow>(
      `select id, reporting_period::text as reporting_period, cutoff_precision, analysis_metadata
         from public.assurance_reviews
        where project_id = $1::uuid
        order by reporting_period desc
        limit 50`,
      [projectId],
    ),
    callRpc<{ cutoff: string; snapshot_id: string | null; status: string | null; published_at: string | null }[] | null>(
      "get_project_assessment_periods",
      [projectId],
      { actorId },
    ),
  ]);
  const reviewRefs = reviewRows.flatMap(toSnapshotRef);
  const automaticRefs = ((periods ?? []) as {
    cutoff: string;
    snapshot_id: string | null;
    status: string | null;
    published_at: string | null;
  }[])
    .flatMap((period) => period.snapshot_id &&
      (period.status === "partial" || period.status === "complete" || period.status === "stale")
      ? [{
          snapshotId: `assessment:${period.snapshot_id}`,
          reviewId: null,
          cutoff: period.cutoff,
          version: `assessment:${period.snapshot_id}`,
          reportingPeriod: formatReportPeriod(period.cutoff),
          publishedAt: period.published_at,
        }]
      : []);
  // Prefer the automatic publication when both streams cover the same cut-off.
  return [...automaticRefs, ...reviewRefs].sort((first, second) => second.cutoff.localeCompare(first.cutoff));
}

export async function resolveReportSnapshot(
  projectId: string,
  snapshotId: string | null | undefined,
  actorId: string,
): Promise<ReportSnapshot> {
  const published = await listPublishedSnapshots(projectId, actorId);
  const ref = snapshotId
    ? published.find((snapshot) => snapshot.snapshotId === snapshotId)
    : published[0];
  if (!ref) {
    throw new Error(
      snapshotId
        ? "The selected assessment snapshot is not published for this project."
        : "No published assessment snapshot is available for this project yet.",
    );
  }

  // An automatic snapshot derives through its own member-gated RPC; the
  // review-bound path is unchanged.
  if (ref.snapshotId.startsWith("assessment:")) {
    const payload = (await callRpc<{
      snapshotVersion: string;
      snapshotCutoff: string;
      cutoffLabel: string;
      reviewId: string | null;
      evidenceCount: number;
      values: ReportSnapshotValue[];
      gaps: ReportSnapshotGap[];
      actions: ReportSnapshotAction[];
      sources: ReportSnapshotSource[];
      details?: ReportSnapshot["details"];
    } | null>("get_assessment_report_snapshot", [projectId, ref.cutoff], { actorId }));
    if (!payload) {
      throw new Error(
        "The selected assessment snapshot is not published for this project.",
      );
    }
    // A publication between list and resolve must not substitute a newer version.
    if (payload.snapshotVersion !== ref.snapshotId) {
      throw new Error(
        "The assessment snapshot changed while the report was prepared. Generate the report again.",
      );
    }
    const cutoff = payload.snapshotCutoff || ref.cutoff;

    return {
      snapshotId: payload.snapshotVersion,
      reviewId: payload.reviewId,
      cutoff,
      version: payload.snapshotVersion,
      reportingPeriod: payload.cutoffLabel || formatReportPeriod(cutoff),
      publishedAt: ref.publishedAt,
      evidenceCount: payload.evidenceCount,
      values: payload.values ?? [],
      gaps: payload.gaps ?? [],
      actions: payload.actions ?? [],
      details: payload.details,
      sources: payload.sources ?? [],
    };
  }

  const context = await callRpc<{
    attempt_id: string;
    snapshot: SnapshotPayload | null;
  } | null>("assurance_report_operation", [projectId, ref.reviewId, "context"]);
  const payload = context?.snapshot ?? null;
  if (!context || context.attempt_id !== ref.snapshotId || payload?.snapshotVersion !== ref.snapshotId) {
    throw new Error(
      "The assessment snapshot changed while the report was prepared. Generate the report again.",
    );
  }

  return {
    snapshotId: payload.snapshotId,
    reviewId: payload.reviewId,
    cutoff: payload.snapshotCutoff,
    version: payload.snapshotVersion,
    reportingPeriod: payload.cutoffLabel || formatReportPeriod(payload.snapshotCutoff),
    publishedAt: ref.publishedAt,
    evidenceCount: payload.evidenceCount,
    values: payload.values ?? [],
    gaps: payload.gaps ?? [],
    actions: payload.actions ?? [],
    sources: payload.sources ?? [],
  };
}

function toSnapshotRef(row: ReviewRow): ReportSnapshotRef[] {
  const published = row.analysis_metadata?.last_success;
  const attemptId = typeof published?.id === "string" ? published.id : null;
  if (!attemptId) return [];
  const cutoff = reportingPeriodEnd(
    row.reporting_period,
    row.cutoff_precision === "month" ? "month" : "date",
  );
  return [
    {
      snapshotId: attemptId,
      reviewId: row.id,
      cutoff,
      version: attemptId,
      reportingPeriod: formatReportPeriod(cutoff),
      publishedAt: typeof published?.completed_at === "string" ? published.completed_at : null,
    },
  ];
}
