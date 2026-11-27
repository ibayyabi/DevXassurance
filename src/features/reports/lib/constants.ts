export const reportTypes = [
  "executive_summary",
  "assurance_report",
  "governance_gap_report",
  "risk_issue_summary",
] as const;

export type ReportType = (typeof reportTypes)[number];

export const reportTypeLabels: Record<ReportType, string> = {
  executive_summary: "Ikhtisar Eksekutif",
  assurance_report: "Laporan Jaminan Mutu",
  governance_gap_report: "Laporan Kesenjangan Tata Kelola",
  risk_issue_summary: "Ringkasan Risiko & Kendala",
};

// Canonical stored values: report-actions validates against these exact
// strings, so only the display maps below are localized.
export const detailLevels = ["Executive Summary", "Standard", "Detailed"] as const;
export const audiences = ["Executive Management", "PMO", "Steering Committee"] as const;

export type DetailLevel = (typeof detailLevels)[number];
export type Audience = (typeof audiences)[number];
export type ReviewState = "draft" | "user_edited" | "reviewed" | "exported";

export const detailLevelLabels: Record<DetailLevel, string> = {
  "Executive Summary": "Ringkasan Eksekutif",
  Standard: "Standar",
  Detailed: "Rinci",
};

export const audienceLabels: Record<Audience, string> = {
  "Executive Management": "Manajemen Eksekutif",
  PMO: "PMO",
  "Steering Committee": "Komite Pengarah",
};

export const reviewStateLabels: Record<ReviewState, string> = {
  draft: "Draf",
  user_edited: "Diedit pengguna",
  reviewed: "Disetujui",
  exported: "Diekspor",
};
