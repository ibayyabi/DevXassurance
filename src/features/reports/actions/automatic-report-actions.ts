"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import type { ReportType } from "@/features/reports/lib/constants";
import { assuranceReportFileName } from "@/features/reports/lib/filename";
import { renderReportDocx, renderReportPdf } from "@/features/reports/lib/render-report";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

export async function approveAutomaticReport(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const previewId = String(formData.get("previewId") ?? "");
  if (!projectId || !previewId) return;

  const { supabase, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) throw new Error("Your project role cannot manage reports.");
  const { error } = await supabase.rpc("automatic_report_operation", {
    p_project_id: projectId,
    p_preview_id: previewId,
    p_operation: "approve",
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/app/projects/${projectId}/reports`);
}

export async function exportAutomaticReport(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  const previewId = String(formData.get("previewId") ?? "");
  const format = formData.get("format");
  if (!projectId || !previewId || (format !== "pdf" && format !== "docx")) return;

  const { supabase, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) throw new Error("Your project role cannot manage reports.");
  const operation = { p_project_id: projectId, p_preview_id: previewId };
  const { data, error } = await supabase.rpc("automatic_report_operation", {
    ...operation,
    p_operation: "export_check",
  });
  if (error) throw new Error(error.message);
  const { preview, report_fingerprint: fingerprint } = data as {
    report_fingerprint: string;
    preview: {
      id: string;
      report_type: ReportType;
      reporting_period: string;
      original_sections: Record<string, string>;
      edited_sections: Record<string, string> | null;
      included_evidence_counts: Record<string, number>;
    };
  };
  const render = format === "pdf" ? renderReportPdf : renderReportDocx;
  const bytes = await render({
    projectName: membership.projectName,
    reportType: preview.report_type,
    reportingPeriod: preview.reporting_period,
    generatedAt: new Date(),
    sections: preview.edited_sections ?? preview.original_sections,
    evidenceCounts: preview.included_evidence_counts,
  });
  const fileName = assuranceReportFileName(
    membership.projectName,
    preview.reporting_period,
    format,
  );
  const path = `${projectId}/${preview.id}-${randomUUID()}.${format}`;
  const { error: uploadError } = await supabase.storage.from("project-reports").upload(path, bytes, {
    upsert: false,
    contentType: format === "pdf"
      ? "application/pdf"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  if (uploadError) throw new Error(uploadError.message);

  const { error: finishError } = await supabase.rpc("automatic_report_operation", {
    ...operation,
    p_operation: "export_finish",
    p_payload: {
      report_fingerprint: fingerprint,
      format,
      storage_path: path,
      file_name: fileName,
      file_size: bytes.length,
    },
  });
  if (finishError) {
    // A PostgREST database error means the insert rolled back. A transport
    // error can happen after commit, so don't delete a possibly registered file.
    if (!finishError.code) throw new Error(`${finishError.message} Private export may require cleanup: ${path}`);
    const { data: removed, error: cleanupError } = await createServiceRoleClient().storage
      .from("project-reports").remove([path]);
    if (cleanupError || !removed?.some((file) => file.name === path)) {
      throw new Error(`${finishError.message} Private export may require cleanup: ${path}`);
    }
    throw new Error(finishError.message);
  }
  revalidatePath(`/app/projects/${projectId}/reports`);
}
