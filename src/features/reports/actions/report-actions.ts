"use server";

import { revalidatePath } from "next/cache";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import { renderReportDocx, renderReportPdf } from "@/features/reports/lib/render-report";
import { audiences, detailLevels, type ReportType } from "@/features/reports/lib/constants";
import { buildReportSections } from "@/features/reports/lib/snapshot";
import { resolveReportSnapshot } from "@/features/reports/lib/snapshot-source";
import { callRpc, query, queryOne } from "@/lib/db/pool";
import { deleteObject, putObject, REPORTS_BUCKET } from "@/lib/storage/minio";

/**
 * Pin a new draft to a published assessment snapshot. The snapshot is chosen by
 * the user, never inferred from an upload: a report must be able to name the
 * cut-off it covers. Generation never creates or runs a manual review.
 */
export async function generateReportPreview(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const requestedSnapshotId = String(formData.get("snapshotId") ?? "").trim();
  const audience = String(formData.get("audience") ?? "").trim();
  const detailLevel = String(formData.get("detailLevel") ?? "").trim();

  if (!projectId) return;
  if (!audiences.includes(audience as (typeof audiences)[number])) return;
  if (!detailLevels.includes(detailLevel as (typeof detailLevels)[number])) return;

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role))
    throw new Error("Your project role cannot manage reports.");

  const snapshot = await resolveReportSnapshot(
    projectId,
    requestedSnapshotId || null,
    user.id,
  );
  const build = buildReportSections(snapshot, { audience, detailLevel });

  // Automatic snapshots pin through their own operation: no review exists, and
  // the database derives the identity, manifest, counts, and sources itself.
  if (snapshot.snapshotId.startsWith("assessment:")) {
    await callRpc("assurance_report_operation", [
      projectId,
      null,
      "create_automatic",
      null,
      null,
      {
        audience,
        detail_level: detailLevel,
        sections: build.sections,
        counts: build.counts,
        snapshot_cutoff: snapshot.cutoff,
        snapshot_version: snapshot.version,
      },
    ], { actorId: user.id });
    revalidatePath(`/app/projects/${projectId}/reports`);
    revalidatePath(`/app/projects/${projectId}/assurance`);
    return;
  }

  await callRpc("assurance_report_operation", [
    projectId,
    snapshot.reviewId,
    "create",
    null,
    snapshot.version,
    // Presentation and the rendered text only. The database derives and stores
    // the snapshot identity, cut-off, manifest and provenance itself, and
    // rejects counts that do not match the published snapshot.
    {
      audience,
      detail_level: detailLevel,
      sections: build.sections,
      counts: build.counts,
      snapshot_id: snapshot.snapshotId,
      snapshot_cutoff: snapshot.cutoff,
      snapshot_version: snapshot.version,
    },
  ], { actorId: user.id });

  revalidatePath(`/app/projects/${projectId}/reports`);
  revalidatePath(`/app/projects/${projectId}/assurance`);
}

/**
 * Editorial edits only. They change the draft text, never the pinned snapshot or
 * its manifest, so the baseline and observations behind the report stay intact.
 */
export async function saveReportEdits(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const previewId = String(formData.get("previewId") ?? "");
  const sections = {
    project_health: String(formData.get("project_health") ?? ""),
    key_findings: String(formData.get("key_findings") ?? ""),
    critical_risks: String(formData.get("critical_risks") ?? ""),
    recommended_actions: String(formData.get("recommended_actions") ?? ""),
  };

  if (!projectId || !previewId) return;
  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role))
    throw new Error("Your project role cannot manage reports.");

  const before = await queryOne<{ review_state: string; edited_sections: Record<string, string> | null }>(
    "select review_state, edited_sections from public.report_previews where id = $1::uuid and project_id = $2::uuid limit 1",
    [previewId, projectId],
  );

  // The edit is the change; audit and revalidation only describe it. A failed
  // write must surface instead of reporting a save that did not happen.
  await query(
    `update public.report_previews
        set edited_sections = $1::jsonb, review_state = 'user_edited'
      where id = $2::uuid and project_id = $3::uuid`,
    [JSON.stringify(sections), previewId, projectId],
  );

  await queryOne(
    `insert into public.audit_events
       (project_id, actor_id, event_type, entity_type, entity_id, before_state, after_state)
     values ($1::uuid, $2::uuid, 'report_edited', 'report_preview', $3::uuid, $4::jsonb, $5::jsonb)
     returning id`,
    [
      projectId,
      user.id,
      previewId,
      JSON.stringify(before ?? null),
      JSON.stringify({ review_state: "user_edited" }),
    ],
  );

  revalidatePath(`/app/projects/${projectId}/reports`);
}

/**
 * Final review stays role-gated: only an authorized reviewer approves a draft,
 * and the database repeats the same check inside the approval transaction.
 */
