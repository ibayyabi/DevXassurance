import { Suspense } from "react";

import { ReportWorkspace } from "@/features/reports/components/report-workspace";
import { getReportsWorkspace } from "@/features/reports/lib/queries";
import { PageHeader } from "@/components/ui/page-header";

export default function ReportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ preview?: string }>;
}) {
  return (
    <Suspense fallback={<ReportsLoading />}>
      <ReportsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function ReportsContent({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ preview?: string }>;
}) {
  const { projectId } = await params;
  const { preview: previewParam } = await searchParams;
  const {
    membership,
    canManage,
    preview,
    previews,
    exports,
    snapshots,
    superseded,
    latestSnapshotId,
    newerSnapshotAvailable,
  } = await getReportsWorkspace(projectId, previewParam);

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <PageHeader
        eyebrow="Keluaran manajemen"
        title="Laporan manajemen"
        description="Susun laporan dari snapshot asesmen, tinjau redaksinya, lalu setujui dan buat berkas. Draf terpin ke snapshot saat dibuat."
        aside={
          <span className="text-xs font-medium tabular-nums text-ink-muted">
            {snapshots.length} snapshot · {previews.length} draf
          </span>
        }
      />
      <ReportWorkspace
        projectId={projectId}
        projectName={membership.projectName}
        canManage={canManage}
        preview={preview}
        previews={previews}
        exports={exports}
        snapshots={snapshots}
        superseded={superseded}
        latestSnapshotId={latestSnapshotId}
        newerSnapshotAvailable={newerSnapshotAvailable}
      />
    </div>
  );
}

function ReportsLoading() {
  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <div className="h-12 w-full max-w-xl rounded-lg bg-surface" />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(300px,0.7fr)]">
        <div className="h-96 rounded-xl bg-surface" />
        <div className="h-96 rounded-xl bg-surface" />
      </div>
    </div>
  );
}
