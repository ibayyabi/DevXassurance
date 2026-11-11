#!/usr/bin/env node
// Offline test-package orchestrator: runs T0–T5 modules in order, aggregates
// structured results, and writes report/report.json + report/report.md.
// Usage: node .scratch/testing-package/runner.mjs [--only=T1-cost,T4-honesty] [--json-out=PATH]
import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadModules,
  createResults,
  FIXTURE_CORPUS,
  REAL_CORPUS,
  GENERATIONALITY_CORPUS,
  MULTIFORMAT_CORPUS,
  readDocument,
  repoPath,
  relPath,
} from "./helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = join(HERE, "report");
const args = process.argv.slice(2);
const only = (() => {
  const raw = args.find((arg) => arg.startsWith("--only="))?.slice(7)?.split(",").filter(Boolean) ?? null;
  return raw && raw.length ? raw : null;
})();
const jsonOut = args.find((arg) => arg.startsWith("--json-out="))?.slice(11) ?? null;

function listTestModules() {
  return readdirSync(join(HERE, "tests"))
    .filter((name) => /^t\d-.*\.mjs$/.test(name))
    .sort()
    .map((name) => join(HERE, "tests", name));
}

async function main() {
  mkdirSync(REPORT_DIR, { recursive: true });
  const modules = await loadModules();
  const results = createResults();
  const startedAt = new Date().toISOString();
  const moduleSummaries = [];

  const ctx = {
    modules,
    add: (result) => results.add(result),
    parse: async (file) => {
      const parsed = await modules.parseDocumentBuffer(basename(file), readDocument(file));
      return parsed;
    },
    repoPath,
    relPath,
    corpus: { FIXTURE_CORPUS, REAL_CORPUS, GENERATIONALITY_CORPUS, MULTIFORMAT_CORPUS, readDocument },
  };

  for (const modulePath of listTestModules()) {
    const test = (await import(modulePath)).default;
    if (only && !only.includes(test.id)) continue;
    const testStart = Date.now();
    try {
      await test.run(ctx);
      moduleSummaries.push({ id: test.id, status: "ran", ms: Date.now() - testStart });
    } catch (error) {
      results.add({
        id: `${test.id}.crashed`,
        test: test.id,
        domain: test.domain,
        layer: "harness",
        status: "fail",
        fixable: "test",
        expected: "test module completes without throwing",
        actual: String(error?.stack ?? error),
        doc: "-",
      });
      moduleSummaries.push({ id: test.id, status: "crashed", ms: Date.now() - testStart, error: String(error) });
    }
  }

  const counts = { pass: 0, fail: 0, blocked: 0 };
  for (const result of results.results) counts[result.status] = (counts[result.status] ?? 0) + 1;
  const report = {
    kind: "xassurance-core-testing-package",
    phase: "offline",
    startedAt,
    finishedAt: new Date().toISOString(),
    counts,
    allPassed: counts.fail === 0 && counts.blocked === 0 && results.results.length > 0,
    moduleSummaries,
    results: results.results,
  };
  const jsonPath = jsonOut ?? join(REPORT_DIR, "report.json");
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(REPORT_DIR, "report.md"), renderMarkdown(report));
  console.log(`results: ${counts.pass} pass / ${counts.fail} fail / ${counts.blocked} blocked -> ${relPath(jsonPath)}`);
  if (!report.allPassed) process.exit(counts.fail > 0 ? 1 : 2);
}

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# XAssurance core testing package — ${report.phase}`);
  lines.push("");
  lines.push(`Started ${report.startedAt} · finished ${report.finishedAt}`);
  lines.push("");
  lines.push(`**${report.counts.pass} pass · ${report.counts.fail} fail · ${report.counts.blocked} blocked** — ${report.allPassed ? "ALL GREEN" : "NOT GREEN"}`);
  lines.push("");
  const matrix = new Map();
  for (const result of report.results) {
    const key = `${result.domain} × ${result.layer}`;
    const bucket = matrix.get(key) ?? { pass: 0, fail: 0, blocked: 0 };
    bucket[result.status] += 1;
    matrix.set(key, bucket);
  }
  lines.push("| domain × layer | pass | fail | blocked |");
  lines.push("|---|---|---|---|");
  for (const [key, bucket] of [...matrix.entries()].sort()) {
    lines.push(`| ${key} | ${bucket.pass} | ${bucket.fail} | ${bucket.blocked} |`);
  }
  lines.push("");
  const byTest = new Map();
  for (const result of report.results) {
    const bucket = byTest.get(result.test) ?? [];
    bucket.push(result);
    byTest.set(result.test, bucket);
  }
  for (const [test, bucket] of [...byTest.entries()].sort()) {
    const failed = bucket.filter((result) => result.status !== "pass");
    lines.push(`## ${test}`);
    lines.push("");
    for (const result of bucket) {
      const icon = result.status === "pass" ? "✅" : result.status === "blocked" ? "⛔" : "❌";
      lines.push(`- ${icon} **${result.id}** (${result.doc}; ${result.layer}) — ${result.status}${result.fixable && result.status !== "pass" ? ` [fixable: ${result.fixable}]` : ""}`);
      if (result.status !== "pass") {
        if (result.expected) lines.push(`  - expected: ${result.expected}`);
        if (result.actual) lines.push(`  - actual: ${String(result.actual).slice(0, 600)}`);
      } else if (result.details && Object.keys(result.details).length) {
        lines.push(`  - evidence: ${JSON.stringify(result.details).slice(0, 400)}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

await main();
