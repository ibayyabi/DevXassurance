"use server";

import { revalidatePath } from "next/cache";

import { runAutomaticAssessments } from "@/features/assurance/lib/automatic-assessment";
import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/**
 * Re-enqueues every known cut-off for a project and drains the queue in the
 * same request, so a manager sees fresh overview results instead of waiting
 * for the next scheduled worker run.
 */
export async function recalculateAutomaticAssessment(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");

  if (!projectId) return;

  const { membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    throw new Error("You do not have permission to recalculate assessments.");
  }

  const serviceRole = createServiceRoleClient();
  const { error } = await serviceRole.rpc("signal_assurance_assessment_all", {
    p_project_id: projectId,
    p_reason: "manual_recalculate",
  });
  if (error) throw new Error(error.message);

  await runAutomaticAssessments(serviceRole, { worker: "dashboard_refresh", limit: 10 });

  revalidatePath(`/app/projects/${projectId}/dashboard`);
  revalidatePath(`/app/projects/${projectId}/reports`);
}
