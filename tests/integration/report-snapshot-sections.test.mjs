import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import JSZip from "jszip";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import {
  buildReportSections,
  snapshotFromManifest,
} from "../../src/features/reports/lib/snapshot.ts";

function snapshot(overrides = {}) {
  return {
    snapshotId: "attempt-1",
    reviewId: "review-1",
    cutoff: "2026-10-16",
    version: "attempt-1",
    reportingPeriod: "October 2026",
    publishedAt: "2026-10-17T00:00:00.000Z",
    evidenceCount: 2,
    values: [
      {
        domain: "budget",
        condition: "on_track",
        headline: "Reported EAC matches the approved baseline",
        explanation: "Variance is within the approved range.",
        confirmationState: "ai_extracted",
      },
    ],
    gaps: [{ domain: "risk", reason: "Risk log for the period was not published" }],
    actions: [],
    sources: [{ label: "Assessment snapshot", source: "assurance_reviews:review-1#attempt-1" }],
    ...overrides,
  };
}

const options = { audience: "PMO", detailLevel: "Standard" };

test("a draft never states a combined project condition", () => {
  const withEverythingCritical = snapshot({
    values: [
      { domain: "budget", condition: "critical", headline: "Overrun", explanation: "Above baseline", confirmationState: "ai_extracted" },
      { domain: "schedule", condition: "on_track", headline: "On schedule", explanation: "No delay", confirmationState: "ai_extracted" },
      { domain: "risk", condition: "needs_attention", headline: "Open risk", explanation: "Rising", confirmationState: "ai_extracted" },
    ],
    gaps: [],
  });
  const build = buildReportSections(withEverythingCritical, options);
  const everything = Object.values(build.sections).join("\n");
  assert.doesNotMatch(everything, /overall condition/i);
  assert.doesNotMatch(everything, /overall status/i);
  assert.match(build.sections.project_health, /Budget - Critical: Overrun/);
  assert.match(build.sections.project_health, /Schedule - On Track: On schedule/);
  assert.match(build.sections.project_health, /Risk - Needs Attention: Open risk/);
});

test("empty sections are limitations, never risk or action clearance", () => {
  const build = buildReportSections(
    snapshot({ values: [], gaps: [{ domain: "budget", reason: "No baseline for the period" }], actions: [] }),
    options,
  );
  // An empty critical list must not read as "there is no risk".
  assert.match(build.sections.critical_risks, /no critical condition is supported by the evidence/i);
  assert.match(build.sections.critical_risks, /does not establish that no critical risk exists/i);
  assert.match(build.sections.recommended_actions, /no action is recorded in this snapshot/i);
  assert.doesNotMatch(build.sections.recommended_actions, /not required|no action required/i);
  assert.match(build.sections.key_findings, /Gap - Budget: No baseline for the period/);
  assert.match(build.sections.project_health, /Evidence limitations in this snapshot:/);
});

test("a draft names the snapshot and cut-off it was built from", () => {
  const build = buildReportSections(snapshot(), options);
  assert.match(build.sections.project_health, /Reporting period: October 2026 \(cut-off 2026-10-16\)/);
  assert.match(build.sections.project_health, /Snapshot: attempt-1 \(version attempt-1\)/);
  assert.match(build.sections.project_health, /Evidence in this snapshot: 2 document\(s\)/);
  assert.deepEqual(build.counts, {
    snapshot_documents: 2,
    assessed_domains: 1,
    evidence_gaps: 1,
    critical_conditions: 0,
    actions: 0,
    confirmed_findings: 0,
  });
});

test("a stored draft re-derives from the manifest the database persisted", () => {
  const full = snapshot();
  const original = buildReportSections(full, options);
  // Shape of report_previews.snapshot_manifest: identity plus the raw rows,
  // written by assurance_report_operation, never supplied by a caller.
  const stored = {
    snapshotId: full.snapshotId,
    snapshotCutoff: full.cutoff,
    snapshotVersion: full.version,
    cutoffLabel: full.reportingPeriod,
    reviewId: full.reviewId,
    audience: options.audience,
    detailLevel: options.detailLevel,
    evidenceCount: full.evidenceCount,
    values: full.values,
    gaps: full.gaps,
    actions: full.actions,
    sources: full.sources,
  };
  const rehydrated = snapshotFromManifest(stored);
  assert.ok(rehydrated);
  const reread = buildReportSections(rehydrated, {
    audience: stored.audience,
    detailLevel: stored.detailLevel,
  });
  assert.deepEqual(reread.sections, original.sections);
  assert.equal(rehydrated.snapshotId, "attempt-1");
});

