"use server";

import { revalidatePath } from "next/cache";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canApproveAssuranceBaseline } from "@/features/projects/lib/roles";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/**
 * Approves and versions the project's progress variance RAG thresholds
 * (`actual - planned` in percentage points). Existing active rules are
 * superseded rather than edited, and the database trigger queues automatic
 * assessment re-derivation across all project cut-offs.
 */
export async function approveProgressRagRule(formData: FormData): Promise<void> {
  const projectId = String(formData.get("projectId") ?? "");
  const ruleVersion = String(formData.get("ruleVersion") ?? "").trim();
  const amberRaw = String(formData.get("amberBelowPp") ?? "").trim().replace(",", ".");
  const redRaw = String(formData.get("redBelowPp") ?? "").trim().replace(",", ".");
  const note = String(formData.get("note") ?? "").trim();

  if (!projectId) throw new Error("Project is required.");
  if (!ruleVersion || ruleVersion.length > 100) {
    throw new Error("Enter a rule version between 1 and 100 characters.");
  }
  const amberBelowPp = Number(amberRaw);
  const redBelowPp = Number(redRaw);
  if (
    !amberRaw ||
    !redRaw ||
    !Number.isFinite(amberBelowPp) ||
    !Number.isFinite(redBelowPp) ||
    amberBelowPp < -100 ||
    amberBelowPp > 100 ||
    redBelowPp < -100 ||
    redBelowPp > 100 ||
    redBelowPp >= amberBelowPp
  ) {
    throw new Error(
      "Enter valid thresholds in [-100, 100] with the Red threshold strictly below Amber (e.g. Amber -5, Red -10).",
    );
  }
  if (note.length > 1000) {
    throw new Error("Rule note must be 1000 characters or fewer.");
  }

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canApproveAssuranceBaseline(membership.role)) {
    throw new Error("Your project role cannot accept a baseline or correct an assessed value.");
  }

  const admin = createServiceRoleClient();
  const { error: supersedeError } = await admin
    .from("progress_rag_rules")
    .update({ state: "superseded", superseded_at: new Date().toISOString() })
    .eq("project_id", projectId)
    .eq("state", "active");
  if (supersedeError) throw new Error(supersedeError.message);

  const { error: insertError } = await admin.from("progress_rag_rules").insert({
    project_id: projectId,
    rule_version: ruleVersion,
    thresholds: {
      amber_below_pp: amberBelowPp,
      red_below_pp: redBelowPp,
    },
    note: note || null,
    state: "active",
    approved_by: user.id,
  });
  if (insertError) {
    if (insertError.message.includes("progress_rag_rules_project_id_rule_version_key")) {
      throw new Error("That rule version was already approved for this project; enter a new version label.");
    }
    throw new Error(insertError.message);
  }

  revalidatePath(`/app/projects/${projectId}/assurance`);
  revalidatePath(`/app/projects/${projectId}/dashboard`);
  revalidatePath(`/app/projects/${projectId}/reports`);
}
