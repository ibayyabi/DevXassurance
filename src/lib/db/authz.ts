// Project-scoped authorization helpers for the pure-PostgreSQL foundation.
//
// These mirror the SQL guards public.is_project_member(check_project_id uuid)
// and public.can_upload_project_evidence(check_project_id uuid) from the
// baseline schema, but enforce at the application layer before running
// queries or mutations. Server actions and route handlers should call an
// assert* helper first; the RPC layer additionally re-checks via
// public.current_app_user_id().
import { queryOne } from './pool';

/** Roles assignable in public.project_members (public.project_role enum). */
export type ProjectRole =
  | 'admin'
  | 'pmc_consultant'
  | 'pmo_reviewer'
  | 'project_manager'
  | 'sponsor'
  | 'steering_committee';

/** Roles that may upload evidence (mirrors can_upload_project_evidence). */
const UPLOAD_ALLOWED_ROLES: readonly ProjectRole[] = [
  'admin',
  'pmc_consultant',
  'pmo_reviewer',
  'project_manager',
] as const;

export class ProjectAccessError extends Error {
  constructor(message = 'You do not have access to this project.') {
    super(message);
    this.name = 'ProjectAccessError';
  }
}

export interface ProjectMemberRow {
  role: ProjectRole;
}

/** Does the user hold any membership (optionally limited to allowedRoles)? */
export async function isProjectMember(
  userId: string,
  projectId: string,
  allowedRoles?: readonly ProjectRole[],
): Promise<boolean> {
  const params: unknown[] = [userId, projectId];
  let sql = 'select 1 from public.project_members where user_id = $1::uuid and project_id = $2::uuid';
  if (allowedRoles && allowedRoles.length > 0) {
    params.push(allowedRoles);
    sql += ` and role = any($3::public.project_role[])`;
  }
  sql += ' limit 1';
  const row = await queryOne<{ column1: number }>(sql, params);
  return row !== null;
}

/**
 * Throw ProjectAccessError unless userId is a member of projectId.
 * Pass allowedRoles to restrict the check to specific roles.
 */
export async function assertProjectMember(
  userId: string,
  projectId: string,
  allowedRoles?: readonly ProjectRole[],
): Promise<void> {
  const member = await isProjectMember(userId, projectId, allowedRoles);
  if (!member) {
    throw new ProjectAccessError();
  }
}

/** Throw ProjectAccessError unless userId may upload evidence for projectId. */
export async function assertCanUploadProjectEvidence(
  userId: string,
  projectId: string,
): Promise<void> {
  await assertProjectMember(userId, projectId, UPLOAD_ALLOWED_ROLES);
}

/** The caller's role within a project, or null when not a member. */
export async function getProjectMemberRole(
  userId: string,
  projectId: string,
): Promise<ProjectRole | null> {
  const row = await queryOne<ProjectMemberRow>(
    'select role from public.project_members where user_id = $1::uuid and project_id = $2::uuid limit 1',
    [userId, projectId],
  );
  return row?.role ?? null;
}
