/**
 * Indonesian summaries for machine and validator gap text.
 *
 * The engine keeps its own English reason strings for audit; the overview
 * surfaces a short Indonesian summary and keeps the raw text available only
 * inside a technical-details disclosure.
 */

const reasonLabels: Record<string, string> = {
  baseline_not_accepted: "Baseline biaya proyek belum disetujui reviewer",
  conflicting_observations: "Nilai sumber bertentangan; tidak ada yang dipilih",
  current_cutoff_mismatch: "Nilai berjalan di luar cut-off terpilih",
  current_cutoff_unknown: "Tanggal cut-off nilai berjalan tidak diketahui",
  snapshot_cutoff_unknown: "Snapshot sebelumnya tidak bertanggal",
  snapshot_not_earlier: "Snapshot tidak lebih awal dari cut-off berjalan",
  no_current: "Belum ada nilai periode berjalan",
  no_prior_snapshot: "Belum ada snapshot bertanggal yang lebih awal",
  unproven_measure_kind: "Jenis pengukuran planned/actual tidak terbukti dari sumber",
  uncomparable_scope: "Lingkup tidak sebanding antarperiode",
  unproven_measurement_basis: "Dasar pengukuran tidak terbukti pada kedua sumber",
  measurement_basis_mismatch: "Dasar pengukuran antarperiode berbeda",
  missing_planned_or_actual: "Pasangan planned dan actual belum lengkap",
  unproven_period: "Periode sumber tidak terbukti",
  period_mismatch: "Planned dan actual berasal dari periode berbeda",
  unknown_scope: "Lingkup sumber tidak dapat dipastikan",
  cutoff_unknown: "Tanggal cut-off tidak diketahui",
  cutoff_mismatch: "Nilai tidak cocok dengan cut-off berjalan",
  no_approved_rule: "Aturan RAG proyek belum disetujui",
  invalid_rule: "Aturan RAG proyek tidak valid",
  reporting_period_not_confirmed: "Periode pelaporan belum dikonfirmasi",
  period_unproven: "Periode pelaporan belum terbukti dari sumber",
};

const leadLabels: [RegExp, string][] = [
  [
    /no reviewer-accepted project cost baseline is active/i,
    "Belum ada baseline biaya proyek yang disetujui reviewer untuk tinjauan ini.",
  ],
  [
    /no milestone has both an approved baseline date and a reported forecast date/i,
    "Belum ada milestone yang memiliki tanggal baseline disetujui sekaligus tanggal perkiraan pada lingkup yang sama.",
  ],
  [
    /a current risk register or current-period risk statement is required/i,
    "Diperlukan daftar risiko terkini atau pernyataan risiko periode berjalan.",
  ],
  [
    /published evidence was not eligible for this cut-off/i,
    "Bukti terbit tidak memenuhi syarat untuk cut-off ini.",
  ],
];

const fragmentLabels: [RegExp, string][] = [
  [/candidate-only ambiguous worksheet interpretation/i, "lembar kerja ambigu belum dikonfirmasi"],
  [/candidate-only xlsx sheet interpretation/i, "tafsiran lembar kerja XLSX belum dikonfirmasi"],
  [/a formula result in this source group is unavailable/i, "hasil formula tidak tersedia di grup sumber ini"],
  [/no budget observations were found/i, "belum ada kolom realisasi/EAC biaya pada laporan mingguan"],
  [/reporting period (?:is )?not confirmed/i, "periode pelaporan belum dikonfirmasi"],
];

export const FALLBACK_GAP_LABEL =
  "Kesenjangan bukti (rincian teknis tersedia saat dibuka)";

/** One canonical Indonesian label per known validator phrase, never a partial rewrite. */
function classifyGapReason(text: string): string {
  const entry = fragmentLabels.find(([pattern]) => pattern.test(text));
  return entry ? entry[1] : FALLBACK_GAP_LABEL;
}

const evidenceFragments: [RegExp, string][] = [
  [
    /reviewer-accepted project cost baseline/i,
    "Baseline biaya proyek yang disetujui reviewer",
  ],
  [
    /complete baseline budget observation coverage/i,
    "Cakupan observasi baseline anggaran yang lengkap",
  ],
  [
    /complete current budget observation coverage/i,
    "Cakupan observasi anggaran periode berjalan yang lengkap",
  ],
  [
    /approved milestone date/i,
    "Tanggal milestone yang disetujui",
  ],
  [
    /reported milestone forecast date/i,
    "Tanggal perkiraan milestone yang dilaporkan",
  ],
  [
    /complete baseline schedule observation coverage/i,
    "Cakupan observasi baseline jadwal yang lengkap",
  ],
  [
    /complete current schedule observation coverage/i,
    "Cakupan observasi jadwal periode berjalan yang lengkap",
  ],
];

const indonesianCues =
  /\b(belum|tidak|sudah|dan|yang|pada|untuk|dari|dengan|atau|harus|wajib|tercatat|tersedia|dilaporkan|dinilai|hasil|risiko|anggaran|jadwal)\b/i;

function knownReasonLabel(text: string): string | null {
  const trimmed = text.trim();
  const direct = reasonLabels[trimmed];
  if (direct) return direct;
  const lead = leadLabels.find(([pattern]) => pattern.test(trimmed));
  return lead ? lead[1] : null;
}

/**
 * A short Indonesian label for one gap reason: a known reason code, a known
 * validator phrase, or the generic evidence-gap label. Never invents detail.
 */
export function gapReasonLabel(reason: string | null | undefined): string {
  if (!reason) return FALLBACK_GAP_LABEL;
  return knownReasonLabel(reason) ?? FALLBACK_GAP_LABEL;
}

