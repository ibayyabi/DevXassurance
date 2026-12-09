import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function load(path) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", code)(
    (id) => {
      throw new Error(`Unexpected runtime dependency: ${id}`);
    },
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const { formatReportPeriod, localizeReportPeriod, reportSnapshotDateLabel } = load(
  "src/features/reports/lib/snapshot.ts",
);

test("report periods localize for Indonesian UI and fall back when snapshot cutoff is missing", () => {
  assert.equal(formatReportPeriod("2026-10-30"), "October 2026");
  assert.equal(localizeReportPeriod("October 2026"), "Oktober 2026");
  assert.equal(localizeReportPeriod("2026-10-30"), "Oktober 2026");
  assert.equal(reportSnapshotDateLabel(null, "October 2026"), "Oktober 2026");
  assert.equal(reportSnapshotDateLabel(null, null), "tidak tercatat");
  assert.equal(reportSnapshotDateLabel("2026-10-30", "October 2026"), "30 Okt 2026");
});
