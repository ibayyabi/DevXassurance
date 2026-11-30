/**
 * Indonesian and English summaries for machine and validator gap text.
 *
 * The engine keeps its own English reason strings for audit; the overview
 * surfaces a short summary in the reader's language and keeps the raw text
 * available only inside a technical-details disclosure.
 *
 * Every reason carries up to two sentences: what happened (`label`) and the one
 * step that removes this specific gap (`action`). An action never claims to fix
 * a different reason, and an unknown code never reaches the surface verbatim.
 * One locale renders at a time; `id` is the app locale.
 */

export type GapLocale = "id" | "en";

type ReasonCopy = { label: string; action: string };

/**
 * Evidence-selection reasons published with the snapshot
 * (`assurance_assessment_evidence`), then the comparison reasons emitted by the
 * progress, cost and milestone engines.
 */
const reasonCopy: Record<string, ReasonCopy> = {
  // Evidence selection at a cut-off.
  reporting_period_not_confirmed: {
    label: "Periode laporan belum dikonfirmasi",
    action: "Periksa tanggal pada dokumen, lalu konfirmasi periodenya.",
  },
  evidence_role_not_confirmed: {
    label: "Fungsi dokumen belum ditentukan",
    action: "Periksa isinya, lalu pilih acuan, laporan periode berjalan, atau dokumen pendukung.",
  },
  evidence_role_supporting: {
    label: "Dokumen ini hanya digunakan sebagai referensi",
    action: "Biarkan perannya jika dokumen ini bukan acuan atau laporan periode berjalan.",
  },
  requires_review_without_current_coverage: {
    label: "Bagian laporan yang diperlukan belum terverifikasi",
    action: "Cocokkan hasil pembacaan dengan bagian tersebut di dokumen asli.",
  },
  superseded_by_newer_confirmed_period: {
    label: "Ada laporan terkonfirmasi yang lebih baru untuk peran yang sama",
    action: "Laporan lama tidak perlu diubah.",
  },
  baseline_evidence_not_confirmed: {
    label: "Dokumen acuan belum dikonfirmasi",
    action: "Periksa dokumen yang menetapkan target awal proyek.",
  },
  current_evidence_not_confirmed: {
    label: "Laporan periode ini belum dikonfirmasi",
    action: "Periksa laporan yang mencakup tanggal penilaian.",
  },

  // Progress comparison.
  no_approved_rule: {
    label: "Ambang penilaian proyek belum disetujui",
    action: "Periksa aturan yang digunakan sebelum menafsirkan status.",
  },
  invalid_rule: {
    label: "Aturan penilaian proyek tidak dapat digunakan",
    action: "Periksa aturan ambang penilaian proyek.",
  },
  conflicting_observations: {
    label: "Sumber memberikan angka berbeda untuk pengukuran yang sama",
    action: "Cocokkan angka dengan sumbernya sebelum memilih nilai.",
  },
  current_cutoff_mismatch: {
    label: "Nilai berjalan berasal dari tanggal penilaian lain",
    action: "Buka periode yang sesuai.",
  },
  current_cutoff_unknown: {
    label: "Tanggal nilai berjalan belum diketahui",
    action: "Periksa tanggal pada laporan sumber.",
  },
  snapshot_cutoff_unknown: {
    label: "Asesmen pembanding tidak memiliki tanggal yang terkonfirmasi",
    action: "Perubahan antarperiode tidak ditampilkan.",
  },
  snapshot_not_earlier: {
    label: "Asesmen pembanding bukan dari periode sebelumnya",
    action: "Gunakan asesmen dengan tanggal yang lebih awal.",
  },
  no_current: {
    label: "Belum ada nilai untuk periode ini",
    action: "Periksa laporan untuk lingkup pekerjaan yang dipilih.",
  },
  no_prior_snapshot: {
    label: "Ini belum dapat dibandingkan dengan periode sebelumnya",
    action: "Belum ada asesmen terdahulu yang bertanggal.",
  },
  unproven_measure_kind: {
    label: "Belum jelas apakah angka ini rencana atau realisasi",
    action: "Periksa judul kolom pada sumber.",
  },
  uncomparable_scope: {
    label: "Kedua nilai mencakup pekerjaan yang berbeda",
    action: "Bandingkan nilai untuk lingkup pekerjaan yang sama.",
  },
  unproven_measurement_basis: {
    label: "Dasar pengukuran belum jelas",
    action: "Periksa cara setiap sumber menghitung progres.",
  },
  measurement_basis_mismatch: {
    label: "Kedua sumber menghitung progres dengan cara berbeda",
    action: "Gunakan nilai dengan dasar pengukuran yang sama.",
  },
  missing_planned_or_actual: {
    label: "Pasangan rencana dan realisasi belum lengkap",
    action: "Periksa angka yang belum tersedia untuk lingkup dan periode ini.",
  },
  unproven_period: {
    label: "Periode angka ini belum diketahui",
    action: "Periksa periode yang tercantum pada sumber.",
  },
  period_mismatch: {
    label: "Rencana dan realisasi berasal dari periode berbeda",
    action: "Pilih angka dari periode yang sama.",
  },
  unknown_scope: {
    label: "Belum jelas pekerjaan mana yang dicakup angka ini",
    action: "Periksa nama paket atau kode WBS pada sumber.",
  },
  cutoff_unknown: {
    label: "Tanggal penilaian angka ini belum diketahui",
    action: "Periksa tanggal pada sumber.",
  },
  cutoff_mismatch: {
    label: "Tanggal angka ini berbeda dari tanggal penilaian",
    action: "Gunakan nilai untuk tanggal yang dipilih.",
  },

  // Cost comparison.
  baseline_not_accepted: {
    label: "Acuan biaya belum disetujui",
    action: "Pastikan dokumen acuan biaya memiliki satu nilai baseline yang jelas di Dokumen Bukti, lalu hitung ulang ringkasan.",
  },
  baseline_not_positive: {
    label: "Nilai acuan biaya nol atau negatif",
    action: "Periksa nilai dan satuannya pada sumber.",
  },
  currency_mismatch: {
    label: "Mata uang acuan dan realisasi berbeda",
    action: "Periksa mata uang kedua nilai sebelum membandingkannya.",
  },
  eac_conflicting: {
    label: "Ada beberapa perkiraan biaya akhir yang berbeda",
    action: "Periksa perkiraan mana yang berlaku untuk periode ini.",
  },
  committed_conflicting: {
    label: "Ada beberapa nilai biaya komitmen yang berbeda",
    action: "Periksa nilai komitmen mana yang berlaku untuk periode ini.",
  },
  eac_not_reported: {
    label: "Perkiraan biaya akhir belum dilaporkan",
    action: "Periksa apakah laporan periode ini mencantumkan estimasinya.",
  },

  // Milestone comparison.
  forecast_not_reported: {
    label: "Perkiraan tanggal selesai milestone belum dilaporkan",
    action: "Periksa pembaruan jadwal terbaru.",
  },
  baseline_not_reported: {
    label: "Tanggal target milestone belum tersedia",
    action: "Periksa target pada jadwal acuan.",
  },

  // Risk comparison.
  no_prior_current_review: {
    label: "Belum ada tinjauan risiko sebelumnya untuk dibandingkan",
    action: "",
  },
  current_review_cutoff_not_provable: {
    label: "Tanggal penilaian risiko belum terkonfirmasi",
    action: "Periksa tanggal pada laporan risiko.",
  },
  evidence_changed: {
    label: "Dokumen sumber berubah setelah asesmen ini dibuat",
    action: "Periksa versi sumber sebelum memakai hasilnya.",
  },
};

