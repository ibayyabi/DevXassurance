import { Suspense } from "react";

import { PageHeader } from "@/components/ui/page-header";
import { MetaPill, StatusPill } from "@/components/ui/status-pill";
import { loadLatestAssistantConversation } from "@/features/assistant/actions/assistant-actions";
import { AssistantChat } from "@/features/assistant/components/assistant-chat";

export default function AssistantPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  return (
    <Suspense fallback={<AssistantLoading />}>
      <AssistantContent params={params} />
    </Suspense>
  );
}

async function AssistantContent({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const initialState = await loadLatestAssistantConversation(projectId);

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <PageHeader
        eyebrow="Penasihat proyek"
        title="Asisten AI"
        description="Ajukan pertanyaan tentang kondisi proyek, progres, tonggak jadwal, risiko, atau kesenjangan bukti. Setiap jawaban ditautkan ke dokumen sumber atau snapshot asesmen terbaru."
        aside={
          <>
            {initialState.latestSnapshotCutoff ? (
              <StatusPill
                tone={initialState.latestSnapshotStatus === "complete" ? "ok" : "warn"}
                dot
              >
                Snapshot {initialState.latestSnapshotCutoff}
                {initialState.latestSnapshotStatus === "partial" ? " (parsial)" : ""}
              </StatusPill>
            ) : (
              <MetaPill>Belum ada snapshot terpublikasi</MetaPill>
            )}
            {initialState.activeReviewId ? (
              <MetaPill>Tinjauan manual aktif</MetaPill>
            ) : null}
          </>
        }
      />
      <AssistantChat projectId={projectId} initialState={initialState} />
    </div>
  );
}

function AssistantLoading() {
  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <div className="h-14 w-full max-w-xl rounded-lg bg-surface" />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.65fr)]">
        <div className="h-[640px] rounded-xl border border-ui-border bg-surface" />
        <div className="h-[640px] rounded-xl border border-ui-border bg-surface" />
      </div>
    </div>
  );
}
