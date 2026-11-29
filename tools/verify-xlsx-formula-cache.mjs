// Verifies that every XLSX in a fixture pack parses cleanly through the real
// document parser and that no formula cell is left without a usable cached
// result under the processing pipeline's own rules.
//
// Usage: node tools/verify-xlsx-formula-cache.mjs [root-dir]
//   root-dir defaults to demo-evidence-fixtures/smart-building-itb-2sub.
//
// What counts as a missing cached value is exactly what makes the processing
// job emit "Formula results are unavailable for N cell(s)" (worker/src/jobs/
// process-document.ts): a formula cell whose cache status is missing_cache /
// cached_empty / cached_error / unknown AND that is not a guarded blank per
// the production isGuardedBlankFormulaCell (worker/src/services/
// document-extraction.ts). Guarded blanks — IF($X="","",…) on an empty guard
// cell or IF(AND(…),1,"") week markers — are the workbook's intentionally
// empty cells (future weeks, inactive Gantt columns) and are reported but do
// not fail the run.
//
// When the root contains an expectations file (expected-2sub.json with a
// `files` inventory), the inventory is checked first: a missing file fails the
// run ("0 file missing").
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { loadWorkerModules } from "../tests/integration/helpers/worker-modules.mjs";

const UNAVAILABLE_FORMULA_STATUSES = [
  "missing_cache",
  "cached_empty",
  "cached_error",
  "unknown",
];

const root = resolve(process.argv[2] ?? "demo-evidence-fixtures/smart-building-itb-2sub");

function listFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...listFiles(path));
    else out.push(path);
  }
  return out.sort();
}

if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error(`verify-xlsx-formula-cache: root directory not found: ${root}`);
  process.exit(2);
}

// ---- inventory check (0 file missing) -------------------------------------
const expectationsPath = join(root, "expected-2sub.json");
const expectedFiles = existsSync(expectationsPath)
  ? JSON.parse(readFileSync(expectationsPath, "utf8")).files ?? null
  : null;

const allFiles = listFiles(root).map((path) => relative(root, path));
const missingFiles = [];
if (expectedFiles) {
  for (const file of expectedFiles) {
    if (!existsSync(join(root, file))) missingFiles.push(file);
  }
}

const xlsxFiles = allFiles.filter((file) => extname(file).toLowerCase() === ".xlsx");

console.log(`verify-xlsx-formula-cache: root=${relative(process.cwd(), root) || "."}`);
console.log(
  `inventory: ${allFiles.length} files on disk, ${expectedFiles ? expectedFiles.length : "n/a"} expected, ` +
    `${xlsxFiles.length} workbook(s) to parse`,
);
if (missingFiles.length) {
  console.error("FAIL — missing expected file(s):");
  for (const file of missingFiles) console.error(`  - ${file}`);
}

// ---- parse every workbook with the production parser ----------------------
const { parseDocumentBuffer, extraction } = await loadWorkerModules();
const { isGuardedBlankFormulaCell } = extraction;

// Chunk lookup for a formula cell: the chunk whose formulaCells contain it.
function chunkOf(chunks, cell) {
  return chunks.find((chunk) => (chunk.formulaCells ?? []).includes(cell)) ?? chunks[0];
}

let totalFormulaCells = 0;
let totalGuardedBlanks = 0;
const problems = [];

for (const file of xlsxFiles) {
  const path = join(root, file);
  const buffer = readFileSync(path);
  const parsed = await parseDocumentBuffer(
    file.split("/").pop(),
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  );
  const label = relative(process.cwd(), path);
  if (!parsed.ok) {
    problems.push({ file: label, reason: `parse failed: ${parsed.errorCode} — ${parsed.errorMessage ?? ""}` });
    console.log(`  PARSE-FAIL  ${label}: ${parsed.errorCode}`);
    continue;
  }
  const formulaCells = parsed.chunks.flatMap((chunk) => chunk.formulaCells ?? []);
  totalFormulaCells += formulaCells.length;
  // Same predicate as process-document.ts: a bad cache status that is not a
  // guarded blank is a formula result the pipeline cannot use.
  const unavailable = formulaCells.filter(
    (cell) =>
      UNAVAILABLE_FORMULA_STATUSES.includes(cell.formulaCacheStatus) &&
      !isGuardedBlankFormulaCell(chunkOf(parsed.chunks, cell), cell, parsed.chunks),
  );
  const guardedBlanks = formulaCells.filter(
    (cell) =>
      cell.formulaCacheStatus === "cached_empty" &&
      isGuardedBlankFormulaCell(chunkOf(parsed.chunks, cell), cell, parsed.chunks),
  );
  totalGuardedBlanks += guardedBlanks.length;
  if (unavailable.length) {
    problems.push({
      file: label,
      reason: `${unavailable.length} formula cell(s) without a usable cached value (unresolved, non-guarded)`,
    });
    console.log(`  MISSING     ${label}: ${unavailable.length}/${formulaCells.length} unresolved formula cache(s)`);
    for (const cell of unavailable.slice(0, 5)) {
      console.log(`    - ${cell.sheetName}!${cell.cellReference} formula "${cell.formula}" (${cell.formulaCacheStatus})`);
    }
    if (unavailable.length > 5) console.log(`    - … and ${unavailable.length - 5} more`);
  } else {
    console.log(
      `  OK          ${label}: ${formulaCells.length} formula cell(s) resolved` +
        (guardedBlanks.length ? ` (${guardedBlanks.length} guarded blanks)` : ""),
    );
  }
}

// ---- summary ---------------------------------------------------------------
console.log("");
console.log(
  `formula cache: ${totalFormulaCells} formula cell(s) across ${xlsxFiles.length} workbook(s); ` +
    `${totalGuardedBlanks} guarded blank(s) treated as intentionally empty; ` +
    `${problems.length} workbook(s) with problems`,
);

const failed = missingFiles.length > 0 || problems.length > 0;
if (failed) {
  console.error(`FAIL — ${problems.length} workbook(s) with problems, ${missingFiles.length} missing file(s).`);
  process.exit(1);
}
console.log("PASS — 0 file missing, 0 formula cell without a usable cached value.");
