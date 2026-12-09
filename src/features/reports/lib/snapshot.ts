import type { RiskItemFinding, UnidentifiedRisk } from "@/features/assurance/lib/risk-comparison";
import type { MilestoneComparison, ProgressComputedStatus } from "@/features/assurance/lib/schedule-comparison";

// Snapshot identity and draft content for a management report. Everything in
// this module is pure: the draft sections and the persisted manifest are built
// from one snapshot descriptor, so a report can be re-derived from its stored
// manifest without reading any live evidence.
export const reportSectionKeys = [
  "project_health",
  "key_findings",
  "critical_risks",
  "recommended_actions",
] as const;

export type ReportSectionKey = (typeof reportSectionKeys)[number];
export type ReportSections = Record<ReportSectionKey, string>;

/** A published assessment result a report is pinned to. */
export type ReportSnapshotRef = {
  /**
   * Identity of the published snapshot: a review analysis attempt id, or
   * "assessment:<snapshot uuid>" for the automatic queue's published result.
   */
  snapshotId: string;
  /** Review bound to the snapshot; null for automatic-queue snapshots. */
  reviewId: string | null;
  /** Review cut-off as YYYY-MM-DD. Never derived from upload or file metadata. */
  cutoff: string;
  /** Published version of the snapshot; differs whenever the assessment is refreshed. */
  version: string;
  /** Display period derived from the cut-off. */
  reportingPeriod: string;
  publishedAt: string | null;
};

export type ReportSnapshotValue = {
  domain: string;
  condition: string;
  headline: string;
  explanation: string;
  confirmationState: string;
};

/** A domain the snapshot could not assess. It is a limitation, not a zero. */
export type ReportSnapshotGap = { domain: string; reason: string };

/**
 * Concrete origin of the snapshot. Document entries carry the evidence
 * document identity and the source version it was read at, so a draft cites
 * real rows instead of a table name.
 */
export type ReportSnapshotSource = {
  label: string;
  source: string;
  documentId?: string;
  documentName?: string;
  evidenceRole?: string;
  contentHash?: string | null;
  parserVersion?: string | null;
  contractVersion?: string | null;
};

export type ReportSnapshotAction = {
  title: string;
  ownerName: string | null;
  dueDate: string | null;
  status: string;
};

type AutomaticReportDetails = {
  milestones: MilestoneComparison[] | null;
  progress: ProgressComputedStatus[] | null;
  reportedRag: {
    role: string;
    document_title: string | null;
    rag_label: string;
    scope_label: string | null;
    as_of_date: string | null;
    period_label: string | null;
    freshness?: string;
  }[] | null;
  risks: RiskItemFinding[] | null;
  unidentifiedRisks: UnidentifiedRisk[] | null;
};

export type ReportSnapshot = {
  evidenceCount: number;
  values: ReportSnapshotValue[];
  gaps: ReportSnapshotGap[];
  actions: ReportSnapshotAction[];
  sources: ReportSnapshotSource[];
  details?: AutomaticReportDetails;
} & ReportSnapshotRef;

/** Frozen structured source of a draft, stored so history never depends on live tables. */
export type ReportManifest = {
  snapshotId: string;
  snapshotCutoff: string;
  snapshotVersion: string;
  /** Library title kept for report-snapshot-pinning compatibility ("October 2026"). */
  cutoffLabel: string;
  /** Review bound to the snapshot; null for automatic-queue snapshots. */
  reviewId: string | null;
  audience: string;
  detailLevel: string;
  evidenceCount: number;
  values: ReportSnapshotValue[];
  gaps: ReportSnapshotGap[];
  actions: ReportSnapshotAction[];
  sources: ReportSnapshotSource[];
  details?: AutomaticReportDetails;
};

export type ReportBuild = {
  sections: ReportSections;
  counts: Record<string, number>;
};

const domainLabels: Record<string, string> = {
  budget: "Anggaran",
  schedule: "Jadwal",
  risk: "Risiko",
};

/** Indonesian domain label; an unfamiliar domain keeps its source wording. */
export function reportDomainLabel(domain: string) {
  return domainLabels[domain] ?? titleCase(domain);
}

export function conditionLabel(value: string) {
  if (value === "on_track") return "Sesuai Rencana";
  if (value === "needs_attention") return "Perlu Perhatian";
  if (value === "critical") return "Kritis";
  return "Perlu Bukti Tambahan";
}

