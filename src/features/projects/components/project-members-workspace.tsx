"use client";

import { useActionState } from "react";
import { ShieldCheck, UserMinus, UserPlus, Users } from "lucide-react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { MetaPill } from "@/components/ui/status-pill";
import {
  addProjectMember,
  removeProjectMember,
  updateProjectMemberRole,
  type MemberActionState,
} from "@/features/projects/actions/member-actions";
import type { ProjectMember } from "@/features/projects/lib/members";
import { projectRoles, roleLabels } from "@/features/projects/lib/roles";

const initialState: MemberActionState = {
  ok: false,
  message: "",
};

export function ProjectMembersWorkspace({
  projectId,
  members,
  canManageMembers,
}: {
  projectId: string;
  members: ProjectMember[];
  canManageMembers: boolean;
}) {
  const [state, formAction, pending] = useActionState(addProjectMember, initialState);

  return (
    <div className="grid gap-5 lg:grid-cols-[0.85fr_1.4fr] lg:items-start">
      <SectionCard
        icon={UserPlus}
        iconTone="brand"
        title="Tambah anggota proyek"
        subtitle="Tambahkan pengguna yang sudah memiliki akun terdaftar, lalu tetapkan peran proyeknya."
      >
        <form action={formAction} className="grid gap-4">
          <input type="hidden" name="projectId" value={projectId} />
          <label className="text-sm font-medium text-ink">
            Email
            <Input
              name="email"
              type="email"
              placeholder="nama@perusahaan.com"
              disabled={!canManageMembers || pending}
              required
              className="mt-1.5"
            />
          </label>
          <label className="text-sm font-medium text-ink">
            Peran
            <select
              name="role"
              disabled={!canManageMembers || pending}
              className="mt-1.5 h-9 w-full rounded-md border border-ui-border bg-surface px-3 text-sm text-ink disabled:opacity-50"
              defaultValue="project_manager"
            >
              {projectRoles.map((role) => (
                <option key={role} value={role}>
                  {roleLabels[role]}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="submit"
            disabled={!canManageMembers || pending}
            className="bg-brand text-brand-foreground hover:bg-brand/90"
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            {pending ? "Menambahkan..." : "Tambah anggota"}
          </Button>

          {!canManageMembers && (
            <Notice tone="neutral" title="Akses hanya-baca">
              Peran Anda dapat melihat daftar anggota tetapi tidak dapat mengelola akses.
            </Notice>
          )}

          {state.message && (
            <p
              className={
                state.ok
                  ? "rounded-lg border border-status-ok/30 bg-status-ok-bg/60 px-3.5 py-2.5 text-sm text-status-ok-text"
                  : "rounded-lg border border-status-critical/35 bg-status-critical-bg/60 px-3.5 py-2.5 text-sm text-status-critical-text"
              }
            >
              {state.message}
            </p>
          )}
        </form>
      </SectionCard>

      <SectionCard
        icon={Users}
        title="Anggota proyek"
        subtitle="Daftar pengguna yang memiliki akses ke ruang kerja proyek ini."
        aside={<MetaPill className="tabular-nums">{members.length} anggota aktif</MetaPill>}
        bodyClassName="!p-0"
      >
        {members.length === 0 ? (
          <div className="p-4 sm:p-5">
            <EmptyState
              icon={Users}
              title="Belum ada anggota proyek"
              description="Anggota proyek yang ditambahkan akan muncul di sini."
            />
          </div>
        ) : (
          <div className="divide-y divide-ui-border">
            {members.map((member) => (
              <MemberRow
                key={member.id}
                projectId={projectId}
                member={member}
                canManageMembers={canManageMembers}
              />
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function MemberRow({
  projectId,
  member,
  canManageMembers,
}: {
  projectId: string;
  member: ProjectMember;
  canManageMembers: boolean;
}) {
  const displayName = member.fullName || member.email;
  const showEmailSeparately = Boolean(
    member.fullName && member.fullName !== member.email,
  );

  return (
    <div className="px-4 py-4 sm:px-5">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate font-medium text-ink">{displayName}</p>
            {member.isCurrentUser && <MetaPill>Anda</MetaPill>}
          </div>
          {showEmailSeparately && (
            <p className="mt-0.5 truncate text-sm text-ink-muted">{member.email}</p>
          )}
          <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-muted">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Peran saat ini: {member.roleLabel}</span>
          </p>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <form action={updateProjectMemberRole} className="flex items-center gap-2">
            <input type="hidden" name="projectId" value={projectId} />
            <input type="hidden" name="memberId" value={member.id} />
            <select
              name="role"
              defaultValue={member.role}
              disabled={!canManageMembers}
              aria-label={`Peran untuk ${member.email}`}
              className="h-9 min-w-44 rounded-md border border-ui-border bg-surface px-3 text-sm text-ink disabled:opacity-50"
            >
              {projectRoles.map((role) => (
                <option key={role} value={role}>
                  {roleLabels[role]}
                </option>
              ))}
            </select>
            <Button type="submit" variant="outline" disabled={!canManageMembers}>
              Simpan
            </Button>
          </form>

          <form action={removeProjectMember}>
            <input type="hidden" name="projectId" value={projectId} />
            <input type="hidden" name="memberId" value={member.id} />
            <input type="hidden" name="memberUserId" value={member.userId} />
            <Button
              type="submit"
              variant="outline"
              disabled={!canManageMembers || member.isCurrentUser}
              aria-label={`Hapus ${member.email}`}
            >
              <UserMinus className="h-4 w-4" aria-hidden="true" />
              Hapus
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}
