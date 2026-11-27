import { Suspense } from "react";

import { PageHeader } from "@/components/ui/page-header";
import { ProjectMembersWorkspace } from "@/features/projects/components/project-members-workspace";
import { getProjectMembersWorkspace } from "@/features/projects/lib/members";

export default function ProjectMembersPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  return (
    <Suspense fallback={<MembersLoading />}>
      <ProjectMembersContent params={params} />
    </Suspense>
  );
}

async function ProjectMembersContent({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const { members, canManageMembers } = await getProjectMembersWorkspace(projectId);

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <PageHeader
        eyebrow="Pengaturan akses"
        title="Tim & anggota proyek"
        description="Kelola anggota yang memiliki akses ke ruang kerja proyek ini dan tentukan peran masing-masing."
        aside={
          <span className="text-xs font-medium tabular-nums text-ink-muted">
            {members.length} anggota aktif
          </span>
        }
      />
      <ProjectMembersWorkspace
        projectId={projectId}
        members={members}
        canManageMembers={canManageMembers}
      />
    </div>
  );
}

function MembersLoading() {
  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4">
      <div className="h-20 animate-pulse rounded-xl bg-surface" />
      <div className="grid gap-5 lg:grid-cols-[0.85fr_1.4fr]">
        <div className="h-80 animate-pulse rounded-xl bg-surface" />
        <div className="h-80 animate-pulse rounded-xl bg-surface" />
      </div>
    </div>
  );
}
