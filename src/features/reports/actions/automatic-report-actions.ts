"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import type { ReportType } from "@/features/reports/lib/constants";
import { renderReportDocx, renderReportPdf } from "@/features/reports/lib/render-report";
import { callRpc } from "@/lib/db/pool";
import { deleteObject, putObject, REPORTS_BUCKET } from "@/lib/storage/minio";

export async function approveAutomaticReport(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const previewId = String(formData.get("previewId") ?? "");
  if (!projectId || !previewId) return;

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) throw new Error("Your project role cannot manage reports.");
  await callRpc("automatic_report_operation", [projectId, previewId, "approve"], { actorId: user.id });
  revalidatePath(`/app/projects/${projectId}/reports`);
}

export async function exportAutomaticReport(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const previewId = String(formData.get("previewId") ?? "");
  const format = formData.get("format");
  if (!projectId || !previewId || (format !== "pdf" && format !== "docx")) return;

  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) throw new Error("Your project role cannot manage reports.");
  const data = await callRpc<{
    report_fingerprint: string;
    preview: {
      id: string;
      report_type: ReportType;
      reporting_period: string;
      original_sections: Record<string, string>;
      edited_sections: Record<string, string> | null;
      included_evidence_counts: Record<string, number>;
    };
  } | null>("automatic_report_operation", [projectId, previewId, "export_check"], { actorId: user.id });
  if (!data) throw new Error("The report preview is no longer available for export.");
  const { preview, report_fingerprint: fingerprint } = data;
  const render = format === "pdf" ? renderReportPdf : renderReportDocx;
  const bytes = await render({
    projectName: membership.projectName,
    reportType: preview.report_type,
    reportingPeriod: preview.reporting_period,
    generatedAt: new Date(),
    sections: preview.edited_sections ?? preview.original_sections,
    evidenceCounts: preview.included_evidence_counts,
  });
  const fileName = `${preview.id}-${randomUUID()}.${format}`;
  const path = `${projectId}/${fileName}`;
  const contentType = format === "pdf"
    ? "application/pdf"
    : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  // putObject keeps the storage_objects registry in sync for the export RPC.
  await putObject(path, bytes, contentType, REPORTS_BUCKET);

  try {
    await callRpc("automatic_report_operation", [
      projectId,
      previewId,
      "export_finish",
      {
        report_fingerprint: fingerprint,
        format,
        storage_path: path,
        file_name: fileName,
        file_size: bytes.length,
      },
    ], { actorId: user.id });
  } catch (finishError) {
    const message = finishError instanceof Error ? finishError.message : String(finishError);
    try {
      await deleteObject(path, REPORTS_BUCKET);
    } catch {
      throw new Error(`${message} Private export may require cleanup: ${path}`);
    }
    throw new Error(message);
  }
  revalidatePath(`/app/projects/${projectId}/reports`);
}
