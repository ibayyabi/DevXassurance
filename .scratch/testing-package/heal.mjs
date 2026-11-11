#!/usr/bin/env node
// Self-healing loop: reads report/report.json, dispatches omp headless on
// failed tests (never on blocked), re-runs the affected test, escalates the
// model after repeated failure, and appends a healing log.
//
// Usage: node .scratch/testing-package/heal.mjs [--max-attempts=3]
//
// Healing policy (binding, mirrors README.md):
//   - fix test/harness/product bugs at the root cause
//   - NEVER loosen validators, prompts, or expected values to force a pass
//   - parser changes must keep the full integration suite + corpus sweeps green
//   - no network, no .env reads, no database
import { execFileSync } from "node:child_process";
import { writeFileSync, appendFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "../..");
const REPORT = join(HERE, "report/report.json");
const LOG = join(HERE, "report/healing-log.md");
const args = process.argv.slice(2);
const maxAttempts = Number(args.find((arg) => arg.startsWith("--max-attempts="))?.slice(14) ?? 3);
const EXECUTOR = ["--model", "gpt-6-luna", "--thinking", "xhigh"];
const ESCALATION = ["--model", "gpt-6.1-terra", "--thinking", "high"];

const RULES = `You are healing ONE failing test in the XAssurance repo (${REPO}). Binding rules:
1. Fix the ROOT CAUSE. Allowed: bug in the test module (.scratch/testing-package/tests/*), bug in the shared helpers (.scratch/testing-package/helpers.mjs), a genuine parser/product bug (worker/src/**).
2. NEVER loosen validators, worker prompts, or expected values just to make the test pass. Never edit expected numbers to match wrong output.
3. If you change worker/ code you MUST then run: node --test tests/integration/*.test.mjs (must be fully green) and npx tsc --noEmit -p tsconfig.json. If a corpus-affecting rule changed, also run the fixture sweep: SWEEP_OUT=.local-evaluation/final-testing/corpus-sweep node .scratch/opencode-go-experiment/final-corpus-sweep.mjs (408 progress + 248 milestone must hold).
4. No network, no .env files, no database. Keep changes minimal and idiomatic to the surrounding code.
5. Report what you changed and why in one short paragraph at the end.`;

function runOmp(promptFile, modelArgs) {
  const args = [
    "-p", `@${promptFile}`,
    ...modelArgs,
    "--no-session", "--max-time", "900", "--cwd", REPO,
  ];
  const output = execFileSync("omp", args, { encoding: "utf8", timeout: 15 * 60_000, cwd: REPO });
  return output;
}

function runRunner(only) {
  try {
    const output = execFileSync("node", [join(HERE, "runner.mjs"), `--only=${only}`], {
      encoding: "utf8", timeout: 20 * 60_000, cwd: REPO,
    });
    return { ok: true, output };
  } catch (error) {
    return { ok: false, output: error.stdout ?? String(error) };
  }
}

async function main() {
  if (!existsSync(REPORT)) {
    console.error("no report/report.json — run runner.mjs first");
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(REPORT, "utf8"));
  const failures = report.results.filter((result) => result.status === "fail");
  const byTest = new Map();
  for (const failure of failures) {
    const bucket = byTest.get(failure.test) ?? new Map();
    bucket.set(failure.id, failure);
    byTest.set(failure.test, bucket);
  }
  if (!byTest.size) {
    console.log("nothing to heal: no failed tests (blocked tests are reported, never auto-healed)");
    process.exit(0);
  }
  if (!existsSync(LOG)) {
    appendFileSync(LOG, `# Healing log\n\nStarted ${new Date().toISOString()}\n`);
  }
  let healed = 0;
  let blocked = 0;
  for (const [testId, failuresById] of byTest) {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const modelArgs = attempt <= 2 ? EXECUTOR : ESCALATION;
      const modelLabel = attempt <= 2 ? "gpt-6-luna xhigh" : "gpt-6.1-terra high";
      const promptFile = join(HERE, "report", `heal-prompt-${testId}-${attempt}.md`);
      const failureText = [...failuresById.values()]
        .map((failure) => `- ${failure.id} (${failure.doc}, ${failure.layer})\n  expected: ${failure.expected}\n  actual: ${String(failure.actual).slice(0, 1500)}`)
        .join("\n");
      writeFileSync(promptFile, `${RULES}\n\n## Failing test: ${testId} (attempt ${attempt}, executor ${modelLabel})\n\n${failureText}\n\nRead the failing module in .scratch/testing-package/tests/ and the helpers before changing anything. Fix it now.\n`);
      appendFileSync(LOG, `\n## ${testId} — attempt ${attempt} (${modelLabel})\n`);
      let ompOutput = "";
      try {
        ompOutput = runOmp(promptFile, modelArgs);
        appendFileSync(LOG, `omp output (tail): ${ompOutput.slice(-800)}\n`);
      } catch (error) {
        ompOutput = String(error.stdout ?? error);
        appendFileSync(LOG, `omp FAILED: ${ompOutput.slice(-800)}\n`);
      }
      const rerun = runRunner(testId);
      const rerunReport = JSON.parse(existsSync(REPORT) ? readFileSync(REPORT, "utf8") : "{}");
      const stillFailing = (rerunReport.results ?? []).filter((result) => result.status === "fail" && result.test === testId);
      if (rerun.ok && stillFailing.length === 0) {
        appendFileSync(LOG, `RESULT: healed ✅\n`);
        healed += 1;
        break;
      }
      appendFileSync(LOG, `RESULT: still failing (${stillFailing.length} assertions)\n`);
      // refresh failure details for the next attempt
      for (const result of stillFailing) failuresById.set(result.id, result);
      if (attempt === maxAttempts) {
        appendFileSync(LOG, `RESULT: ESCALATION EXHAUSTED — left failing for the report ⛔\n`);
        blocked += 1;
      }
    }
  }
  console.log(`healing done: ${healed} healed, ${blocked} exhausted`);
  // Full-package rerun for the final consolidated report. Exit 1 = failures
  // remain; exit 2 = only honest blocked findings remain (acceptable).
  try {
    const finalOutput = execFileSync("node", [join(HERE, "runner.mjs")], {
      encoding: "utf8", timeout: 30 * 60_000, cwd: REPO,
    });
    console.log(finalOutput.trim().split("\n").pop());
  } catch (error) {
    const stdout = String(error.stdout ?? "");
    const summary = stdout.trim().split("\n").find((line) => line.startsWith("results:"));
    if (String(error.status) === "2") {
      console.log(summary ?? "runner exit 2: only blocked findings remain");
    } else {
      console.log(summary ?? "runner still failing");
      console.log("see report/report.md for the remaining failures");
    }
  }
  console.log("final consolidated re-run complete — see report/report.md");
}

await main();
