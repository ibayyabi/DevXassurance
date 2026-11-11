#!/usr/bin/env node
// Diagnostic: dump what the parser sees for the drifted Master Hardware sheet.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { loadWorkerModules, REPO_ROOT } from "../../tests/integration/helpers/worker-modules.mjs";

const { parseDocumentBuffer } = await loadWorkerModules();
const relative = process.argv[2] ?? "DOKUMEN ASLI/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx";
const SHEET_FILTER = process.argv[3] ?? null;
const buffer = readFileSync(join(REPO_ROOT, relative));
const asArray = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
const result = await parseDocumentBuffer(basename(relative), asArray);
if (!result.ok) {
  console.log("PARSE FAILED:", result.errorMessage);
  process.exit(1);
}

const warnings = result.parserMetadata.warnings;
console.log("=== warnings:", warnings.length);
for (const warning of warnings) console.log("  -", warning.slice(0, 160));

const masterChunks = result.chunks.filter((chunk) =>
  chunk.sourceLocation?.sheetName === (SHEET_FILTER ?? "Master Hardware") ||
  (chunk.sourceReferences ?? []).some((source) => source.sourceLocation?.sheetName === (SHEET_FILTER ?? "Master Hardware")),
);
console.log("=== Master Hardware chunks:", masterChunks.length);

const headerBlocks = masterChunks.flatMap((chunk) => chunk.sourceReferences ?? [])
  .filter((source) => source.sourceLocation?.rowStart === 1 && source.sourceLocation?.rowEnd === 1)
  .map((source) => source.text);
for (const text of headerBlocks) console.log("=== header row text:", text.slice(0, 400));

const rowRefs = masterChunks.flatMap((chunk) => chunk.sourceReferences ?? [])
  .filter((source) =>
    !source.cell &&
    typeof source.sourceLocation?.rowStart === "number" &&
    source.sourceLocation.rowStart === source.sourceLocation.rowEnd &&
    source.sourceLocation.sheetName === "Master Hardware",
  )
  .sort((left, right) => left.sourceLocation.rowStart - right.sourceLocation.rowStart);
console.log("=== row references:", rowRefs.length);
for (const source of rowRefs) {
  const row = source.sourceLocation.rowStart;
  const cells = (source.rowCells ?? [])
    .map((cell) => `${cell.cell}[label=${cell.label === null ? "∅" : JSON.stringify(cell.label)}] ${JSON.stringify(cell.value.slice(0, 24))}`)
    .join(" ");
  console.log(`row ${row} drift=${source.layoutDrift === true}:`, cells.slice(0, 900));
}
