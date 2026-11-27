export type ProjectDomainSummary = {
  domain: string;
  condition: string;
  headline: string | null;
};

export type SnapshotSummaryInput = {
  cutoff: string;
  status: "complete" | "partial" | "stale" | "failed";
  publishedAt: string | null;
  findings: ProjectDomainSummary[];
};

export type ReviewSummaryInput = {
  reportingPeriod: string;
  status: string | null;
  updatedAt: string | null;
  hasPublishedSuccess: boolean;
  findings: ProjectDomainSummary[];
};

export type PortfolioHealthBucket =
  | "critical"
  | "attention"
  | "onTrack"
  | "incomplete";

export type DerivedPortfolioCondition = {
  healthStatus: string | null;
  assuranceHeadline: string | null;
  reportingPeriod: string | null;
  updatedAt: string | null;
  snapshotStatus: "complete" | "partial" | "stale" | "failed" | null;
  domainFindings: ProjectDomainSummary[];
};

const INDONESIAN_MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

export const portfolioDomainLabels: Record<string, string> = {
  budget: "Anggaran",
  schedule: "Jadwal",
  risk: "Risiko",
  progress: "Progres",
};

export const portfolioDomainConditionMeta: Record<
  string,
  { label: string; tone: "ok" | "warn" | "critical" | "neutral" }
> = {
  on_track: { label: "Sesuai rencana", tone: "ok" },
  needs_attention: { label: "Perlu perhatian", tone: "warn" },
  critical: { label: "Kritis", tone: "critical" },
  more_evidence_required: { label: "Perlu bukti tambahan", tone: "neutral" },
};

export function summarizeDomainConditions(
  findings: readonly ProjectDomainSummary[],
): { condition: string | null; headline: string | null } {
  if (findings.length === 0) {
    return { condition: null, headline: null };
  }

  const critical = findings.find((finding) => finding.condition === "critical");
  if (critical) {
    return { condition: "critical", headline: critical.headline };
  }

  const needsAttention = findings.find(
    (finding) => finding.condition === "needs_attention",
  );
  if (needsAttention) {
    return { condition: "needs_attention", headline: needsAttention.headline };
  }

  const moreEvidence = findings.find(
    (finding) => finding.condition === "more_evidence_required",
  );
  if (moreEvidence) {
    return {
      condition: "more_evidence_required",
      headline: moreEvidence.headline,
    };
  }

  if (findings.every((finding) => finding.condition === "on_track")) {
    return { condition: "on_track", headline: findings[0].headline };
  }

  return { condition: findings[0].condition, headline: findings[0].headline };
}

function normalizeCutoffForComparison(value: string): string {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    return `${trimmed}-01`;
  }
  return trimmed.slice(0, 10);
}

export function deriveProjectPortfolioCondition(input: {
  fallbackHealthStatus: string | null;
  fallbackUpdatedAt: string | null;
  latestSnapshot: SnapshotSummaryInput | null;
  latestReview: ReviewSummaryInput | null;
}): DerivedPortfolioCondition {
  const usableReview =
    input.latestReview &&
    input.latestReview.findings.length > 0 &&
    input.latestReview.status !== "analysis_failed"
      ? input.latestReview
      : null;

  const snapshot = input.latestSnapshot;

  let chosenSource: "snapshot" | "review" | null = null;
  if (snapshot && usableReview) {
    const snapshotCutoff = normalizeCutoffForComparison(snapshot.cutoff);
    const reviewCutoff = normalizeCutoffForComparison(usableReview.reportingPeriod);
    chosenSource = snapshotCutoff >= reviewCutoff ? "snapshot" : "review";
  } else if (snapshot) {
    chosenSource = "snapshot";
  } else if (usableReview) {
    chosenSource = "review";
  }

  if (chosenSource === "snapshot" && snapshot) {
    if (snapshot.status === "failed" && snapshot.findings.length === 0) {
      return {
        healthStatus: "more_evidence_required",
        assuranceHeadline: "Asesmen otomatis gagal diproses",
        reportingPeriod: snapshot.cutoff,
        updatedAt: snapshot.publishedAt ?? input.fallbackUpdatedAt,
        snapshotStatus: "failed",
        domainFindings: [],
      };
    }

    const summary = summarizeDomainConditions(snapshot.findings);
    return {
      healthStatus: summary.condition ?? input.fallbackHealthStatus,
      assuranceHeadline: summary.headline,
      reportingPeriod: snapshot.cutoff,
      updatedAt: snapshot.publishedAt ?? input.fallbackUpdatedAt,
      snapshotStatus: snapshot.status,
      domainFindings: snapshot.findings,
    };
  }

  if (chosenSource === "review" && usableReview) {
    const summary = summarizeDomainConditions(usableReview.findings);
    return {
      healthStatus: summary.condition ?? input.fallbackHealthStatus,
      assuranceHeadline: summary.headline,
      reportingPeriod: usableReview.reportingPeriod,
      updatedAt: usableReview.updatedAt ?? input.fallbackUpdatedAt,
      snapshotStatus: null,
      domainFindings: usableReview.findings,
    };
  }

  return {
    healthStatus: input.fallbackHealthStatus,
    assuranceHeadline: null,
    reportingPeriod: null,
    updatedAt: input.fallbackUpdatedAt,
    snapshotStatus: null,
    domainFindings: [],
  };
}