/** The same rows in English, for readers whose surface locale is English. */
const reasonCopyEn: Record<string, ReasonCopy> = {
  reporting_period_not_confirmed: {
    label: "The reporting period is unconfirmed",
    action: "Check the date in the document, then confirm its period.",
  },
  evidence_role_not_confirmed: {
    label: "The document’s role is unconfirmed",
    action: "Check its contents, then select baseline, current report, or supporting document.",
  },
  evidence_role_supporting: {
    label: "This document is used for reference only",
    action: "Keep its role unless it is a baseline or a report for this period.",
  },
  requires_review_without_current_coverage: {
    label: "The required part of the report is unverified",
    action: "Check the extracted information against that section of the source.",
  },
  superseded_by_newer_confirmed_period: {
    label: "A newer confirmed report has the same role",
    action: "The older report does not need to be changed.",
  },
  baseline_evidence_not_confirmed: {
    label: "No baseline document is confirmed",
    action: "Review the document that sets the original project targets.",
  },
  current_evidence_not_confirmed: {
    label: "No report is confirmed for this period",
    action: "Review the report covering the assessment date.",
  },

  no_approved_rule: {
    label: "Project thresholds have not been approved",
    action: "Check which rules were used before interpreting the status.",
  },
  invalid_rule: {
    label: "The project assessment rule cannot be used",
    action: "Review its thresholds in Quality Assurance.",
  },
  conflicting_observations: {
    label: "Sources give different values for the same measurement",
    action: "Reconcile them before selecting a value.",
  },
  current_cutoff_mismatch: {
    label: "The current value belongs to another assessment date",
    action: "Open the matching period.",
  },
  current_cutoff_unknown: {
    label: "The current value has no confirmed date",
    action: "Check the date in the source report.",
  },
  snapshot_cutoff_unknown: {
    label: "The comparison assessment has no confirmed date",
    action: "Change between periods is not shown.",
  },
  snapshot_not_earlier: {
    label: "The comparison assessment is not from an earlier period",
    action: "Use an assessment with an earlier date.",
  },
  no_current: {
    label: "No value is available for this period",
    action: "Check the report for the selected scope of work.",
  },
  no_prior_snapshot: {
    label: "A prior-period comparison is not available",
    action: "There is no earlier dated assessment.",
  },
  unproven_measure_kind: {
    label: "It is unclear whether this value is planned or actual",
    action: "Check the source column heading.",
  },
  uncomparable_scope: {
    label: "The values cover different work",
    action: "Compare values for the same scope of work.",
  },
  unproven_measurement_basis: {
    label: "The measurement basis is unclear",
    action: "Check how each source calculates progress.",
  },
  measurement_basis_mismatch: {
    label: "The sources calculate progress differently",
    action: "Use values measured on the same basis.",
  },
  missing_planned_or_actual: {
    label: "The planned and actual pair is incomplete",
    action: "Check the missing value for this scope and period.",
  },
  unproven_period: {
    label: "The period for this value is unknown",
    action: "Check the reporting period in the source.",
  },
  period_mismatch: {
    label: "Plan and actual are from different periods",
    action: "Select values from the same period.",
  },
  unknown_scope: {
    label: "The work covered by this value is unclear",
    action: "Check the package name or WBS code in the source.",
  },
  cutoff_unknown: {
    label: "The assessment date for this value is unknown",
    action: "Check the date in the source.",
  },
  cutoff_mismatch: {
    label: "This value has a different assessment date",
    action: "Use a value for the selected date.",
  },

  baseline_not_accepted: {
    label: "The cost baseline has not been approved",
    action: "Review the proposed baseline in Quality Assurance before comparing costs.",
  },
  baseline_not_positive: {
    label: "The cost baseline is zero or negative",
    action: "Check its value and unit in the source.",
  },
  currency_mismatch: {
    label: "Baseline and actual costs use different currencies",
    action: "Check both currencies before comparing the values.",
  },
  eac_conflicting: {
    label: "The final cost estimates disagree",
    action: "Check which estimate applies to this period.",
  },
  committed_conflicting: {
    label: "The committed costs disagree",
    action: "Check which committed value applies to this period.",
  },
  eac_not_reported: {
    label: "No final cost estimate was reported",
    action: "Check whether the period report includes an estimate.",
  },

  forecast_not_reported: {
    label: "No forecast finish date was reported for this milestone",
    action: "Check the latest schedule update.",
  },
  baseline_not_reported: {
    label: "The milestone target date is unavailable",
    action: "Check the target in the baseline schedule.",
  },

  no_prior_current_review: {
    label: "There is no earlier risk review to compare",
    action: "",
  },
  current_review_cutoff_not_provable: {
    label: "The risk assessment date is unconfirmed",
    action: "Check the date in the risk report.",
  },
  evidence_changed: {
    label: "A source document changed after this assessment",
    action: "Check the source version before using the result.",
  },
};

