"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireProjectMembership, requireUser } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import { queryOne, withTransaction } from "@/lib/db/pool";
import { deleteObject, DEFAULT_BUCKET, REPORTS_BUCKET } from "@/lib/storage/minio";

export async function createProject(formData: FormData) {
  const projectName = String(formData.get("projectName") ?? "").trim();
  const organizationName =
    String(formData.get("organizationName") ?? "").trim() || "Ruang Kerja Penjaminan Proyek";

  if (!projectName) return;

  const { user } = await requireUser();

  const projectId = await withTransaction(async (client) => {
    await client.query(
      `insert into public.profiles (id, full_name) values ($1::uuid, $2)
       on conflict (id) do update set full_name = excluded.full_name, updated_at = now()`,
      [user.id, user.email],
    );

    const organization = await client.query<{ id: string }>(
      "insert into public.organizations (name) values ($1) returning id",
      [organizationName],
    );
    const organizationId = organization.rows[0]?.id;
    if (!organizationId) {
      throw new Error("Organization could not be created.");
    }

    const project = await client.query<{ id: string }>(
      `insert into public.projects (organization_id, name, health_status)
       values ($1::uuid, $2, null)
       returning id`,
      [organizationId, projectName],
    );
    const newProjectId = project.rows[0]?.id;
    if (!newProjectId) {
      throw new Error("Project could not be created.");
    }

    await client.query(
      `insert into public.project_members (project_id, user_id, role)
       values ($1::uuid, $2::uuid, 'admin')`,
      [newProjectId, user.id],
    );

    return newProjectId;
  });

  revalidatePath("/app/projects");
  redirect(`/app/projects/${projectId}/dashboard`);
}

export async function deleteProject(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");

  if (!projectId) return;

  const { membership } = await requireProjectMembership(projectId);

  if (!canManageProject(membership.role)) {
    return;
  }

  const evidencePaths = (
    await queryOne<{ paths: string[] | null }>(
      `select array_agg(storage_path) filter (where storage_path is not null) as paths
         from public.documents where project_id = $1::uuid`,
      [projectId],
    )
  )?.paths ?? [];
  const reportPaths = (
    await queryOne<{ paths: string[] | null }>(
      `select array_agg(storage_path) filter (where storage_path is not null) as paths
         from public.report_exports where project_id = $1::uuid`,
      [projectId],
    )
  )?.paths ?? [];

  const deleted = await queryOne<{ id: string }>(
    "delete from public.projects where id = $1::uuid returning id",
    [projectId],
  );

  if (!deleted) {
    throw new Error("Project could not be deleted.");
  }

  // Files are removed through deleteObject so their storage_objects registry
  // rows are cleaned up together with the objects themselves.
  await Promise.all([
    ...evidencePaths.map((path) => deleteObject(path, DEFAULT_BUCKET)),
    ...reportPaths.map((path) => deleteObject(path, REPORTS_BUCKET)),
  ]);

  revalidatePath("/app/projects");
  redirect("/app/projects");
}
