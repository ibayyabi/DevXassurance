import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import type { ReportType } from "@/features/reports/lib/constants";
import type {
  ReportManifest,
  ReportSnapshotRef,
  ReportSnapshotSource,
} from "@/features/reports/lib/snapshot";
import { assuranceReportFileName } from "@/features/reports/lib/filename";
import { listPublishedSnapshots } from "@/features/reports/lib/snapshot-source";
import { query, queryOne } from "@/lib/db/pool";
import { createPresignedGetUrl } from "@/lib/storage/minio";

export type ReportPreview = {
  id: string;
  reviewId: string | null;
  reportType: ReportType;
  reportingPeriod: string;
  audience: string;
  detailLevel: string;
  originalSections: Record<string, string>;
  editedSections: Record<string, string> | null;
  includedEvidenceCounts: Record<string, number>;
  provenance: ReportSnapshotSource[];
  reviewState: string;
  createdAt: string;
  snapshotId: string | null;
  snapshotCutoff: string | null;
  snapshotVersion: string | null;
  snapshotManifest: Partial<ReportManifest>;
};

export type { ReportSnapshotRef };

export type ReportExport = {
  id: string;
  format: "pdf" | "docx";
  fileName: string;
  fileSize: number;
  status: string;
  createdAt: string;
  downloadUrl: string | null;
};

type ReportPreviewRow = {
  id: string;
  assurance_review_id: string | null;
  report_type: ReportType;
  reporting_period: string;
  audience: string;
  detail_level: string;
  original_sections: Record<string, string>;
  edited_sections: Record<string, string> | null;
  included_evidence_counts: Record<string, number>;
  provenance: ReportSnapshotSource[];
  review_state: string;
  created_at: string;
  snapshot_id: string | null;
  snapshot_cutoff: string | null;
  snapshot_version: string | null;
};

type ReportExportRow = {
  id: string;
  export_format: "pdf" | "docx";
  storage_bucket: string;
  storage_path: string;
  file_name: string;
  file_size: number;
  status: string;
  created_at: string;
};

const previewColumns = `id, assurance_review_id, report_type, reporting_period, audience, detail_level,
  original_sections, edited_sections, included_evidence_counts, provenance, review_state,
  created_at::text as created_at, snapshot_id, snapshot_cutoff, snapshot_version`;

export async function getReportsWorkspace(projectId: string, selectedPreviewId?: string) {
  const { user, membership } = await requireProjectMembership(projectId);

  const [previewRows, exportRows, snapshots] = await Promise.all([
    query<ReportPreviewRow>(
      `select ${previewColumns}
         from public.report_previews
        where project_id = $1::uuid
        order by created_at desc
        limit 12`,
      [projectId],
    ),
    query<ReportExportRow>(
      `select id, export_format, storage_bucket, storage_path, file_name, file_size, status,
              created_at::text as created_at
         from public.report_exports
        where project_id = $1::uuid
        order by created_at desc
        limit 5`,
      [projectId],
    ),
    listPublishedSnapshots(projectId, user.id),
  ]);

  const previews = previewRows.map(mapPreview);
  const preview =
    (selectedPreviewId
      ? previews.find((item) => item.id === selectedPreviewId)
      : undefined) ??
    previews[0] ??
    null;
  // The history list does not need the embedded assessment detail.
  const loadManifest = async () => {
    if (!preview) return;
    const row = await queryOne<{ snapshot_manifest: unknown }>(
      "select snapshot_manifest from public.report_previews where project_id = $1::uuid and id = $2::uuid limit 1",
      [projectId, preview.id],
    );
    preview.snapshotManifest = (row?.snapshot_manifest ?? {}) as Partial<ReportManifest>;
  };

  // Storage is signed per row; only the visible history is signed.
  const [exports] = await Promise.all([Promise.all(
    exportRows.map(async (row) => {
      const downloadName = assuranceReportFileName(
        membership.projectName,
        preview?.reportingPeriod,
        row.export_format,
      );
      let downloadUrl: string | null = null;
      try {
        downloadUrl = await createPresignedGetUrl(
          row.storage_path,
          60 * 10,
          row.storage_bucket,
          downloadName,
        );
      } catch {
        downloadUrl = null;
      }
      return mapExport({ ...row, file_name: downloadName }, downloadUrl);
    }),
  ), loadManifest()]);

  const pinnedSnapshotId = preview?.snapshotId ?? null;
  const pinnedCutoff = preview?.snapshotCutoff ?? null;
  const pinnedReviewId = preview?.reviewId ?? null;
  const latestInStream = pinnedReviewId
    ? snapshots.find((snapshot) => snapshot.reviewId === pinnedReviewId)
    : snapshots.find((snapshot) => snapshot.reviewId === null && snapshot.cutoff === pinnedCutoff);
  // A newer publication in the same stream or cut-off never changes the draft.
  const superseded = Boolean(
    pinnedSnapshotId && latestInStream && latestInStream.snapshotId !== pinnedSnapshotId,
  );
  const newerCutoff = Boolean(
    pinnedCutoff && (snapshots[0]?.cutoff ?? "") > pinnedCutoff,
  );

  return {
    membership,
    canManage: canManageProject(membership.role),
    preview,
    previews,
    exports,
    snapshots,
    superseded,
    latestSnapshotId: snapshots[0]?.snapshotId ?? null,
    newerSnapshotAvailable: superseded || newerCutoff,
  };
}

function mapPreview(row: ReportPreviewRow): ReportPreview {
  return {
    id: row.id,
    reviewId: row.assurance_review_id,
    reportType: row.report_type,
    reportingPeriod: row.reporting_period,
    audience: row.audience,
    detailLevel: row.detail_level,
    originalSections: row.original_sections,
    editedSections: row.edited_sections,
    includedEvidenceCounts: row.included_evidence_counts,
    provenance: row.provenance,
    reviewState: row.review_state,
    createdAt: row.created_at,
    snapshotId: row.snapshot_id,
    snapshotCutoff: row.snapshot_cutoff,
    snapshotVersion: row.snapshot_version,
    snapshotManifest: {},
  };
}

function mapExport(row: ReportExportRow, downloadUrl: string | null): ReportExport {
  return {
    id: row.id,
    format: row.export_format,
    fileName: row.file_name,
    fileSize: row.file_size,
    status: row.status,
    createdAt: row.created_at,
    downloadUrl,
  };
}