export async function markReportReviewed(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const previewId = String(formData.get("previewId") ?? "");

  if (!projectId || !previewId) return;

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role))
    throw new Error("Your project role cannot review reports.");

  const preview = await queryOne<{ assurance_review_id: string | null }>(
    "select assurance_review_id from public.report_previews where id = $1::uuid and project_id = $2::uuid limit 1",
    [previewId, projectId],
  );
  if (!preview)
    throw new Error("Generate a report from a published assessment snapshot first.");
  // Automatic drafts have no review: they live in automatic_report_operation,
  // which the report workspace calls directly. Never reopen the old nullable
  // review lifecycle here.
  if (!preview.assurance_review_id)
    throw new Error("Automatic reports are approved from their assessment snapshot.");

  await callRpc("assurance_report_operation", [
    projectId,
    preview.assurance_review_id,
    "approve",
    previewId,
  ], { actorId: user.id });

  revalidatePath(`/app/projects/${projectId}/reports`);
  revalidatePath(`/app/projects/${projectId}/assurance`);
}

export async function exportReport(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const previewId = String(formData.get("previewId") ?? "");
  const format = String(formData.get("format") ?? "");

  if (!projectId || !previewId || !["pdf", "docx"].includes(format)) return;
  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role))
    throw new Error("Your project role cannot manage reports.");

  const association = await queryOne<{ assurance_review_id: string | null }>(
    "select assurance_review_id from public.report_previews where id = $1::uuid and project_id = $2::uuid limit 1",
    [previewId, projectId],
  );
  if (!association)
    throw new Error("Generate a report from a published assessment snapshot first.");
  // Automatic drafts have no review and no analysis attempt to echo back;
  // their export is automatic_report_operation, chosen by the report workspace.
  const reviewId = association.assurance_review_id;
  if (!reviewId)
    throw new Error("Automatic reports are exported from their assessment snapshot.");

  const checked = await callRpc<{
    attempt_id: string;
    report_fingerprint: string;
    preview: {
      report_type: ReportType;
      reporting_period: string;
      original_sections: Record<string, string>;
      edited_sections: Record<string, string> | null;
      included_evidence_counts: Record<string, number>;
    };
  } | null>("assurance_report_operation", [
    projectId,
    reviewId,
    "export_check",
    previewId,
  ], { actorId: user.id });
  if (!checked) throw new Error("The report preview is no longer available for export.");
  const {
    preview,
    attempt_id: attemptId,
    report_fingerprint: reportFingerprint,
  } = checked;

  const extension = format as "pdf" | "docx";
  const generatedAt = new Date();
  const generatedStamp = generatedAt.toISOString().replace(/[:.]/g, "-");
  const sections = (preview.edited_sections ?? preview.original_sections) as Record<string, string>;
  const evidenceAppendix = preview.included_evidence_counts as Record<string, number>;
  const reportBytes =
    extension === "pdf"
      ? await renderReportPdf({
          projectName: membership.projectName,
          reportType: preview.report_type,
          reportingPeriod: preview.reporting_period,
          generatedAt,
          sections,
          evidenceCounts: evidenceAppendix,
        })
      : await renderReportDocx({
          projectName: membership.projectName,
          reportType: preview.report_type,
          reportingPeriod: preview.reporting_period,
          generatedAt,
          sections,
          evidenceCounts: evidenceAppendix,
        });

  const storagePath = `${projectId}/${previewId}-${generatedStamp}.${extension}`;
  const contentType =
    extension === "pdf"
      ? "application/pdf"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  // putObject keeps the storage_objects registry in sync for the export RPC.
  await putObject(storagePath, reportBytes, contentType, REPORTS_BUCKET);

  // Storage is outside PostgreSQL's transaction. Revalidate after upload; never
  // advertise a file from an obsolete analysis or changed report revision.
  try {
    await callRpc("assurance_report_operation", [
      projectId,
      reviewId,
      "export_finish",
      previewId,
      // A review-bound export echoes the analysis attempt it rendered from.
      attemptId,
      {
        report_fingerprint: reportFingerprint,
        format: extension,
        storage_path: storagePath,
        file_name: `project-assurance-${preview.report_type}-${generatedStamp}.${extension}`,
        file_size: reportBytes.byteLength,
      },
    ], { actorId: user.id });
  } catch (finishError) {
    const message = finishError instanceof Error ? finishError.message : String(finishError);
    try {
      await deleteObject(storagePath, REPORTS_BUCKET);
    } catch {
      throw new Error(
        `${message} Unregistered private export may require cleanup: storage deletion was not permitted`,
      );
    }
    throw new Error(message);
  }

  revalidatePath(`/app/projects/${projectId}/reports`);
}