test("a detailed draft cites the concrete evidence version, not a table name", () => {
  const build = buildReportSections(
    snapshot({
      sources: [
        { label: "Assessment snapshot", source: "assurance_reviews:review-1#attempt-1" },
        {
          label: "Evidence document",
          source: "documents:doc-1",
          documentId: "doc-1",
          documentName: "baseline.pdf",
          evidenceRole: "baseline",
          contentHash: "c".repeat(64),
          parserVersion: "parser/1",
        },
      ],
    }),
    { audience: "PMO", detailLevel: "Detailed" },
  );
  assert.match(build.sections.key_findings, /baseline\.pdf \[baseline\] documents:doc-1/);
  assert.match(build.sections.key_findings, /cccccccccccc \(parser\/1\)/);
});

test("detail level changes verbosity without changing the pinned snapshot", () => {
  const full = snapshot();
  const executive = buildReportSections(full, { audience: "Sponsor", detailLevel: "Executive Summary" });
  const detailed = buildReportSections(full, { audience: "Sponsor", detailLevel: "Detailed" });
  assert.doesNotMatch(executive.sections.key_findings, /Variance is within the approved range/);
  assert.match(detailed.sections.key_findings, /Variance is within the approved range/);
  assert.match(detailed.sections.key_findings, /assurance_reviews:review-1#attempt-1/);
  assert.match(executive.sections.project_health, /Snapshot: attempt-1/);
  assert.match(detailed.sections.project_health, /Snapshot: attempt-1/);
});

test("PDF and DOCX keep the pinned automatic findings, milestones, progress and risks", async () => {
  const constants = new URL("../../src/features/reports/lib/constants.ts", import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(specifier === "@/features/reports/lib/constants" ? constants : specifier, context);
    },
  });
  const { renderReportDocx, renderReportPdf } = await import("../../src/features/reports/lib/render-report.ts")
    .finally(() => hook.deregister());
  const build = buildReportSections(snapshot({
    cutoff: "2026-10-16",
    details: {
      milestones: [{ canonicalLabel: "Handover sign-off", current: { date: "2026-10-20" }, condition: "more_evidence_required" }],
      progress: [{
        scopeLevel: "project", asOfDate: "2026-10-16", planned: { percent: 85 },
        actual: { percent: 0, sourceRef: { documentTitle: "Electrical" } },
        condition: "unassessed", reason: "no_approved_rule",
      }],
      reportedRag: [
        { scope_label: "Electrical", role: "current", as_of_date: "2026-10-16", rag_label: "Amber" },
        { scope_label: "Electrical", role: "current", as_of_date: "2026-10-08", rag_label: "Old status" },
      ],
      risks: [7, 3, 2, 2, 3, 2].flatMap((count, index) => {
        const packet = `SB0${index + 1}`;
        return Array.from({ length: count }, (_, row) => ({
          canonicalId: `R-00${row + 1}`,
          changeType: "present",
          current: {
            name: "Delivery delay",
            status: "Open",
            ratingLabel: packet === "SB05" && row === 0 ? "Critical" : "High",
            ...(packet === "SB05"
              ? { sourceRef: { documentTitle: "SB05 risk register" } }
              : { wbs: packet }),
          },
        }));
      }),
      unidentifiedRisks: [],
    },
  }), options);
  const input = {
    projectName: "Smart Building", reportType: "assurance_report", reportingPeriod: "October 2026",
    generatedAt: new Date("2026-10-16T12:00:00Z"),
    sections: { key_findings: build.sections.key_findings, ...build.sections },
    evidenceCounts: build.counts,
  };
  const zip = await JSZip.loadAsync(await renderReportDocx(input));
  const docx = await zip.file("word/document.xml").async("string");
  const pdf = await getDocument({ data: Uint8Array.from(await renderReportPdf(input)), useSystemFonts: true }).promise;
  const pdfText = [];
  try {
    for (let page = 1; page <= pdf.numPages; page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      pdfText.push(...content.items.map((item) => item.str ?? ""));
    }
  } finally {
    await pdf.destroy();
  }
  for (const content of [docx, pdfText.join(" ").replace(/\s+/g, " ")]) {
    assert.match(content, /Project Condition[\s\S]+Key Findings/);
    assert.match(content, /Handover sign-off: baseline not reported; current 2026-10-20/);
    assert.match(content, /Electrical \(2026-10-16\): planned 85%; actual 0%; computed Unassessed/);
    assert.match(content, /2026-10-16\): Amber/);
    assert.doesNotMatch(content, /Old status/);
    assert.equal((content.match(/\[SB0[1-6](?: risk register)?\] R-00[1-7]:/g) ?? []).length, 19);
    assert.deepEqual(
      new Set([...content.matchAll(/\[(SB0[1-6])(?: risk register)?\] R-001:/g)].map((match) => match[1])),
      new Set(["SB01", "SB02", "SB03", "SB04", "SB05", "SB06"]),
    );
    assert.match(content, /\[SB05 risk register\] R-001: Delivery delay; status: Open; rating: Critical/);
  }
});
