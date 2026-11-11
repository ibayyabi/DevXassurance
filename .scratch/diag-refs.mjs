import { createRequire } from "node:module";
import { loadWorkerModules } from "../tests/integration/helpers/worker-modules.mjs";

const require = createRequire(import.meta.url);
const JSZip = require("jszip");
const { parseDocumentBuffer } = await loadWorkerModules();

const WEEKLY = "Weekly Report";
const cell = (reference, value) => `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;
const headers = ["Subsystem / Scope", "Week", "Cut-off Date", "Actual %", "Milestone", "Due Date"];
const headerRow = headers.map((value, index) => cell(`${String.fromCharCode(65 + index)}3`, value)).join("");
const progressRow = [
  cell("A4", "Alarm Kebencanaan"),
  cell("B4", "W4"),
  cell("C4", "2026-10-09"),
  cell("D4", "12.5%"),
].join("");
const milestoneRow = [
  cell("A5", "Alarm Kebencanaan"),
  cell("E5", "Tower crane delivery"),
  cell("F5", "2026-02-03"),
].join("");

const zip = new JSZip();
zip.file(
  "xl/workbook.xml",
  `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${WEEKLY}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
);
zip.file(
  "xl/_rels/workbook.xml.rels",
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
);
zip.file(
  "xl/worksheets/sheet1.xml",
  `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1">${cell("A1", "Weekly progress report")}</row>` +
    `<row r="3">${headerRow}</row>` +
    `<row r="4">${progressRow}</row>` +
    `<row r="5">${milestoneRow}</row>` +
    `</sheetData></worksheet>`,
);
const buffer = await zip.generateAsync({ type: "nodebuffer" });
const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

const parsed = await parseDocumentBuffer("01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx", arrayBuffer);
console.log("parsed ok:", parsed.ok);
for (const chunk of parsed.chunks) {
  console.log(`--- chunk ${chunk.chunkIndex} refs=${chunk.sourceReferences.length}`);
  for (const ref of chunk.sourceReferences) {
    const loc = ref.sourceLocation ?? {};
    console.log(
      JSON.stringify({
        id: ref.sourceId,
        kind: loc.kind,
        rows: [loc.rowStart, loc.rowEnd],
        cols: [loc.cellRangeStart, loc.cellRangeEnd],
        cell: ref.cell?.cell ?? null,
        cellLabel: ref.cell?.label ?? null,
        rowCells: ref.rowCells?.map((c) => `${c.cell}:${c.rawValue}`) ?? null,
        text: ref.modelText.slice(0, 80),
      }),
    );
  }
}