/**
 * Library title from a YYYY-MM-DD cut-off, e.g. "October 2026". The report is
 * labelled by the cut-off it covers, not by when it was generated. Kept in
 * English because stored drafts carry this label as `cutoffLabel`.
 */
export function formatReportPeriod(cutoff: string) {
  const date = new Date(`${cutoff}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return cutoff;
  return new Intl.DateTimeFormat("en", {
    month: "long",
    timeZone: "UTC",
    year: "numeric",
  }).format(date);
}

/** Indonesian report period for rendered prose, e.g. "Oktober 2026". */
export function formatReportPeriodId(cutoff: string) {
  const date = new Date(`${cutoff}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return cutoff;
  return new Intl.DateTimeFormat("id", {
    month: "long",
    timeZone: "UTC",
    year: "numeric",
  }).format(date);
}

const englishMonths = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/** Localize a stored English month label or an ISO date for Indonesian copy. */
export function localizeReportPeriod(value: string | null | undefined) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatReportPeriodId(value);

  const match = /^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})$/i.exec(value);
  const month = match ? englishMonths.indexOf(match[1].toLowerCase()) : -1;
  if (!match || month < 0) return value;
  return new Intl.DateTimeFormat("id-ID", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(Number(match[2]), month, 1)));
}

/** Draft snapshot label falls back to the stored month when the cutoff is absent. */
export function reportSnapshotDateLabel(
  cutoff: string | null | undefined,
  reportingPeriod: string | null | undefined,
) {
  if (cutoff && /^\d{4}-\d{2}-\d{2}$/.test(cutoff)) {
    return new Intl.DateTimeFormat("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${cutoff}T00:00:00Z`));
  }
  return localizeReportPeriod(reportingPeriod) ?? "tidak tercatat";
}

/**
 * A percentage rounded to two decimals before it is rendered, so accumulated
 * arithmetic never prints IEEE-754 noise such as 78.33333333333334%.
 */
export function formatReportPercent(value: number | null | undefined) {
  return value == null ? "belum dilaporkan" : `${Number(value.toFixed(2))}%`;
}

/** A variance in percentage points, rounded to two decimals (0.08 pp, not 0.08000000000000007). */
export function formatReportVariance(value: number | null | undefined) {
  return value == null ? "belum dilaporkan" : `${Number(value.toFixed(2))} pp`;
}

const changeTypeLabels: Record<string, string> = {
  new: "Risiko baru",
  increased: "Meningkat",
  decreased: "Menurun",
  unchanged: "Tidak berubah",
  rating_changed: "Peringkat berubah",
  rating_not_comparable: "Peringkat tidak sebanding",
  period_not_comparable: "Periode tidak sebanding",
  identity_not_comparable: "Identitas risiko tidak sebanding",
  closed: "Ditutup",
  not_reported: "Tidak dilaporkan",
  present: "Tercatat pada periode ini",
};

const milestoneGapLabels: Record<string, string> = {
  forecast_not_reported: "proyeksi belum dilaporkan",
  baseline_not_reported: "target baseline belum dilaporkan",
};

const reasonCodeLabels: Record<string, string> = {
  no_approved_rule: "Aturan RAG proyek belum disetujui",
  invalid_rule: "Aturan RAG proyek tidak valid",
  unknown_scope: "Lingkup sumber tidak dapat dipastikan",
  cutoff_unknown: "Tanggal cut-off tidak diketahui",
  cutoff_mismatch: "Nilai tidak cocok dengan cut-off berjalan",
  unproven_measure_kind: "Jenis pengukuran rencana/realisasi tidak terbukti dari sumber",
  missing_planned_or_actual: "Pasangan rencana dan realisasi belum lengkap",
  unproven_period: "Periode sumber tidak terbukti",
  period_mismatch: "Rencana dan realisasi berasal dari periode berbeda",
  unproven_measurement_basis: "Dasar pengukuran tidak terbukti pada sumber",
  measurement_basis_mismatch: "Dasar pengukuran antarperiode berbeda",
  conflicting_observations: "Nilai sumber bertentangan; tidak ada yang dipilih",
};

export function buildReportSections(
  snapshot: ReportSnapshot,
  options: { audience: string; detailLevel: string },
): ReportBuild {
  const { values, gaps, actions } = snapshot;
  const detailed = options.detailLevel === "Detailed";

  // Never a combined project condition: CONTEXT.md forbids one, and each domain
  // keeps its own assessed condition or its own gap.
  const healthLines = values.map(
    (value) =>
      `${reportDomainLabel(value.domain)} - ${conditionLabel(value.condition)}: ${findingText(value)}`,
  );
  const health = [
    `Periode pelaporan: ${formatReportPeriodId(snapshot.cutoff)} (cut-off ${snapshot.cutoff})`,
    `Jumlah dokumen bukti: ${snapshot.evidenceCount} berkas`,
    "",
    healthLines.length > 0
      ? healthLines.join("\n")
      : "Tidak ada domain pada snapshot ini yang dapat dinilai dari bukti yang terbit.",
  ];
  if (gaps.length > 0) {
    health.push(
      "",
      "Keterbatasan bukti pada snapshot ini:",
      ...gaps.map((gap) => `- ${reportDomainLabel(gap.domain)}: ${gapText(gap.reason)}`),
    );
  }
  if (detailed) {
    health.push("", `Snapshot: ${snapshot.snapshotId} (versi ${snapshot.version})`);
  }

  const findingBlocks = values.map((value) =>
    `${reportDomainLabel(value.domain)} (${conditionLabel(value.condition)}): ${
      options.detailLevel === "Executive Summary"
        ? findingText(value)
        : headlineText(value.explanation) || findingText(value)
    }`,
  );
  findingBlocks.push(...gaps.map((gap) => `Keterbatasan - ${reportDomainLabel(gap.domain)}: ${gapText(gap.reason)}`));
  if (findingBlocks.length === 0) {
    findingBlocks.push("Belum ada temuan yang tercatat pada snapshot ini.");
  }
  const showDetails = options.detailLevel !== "Executive Summary";
  if (showDetails && snapshot.details) {
    const { milestones, progress, reportedRag } = snapshot.details;
    const { primary, baselineTasks } = splitMilestones(milestones ?? []);
    const milestoneBlock = [
      "Tonggak Jadwal",
      ...(primary.length > 0
        ? primary.map(milestoneLine)
        : ["Belum ada perbandingan tonggak pada snapshot ini."]),
    ];
    if (detailed && baselineTasks.length > 0) {
      milestoneBlock.push("Register Tugas Baseline:", ...baselineTasks.map(milestoneLine));
    }
    findingBlocks.push(milestoneBlock.join("\n"));

    const progressRows = (progress ?? []).filter(
      (entry) =>
        entry.asOfDate === snapshot.cutoff &&
        (entry.scopeLevel === "project" ||
          ((entry.scopeLevel === "wbs" || !entry.scopeLevel) && Boolean(entry.scopeLabel?.trim()))),
    );
    findingBlocks.push([
      "Progres per Subsistem",
      ...(progressRows.length > 0
        ? progressRows.map(progressLine)
        : ["Belum ada data progres tervalidasi untuk cut-off ini."]),
    ].join("\n"));

    const sourceClaims = (reportedRag ?? []).filter(
      (claim) =>
        claim.role === "current" &&
        (!claim.as_of_date || claim.as_of_date === snapshot.cutoff),
    );
    if (sourceClaims.length > 0) {
      findingBlocks.push([
        "Klaim RAG Sumber",
        ...sourceClaims.map((claim) =>
          `- ${claim.scope_label ?? claim.document_title ?? "lingkup tidak tercatat"} (${claim.as_of_date ?? claim.period_label ?? "cut-off tidak tercatat"}): ${claim.rag_label}${claim.freshness === "cached_formula_unverified" ? " (formula cache; kebaruan belum terverifikasi)" : ""}`,
        ),
      ].join("\n"));
    }
  } else if (showDetails && snapshot.snapshotId.startsWith("assessment:")) {
    findingBlocks.push("Rincian perbandingan tidak tersedia pada snapshot ini.");
  }
  if (detailed) {
    findingBlocks.push(
      "",
      "Sumber Snapshot:",
      ...snapshot.sources.map(describeSource),
    );
  }

  const critical = values.filter((value) => value.condition === "critical");
  const registerRisks = showDetails && snapshot.details ? sortedRisks(snapshot.details) : [];
  const criticalRegisterCount = countCriticalRisks(snapshot.details);
  const criticalRisks =
    critical.length > 0
      ? critical
          .map((value) =>
            options.detailLevel === "Executive Summary"
              ? `${reportDomainLabel(value.domain)}: ${findingText(value)}`
              : `${reportDomainLabel(value.domain)}: ${headlineText(value.explanation) || findingText(value)}`,
          )
          .join("\n\n")
      : criticalRegisterCount > 0
        ? // A current Critical risk row contradicts any "nothing critical" wording.
          `Penilaian domain otomatis belum lengkap karena keterbatasan cakupan dokumen, namun register risiko mencatat ${criticalRegisterCount} risiko berperingkat Kritis pada periode ini (lihat daftar di bawah).`
        : // An empty list is a limitation of this snapshot, not a risk clearance.
          "Belum ada kondisi kritis yang dapat disimpulkan dari bukti pada snapshot ini; hal ini tidak membuktikan bahwa risiko kritis tidak ada.";
  const riskLines = showDetails && snapshot.details ? registerRisks : [];

  const recommendedActions =
    actions.length > 0
      ? actions
          .map(
            (action) =>
              `${action.title} - pemilik: ${action.ownerName ?? "tidak tercatat"}; tenggat: ${action.dueDate ?? "tidak tercatat"}; status: ${action.status}`,
          )
          .join("\n")
      : "Belum ada tindak lanjut yang tercatat pada snapshot ini.";

  return {
    sections: {
      project_health: health.join("\n"),
      key_findings: findingBlocks.join("\n\n"),
      critical_risks: showDetails
        ? `${criticalRisks}\n\nPerubahan register risiko dan status yang dilaporkan\n${riskLines.length > 0 ? riskLines.map((line) => `- ${line}`).join("\n") : "Tidak ada risiko individual yang tercatat pada snapshot ini."}`
        : criticalRisks,
      recommended_actions: recommendedActions,
    },
    counts: {
      snapshot_documents: snapshot.evidenceCount,
      assessed_domains: values.length,
      evidence_gaps: gaps.length,
      critical_conditions: critical.length,
      actions: actions.length,
      confirmed_findings: values.filter(
        (value) => value.confirmationState === "user_confirmed",
      ).length,
    },
  };
}

/**
 * Rebuild a snapshot descriptor from its persisted manifest. Draft history is
 * rendered from this, so a report stays readable after the assessment moved on.
 */
export function snapshotFromManifest(
  manifest: Partial<ReportManifest> | null | undefined,
): ReportSnapshot | null {
  if (!manifest?.snapshotId || !manifest.snapshotCutoff || !manifest.snapshotVersion) {
    return null;
  }
  return {
    snapshotId: manifest.snapshotId,
    reviewId: manifest.reviewId ?? null,
    cutoff: manifest.snapshotCutoff,
    version: manifest.snapshotVersion,
    reportingPeriod: manifest.cutoffLabel || formatReportPeriod(manifest.snapshotCutoff),
    publishedAt: null,
    evidenceCount: manifest.evidenceCount ?? 0,
    values: manifest.values ?? [],
    gaps: manifest.gaps ?? [],
    actions: manifest.actions ?? [],
    sources: manifest.sources ?? [],
    details: manifest.details,
  };
}

// The report lib stays free of runtime imports so a stored draft can be built
// from a manifest alone (the integration harnesses load this module standalone).
// These are the engine sentences a snapshot can carry; the longer table for the
// dashboard surface lives in src/features/dashboard/lib/gap-reasons.ts.
const reportPhraseLabels: [RegExp, string][] = [
  [/no reviewer-accepted project cost baseline is active/i, "Belum ada baseline biaya proyek yang disetujui reviewer untuk periode ini."],
  [/budget comparison needs an accepted cost baseline/i, "Perbandingan anggaran menunggu baseline biaya yang disetujui."],
  [/budget comparison needs a reported estimate at completion/i, "Perbandingan anggaran menunggu estimasi biaya akhir (EAC) yang dilaporkan."],
  [/no milestone has both an approved baseline date and a reported forecast date/i, "Target baseline sudah tercatat, namun proyeksi tanggal selesai belum dilaporkan."],
  [/schedule comparison needs more evidence/i, "Perbandingan jadwal menunggu proyeksi selesai yang dilaporkan."],
  [/a current risk register or current-period risk statement is required/i, "Cakupan daftar risiko periode berjalan belum lengkap."],
  [/risk condition needs current evidence/i, "Cakupan register risiko periode berjalan belum lengkap."],
  [/published evidence was not eligible for this cut-off/i, "Dokumen terbit belum terkonfirmasi untuk tanggal cut-off ini."],
  [/no role-confirmed, published evidence exists for this cut-off/i, "Belum ada bukti terbit yang peran dan periodenya terkonfirmasi untuk cut-off ini."],
  [/no usable published evidence for this cut-off/i, "Belum ada laporan berjalan untuk cut-off ini."],
];

const fallbackGapText = "Kesenjangan bukti (rincian tersedia pada keterlacakan teknis)";
const indonesianText = /\b(?:belum|tidak|sudah|dan|yang|pada|untuk|dari|dengan|atau|harus|wajib|tercatat|tersedia|dilaporkan|dinilai|hasil|risiko|anggaran|jadwal)\b/i;

/** A known engine sentence becomes Indonesian; an unknown headline is source prose. */
function headlineText(text: string) {
  const entry = reportPhraseLabels.find(([pattern]) => pattern.test(text));
  return entry ? entry[1] : text;
}

/** A gap reason is a limitation: it always reads in Indonesian, never raw validator English. */
function gapText(reason: string) {
  const entry = reportPhraseLabels.find(([pattern]) => pattern.test(reason));
  if (entry) return entry[1];
  return indonesianText.test(reason) ? reason : fallbackGapText;
}

function findingText(value: ReportSnapshotValue) {
  return headlineText(value.headline);
}

function progressLine(entry: ProgressComputedStatus) {
  const scope =
    entry.scopeLabel ??
    entry.actual?.sourceRef?.documentTitle ??
    entry.planned?.sourceRef?.documentTitle ??
    (entry.scopeLevel === "project" ? "Proyek" : titleCase(entry.scopeLevel));
  const parts = [
    `rencana ${formatReportPercent(entry.planned?.percent)}`,
    `realisasi ${formatReportPercent(entry.actual?.percent)}`,
  ];
  if (entry.variancePercentPoints != null) {
    parts.push(`selisih ${formatReportVariance(entry.variancePercentPoints)}`);
  }
  const thresholdBasis = entry.ruleVersion
    ? ` (rule ${entry.ruleVersion})`
    : entry.thresholdSource === "system_default"
      ? " (ambang default PMO, bukan aturan proyek)"
      : "";
  parts.push(
    `status ${entry.condition === "unassessed" ? "Belum dinilai" : conditionLabel(entry.condition)}${thresholdBasis}`,
  );
  if (entry.reason) parts.push(reasonCodeLabels[entry.reason] ?? titleCase(entry.reason));
  return `- ${scope} (${entry.asOfDate ?? entry.periodLabel ?? "cut-off tidak tercatat"}): ${parts.join("; ")}`;
}

function milestoneDate(milestone: MilestoneComparison) {
  return milestone.baseline?.date ?? milestone.current?.date ?? "9999-12-31";
}

/** A Task Register row is baseline planning, not a milestone the source tracks. */
function isBaselineTask(milestone: MilestoneComparison) {
  const sheet =
    milestone.baseline?.sourceRef?.sourceLocation?.sheetName ??
    milestone.current?.sourceRef?.sourceLocation?.sheetName;
  return typeof sheet === "string" && /task/i.test(sheet);
}

function splitMilestones(milestones: MilestoneComparison[]) {
  const sorted = [...milestones].sort((first, second) =>
    milestoneDate(first).localeCompare(milestoneDate(second)),
  );
  return {
    primary: sorted.filter((milestone) => !isBaselineTask(milestone)),
    baselineTasks: sorted.filter(isBaselineTask),
  };
}

function milestoneLine(milestone: MilestoneComparison) {
  const scope = milestone.scopeLabel ? ` (${milestone.scopeLabel})` : "";
  const reported = milestone.current?.date;
  const parts = [
    `target ${milestone.baseline?.date ?? "tidak tercatat"}`,
    reported ? `realisasi/proyeksi ${reported}` : "realisasi/proyeksi belum dilaporkan",
    reported ? conditionLabel(milestone.condition) : "Menunggu pembaruan",
  ];
  if (milestone.delayDays != null) parts.push(`selisih ${milestone.delayDays} hari`);
  if (milestone.gapReason) {
    parts.push(milestoneGapLabels[milestone.gapReason] ?? titleCase(milestone.gapReason));
  }
  return `- ${milestone.canonicalLabel}${scope}: ${parts.join("; ")}`;
}

/** Critical first, then High, Medium, Low; then the stated due date and risk ID. */
const ratingRanks: [RegExp, number][] = [
  [/\b(?:not|non|below)\s+(?:high|critical)\b/iu, 0],
  [/\b(?:critical|extreme|very high|kritis|sangat tinggi)\b/iu, 4],
  [/\b(?:high|tinggi)\b/iu, 3],
  [/\b(?:medium|moderate|sedang)\b/iu, 2],
  [/\b(?:low|rendah)\b/iu, 1],
];

/** Source rating wording only; never a numeric score. */
function riskSeverityRank(risk: NonNullable<RiskItemFinding["current"]> | null) {
  const label = risk?.ratingLabel ?? null;
  if (!label) return 0;
  const entry = ratingRanks.find(([pattern]) => pattern.test(label));
  return entry ? entry[1] : 0;
}

function isCriticalRisk(risk: NonNullable<RiskItemFinding["current"]> | null) {
  return riskSeverityRank(risk) === 4;
}

function sortedRisks(details: NonNullable<ReportSnapshot["details"]>) {
  const risks = [...(details.risks ?? [])].sort((first, second) =>
    riskSeverityRank(second.current) - riskSeverityRank(first.current) ||
    (first.current?.dueDate ?? "9999-12-31").localeCompare(second.current?.dueDate ?? "9999-12-31") ||
    first.canonicalId.localeCompare(second.canonicalId),
  );
  return [
    ...risks.map((item) => {
      const source = describeRiskSource(item.current ?? item.previous);
      return `${source}${item.canonicalId}: ${item.current ? describeRisk(item.current) : "tidak dilaporkan pada snapshot berjalan"}; ${changeTypeLabels[item.changeType] ?? titleCase(item.changeType)}`;
    }),
    ...(details.unidentifiedRisks ?? [])
      .filter((item) => item.role === "current")
      .map(
        (item) =>
          `${describeRiskSource(item.snapshot)}Risiko belum teridentifikasi: ${describeRisk(item.snapshot)}`,
      ),
  ];
}

function countCriticalRisks(details: ReportSnapshot["details"]) {
  if (!details) return 0;
  return (
    (details.risks ?? []).filter((item) => isCriticalRisk(item.current)).length +
    (details.unidentifiedRisks ?? []).filter(
      (item) => item.role === "current" && isCriticalRisk(item.snapshot),
    ).length
  );
}

function describeRiskSource(risk: RiskItemFinding["current"] | undefined): string {
  const source = risk?.sourceRef;
  const document = source?.documentTitle?.trim() || source?.documentId;
  const wbs = risk?.wbs?.trim();
  const label = wbs && document && wbs !== document ? `${wbs} / ${document}` : wbs || document;
  return label ? `[${label}] ` : "[Sumber tidak tercatat] ";
}

function describeRisk(risk: NonNullable<RiskItemFinding["current"]>) {
  return `${risk.name ?? risk.description ?? "risiko tanpa nama"}; status: ${risk.status ?? "tidak tercatat"}; peringkat: ${risk.ratingLabel ?? risk.ratingValue ?? "tidak tercatat"}${risk.scaleLabel ? ` (${risk.scaleLabel})` : ""}; PIC: ${risk.owner ?? "tidak tercatat"}; tenggat: ${risk.dueDate ?? "tidak tercatat"}${risk.mitigation ? `; mitigasi: ${risk.mitigation}` : ""}`;
}

function titleCase(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/**
 * A document source is cited by its evidence identity and the content hash it
 * was read at, so a distributed draft cannot be traced only to a table name.
 */
function describeSource(source: ReportSnapshotSource) {
  if (!source.documentId) return `- ${source.label}: ${source.source}`;
  const sourceVersion = source.contentHash
    ? `${source.contentHash.slice(0, 12)} (${source.parserVersion ?? "parser tidak tercatat"})`
    : "versi tidak tercatat";
  return `- ${source.label}: ${source.documentName ?? source.source} [${source.evidenceRole ?? "peran tidak tercatat"}] ${source.source} — ${sourceVersion}`;
}
