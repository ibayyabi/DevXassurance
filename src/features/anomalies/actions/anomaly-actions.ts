"use server";

import { revalidatePath } from "next/cache";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import type { ActionPriority } from "@/features/dashboard/lib/constants";
import { query, queryOne } from "@/lib/db/pool";

export async function markAnomalyFalsePositive(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const anomalyId = String(formData.get("anomalyId") ?? "");

  if (!projectId || !anomalyId) return;

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) return;

  const before = await getAnomalyState(anomalyId, projectId);

  await query(
    `update public.anomalies
        set status = 'false_positive'::public.anomaly_status,
            reviewed_at = now(),
            reviewed_by = $1::uuid,
            updated_at = now()
      where id = $2::uuid and project_id = $3::uuid`,
    [user.id, anomalyId, projectId],
  );

  await writeAuditEvent({
    projectId,
    actorId: user.id,
    eventType: "anomaly_false_positive",
    entityId: anomalyId,
    beforeState: before,
    afterState: { status: "false_positive" },
  });

  revalidatePath(`/app/projects/${projectId}/anomalies`);
}

export async function markAnomalyReviewed(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const anomalyId = String(formData.get("anomalyId") ?? "");

  if (!projectId || !anomalyId) return;

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) return;

  const before = await getAnomalyState(anomalyId, projectId);

  await query(
    `update public.anomalies
        set status = 'reviewed'::public.anomaly_status,
            reviewed_at = now(),
            reviewed_by = $1::uuid,
            updated_at = now()
      where id = $2::uuid and project_id = $3::uuid`,
    [user.id, anomalyId, projectId],
  );

  await writeAuditEvent({
    projectId,
    actorId: user.id,
    eventType: "anomaly_reviewed",
    entityId: anomalyId,
    beforeState: before,
    afterState: { status: "reviewed" },
  });

  revalidatePath(`/app/projects/${projectId}/anomalies`);
}

export async function createManagementAction(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const anomalyId = String(formData.get("anomalyId") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const ownerName = String(formData.get("ownerName") ?? "").trim();
  const dueDate = String(formData.get("dueDate") ?? "").trim();
  const priority = String(formData.get("priority") ?? "medium") as ActionPriority;

  if (!projectId || !anomalyId || !title || !ownerName || !dueDate) return;

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) return;

  const before = await getAnomalyState(anomalyId, projectId);
  const sourcePath = `/app/projects/${projectId}/anomalies?selected=${anomalyId}`;

  await queryOne(
    `insert into public.recommended_actions
       (project_id, source_anomaly_id, title, owner_name, due_date, priority, status, source_path)
     values ($1::uuid, $2::uuid, $3, $4, $5::date, $6::public.action_priority,
             'open'::public.action_status, $7)
     returning id`,
    [projectId, anomalyId, title, ownerName, dueDate, priority, sourcePath],
  );

  await query(
    `update public.anomalies
        set status = 'action_created'::public.anomaly_status, updated_at = now()
      where id = $1::uuid and project_id = $2::uuid`,
    [anomalyId, projectId],
  );

  await writeAuditEvent({
    projectId,
    actorId: user.id,
    eventType: "management_action_created",
    entityId: anomalyId,
    beforeState: before,
    afterState: { status: "action_created", action_title: title },
  });

  revalidatePath(`/app/projects/${projectId}/anomalies`);
  revalidatePath(`/app/projects/${projectId}/dashboard`);
}

async function getAnomalyState(anomalyId: string, projectId: string) {
  return queryOne<{ id: string; status: string; title: string }>(
    "select id, status, title from public.anomalies where id = $1::uuid and project_id = $2::uuid limit 1",
    [anomalyId, projectId],
  );
}

async function writeAuditEvent(
  event: {
    projectId: string;
    actorId: string;
    eventType: string;
    entityId: string;
    beforeState: unknown;
    afterState: unknown;
  },
) {
  await queryOne(
    `insert into public.audit_events
       (project_id, actor_id, event_type, entity_type, entity_id, before_state, after_state)
     values ($1::uuid, $2::uuid, $3, 'anomaly', $4::uuid, $5::jsonb, $6::jsonb)
     returning id`,
    [
      event.projectId,
      event.actorId,
      event.eventType,
      event.entityId,
      JSON.stringify(event.beforeState ?? null),
      JSON.stringify(event.afterState ?? null),
    ],
  );
}
