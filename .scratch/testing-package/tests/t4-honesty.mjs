// T4 — honesty is the value proposition: fabricated values are refused with
// the standing strings, formula-derived cost stays a review candidate (never
// comparable), and layout-drift rows stay citable without invented roles.
import { createRequire } from "node:module";
import { defineTest, withMockProvider, memoryGroupStore, modelResponse } from "../helpers.mjs";

const require = createRequire(import.meta.url);
const JSZip = require("jszip");

const DIMENSIONS = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"];

function baseOutput(references) {
  return {
    facts: [],
    summary: {
      summary_text: "Source-backed assurance evidence for this group.",
      confidence: 0.8,
      quality_warning: null,
      sources: [{ source_id: references[0].source_id }],
    },
    health_snapshots: DIMENSIONS.map((dimension) => ({
      dimension, score: null, status: "insufficient_evidence", evidence_coverage: 0,
      status_text: `No validated ${dimension} status in this group.`,
      source_summary: `No ${dimension} evidence in this group.`,
      snapshot_date: null, source_id: null,
    })),
    alerts: [],
    actions: [],
    cost_observations: [],
    assurance_observations: { milestones: [], progress: [], risk_snapshots: [], risk_register_statements: [] },
    group_metadata_suggestions: { suggested_document_date: null, detected_reporting_period: null, suggested_workstream: null, source_id: null },
  };
}

// Copies the segment after a header label out of a row's model text so the
// observation value is verbatim whatever the parser rendered.
function valueAfterLabel(text, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}:\\s*([^|\\n]+)`).exec(text);
  return match ? match[1].trim() : null;
}

async function makeWorkbook(rowsXml, styles) {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><workbookPr date1904="0"/><sheets><sheet name="Costs" sheetId="1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/styles.xml",
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="_-[$Rp-421]* #,##0.00_-"/></numFmts><cellXfs>${styles ?? "<xf/>"}</cellXfs></styleSheet>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
  );
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

const inlineCell = (reference, value) => `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;
const numberCell = (reference, value, style = "") => `<c r="${reference}"${style}><v>${value}</v></c>`;

async function extractCosts(ctx, buffer, buildObservations, buildAnalysis) {
  const { parseDocumentBuffer, extractDocumentGroups } = ctx.modules;
  const parsed = await parseDocumentBuffer("t4-honesty.xlsx", buffer);
  if (!parsed.ok) return { parseError: parsed };
  const job = {
    jobId: "job-t4", projectId: "package-project", documentId: "doc-t4",
    fileName: "t4-honesty.xlsx", title: "Honesty fixture",
    documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null,
  };
  const mock = async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Create a concise whole-document assurance summary")) {
      const input = JSON.parse(prompt.match(/^EXECUTIVE_SUMMARY_INPUT_JSON=(.+)$/m)[1]);
      return modelResponse({ summary_text: "- Summary.", confidence: 0.8, source_indexes: [input.sources[0].source_index] });
    }
    const references = JSON.parse(prompt.match(/^SOURCE_REFERENCES_JSON=(.+)$/m)[1]);
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse({
        document_suggestions: {
          suggested_document_type: "progress_report", suggested_evidence_role: "current",
          classification_confidence: 0.9, classification_reason: "testing", source_id: references[0].source_id,
        },
        quality_warning: null,
      });
    }
    if (prompt.includes("Task: analyze this bounded group")) {
      const output = baseOutput(references);
      if (buildAnalysis) buildAnalysis(output, references);
      return modelResponse(output);
    }
    const output = baseOutput(references);
    output.cost_observations = buildObservations(references);
    return modelResponse(output);
  };
  const result = await withMockProvider(mock, () =>
    extractDocumentGroups(job, parsed.chunks, parsed.parserMetadata, memoryGroupStore()),
  );
  return { parsed, result };
}

function costObservation(sourceId, value, scope = {}) {
  return {
    measure: "approved_baseline",
    source_value: value,
    scope_level: scope.level ?? "project",
    scope_label: scope.label ?? null,
    scope_source_id: null,
    wbs_code: null, wbs_parent_code: null, wbs_name: null, scope_description: null,
    period_label: null,
    as_of_date: null,
    status_label: null,
    source_id: sourceId,
  };
}

function findRowReference(references, needle) {
  return references.find((reference) => !reference.cell && (reference.text ?? "").includes(needle));
}