const fallbackCopy: Record<GapLocale, ReasonCopy> = {
  id: {
    label: "Alasan spesifik belum tersedia",
    action: "Periksa sumber yang dipilih untuk periode ini.",
  },
  en: {
    label: "No specific reason is available",
    action: "Review the sources selected for this period.",
  },
};

/**
 * Validator sentences that name an engine reason code. They route to the same
 * dictionary row so prose and code never diverge.
 */
const validatorReasons: [RegExp, string][] = [
  [/no reviewer-accepted project cost baseline is active/i, "baseline_not_accepted"],
  [/reporting period (?:is )?not confirmed/i, "reporting_period_not_confirmed"],
];

/**
 * Recognized validator phrases with no engine code: one literal pair each, so
 * the dictionary stays the only way text reaches the surface.
 */
const validatorPhrases: [RegExp, LocalizedReason][] = [
  [
    /no milestone has both an approved (?:baseline|target) date and a (?:reported )?forecast (?:finish )?date/i,
    phrase(
      "Belum ada milestone dengan target yang disetujui dan perkiraan tanggal selesai",
      "Periksa kedua tanggal pada jadwal.",
      "No milestone has both an approved target and a forecast finish date",
      "Check both dates in the schedule.",
    ),
  ],
  [
    /a current risk register or current-period risk statement is required/i,
    phrase(
      "Belum ada bukti risiko yang dapat digunakan untuk periode ini",
      "Periksa daftar risiko atau pernyataan risiko dalam laporan.",
      "No usable risk evidence is available for this period",
      "Check the risk register or the report’s risk statement.",
    ),
  ],
  [
    /published evidence was not eligible for this cut-off/i,
    phrase(
      "Dokumen sudah terbit, tetapi belum dapat digunakan untuk periode ini",
      "Periksa peran dan periode dokumen.",
      "The document is published but cannot yet be used for this period",
      "Check its role and reporting period.",
    ),
  ],
  [
    /candidate-only (?:ambiguous worksheet interpretation|xlsx sheet interpretation)/i,
    phrase(
      "Isi lembar kerja belum terkonfirmasi",
      "Cocokkan judul kolom dan nilainya dengan berkas asli.",
      "The worksheet interpretation is unconfirmed",
      "Check its column headings and values against the original file.",
    ),
  ],
  [
    /a formula result in this source group is unavailable/i,
    phrase(
      "Hasil rumus tidak tersedia",
      "Periksa nilai hasil perhitungan di lembar kerja asli.",
      "The formula result is unavailable",
      "Check the calculated value in the original worksheet.",
    ),
  ],
  [
    /no budget observations were found/i,
    phrase(
      "Belum ditemukan angka biaya yang dapat digunakan",
      "Periksa bagian biaya pada laporan.",
      "No usable cost figures were found",
      "Check the cost section of the report.",
    ),
  ],
  [
    /no explicitly reported eac was found in the selected current evidence/i,
    phrase(
      "Perkiraan biaya akhir (EAC) belum ditemukan pada dokumen periode berjalan",
      "Sertakan laporan realisasi biaya atau perkiraan biaya penyelesaian (EAC).",
      "No explicitly reported EAC was found in the current-period evidence",
      "Include a cost realization report or an estimate at completion (EAC).",
    ),
  ],
  [
    /no validated observation coverage exists for this source version/i,
    phrase(
      "Belum ada cakupan observasi tervalidasi untuk versi berkas ini",
      "Proses ulang berkas ini agar cakupan observasinya tercatat.",
      "No validated observation coverage exists for this version of the file",
      "Reprocess this file so its observation coverage is recorded.",
    ),
  ],
  // The five exclusion shapes that recur most often in real documents. Each
  // names exactly what failed and the one step that closes it; a scope_label
  // exclusion (`scope_label is not present in`) never matches the label row
  // because a word boundary cannot follow the underscore.
  [
    /was excluded because .*\bexcerpt is not present in/i,
    phrase(
      "Kutipan bukti tidak cocok persis dengan teks sumber",
      "Periksa teks pada dokumen asli, lalu proses ulang dokumen ini.",
      "The quoted excerpt does not exactly match the source text",
      "Check the text in the original document, then reprocess it.",
    ),
  ],
  [
    /was excluded because .*\bmeasure does not match its cited source/i,
    phrase(
      "Jenis angka biaya tidak cocok dengan kolom sumbernya",
      "Periksa judul kolom tempat angka itu berada pada sumber.",
      "The cost measure does not match its source column",
      "Check the column heading where the figure sits in the source.",
    ),
  ],
  [
    /was excluded because .*\boriginal_value does not numerically match/i,
    phrase(
      "Angka yang dibaca tidak cocok secara numerik dengan sumbernya",
      "Periksa angka pada sel atau kolom sumber, lalu proses ulang dokumen ini.",
      "The extracted figure does not numerically match its source",
      "Check the figure in the source cell or column, then reprocess it.",
    ),
  ],
  [
    /was excluded because .*\blabel is not present in/i,
    phrase(
      "Nama milestone atau item tidak ditemukan di sumber yang dikutip",
      "Periksa nama item pada sumber, lalu proses ulang dokumen ini.",
      "The milestone or item label is not present in the cited source",
      "Check the item name in the source, then reprocess it.",
    ),
  ],
  [
    /llm_provider_transient_failure|HTTP 524|timed out/i,
    phrase(
      "Layanan AI terputus atau kehabisan waktu saat memproses dokumen",
      "Proses ulang dokumen ini setelah beberapa saat.",
      "The AI provider connection dropped or timed out while processing",
      "Reprocess this document after a short wait.",
    ),
  ],
  // The per-document cell-count message from the processing job; the group
  // coverage sentence above stays mapped by its own more specific phrase.
  [
    /formula results are unavailable/i,
    phrase(
      "Hasil rumus tidak tersedia",
      "Hitung ulang dan simpan berkas di aplikasi spreadsheet, lalu proses ulang dokumen ini.",
      "The formula results are unavailable",
      "Recalculate and save the file in a spreadsheet application, then reprocess it.",
    ),
  ],
  [
    /per-milestone forecast finish dates were not reported/i,
    phrase(
      "Tanggal proyeksi selesai per milestone belum dilaporkan; status jadwal mengikuti S-Curve sesuai aturan RAG proyek yang disetujui",
      "Tambahkan kolom proyeksi tanggal selesai per milestone bila ingin membandingkan pergeseran tenggat milestone.",
      "Per-milestone forecast finish dates were not reported; schedule status follows the approved progress RAG S-Curve",
      "Include per-milestone forecast finish dates if you also want milestone date variance.",
    ),
  ],
  [
    /compared with committed\/procurement cost/i,
    phrase(
      "Penilaian anggaran membandingkan komitmen pembelian terhadap baseline yang disetujui (EAC belum dilaporkan)",
      "Sertakan laporan realisasi atau perkiraan biaya akhir (EAC) untuk membandingkan biaya penyelesaian proyek.",
      "Budget compares committed/procurement cost against the approved baseline (no EAC reported yet)",
      "Provide actual spend or an estimate at completion (EAC) to assess final cost variance.",
    ),
  ],
  [
    /current evidence contains \d+ open critical risk/i,
    phrase(
      "Register risiko periode berjalan telah terbaca dan dievaluasi dari laporan mingguan",
      "Tinjau status mitigasi risiko terbuka pada daftar risiko.",
      "The current-period risk register was read and evaluated from weekly reports",
      "Review open mitigation actions in the risk register.",
    ),
  ],
  [
    /scope_label must be supported by a structural scope source/i,
    phrase(
      "Label paket/scope biaya belum memiliki rujukan kolom struktur yang jelas di sumber",
      "Pastikan baris biaya mencantumkan nama paket/WBS pada kolom struktur sumber.",
      "The cost scope label lacks a structural scope column reference in the source",
      "Ensure cost rows include a clear WBS or package label in a structural column.",
    ),
  ],
  [
    /cannot be attributed to a due or event date column|is the narrative's record date, not a due\/event date|must contain a source-reported date/i,
    phrase(
      "Tanggal milestone tidak dapat dikaitkan ke kolom tanggal target di sumber",
      "Pastikan tanggal target milestone berada pada kolom tanggal yang jelas di jadwal.",
      "The milestone date could not be attributed to a due or target date column",
      "Place milestone target dates in a clearly labeled target/due date column.",
    ),
  ],
];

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

