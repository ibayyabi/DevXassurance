import { BarChart3 } from "lucide-react";
import { Suspense } from "react";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { getAssuranceWorkspace } from "@/features/assurance/lib/queries";
import { ProgressSCurve } from "@/features/dashboard/components/progress-s-curve";
import {
  getAutomaticAssessmentPeriods,
  getAutomaticAssessmentSnapshot,
} from "@/features/dashboard/lib/queries";
import { buildProgressSCurveSeries } from "@/features/dashboard/lib/progress-s-curve";

type AssessmentPeriod = { cutoff: string; status: string; pending: boolean };

export default function TrendsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  return (
    <Suspense fallback={<TrendsLoading />}>
      <TrendsContent params={params} />
    </Suspense>
  );
}

/** Keep the selected current periods first, mirroring the dashboard. */
function primaryPeriods(
  periods: AssessmentPeriod[],
  documents: {
    confirmedEvidenceRole: string | null;
    confirmedReportingPeriod: string | null;
  }[],
): AssessmentPeriod[] {
  const currentCutoffs = new Set(
    documents
      .filter(
        (doc) =>
          doc.confirmedEvidenceRole === "current" && doc.confirmedReportingPeriod,
      )
      .map((doc) => doc.confirmedReportingPeriod as string),
  );
  if (currentCutoffs.size === 0) return periods;
  const primary = periods.filter(
    (period) =>
      currentCutoffs.has(period.cutoff) ||
      period.pending ||
      period.status === "failed",
  );
  return primary.length > 0 ? primary : periods;
}

async function TrendsContent({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const { documents } = await getAssuranceWorkspace(projectId);
  const periods = primaryPeriods(
    await getAutomaticAssessmentPeriods(projectId),
    documents,
  );
  const cutoffs = periods.slice(0, 6).map((period) => period.cutoff);
  const snapshots = await Promise.all(
    cutoffs.map((cutoff) => getAutomaticAssessmentSnapshot(projectId, cutoff)),
  );
  const sCurveSeries = buildProgressSCurveSeries(
    snapshots
      .flatMap((state) =>
        state.snapshot && state.cutoff
          ? [{ cutoff: state.cutoff, progress: state.snapshot.progress }]
          : [],
      )
      .sort((first, second) => second.cutoff.localeCompare(first.cutoff)),
  );

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-4">
      <PageHeader
        eyebrow="Analisis lintas periode"
        title="Tren progres"
        description="Progres kumulatif rencana dan aktual per paket dari laporan mingguan terbit. Titik aktual hanya muncul pada tanggal pelaporan; tanggal tanpa angka bukan nol."
        aside={
          periods.length > 0 ? (
            <span className="text-xs font-medium tabular-nums text-ink-muted">
              {periods.length} periode laporan
            </span>
          ) : null
        }
      />
      {sCurveSeries.length > 0 ? (
        <ProgressSCurve series={sCurveSeries} projectId={projectId} />
      ) : (
        <EmptyState
          icon={BarChart3}
          title="Belum ada data tren"
          description="Tren tampil setelah ada laporan mingguan yang memuat angka rencana dan aktual untuk minimal satu paket pekerjaan."
        />
      )}
    </div>
  );
}

function TrendsLoading() {
  return (
    <div className="mx-auto w-full max-w-[1200px]">
      <div className="h-9 w-40 rounded-lg bg-surface" />
      <div className="mt-2 h-5 w-full max-w-xl rounded-lg bg-surface" />
      <div className="mt-5 h-96 rounded-xl bg-surface" />
    </div>
  );
}
