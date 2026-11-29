import { requireProjectMembership } from "@/features/projects/lib/queries";
import {
  canManageProject,
  roleLabels,
  type ProjectRole,
} from "@/features/projects/lib/roles";
import { query } from "@/lib/db/pool";

export type ProjectMember = {
  id: string;
  userId: string;
  email: string;
  fullName: string | null;
  role: ProjectRole;
  roleLabel: string;
  createdAt: string;
  isCurrentUser: boolean;
};

type ProjectMemberRow = {
  id: string;
  user_id: string;
  role: ProjectRole;
  created_at: string;
  member_email: string | null;
  full_name: string | null;
};

export async function getProjectMembersWorkspace(projectId: string) {
  const { user, membership } = await requireProjectMembership(projectId);

  const rows = await query<ProjectMemberRow>(
    `select pm.id,
            pm.user_id,
            pm.role,
            pm.created_at::text as created_at,
            u.email as member_email,
            coalesce(prof.full_name, u.full_name) as full_name
       from public.project_members pm
       join public.app_users u on u.id = pm.user_id
       left join public.profiles prof on prof.id = pm.user_id
      where pm.project_id = $1::uuid
      order by pm.created_at asc`,
    [projectId],
  );

  const members = rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    email: row.member_email ?? "Email tidak diketahui",
    fullName: row.full_name ?? null,
    role: row.role,
    roleLabel: roleLabels[row.role],
    createdAt: row.created_at,
    isCurrentUser: row.user_id === user.id,
  }));

  return {
    membership,
    members,
    canManageMembers: canManageProject(membership.role),
  };
}

export async function findAuthUserByEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  const rows = await query<{ id: string; email: string }>(
    "select id, email from public.app_users where lower(email) = $1 limit 1",
    [normalized],
  );
  return rows[0] ?? null;
}