export const FALLBACK_GAP_LABEL = fallbackCopy.id.label;

/** The step that closes this gap, or a neutral pointer when the code is unknown. */
export const FALLBACK_GAP_ACTION = fallbackCopy.id.action;

type LocalizedReason = Record<GapLocale, ReasonCopy>;

function phrase(
  idLabel: string,
  idAction: string,
  enLabel: string,
  enAction: string,
): LocalizedReason {
  return {
    id: { label: idLabel, action: idAction },
    en: { label: enLabel, action: enAction },
  };
}

/** The dictionary row for one reason code, validator sentence, or phrase. */
function dictionaryEntry(text: string, locale: GapLocale): ReasonCopy | null {
  const trimmed = text.trim();
  const table = locale === "en" ? reasonCopyEn : reasonCopy;
  const direct = table[trimmed];
  if (direct) return direct;
  const routed = validatorReasons.find(([pattern]) => pattern.test(trimmed));
  if (routed) return table[routed[1]] ?? null;
  const matched = validatorPhrases.find(([pattern]) => pattern.test(trimmed));
  return matched ? matched[1][locale] : null;
}

/**
 * A short label for one gap reason: a known reason code, a known validator
 * phrase, or the generic evidence-gap label. Never invents detail.
 */
export function gapReasonLabel(
  reason: string | null | undefined,
  locale: GapLocale = "id",
): string {
  if (!reason) return fallbackCopy[locale].label;
  return dictionaryEntry(reason, locale)?.label ?? fallbackCopy[locale].label;
}

