export const documentTypes = [
  "unknown",
  "project_plan",
  "approved_baseline",
  "progress_report",
  "meeting_minutes",
  "decision_record",
  "procurement_request",
  "cost_report",
  "risk_register",
  "issue_log",
  "change_record",
  "approval",
  "technical_reference",
  "proposal",
  "other",
  "schedule",
  "claim",
  "governance_reference",
] as const;

export type DocumentType = (typeof documentTypes)[number];

export const documentTypeLabels: Record<DocumentType, string> = {
  unknown: "Belum ditentukan",
  project_plan: "Rencana Proyek",
  approved_baseline: "Baseline Disetujui",
  progress_report: "Laporan Progres",
  meeting_minutes: "Notula Rapat",
  decision_record: "Catatan Keputusan",
  procurement_request: "Pengajuan Pengadaan",
  cost_report: "Laporan Biaya",
  risk_register: "Register Risiko",
  issue_log: "Daftar Kendala",
  change_record: "Catatan Perubahan",
  approval: "Persetujuan",
  technical_reference: "Referensi Teknis",
  proposal: "Proposal",
  other: "Lainnya",
  schedule: "Jadwal",
  claim: "Klaim",
  governance_reference: "Referensi Tata Kelola",
};

export const processingStatuses = [
  "uploaded",
  "queued",
  "processing",
  "needs_review",
  "completed",
  "failed",
  "cancelled",
] as const;

export type ProcessingStatus = (typeof processingStatuses)[number];

export const statusLabels: Record<ProcessingStatus, string> = {
  uploaded: "Diunggah",
  queued: "Dalam antrean",
  processing: "Diproses",
  needs_review: "Perlu diperiksa",
  completed: "Selesai",
  failed: "Gagal",
  cancelled: "Dibatalkan",
};

export const factTypes = [
  "risk",
  "issue",
  "milestone",
  "decision",
  "owner_action",
] as const;

export type FactType = (typeof factTypes)[number];

export const factTypeLabels: Record<FactType, string> = {
  risk: "Risiko",
  issue: "Kendala",
  milestone: "Tonggak Jadwal",
  decision: "Keputusan",
  owner_action: "Penanggung Jawab & Tindakan",
};