/**
 * Localizes a free-text gap reason. Machine codes and known validator
 * sentences map directly; already-Indonesian text is preserved; a list of
 * known English required-evidence fragments is translated item by item.
 * Anything still untranslatable falls back to the generic label so no raw
 * validator English reaches the surface.
 */
export function localizeGapText(text: string | null | undefined): string | null {
  if (!text) return null;
  const known = knownReasonLabel(text);
  if (known) return known;
  if (indonesianCues.test(text)) return text;
  const fragments = text.split(/\s*·\s*/);
  const translated = fragments.map((fragment) => {
    const entry = evidenceFragments.find(([pattern]) => pattern.test(fragment));
    return entry ? entry[1] : null;
  });
  return translated.every((fragment): fragment is string => fragment !== null)
    ? translated.join(" · ")
    : FALLBACK_GAP_LABEL;
}

const headlineLabels: [RegExp, string][] = [
  [
    /budget comparison needs an accepted cost baseline/i,
    "Perbandingan anggaran memerlukan baseline biaya yang disetujui",
  ],
  [
    /schedule comparison needs more evidence/i,
    "Perbandingan jadwal memerlukan bukti tambahan",
  ],
  [
    /risk condition needs current evidence/i,
    "Kondisi risiko memerlukan bukti periode berjalan",
  ],
];

/** Indonesian headline for the domain findings the engine emits today. */
export function findingHeadlineLabel(headline: string | null | undefined): string | null {
  if (!headline) return null;
  const entry = headlineLabels.find(([pattern]) => pattern.test(headline));
  return entry ? entry[1] : headline;
}

export type EvidenceGapGroup = {
  documentTitle: string | null;
  reason: string;
  count: number;
};

export type EvidenceExplanationSummary = {
  summary: string | null;
  groups: EvidenceGapGroup[];
};

const singleTokenDocument = /([A-Za-z0-9_\-]+\.(?:xlsx|xls|csv|pdf|docx|doc)):/gi;
const multiWordDocument = /((?:[A-Z0-9_\-]+\s+)+[A-Z0-9_\-]+\.(?:xlsx|xls|csv|pdf|docx|doc)):/g;
const coverageEntry = /Source chunks? \d+\s*[-–]\s*\d+\s*:\s*([^.]*\.)/gi;

function addGroup(
  counts: Map<string, EvidenceGapGroup>,
  documentTitle: string | null,
  rawReason: string,
): void {
  const reason = classifyGapReason(rawReason.trim());
  const key = `${documentTitle ?? ""}::${reason}`;
  const entry = counts.get(key) ?? { documentTitle, reason, count: 0 };
  entry.count += 1;
  counts.set(key, entry);
}

/**
 * Groups the validator's repeated "Source chunks N-M: ..." coverage entries
 * into per-document counts so the long raw list only appears in details. A
 * truncated validator sentence can run into the next document name, so each
 * entry is attributed to the nearest recognized filename before it.
 */
export function summarizeEvidenceExplanation(
  explanation: string | null | undefined,
): EvidenceExplanationSummary {
  if (!explanation) return { summary: null, groups: [] };
  const coverageIndex = explanation.search(/coverage gap:/i);
  const leadText = coverageIndex >= 0 ? explanation.slice(0, coverageIndex) : explanation;
  const coverageText = coverageIndex >= 0 ? explanation.slice(coverageIndex) : "";
  const knownLead = leadLabels.find(([pattern]) => pattern.test(leadText));
  const summary = knownLead?.[1] ?? (leadText.trim() ? FALLBACK_GAP_LABEL : null);

  const candidates: { index: number; end: number; title: string }[] = [];
  for (const pattern of [singleTokenDocument, multiWordDocument]) {
    for (const match of coverageText.matchAll(pattern)) {
      const index = match.index ?? 0;
      candidates.push({ index, end: index + match[0].length, title: match[1].trim() });
    }
  }
  // A filename with spaces also matches the single-token pattern on its last
  // word; keep only the widest span so the title stays whole.
  const documents = candidates.filter((candidate) =>
    !candidates.some((other) =>
      other !== candidate &&
      other.index <= candidate.index &&
      other.end >= candidate.end &&
      other.end - other.index > candidate.end - candidate.index,
    ),
  ).sort((first, second) => first.index - second.index);

  const counts = new Map<string, EvidenceGapGroup>();
  for (const match of coverageText.matchAll(coverageEntry)) {
    const index = match.index ?? 0;
    const owner = documents.filter((document) => document.index < index).pop();
    addGroup(counts, owner?.title ?? null, match[1]);
  }

  return {
    summary,
    groups: [...counts.values()].sort((first, second) =>
      second.count - first.count ||
      (first.documentTitle ?? "").localeCompare(second.documentTitle ?? "") ||
      first.reason.localeCompare(second.reason),
    ),
  };
}

/** Groups evidence gaps reported as separate snapshot rows. */
export function groupEvidenceGaps(
  gaps: readonly { document_id?: string; document_title?: string; reason: string }[],
): EvidenceGapGroup[] {
  const counts = new Map<string, EvidenceGapGroup>();
  for (const gap of gaps) {
    const documentTitle = gap.document_title?.trim() || null;
    const reason = gapReasonLabel(gap.reason);
    const key = `${documentTitle ?? ""}::${reason}`;
    const entry = counts.get(key) ?? { documentTitle, reason, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }
  return [...counts.values()].sort((first, second) =>
    second.count - first.count ||
    (first.documentTitle ?? "").localeCompare(second.documentTitle ?? "") ||
    first.reason.localeCompare(second.reason),
  );
}