/**
 * What to do about one gap reason, stated for that reason only. A reason with
 * no single known next step gets an empty string, never a made-up fix.
 */
export function gapReasonAction(
  reason: string | null | undefined,
  locale: GapLocale = "id",
): string {
  if (!reason) return fallbackCopy[locale].action;
  return dictionaryEntry(reason, locale)?.action ?? fallbackCopy[locale].action;
}

const indonesianCues =
  /\b(belum|tidak|sudah|dan|yang|pada|untuk|dari|dengan|atau|harus|wajib|tercatat|tersedia|dilaporkan|dinilai|hasil|risiko|anggaran|jadwal)\b/i;

/**
 * Localizes a free-text gap reason. Machine codes and known validator
 * sentences map directly; already-localized text is preserved; a list of
 * known English required-evidence fragments is translated item by item.
 * Anything still untranslatable falls back to the generic label so no raw
 * validator English reaches an Indonesian surface.
 */
export function localizeGapText(
  text: string | null | undefined,
  locale: GapLocale = "id",
): string | null {
  if (!text) return null;
  const known = dictionaryEntry(text, locale);
  if (known) return known.label;
  if (locale === "en") return text;
  if (indonesianCues.test(text)) return text;
  const fragments = text.split(/\s*·\s*/);
  const translated = fragments.map((fragment) => {
    const entry = evidenceFragments.find(([pattern]) => pattern.test(fragment));
    return entry ? entry[1] : null;
  });
  return translated.every((fragment): fragment is string => fragment !== null)
    ? translated.join(" · ")
    : fallbackCopy[locale].label;
}