export function classifyPortfolioHealth(
  healthStatus: string | null,
): PortfolioHealthBucket {
  const normalized = healthStatus?.trim().toLowerCase() ?? "";

  if (["critical", "red", "danger"].includes(normalized)) {
    return "critical";
  }

  if (
    ["amber", "warning", "needs attention", "needs_attention"].includes(
      normalized,
    )
  ) {
    return "attention";
  }

  if (["green", "on track", "on_track", "healthy"].includes(normalized)) {
    return "onTrack";
  }

  return "incomplete";
}

export function summarizePortfolioCounts(
  projects: readonly { healthStatus: string | null }[],
): {
  total: number;
  critical: number;
  attention: number;
  onTrack: number;
  incomplete: number;
} {
  let critical = 0;
  let attention = 0;
  let onTrack = 0;
  let incomplete = 0;

  for (const project of projects) {
    const bucket = classifyPortfolioHealth(project.healthStatus);
    if (bucket === "critical") critical += 1;
    else if (bucket === "attention") attention += 1;
    else if (bucket === "onTrack") onTrack += 1;
    else incomplete += 1;
  }

  return {
    total: projects.length,
    critical,
    attention,
    onTrack,
    incomplete,
  };
}

export function getPortfolioHealthPresentation(healthStatus: string | null): {
  label: string;
  tone: "critical" | "warn" | "ok" | "neutral";
} {
  const normalized = healthStatus?.trim().toLowerCase() ?? "";
  const bucket = classifyPortfolioHealth(healthStatus);

  if (bucket === "critical") {
    return { label: "Kritis", tone: "critical" };
  }

  if (bucket === "attention") {
    return { label: "Perlu perhatian", tone: "warn" };
  }

  if (bucket === "onTrack") {
    return { label: "Sesuai rencana", tone: "ok" };
  }

  if (normalized === "more_evidence_required") {
    return { label: "Bukti belum lengkap", tone: "neutral" };
  }

  if (!normalized) {
    return { label: "Menunggu bukti", tone: "neutral" };
  }

  return { label: healthStatus!.trim(), tone: "neutral" };
}

export function localizePortfolioHeadline(
  headline: string | null | undefined,
): string | null {
  if (!headline) return null;

  if (/budget comparison needs an accepted cost baseline/i.test(headline)) {
    return "Menunggu persetujuan acuan baseline biaya";
  }

  if (/schedule comparison needs more evidence/i.test(headline)) {
    return "Proyeksi selesai belum dilaporkan pada laporan mingguan";
  }

  if (/risk condition needs current evidence/i.test(headline)) {
    return "Cakupan register risiko belum lengkap";
  }

  if (/no usable published evidence for this cut-off/i.test(headline)) {
    return "Belum ada laporan berjalan untuk cut-off ini";
  }

  return headline;
}

export function formatPortfolioPeriod(
  value: string | null | undefined,
): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";

  const fullDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (fullDateMatch) {
    const year = Number(fullDateMatch[1]);
    const month = Number(fullDateMatch[2]);
    const day = Number(fullDateMatch[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      month >= 1 &&
      month <= 12 &&
      check.getUTCFullYear() === year &&
      check.getUTCMonth() === month - 1 &&
      check.getUTCDate() === day
    ) {
      return `${day} ${INDONESIAN_MONTHS[month - 1]} ${year}`;
    }
  }

  const monthMatch = /^(\d{4})-(\d{2})$/.exec(trimmed);
  if (monthMatch) {
    const year = Number(monthMatch[1]);
    const month = Number(monthMatch[2]);
    if (month >= 1 && month <= 12) {
      return `${INDONESIAN_MONTHS[month - 1]} ${year}`;
    }
  }

  return trimmed;
}

export function formatPortfolioDate(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "Belum ada asesmen";

  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    return "Belum ada asesmen";
  }

  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}
