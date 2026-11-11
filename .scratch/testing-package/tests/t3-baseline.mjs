import { defineTest, createSimulator, withMockProvider, memoryGroupStore } from "../helpers.mjs";

const ROLE_CUES = {
  approved_baseline: /\b(?:rab|pagu(?:\s+anggaran)?|hps|harga\s+perkiraan|anggaran|biaya\s+dasar)\b/i,
  actual_to_date: /\b(?:realisasi|terbayar|dibayarkan|terserap|biaya\s+aktual)\b/i,
};
const HPS_RULE = {
  headerCue: /\bhps\b|harga\s+perkiraan/i,
  measure: "approved_baseline",
  roleCue: ROLE_CUES.approved_baseline,
};
const WRONG_ACTUAL_RULE = {
  headerCue: /\bhps\b|harga|total|jumlah|nilai|amount/i,
  measure: "actual_to_date",
};
const COST_LABEL = /(?:^|\|\s*)(?:hps|harga|total|jumlah|nilai|amount)\s*:/i;
const NUMERIC_LABEL_VALUE = /(?:^|\|\s*)(?:hps|harga|total|jumlah|nilai|amount)\s*:\s*[+-]?(?:\d[\d,._]*)(?:[eE][+-]?\d+)?/i;

function makeJob(file, suffix) {
  const fileName = file.relative.split("/").pop();
  return {
    jobId: `job-t3-${suffix}`,
    projectId: "t3-baseline-project",
    documentId: `doc-t3-${suffix}`,
    fileName,
    title: "Baseline role extraction",
    documentTypeHint: null,
    documentDateHint: null,
    reportingPeriodHint: null,
    workstreamHint: null,
  };
}

async function extractCost(ctx, file, rules, suffix) {
  const parsed = await ctx.parse(file.path);
  if (!parsed.ok) return { parsed, result: null, references: new Map() };
  const references = new Map();
  const simulator = createSimulator(rules);
  const fetchMock = async (url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    const match = prompt.match(/^SOURCE_REFERENCES_JSON=(.+)$/m);
    if (match) {
      for (const reference of JSON.parse(match[1])) references.set(reference.source_id, reference);
    }
    return simulator(url, init);
  };
  const result = await withMockProvider(fetchMock, () =>
    ctx.modules.extractDocumentGroups(makeJob(file, suffix), parsed.chunks, parsed.parserMetadata, memoryGroupStore()),
  );
  return { parsed, result, references };
}

export default defineTest({
  id: "T3-baseline",
  async run(ctx) {
    const baselineFile = ctx.corpus.REAL_CORPUS.find(
      (file) => file.relative === "DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx",
    );
    if (!baselineFile) {
      ctx.add({
        id: "T3.1-approved-baseline",
        test: "T3-baseline",
        domain: "baseline",
        layer: "parse",
        doc: "DOKUMEN ASLI",
        status: "fail",
        fixable: "test",
        expected: "the specified Perhitungan workbook is present",
        actual: "workbook not found in REAL_CORPUS",
      });
      return;
    }

    const baseline = await extractCost(ctx, baselineFile, { costRules: [HPS_RULE] }, "approved");
    const baselineRows = baseline.result?.ok ? baseline.result.extraction.cost_observations : [];
    const baselinePublished = baselineRows.filter((row) => row.measure === "approved_baseline");
    ctx.add({
      id: "T3.1-approved-baseline",
      test: "T3-baseline",
      domain: "baseline",
      layer: "validate",
      doc: baselineFile.relative,
      status: baselinePublished.length > 0 ? "pass" : "fail",
      fixable: "product",
      expected: "HPS-column observations publish as approved_baseline with source-located worker provenance",
      actual: baseline.result?.ok
        ? `${baselinePublished.length} approved_baseline of ${baselineRows.length} cost observations; sample=${JSON.stringify(baselinePublished[0] ?? null)}`
        : baseline.parsed?.ok === false
          ? `${baseline.parsed.errorCode}: ${baseline.parsed.errorMessage}`
          : baseline.result?.errorMessage ?? "No extraction result",
      details: { publishedCount: baselinePublished.length, promptReferenceCount: baseline.references.size },
    });
    ctx.add({
      id: "T3.2-reviewer-measure",
      test: "T3-baseline",
      domain: "baseline",
      layer: "validate",
      doc: baselineFile.relative,
      status: baselinePublished.some((row) => row.measure === "approved_baseline") ? "pass" : "fail",
      fixable: "product",
      expected: "at least one published observation retains the approved_baseline role for reviewer selection",
      actual: `published measures=${JSON.stringify([...new Set(baselineRows.map((row) => row.measure))])}`,
      details: { sample: baselinePublished[0] ?? null },
    });

    const pengajuan = ctx.corpus.REAL_CORPUS.find((file) => file.relative.includes("Pengajuan Pembelian")) ??
      ctx.corpus.FIXTURE_CORPUS.find((file) => file.relative.includes("Pengajuan Pembelian"));
    if (!pengajuan) {
      ctx.add({
        id: "T3.3-wrong-actual-refused",
        test: "T3-baseline",
        domain: "honesty",
        layer: "parse",
        doc: "Pengajuan Pembelian",
        status: "fail",
        fixable: "test",
        expected: "the Pengajuan workbook is present for the wrong-measure honesty run",
        actual: "workbook not found in either corpus",
      });
    } else {
      const wrong = await extractCost(ctx, pengajuan, { costRules: [WRONG_ACTUAL_RULE] }, "wrong-actual");
      const warnings = wrong.result?.ok ? wrong.result.extraction.quality_warnings : [];
      const warning = warnings.find((entry) => entry.includes("measure does not match its cited source"));
      const candidateReferences = [...wrong.references.values()].filter((reference) =>
        COST_LABEL.test(reference.text ?? "") && NUMERIC_LABEL_VALUE.test(reference.text ?? ""),
      );
      const noActualRoleNearby = candidateReferences.filter(
        (reference) => !ROLE_CUES.actual_to_date.test(reference.text ?? ""),
      );
      const wrongMeasurePublished = wrong.result?.ok && wrong.result.extraction.cost_observations.some(
        (row) => row.measure === "actual_to_date",
      );
      const passed = Boolean(
        wrong.result?.ok && warning && noActualRoleNearby.length > 0 && !wrongMeasurePublished,
      );
      ctx.add({
        id: "T3.3-wrong-actual-refused",
        test: "T3-baseline",
        domain: "honesty",
        layer: "validate",
        doc: pengajuan.relative,
        status: passed ? "pass" : "fail",
        fixable: "product",
        expected: "an actual_to_date claim without actual-role wording is excluded with 'measure does not match its cited source'",
        actual: `numeric cost references without actual cues=${noActualRoleNearby.length}; actual_to_date published=${Boolean(wrongMeasurePublished)}; refusal=${warning ?? "none"}`,
        details: {
          citedSource: noActualRoleNearby[0] ?? null,
          validatorRefusal: warning ?? null,
          warnings: warnings.slice(0, 4),
        },
      });
    }

    ctx.add({
      id: "T3.4-baseline-acceptance-boundary",
      test: "T3-baseline",
      domain: "baseline",
      layer: "app-db",
      doc: baselineFile.relative,
      status: "blocked",
      fixable: "env",
      expected: "full baseline acceptance persists to cost_baselines and appears in comparison RAG",
      actual: "not exercised: cost_baselines persistence and comparison RAG are application/database decisions; offline package runs without a database",
      details: { boundary: "worker extraction proves the approved_baseline role; persistence and RAG comparison are out of offline scope" },
    });
  },
});