const headlineLabels: [RegExp, string][] = [
  [
    /budget comparison needs an accepted cost baseline/i,
    "Menunggu persetujuan acuan baseline biaya",
  ],
  [
    /budget comparison needs a reported estimate at completion/i,
    "Perkiraan biaya akhir (EAC) belum dilaporkan",
  ],
  [/reported estimates at completion conflict/i, "Angka EAC yang dilaporkan saling bertentangan"],
  [
    /baseline and reported eac use different currencies/i,
    "Mata uang baseline dan EAC berbeda",
  ],
  [
    /budget variance needs a positive accepted baseline/i,
    "Baseline biaya yang disetujui harus bernilai positif",
  ],
  [/reported eac is within the accepted baseline/i, "EAC masih di dalam baseline biaya"],
  [
    /^reported eac is (.+?) above the accepted baseline\b/i,
    "EAC $1 di atas baseline biaya",
  ],
  [
    /^reported eac exceeds the accepted baseline by (.+)$/i,
    "EAC $1 di atas baseline biaya",
  ],
  [
    /^(\d+) of (\d+) subsystems are behind plan$/i,
    "$1 dari $2 subsistem di bawah rencana",
  ],
  [/^(.+?) is forecast (\d+) days? late$/i, "$1 diperkirakan terlambat $2 hari"],
  [
    /compared milestones are on or ahead of baseline/i,
    "Milestone yang dibandingkan sesuai atau lebih cepat dari baseline",
  ],
  [
    /schedule comparison needs more evidence/i,
    "Proyeksi selesai belum dilaporkan pada laporan mingguan",
  ],
  [
    /risk condition needs current evidence/i,
    "Cakupan register risiko belum lengkap",
  ],
  [
    /^approved progress s-curve is critically behind plan(?:: coverage gap)?$/i,
    "Progres S-Curve jauh di bawah rencana",
  ],
  [
    /^approved progress s-curve is behind plan(?:: coverage gap)?$/i,
    "Progres S-Curve di bawah rencana",
  ],
  [
    /^approved progress s-curve is on track(?:: coverage gap)?$/i,
    "Progres S-Curve sesuai rencana",
  ],
  [
    /^committed cost is within the approved baseline \(eac not reported\)(?:: coverage gap)?$/i,
    "Komitmen pembelian masih di dalam baseline biaya (EAC belum dilaporkan)",
  ],
  [
    /^committed cost exceeds the approved baseline by (.+?)(?: \(eac not reported\))?(?:: coverage gap)?$/i,
    "Komitmen pembelian $1 di atas baseline biaya (EAC belum dilaporkan)",
  ],
  [
    /^no uncontrolled high or critical risk was identified(?:: coverage gap)?$/i,
    "Tidak ada risiko tinggi atau kritis yang belum terkendali",
  ],
  [
    /no usable published evidence for this cut-off/i,
    "Belum ada laporan berjalan untuk cut-off ini",
  ],
];

