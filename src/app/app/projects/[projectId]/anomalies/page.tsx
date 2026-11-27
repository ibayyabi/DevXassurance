import { Suspense } from "react";

import { AnomalyWorkspace } from "@/features/anomalies/components/anomaly-workspace";
import { getAnomalyWorkspace } from "@/features/anomalies/lib/queries";
import { PageHeader } from "@/components/ui/page-header";

export default function AnomaliesPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams?: Promise<{ selected?: string }>;
}) {
  return (
    <Suspense fallback={<AnomaliesLoading />}>
      <AnomaliesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function AnomaliesContent({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams?: Promise<{ selected?: string }>;
}) {
  const { projectId } = await params;
  const selected = searchParams ? (await searchParams).selected : undefined;
  const { anomalies } = await getAnomalyWorkspace(projectId);
  const openCount = anomalies.filter((anomaly) => anomaly.status === "open").length;

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <PageHeader
        eyebrow="Pemantauan pengecualian"
        title="Anomali proyek"
        description="Temuan kesenjangan akuntabilitas, bukti yang belum tercatat, dan sinyal tata kelola dari dokumen proyek. Pilih satu item untuk memeriksa bukti atau membuat tindakan."
        aside={
          <span className="text-xs font-medium tabular-nums text-ink-muted">
            {anomalies.length} anomali · {openCount} terbuka
          </span>
        }
      />
      <AnomalyWorkspace
        projectId={projectId}
        anomalies={anomalies}
        initialSelectedId={selected?.trim() || null}
      />
    </div>
  );
}

function AnomaliesLoading() {
  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <div className="h-16 w-full max-w-2xl rounded-lg bg-surface" />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(340px,0.9fr)]">
        <div className="h-96 rounded-xl bg-surface" />
        <div className="h-96 rounded-xl bg-surface" />
      </div>
    </div>
  );
}
