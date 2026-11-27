import Link from "next/link";
import { Suspense } from "react";

import { getAssuranceWorkspace, getProjectObservationEvidence } from "@/features/assurance/lib/queries";
import {
  getAutomaticAssessmentPeriods,
  getAutomaticAssessmentSnapshot,
} from "@/features/dashboard/lib/queries";
import { AutomaticSnapshotOverview } from "@/features/dashboard/components/automatic-snapshot-overview";
import { DashboardHeader } from "@/features/dashboard/components/dashboard-header";
import { UsableOverview } from "@/features/dashboard/components/usable-overview";
import { buildPublishedEvidence, isAnalysisCurrent, reviewCutoff } from "@/features/dashboard/lib/overview";
import { buildProgressSCurveSeries } from "@/features/dashboard/lib/progress-s-curve";
import { canManageProject } from "@/features/projects/lib/roles";

export default function DashboardPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ review?: string; assessment?: string }>;
}) {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <DashboardContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function partitionPeriods<T extends { cutoff: string; status: string; pending: boolean }>(
  periods: T[],
  documents: { confirmedEvidenceRole: string | null; confirmedReportingPeriod: string | null }[],
): { primary: T[]; archived: T[] } {
  const activeCurrentCutoffs = new Set(
    documents
      .filter((doc) => doc.confirmedEvidenceRole === "current" && doc.confirmedReportingPeriod)
      .map((doc) => doc.confirmedReportingPeriod as string),
  );
  if (activeCurrentCutoffs.size === 0) {
    return { primary: periods, archived: [] };
  }
  const primary = periods.filter(
    (period) =>
      activeCurrentCutoffs.has(period.cutoff) ||
      period.pending ||
      period.status === "failed",
  );
  if (primary.length === 0) {
    return { primary: periods, archived: [] };
  }
  const primaryCutoffs = new Set(primary.map((period) => period.cutoff));
  return {
    primary,
    archived: periods.filter((period) => !primaryCutoffs.has(period.cutoff)),
  };
}

async function DashboardContent({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ review?: string; assessment?: string }>;
}) {
  const { projectId } = await params;
  const { review: reviewParam, assessment: assessmentParam } = await searchParams;
  const { membership, review, reviews, documents } =
    await getAssuranceWorkspace(projectId);
  const selectedReview =
    reviews.find((item) => item.id === reviewParam) ?? review;

  const automaticPeriods = await getAutomaticAssessmentPeriods(projectId);
  const { primary: primaryPeriods, archived: archivedPeriods } = partitionPeriods(
    automaticPeriods,
    documents,
  );
  const initialCutoff = assessmentParam ?? primaryPeriods[0]?.cutoff ?? null;
  const automatic = await getAutomaticAssessmentSnapshot(projectId, initialCutoff);

  // The S-curve needs every published date, not just the selected cut-off.
  const otherCutoffs = primaryPeriods
    .map((period) => period.cutoff)
    .filter((cutoff) => cutoff !== automatic.cutoff)
    .slice(0, 4);
  const otherSnapshots = await Promise.all(
    otherCutoffs.map((cutoff) => getAutomaticAssessmentSnapshot(projectId, cutoff)),
  );
  const sCurveSeries = buildProgressSCurveSeries(
    [
      ...(automatic.snapshot && automatic.cutoff
        ? [{ cutoff: automatic.cutoff, progress: automatic.snapshot.progress }]
        : []),
      ...otherSnapshots.flatMap((state) =>
        state.snapshot && state.cutoff
          ? [{ cutoff: state.cutoff, progress: state.snapshot.progress }]
          : [],
      ),
    ].sort((first, second) => second.cutoff.localeCompare(first.cutoff)),
  );
  const showManualReview = Boolean(reviewParam) || automatic.status === "none";

  // Published observations are the overview itself without a review, and the
  // fallback whenever the selected review's analysis is stale.
  const publishedEvidence =
    showManualReview && (!selectedReview || !isAnalysisCurrent(selectedReview))
      ? buildPublishedEvidence(await getProjectObservationEvidence(projectId))
      : null;

  const automaticProgressReported = Boolean(
    automatic.snapshot?.progress.some(
      (row) =>
        (row.scopeLevel === "project" || (row.scopeLevel === "wbs" && Boolean(row.scopeLabel))) &&
        row.asOfDate === automatic.snapshot?.cutoff,
    ),
  );

  // Exceptional period states are stated in the header without implying the
  // displayed results are fresh.
  const failed = automatic.status === "failed" || automatic.snapshot?.status === "failed";
  const cutoffDate = automatic.cutoff ?? assessmentParam ?? primaryPeriods[0]?.cutoff ?? null;
  const updatedDate = automatic.snapshot?.publishedAt.slice(0, 10) ?? null;

  return (
    <>
      {!(automatic.status === "none" && automaticPeriods.length === 0) && !reviewParam && (
        <div className="mx-auto w-full max-w-[1400px] space-y-4 sm:space-y-6">
          <DashboardHeader
            projectId={projectId}
            cutoff={cutoffDate}
            updatedAt={updatedDate}
            pending={automatic.pending}
            failed={failed}
            periods={primaryPeriods}
            archivedPeriods={archivedPeriods}
            canManage={canManageProject(membership.role)}
          />
          {automatic.status !== "none" && (
            <AutomaticSnapshotOverview
              assessment={automatic}
              projectId={projectId}
              documents={documents}
              sCurveSeries={sCurveSeries}
            />
          )}
          {selectedReview && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ui-border bg-surface px-3.5 py-2.5 text-xs text-ink-muted">
              <p>
                Tinjauan assurance manual tersedia untuk cut-off{" "}
                <span className="font-semibold text-ink">{reviewCutoff(selectedReview).label}</span>.
              </p>
              <Link
                href={`/app/projects/${encodeURIComponent(projectId)}/dashboard?review=${encodeURIComponent(selectedReview.id)}`}
                className="min-h-8 font-semibold text-brand underline underline-offset-4"
              >
                Buka tinjauan manual →
              </Link>
            </div>
          )}
        </div>
      )}
      {showManualReview && (
        <UsableOverview
          projectId={projectId}
          projectName={membership.projectName}
          review={selectedReview}
          reviews={reviews}
          documents={documents}
          publishedEvidence={publishedEvidence}
          automaticProgressReported={automaticProgressReported}
        />
      )}
    </>
  );
}

function DashboardLoading() {
  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <div className="h-16 w-full max-w-2xl rounded-lg bg-surface" />
      <div className="flex gap-2">
        {Array.from({ length: 3 }).map((_, index) => (
          <div key={index} className="h-8 w-28 rounded-md bg-surface" />
        ))}
      </div>
      <div className="h-96 rounded-xl bg-surface" />
    </div>
  );
}