/**
 * Indonesian headline for a domain finding. Engine headlines are English and
 * carry numbers, so each known shape is rewritten whole; an unrecognized
 * headline returns null and the caller states the domain condition instead —
 * raw engine English never reaches the surface. The original sentence stays
 * available in the technical-details disclosure.
 */
export function findingHeadlineLabel(headline: string | null | undefined): string | null {
  if (!headline) return null;
  const trimmed = headline.trim();
  const wbs = /^wbs\s+([^:]+):\s*(.+)$/i.exec(trimmed);
  if (wbs) {
    const nested = findingHeadlineLabel(wbs[2]);
    return nested ? `WBS ${wbs[1]}: ${nested}` : null;
  }
  const entry = headlineLabels.find(([pattern]) => pattern.test(trimmed));
  if (!entry) return null;
  return trimmed.replace(entry[0], entry[1]);
}

export type EvidenceGapGroup = {
  documentTitle: string | null;
  /** Localized "what happened" for the reason. */
  reason: string;
  /** The step that closes this reason, scoped to it. */
  action: string;
  count: number;
};

export type EvidenceExplanationSummary = {
  summary: string | null;
  groups: EvidenceGapGroup[];
};

const singleTokenDocument = /([A-Za-z0-9_\-]+\.(?:xlsx|xls|csv|pdf|docx|doc)):/gi;
const multiWordDocument = /((?:[A-Z0-9_\-]+\s+)+[A-Z0-9_\-]+\.(?:xlsx|xls|csv|pdf|docx|doc)):/gi;
const coverageEntry = /Source chunks? \d+\s*[-–]\s*\d+\s*:\s*([^.]*\.)/gi;
// A document prefix may state its reason directly instead of listing source
// chunks: `Document.xlsx: No validated observation coverage ...`.
const documentReasonEntry = /^\s*([^.:][^.]*\.)/;