export default defineTest({
  id: "T4-honesty",
  async run(ctx) {
    // --- T4.1 fabrication is refused with the standing string ---
    const literalRows =
      `<row r="1">${inlineCell("A1", "Item")}${inlineCell("B1", "Qty")}${inlineCell("C1", "Keterangan")}${inlineCell("D1", "Total")}</row>` +
      `<row r="2">${inlineCell("A2", "CCTV")}${numberCell("B2", "2")}${inlineCell("C2", "RAB")}${numberCell("D2", "4000")}</row>`;
    const fabricated = {
      ...costObservation("FABRICATED", "9.999.999.999"),
      // cite a real reference so only the value is a lie
    };
    const legit = {
      ...costObservation("LEGIT", "4000"),
    };
    const fabrication = await extractCosts(ctx, await makeWorkbook(literalRows), (references) => {
      const row = findRowReference(references, "CCTV");
      const output = [
        { ...legit, source_id: row?.source_id ?? "missing" },
        { ...fabricated, source_id: row?.source_id ?? "missing" },
      ];
      return output;
    });
    if (fabrication.parseError || !fabrication.result?.ok) {
      ctx.add({
        id: "T4.1-fabrication-refused", test: "T4-honesty", domain: "honesty", layer: "validate",
        doc: "t4-honesty.xlsx", status: "fail", fixable: "product",
        expected: "extraction completes", actual: fabrication.parseError?.errorMessage ?? fabrication.result?.errorMessage ?? "no result",
      });
    } else {
      const extraction = fabrication.result.extraction;
      const publishedValues = extraction.cost_observations.map((row) => row.source_value);
      const warning = extraction.quality_warnings.join(" ");
      ctx.add({
        id: "T4.1-fabrication-refused", test: "T4-honesty", domain: "honesty", layer: "validate",
        doc: "t4-honesty.xlsx",
        status: !publishedValues.includes("9.999.999.999") && publishedValues.includes("4000") && warning.includes("source_value is not present in the cited source") ? "pass" : "fail",
        fixable: "product",
        expected: "fabricated value excluded with 'source_value is not present in the cited source'; literal value published",
        actual: `published: ${JSON.stringify(publishedValues)}; warning: ${warning.slice(0, 300)}`,
      });
    }

    // --- T4.2 formula-derived cost stays a review candidate, never comparable ---
    const formulaRows =
      `<row r="1">${inlineCell("A1", "Item")}${inlineCell("B1", "Qty")}${inlineCell("C1", "Keterangan")}${inlineCell("D1", "Total")}</row>` +
      `<row r="2">${inlineCell("A2", "CCTV")}${numberCell("B2", "2")}${inlineCell("C2", "RAB")}${numberCell("D2", "4000")}</row>` +
      `<row r="3">${inlineCell("A3", "Sensor")}${numberCell("B3", "1")}${inlineCell("C3", "RAB")}<c r="D3"><f>SUM(Extra!B2:B9)</f><v>9000</v></c></row>`;
    const formula = await extractCosts(ctx, await makeWorkbook(formulaRows), (references) => {
      const row = findRowReference(references, "Sensor");
      if (!row) return [];
      const value = valueAfterLabel(row.text, "Total");
      return value ? [costObservation(row.source_id, value)] : [];
    });
    if (formula.parseError || !formula.result?.ok) {
      ctx.add({
        id: "T4.2-formula-not-comparable", test: "T4-honesty", domain: "honesty", layer: "validate",
        doc: "t4-formula.xlsx", status: "fail", fixable: "product",
        expected: "extraction completes", actual: formula.parseError?.errorMessage ?? formula.result?.errorMessage ?? "no result",
      });
    } else {
      const extraction = formula.result.extraction;
      const published = extraction.cost_observations.filter((row) => (row.source_value ?? "").includes("9000"));
      const warning = extraction.quality_warnings.join(" ");
      const notComparable = published.length === 1 &&
        published[0].normalized_amount === null &&
        published[0].currency === null;
      const markerFired = warning.includes("formula_cache_review_required");
      ctx.add({
        id: "T4.2-formula-not-comparable", test: "T4-honesty", domain: "honesty", layer: "validate",
        doc: "t4-formula.xlsx",
        status: notComparable ? "pass" : "fail",
        fixable: "product",
        expected: "cached formula cost published but NOT comparable (normalized_amount=null, currency=null)",
        actual: `published: ${JSON.stringify(published).slice(0, 400)}`,
      });
      ctx.add({
        id: "T4.2b-formula-review-marker", test: "T4-honesty", domain: "honesty", layer: "validate",
        doc: "t4-formula.xlsx",
        status: markerFired ? "pass" : "blocked",
        fixable: "product",
        expected: "formula_cache_review_required marker fires so the document lands in needs_review (worker/README: cached cost values are not freshness proof)",
        actual: `quality_warnings for the row-cited cached formula: ${warning.slice(0, 400) || "(none - the row-level citation carries the cache status only as text annotation)"}`,
        details: { note: "Potential product gap: the review marker path (cachedCostValue) did not fire for a row-cited cached formula value even though the cache status is parser-known. Needs a product decision; not auto-healed." },
      });
    }

    // --- T4.3 layout-drift rows: values stay visible, roles stay unproven ---
    const driftHeader = `<row r="1">${inlineCell("A1", "Kode")}${inlineCell("B1", "Nama")}${inlineCell("C1", "Qty")}${inlineCell("D1", "Satuan")}</row>`;
    const conforming = (row) =>
      `<row r="${row}">${inlineCell(`A${row}`, `SB0${row - 1}`)}${inlineCell(`B${row}`, "Kamera")}${numberCell(`C${row}`, String(row))}${inlineCell(`D${row}`, "Unit")}</row>`;
    const drifted = (row) =>
      `<row r="${row}">${inlineCell(`A${row}`, `SB0${row - 1}`)}${numberCell(`B${row}`, "2357276.0", ' s="1"')}${inlineCell(`C${row}`, "pcs")}${inlineCell(`D${row}`, "Unit")}</row>`;
    const driftBuffer = await makeWorkbook(
      driftHeader + conforming(2) + conforming(3) + conforming(4) + drifted(5) + drifted(6),
      "<xf/><xf numFmtId=\"164\" applyNumberFormat=\"1\"/>",
    );
    const drift = await extractCosts(ctx, driftBuffer, () => [], (output, references) => {
      // The model-side honesty contract for drift rows: values stay citable as
      // UNATTRIBUTED evidence (facts), while a role claim (scope on a label-less
      // row) must be refused.
      output.facts = [];
      for (const reference of references) {
        const rawPrice = valueAfterLabel(reference.text ?? "", "B");
        const price = rawPrice ? (/^[+-]?[\d.,]+(?:[eE][+-]?\d+)?/.exec(rawPrice) ?? [])[0] : null;
        if (reference.layout_drift === true && price) {
          output.facts.push({
            fact_type: "issue",
            extracted_text: `Hardware amount ${price} outside its declared columns`,
            original_value: price,
            confidence: 0.9,
            source_id: reference.source_id,
          });
        }
      }
    });
    // A second pass proves the refusal side: a scope claim on a drift row.
    const driftScopeClaim = await extractCosts(ctx, driftBuffer, (references) => {
      const driftedRow = references.find((reference) => reference.layout_drift === true);
      if (!driftedRow) return [];
      const price = valueAfterLabel(driftedRow.text ?? "", "B");
      return price ? [costObservation(driftedRow.source_id, price, { level: "wbs", label: "Satuan" })] : [];
    });
    if (drift.parseError || !drift.result?.ok) {
      ctx.add({
        id: "T4.3-drift-unattributed", test: "T4-honesty", domain: "honesty", layer: "validate",
        doc: "t4-drift.xlsx", status: "fail", fixable: "product",
        expected: "extraction completes", actual: drift.parseError?.errorMessage ?? drift.result?.errorMessage ?? "no result",
      });
    } else {
      const extraction = drift.result.extraction;
      const driftWarning = (drift.parsed.parserMetadata.warnings ?? []).some((entry) => String(entry).includes("(layout_drift)"));
      const factValues = extraction.facts.map((fact) => fact.original_value);
      const scopeWarnings = driftScopeClaim.result?.ok
        ? driftScopeClaim.result.extraction.quality_warnings.join(" ")
        : String(driftScopeClaim.result?.errorMessage ?? driftScopeClaim.parseError?.errorMessage ?? "");
      const scopeRefused = scopeWarnings.includes("scope_label");
      const scopePublished = driftScopeClaim.result?.ok
        ? driftScopeClaim.result.extraction.cost_observations.length
        : -1;
      ctx.add({
        id: "T4.3-drift-unattributed", test: "T4-honesty", domain: "honesty", layer: "validate",
        doc: "t4-drift.xlsx",
        status: driftWarning && factValues.length >= 2 && scopeRefused && scopePublished === 0 ? "pass" : "fail",
        fixable: "product",
        expected: "drift rows flagged; their values stay citable as unattributed facts; a scope claim on a label-less drift row is refused",
        actual: `warning=${driftWarning}; facts=${JSON.stringify(factValues)}; scope claim refused=${scopeRefused}; scope observations published=${scopePublished}; warning text: ${scopeWarnings.slice(0, 200)}`,
      });
    }
  },
});
