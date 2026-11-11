#!/usr/bin/env node
// Offline probe of layout-drift detection (document-parser/23). No provider,
// no model, no database, no .env read.
//
// Context (2026-11-08): the drifted workbook version described in
// .scratch/opencode-go-experiment/HANDOFF-drifting-table-parser.md no longer
// exists — both current copies (DOKUMEN ASLI + demo fixture) were edited since
// the handoff and parse fully conforming (every row matches its header).
// Therefore this probe asserts:
//   1. both real copies stay CLEAN (no layout_drift false positive);
//   2. an in-memory reconstruction of the handoff's exact drift signature
//      (price with currency format inside the text columns Satuan/Spesifikasi,
//      component name inside Kode Komponen) IS flagged and renders without
//      column-role labels.
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { loadWorkerModules, REPO_ROOT } from "../../tests/integration/helpers/worker-modules.mjs";

const REAL_FILES = [
  "DOKUMEN ASLI/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx",
  "demo-evidence-fixtures/smart-building-itb/00_baseline/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx",
];
const OUT = resolve(process.argv[2] ?? ".local-evaluation/layout-drift-probe");

const { parseDocumentBuffer } = await loadWorkerModules();
mkdirSync(OUT, { recursive: true });
const asArrayBuffer = (buffer) =>
  buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

const driftState = (result) => {
  if (!result.ok) return { ok: false, error: result.errorMessage };
  const warnings = result.parserMetadata.warnings.filter((warning) =>
    typeof warning === "string" && warning.includes("(layout_drift)"),
  );
  const flagged = result.chunks
    .flatMap((chunk) => chunk.sourceReferences ?? [])
    .filter((source) => source.layoutDrift === true);
  const cells = flagged.filter((source) => source.cell).map((source) => source.cell);
  return {
    ok: true,
    parserVersion: result.parserMetadata.parserVersion,
    warnings,
    flaggedReferences: flagged.length,
    flaggedRows: [...new Set(flagged
      .filter((source) => source.sourceLocation?.rowStart === source.sourceLocation?.rowEnd)
      .map((source) => source.sourceLocation.rowStart))].sort((left, right) => left - right),
    allFlaggedCellsUnlabelled: cells.every((cell) => cell.label === null),
  };
};

const report = {
  kind: "layout-drift-probe",
  parser_version_expected: "document-parser/23",
  network_used: false,
  files: {},
  synthetic_reconstruction: {},
};
let failures = 0;

for (const relative of REAL_FILES) {
  const buffer = asArrayBuffer(readFileSync(join(REPO_ROOT, relative)));
  const state = driftState(await parseDocumentBuffer(basename(relative), buffer));
  const clean = state.ok && state.warnings.length === 0 && state.flaggedReferences === 0;
  state.expectation = "clean expected (handoff drift was repaired in later file edits)";
  state.expectationMet = clean;
  if (!clean) failures += 1;
  report.files[relative] = state;
}

// In-memory reconstruction of the handoff's drift: header declares the
// 10-column procurement layout, rows 2-4 follow it, then rows 5-6 stop
// matching it (name in Kode Komponen, currency-formatted prices in Satuan and
// Spesifikasi) exactly as HANDOFF-drifting-table-parser.md recorded.
const inlineCell = (reference, value) =>
  `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;
const numberCell = (reference, value, style = "") =>
  `<c r="${reference}"${style}><v>${value}</v></c>`;
const header = `<row r="1">${["Kode Komponen", "Nama Komponen", "PIC", "Kode Hardware", "No. Hardware", "Nama Hardware", "Spesifikasi", "Qty", "Satuan", "Asal"]
  .map((label, index) => inlineCell(`${String.fromCharCode(65 + index)}1`, label))
  .join("")}</row>`;
const conforming = (row) =>
  `<row r="${row}">${inlineCell(`A${row}`, `SB0${row - 1}`)}${inlineCell(`B${row}`, "Kamera Pengawasan")}${inlineCell(`C${row}`, "Indismart/LCI")}${inlineCell(`D${row}`, `SB0${row - 1}-01`)}${numberCell(`E${row}`, "1.0")}${inlineCell(`F${row}`, "4MP Ultra Wide IP Camera")}${inlineCell(`G${row}`, "Sensor: Progressive Scan CMOS")}${numberCell(`H${row}`, "5.0")}${inlineCell(`I${row}`, "Unit")}${inlineCell(`J${row}`, "Indonesia")}</row>`;
const driftedRow5 = `<row r="5">${inlineCell("A5", "Kamera Pengawasan")}${inlineCell("B5", "Indismart/LCI")}${inlineCell("D5", "SB02-01")}${numberCell("E5", "1.0")}${inlineCell("F5", "4MP Ultra Wide IP Camera")}${numberCell("G5", "2357276", ' s="1"')}${numberCell("H5", "5.0")}${numberCell("I5", "2357276", ' s="1"')}${inlineCell("J5", "Indonesia")}</row>`;
const driftedRow6 = `<row r="6">${inlineCell("A6", "Kamera Pengawasan")}${inlineCell("B6", "Indismart/LCI")}${inlineCell("D6", "SB02-02")}${numberCell("E6", "2.0")}${inlineCell("F6", "NAS Storage 2-Bay")}${numberCell("G6", "11950000", ' s="1"')}${numberCell("H6", "1.0")}${inlineCell("I6", "Unit")}${inlineCell("J6", "Indonesia")}</row>`;
const syntheticZip = {
  "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><workbookPr date1904="0"/><sheets><sheet name="Master Hardware" sheetId="1"/></sheets></workbook>`,
  "xl/styles.xml": `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="_-[$Rp-421]* #,##0.00_-"/></numFmts><cellXfs><xf/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`,
  "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${header}${conforming(2)}${conforming(3)}${conforming(4)}${driftedRow5}${driftedRow6}</sheetData></worksheet>`,
};

try {
  const JSZipModule = await import("jszip");
  const zip = new JSZipModule.default();
  for (const [path, content] of Object.entries(syntheticZip)) zip.file(path, content);
  const syntheticBuffer = asArrayBuffer(await zip.generateAsync({ type: "nodebuffer" }));
  const state = driftState(await parseDocumentBuffer("handoff-drift-reconstruction.xlsx", syntheticBuffer));
  const flagged = state.ok &&
    state.warnings.length === 1 &&
    state.flaggedRows.join(",") === "5,6" &&
    state.allFlaggedCellsUnlabelled;
  state.expectation = "drift expected (handoff signature reconstruction)";
  state.expectationMet = flagged;
  if (!flagged) failures += 1;
  report.synthetic_reconstruction = state;
} catch (error) {
  report.synthetic_reconstruction = { ok: false, error: String(error) };
  failures += 1;
}

report.failures = failures;
report.all_expectations_met = failures === 0;
writeFileSync(join(OUT, "layout-drift-probe.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