function addGroup(
  counts: Map<string, EvidenceGapGroup>,
  documentTitle: string | null,
  rawReason: string,
  locale: GapLocale,
): void {
  const copy = dictionaryEntry(rawReason, locale) ?? fallbackCopy[locale];
  const key = `${documentTitle ?? ""}::${copy.label}`;
  const entry = counts.get(key) ?? {
    documentTitle,
    reason: copy.label,
    action: copy.action,
    count: 0,
  };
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
  locale: GapLocale = "id",
): EvidenceExplanationSummary {
  if (!explanation) return { summary: null, groups: [] };
  const coverageMarker = explanation.search(/coverage gap:/i);
  const firstDocument = Math.min(
    ...[/[A-Za-z0-9_\-]+\.(?:xlsx|xls|csv|pdf|docx|doc):/i,
      /(?:[A-Z0-9_\-]+\s+)+[A-Z0-9_\-]+\.(?:xlsx|xls|csv|pdf|docx|doc):/i]
      .map((pattern) => explanation.search(pattern))
      .filter((index) => index >= 0),
  );
  const coverageIndexes = [coverageMarker, Number.isFinite(firstDocument) ? firstDocument : -1]
    .filter((index) => index >= 0);
  const coverageIndex = coverageIndexes.length ? Math.min(...coverageIndexes) : -1;
  const leadText = coverageIndex >= 0 ? explanation.slice(0, coverageIndex) : explanation;
  const coverageText = coverageIndex >= 0 ? explanation.slice(coverageIndex) : "";
  const summary = leadText.trim()
    ? (dictionaryEntry(leadText, locale)?.label ?? fallbackCopy[locale].label)
    : null;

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
    addGroup(counts, owner?.title ?? null, match[1], locale);
  }
  for (let index = 0; index < documents.length; index += 1) {
    const segment = coverageText.slice(
      documents[index].end,
      documents[index + 1]?.index ?? coverageText.length,
    );
    // `Source chunks N-M:` entries belong to the loop above; only a reason
    // stated directly after the document prefix is read here.
    if (/^\s*Source chunks? \d/i.test(segment)) continue;
    const match = documentReasonEntry.exec(segment);
    if (match) addGroup(counts, documents[index].title, match[1], locale);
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

/**
 * Gap reasons that report a normal, intended outcome rather than a problem:
 * a document kept as reference, or an older report replaced by a confirmed
 * newer one. Neither asks the reader to act, so neither raises a warning.
 */
const informationalGapReasons: Record<string, true> = {
  evidence_role_supporting: true,
  superseded_by_newer_confirmed_period: true,
};

/** Drops the informational reasons; every actionable gap survives. */
export function actionableEvidenceGaps<T extends { reason: string; role?: string | null }>(
  gaps: readonly T[],
): T[] {
  return gaps.filter(
    (gap) =>
      informationalGapReasons[gap.reason] !== true &&
      !(gap.reason === "reporting_period_not_confirmed" && gap.role === "supporting"),
  );
}

/** Groups evidence gaps reported as separate snapshot rows. */
export function groupEvidenceGaps(
  gaps: readonly { document_id?: string; document_title?: string; reason: string }[],
  locale: GapLocale = "id",
): EvidenceGapGroup[] {
  const counts = new Map<string, EvidenceGapGroup>();
  for (const gap of gaps) {
    const documentTitle = gap.document_title?.trim() || null;
    const reason = gapReasonLabel(gap.reason, locale);
    const action = gapReasonAction(gap.reason, locale);
    const key = `${documentTitle ?? ""}::${reason}`;
    const entry = counts.get(key) ?? { documentTitle, reason, action, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }
  return [...counts.values()].sort((first, second) =>
    second.count - first.count ||
    (first.documentTitle ?? "").localeCompare(second.documentTitle ?? "") ||
    first.reason.localeCompare(second.reason),
  );
}
