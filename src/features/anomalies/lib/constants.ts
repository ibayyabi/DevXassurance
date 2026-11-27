export const anomalyCategories = [
  "cost",
  "schedule",
  "risk",
  "governance",
  "scope",
  "accountability",
] as const;

export type AnomalyCategory = (typeof anomalyCategories)[number];

export const anomalyCategoryLabels: Record<AnomalyCategory | "all", string> = {
  all: "Semua",
  cost: "Anggaran",
  schedule: "Jadwal",
  risk: "Risiko",
  governance: "Tata kelola",
  scope: "Lingkup",
  accountability: "Akuntabilitas",
};

export const anomalySeverities = ["critical", "high", "medium", "low"] as const;

export type AnomalySeverity = (typeof anomalySeverities)[number];

export const severityRank: Record<AnomalySeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

export type SeverityTone = "critical" | "warn" | "neutral";

export const anomalySeverityTones: Record<AnomalySeverity, SeverityTone> = {
  critical: "critical",
  high: "warn",
  medium: "neutral",
  low: "neutral",
};

export const anomalySeverityLabels: Record<AnomalySeverity | "all", string> = {
  all: "Semua keparahan",
  critical: "Kritis",
  high: "Tinggi",
  medium: "Sedang",
  low: "Rendah",
};

export const anomalyStatuses = [
  "open",
  "reviewed",
  "action_created",
  "false_positive",
  "dismissed",
] as const;

export type AnomalyStatus = (typeof anomalyStatuses)[number];

export const anomalyStatusLabels: Record<AnomalyStatus | "all", string> = {
  all: "Semua status",
  open: "Terbuka",
  reviewed: "Sudah ditinjau",
  action_created: "Tindakan dibuat",
  false_positive: "Positif palsu",
  dismissed: "Diabaikan",
};

export const anomalyStatusTones: Record<
  AnomalyStatus,
  "ok" | "warn" | "neutral" | "brand"
> = {
  open: "warn",
  reviewed: "ok",
  action_created: "brand",
  false_positive: "neutral",
  dismissed: "neutral",
};

export function formatAnomalyStatus(status: string): string {
  return anomalyStatusLabels[status as AnomalyStatus] ?? status;
}

export function formatImpactRating(rating: string | null | undefined): string {
  const value = rating?.trim() ?? "";
  if (!value) return "Belum dinilai";

  const normalized = value.toLowerCase();
  if (
    ["critical", "very high", "extreme", "kritis", "sangat tinggi"].includes(normalized)
  ) {
    return "Kritis";
  }
  if (["high", "tinggi"].includes(normalized)) return "Tinggi";
  if (["medium", "moderate", "sedang"].includes(normalized)) return "Sedang";
  if (["low", "rendah"].includes(normalized)) return "Rendah";
  return value;
}

export const anomalyAbsenceLabels: Record<string, string> = {
  not_found_in_evidence: "Tidak ditemukan pada bukti",
  confirmed_missing: "Dikonfirmasi tidak ada",
  not_applicable: "Tidak berlaku",
};

export function formatAbsenceType(value: string): string {
  return anomalyAbsenceLabels[value] ?? value;
}

export const ANOMALIES_PAGE_SIZE = 20;

export type AnomalyFilterInput = {
  category: AnomalyCategory | "all";
  severity: AnomalySeverity | "all";
  status: AnomalyStatus | "all";
  query: string;
};

type FilterableAnomaly = {
  category: AnomalyCategory;
  severity: AnomalySeverity;
  status: AnomalyStatus;
  title: string;
  affectedItem: string;
  explanation?: string;
};

export function filterAndSortAnomalies<T extends FilterableAnomaly>(
  anomalies: readonly T[],
  filters: AnomalyFilterInput,
): T[] {
  const needle = filters.query.trim().toLowerCase();

  return anomalies
    .filter((anomaly) => {
      if (filters.category !== "all" && anomaly.category !== filters.category) {
        return false;
      }
      if (filters.severity !== "all" && anomaly.severity !== filters.severity) {
        return false;
      }
      if (filters.status !== "all" && anomaly.status !== filters.status) {
        return false;
      }
      if (!needle) return true;
      return [anomaly.title, anomaly.affectedItem, anomaly.explanation ?? ""].some(
        (field) => field.toLowerCase().includes(needle),
      );
    })
    .sort((a, b) => severityRank[b.severity] - severityRank[a.severity]);
}
