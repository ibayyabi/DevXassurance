"use server";

import { revalidatePath } from "next/cache";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import {
  canManageProject,
  projectRoles,
  type ProjectRole,
} from "@/features/projects/lib/roles";
import { findAuthUserByEmail } from "@/features/projects/lib/members";
import { queryOne, withTransaction } from "@/lib/db/pool";

export type MemberActionState = {
  ok: boolean;
  message: string;
};

export async function addProjectMember(
  _previousState: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const projectId = String(formData.get("projectId") ?? "");
  const email = String(formData.get("email") ?? "").trim();
  const role = String(formData.get("role") ?? "");

  if (!projectId || !email || !isProjectRole(role)) {
    return { ok: false, message: "Masukkan email dan peran proyek yang valid." };
  }

  const { membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    return {
      ok: false,
      message: "Peran Anda tidak memiliki izin untuk mengelola anggota proyek.",
    };
  }

  const authUser = await findAuthUserByEmail(email);
  if (!authUser) {
    return {
      ok: false,
      message:
        "Belum ada akun terdaftar untuk email tersebut. Minta pengguna mendaftar terlebih dahulu.",
    };
  }

  try {
    await withTransaction(async (client) => {
      await client.query(
        `insert into public.profiles (id, full_name) values ($1::uuid, $2)
         on conflict (id) do update set full_name = excluded.full_name, updated_at = now()`,
        [authUser.id, authUser.email ?? email],
      );

      await client.query(
        `insert into public.project_members (project_id, user_id, role)
         values ($1::uuid, $2::uuid, $3::public.project_role)
         on conflict (project_id, user_id)
         do update set role = excluded.role, updated_at = now()`,
        [projectId, authUser.id, role],
      );
    });
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }

  revalidatePath(`/app/projects/${projectId}/members`);
  revalidatePath(`/app/projects`);

  return {
    ok: true,
    message: `${authUser.email ?? email} berhasil ditambahkan sebagai anggota proyek.`,
  };
}

export async function updateProjectMemberRole(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const memberId = String(formData.get("memberId") ?? "");
  const role = String(formData.get("role") ?? "");

  if (!projectId || !memberId || !isProjectRole(role)) {
    return;
  }

  const { membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    return;
  }

  await queryOne(
    `update public.project_members
        set role = $1::public.project_role, updated_at = now()
      where id = $2::uuid and project_id = $3::uuid
      returning id`,
    [role, memberId, projectId],
  );

  revalidatePath(`/app/projects/${projectId}/members`);
}

export async function removeProjectMember(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const memberId = String(formData.get("memberId") ?? "");
  const memberUserId = String(formData.get("memberUserId") ?? "");

  if (!projectId || !memberId || !memberUserId) {
    return;
  }

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role) || memberUserId === user.id) {
    return;
  }

  await queryOne(
    `delete from public.project_members
      where id = $1::uuid and project_id = $2::uuid and user_id = $3::uuid
      returning id`,
    [memberId, projectId, memberUserId],
  );

  revalidatePath(`/app/projects/${projectId}/members`);
}

function isProjectRole(value: string): value is ProjectRole {
  return projectRoles.includes(value as ProjectRole);
}
