"use server";

import { revalidatePath } from "next/cache";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canApproveAssuranceBaseline } from "@/features/projects/lib/roles";
import { callRpc } from "@/lib/db/pool";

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

  try {
    await callRpc(
      "approve_progress_rag_rule",
      [
        projectId,
        ruleVersion,
        {
          amber_below_pp: amberBelowPp,
          red_below_pp: redBelowPp,
        },
        note || null,
        user.id,
      ],
      { actorId: user.id },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("progress_rag_rules_project_id_rule_version_key")) {
      throw new Error("That rule version was already approved for this project; enter a new version label.");
    }
    throw new Error(message);
  }

  revalidatePath(`/app/projects/${projectId}/assurance`);
  revalidatePath(`/app/projects/${projectId}/dashboard`);
  revalidatePath(`/app/projects/${projectId}/reports`);
}
