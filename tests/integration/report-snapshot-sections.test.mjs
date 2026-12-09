import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import JSZip from "jszip";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import {
  buildReportSections,
  formatReportPercent,
  formatReportVariance,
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
  assert.match(build.sections.project_health, /Anggaran - Kritis: Overrun/);
  assert.match(build.sections.project_health, /Jadwal - Sesuai Rencana: On schedule/);
  assert.match(build.sections.project_health, /Risiko - Perlu Perhatian: Open risk/);
});

test("empty sections are limitations, never risk or action clearance", () => {
  const build = buildReportSections(
    snapshot({ values: [], gaps: [{ domain: "budget", reason: "No baseline for the period" }], actions: [] }),
    options,
  );
  // An empty critical list must not read as "there is no risk".
  assert.match(build.sections.critical_risks, /Belum ada kondisi kritis yang dapat disimpulkan/);
  assert.match(build.sections.critical_risks, /tidak membuktikan bahwa risiko kritis tidak ada/);
  assert.match(build.sections.recommended_actions, /Belum ada tindak lanjut yang tercatat/);
  assert.doesNotMatch(build.sections.recommended_actions, /not required|tidak diperlukan/i);
  assert.match(build.sections.key_findings, /Keterbatasan - Anggaran:/);
  assert.match(build.sections.project_health, /Keterbatasan bukti pada snapshot ini:/);
  // Raw validator English never reaches the Indonesian draft.
  assert.doesNotMatch(build.sections.project_health, /No baseline for the period/);
});

test("a draft names the snapshot and cut-off it was built from", () => {
  const build = buildReportSections(snapshot(), options);
  assert.match(build.sections.project_health, /Periode pelaporan: Oktober 2026 \(cut-off 2026-10-16\)/);
  assert.match(build.sections.project_health, /Jumlah dokumen bukti: 2 berkas/);
  // Provenance identity is an appendix concern, not the executive condition.
  assert.doesNotMatch(build.sections.project_health, /Snapshot: attempt-1/);
  assert.match(
    buildReportSections(snapshot(), { ...options, detailLevel: "Detailed" }).sections.project_health,
    /Snapshot: attempt-1 \(versi attempt-1\)/,
  );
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
  assert.match(build.sections.key_findings, /Sumber Snapshot:/);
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
  assert.doesNotMatch(executive.sections.project_health, /Snapshot: attempt-1/);
  assert.match(detailed.sections.project_health, /Snapshot: attempt-1/);
});

test("only progress rows dated at the snapshot cut-off are reported", () => {
  const build = buildReportSections(snapshot({
    details: {
      milestones: [],
      progress: [
        { scopeLevel: "project", scopeLabel: null, asOfDate: "2026-10-16", planned: { percent: 60 }, actual: { percent: 61 }, variancePercentPoints: 1, condition: "on_track", ruleVersion: "v1", reason: null },
        { scopeLevel: "project", scopeLabel: null, asOfDate: "2026-11-16", planned: { percent: 71 }, actual: { percent: 72 }, variancePercentPoints: 1, condition: "on_track", ruleVersion: "v1", reason: null },
        { scopeLevel: "project", scopeLabel: null, asOfDate: "2026-09-16", planned: { percent: 81 }, actual: { percent: 82 }, variancePercentPoints: 1, condition: "on_track", ruleVersion: "v1", reason: null },
        { scopeLevel: "wbs", scopeLabel: "1.1", asOfDate: null, planned: { percent: 91 }, actual: { percent: 92 }, variancePercentPoints: 1, condition: "on_track", ruleVersion: "v1", reason: null },
        { scopeLevel: "wbs", scopeLabel: "   ", asOfDate: "2026-10-16", planned: { percent: 93 }, actual: { percent: 94 }, variancePercentPoints: 1, condition: "on_track", ruleVersion: "v1", reason: null },
        { scopeLevel: "wbs", scopeLabel: "Electrical", asOfDate: "2026-10-16", planned: { percent: 95 }, actual: { percent: 94 }, variancePercentPoints: -1, condition: "needs_attention", ruleVersion: "v1", reason: null },
      ],
      reportedRag: [],
      risks: [],
      unidentifiedRisks: [],
    },
  }), options);
  assert.match(build.sections.key_findings, /Proyek \(2026-10-16\): rencana 60%; realisasi 61%/);
  assert.match(build.sections.key_findings, /Electrical \(2026-10-16\): rencana 95%; realisasi 94%/);
  for (const stale of ["71%", "81%", "91%", "93%"]) {
    assert.doesNotMatch(build.sections.key_findings, new RegExp(stale));
  }

  const empty = buildReportSections(snapshot({
    details: {
      milestones: [],
      progress: [
        { scopeLevel: "project", scopeLabel: null, asOfDate: "2026-11-16", planned: { percent: 71 }, actual: { percent: 72 }, variancePercentPoints: 1, condition: "on_track", ruleVersion: "v1", reason: null },
      ],
      reportedRag: [],
      risks: [],
      unidentifiedRisks: [],
    },
  }), options);
  assert.match(empty.sections.key_findings, /Belum ada data progres tervalidasi untuk cut-off ini\./);
});

test("floating-point percent and variance render rounded, never raw IEEE-754 noise", () => {
  assert.equal(formatReportVariance(0.08000000000000007), "0.08 pp");
  assert.equal(formatReportVariance(2.2699999999999996), "2.27 pp");
  assert.equal(formatReportPercent(78.33333333333334), "78.33%");
  assert.equal(formatReportPercent(85), "85%");

  const build = buildReportSections(snapshot({
    details: {
      milestones: [],
      progress: [{
        scopeLevel: "project",
        scopeLabel: null,
        asOfDate: "2026-10-16",
        planned: { percent: 78.33333333333334 },
        actual: { percent: 78.25333333333333 },
        variancePercentPoints: 0.08000000000000007,
        condition: "on_track",
        ruleVersion: "v1",
        reason: null,
      }],
      reportedRag: [],
      risks: [],
      unidentifiedRisks: [],
    },
  }), options);
  assert.match(build.sections.key_findings, /selisih 0\.08 pp/);
  assert.match(build.sections.key_findings, /rencana 78\.33%/);
  assert.doesNotMatch(build.sections.key_findings, /0\.08000000000000007|78\.33333333333334/);
});

test("a Critical register risk is stated even when no domain is assessed critical", () => {
  const build = buildReportSections(snapshot({
    details: {
      milestones: [],
      progress: [],
      reportedRag: [],
      risks: [
        {
          canonicalId: "R-002",
          changeType: "present",
          current: { name: "Permit delay", status: "Open", ratingLabel: "High", sourceRef: { documentTitle: "SB05 risk register" } },
        },
        {
          canonicalId: "R-001",
          changeType: "new",
          current: { name: "Delivery delay", status: "Open", ratingLabel: "Critical", sourceRef: { documentTitle: "SB05 risk register" } },
        },
      ],
      unidentifiedRisks: [],
    },
  }), options);
  assert.match(build.sections.critical_risks, /register risiko mencatat 1 risiko berperingkat Kritis/);
  assert.doesNotMatch(build.sections.critical_risks, /Belum ada kondisi kritis/);
  // Severity ordering: the Critical row leads the register list.
  assert.match(
    build.sections.critical_risks,
    /\[SB05 risk register\] R-001: Delivery delay[\s\S]+\[SB05 risk register\] R-002: Permit delay/,
  );
});

test("PDF and DOCX keep the pinned automatic findings, milestones, progress and risks", async () => {
  const constants = new URL("../../src/features/reports/lib/constants.ts", import.meta.url).href;
  const snapshotModule = new URL("../../src/features/reports/lib/snapshot.ts", import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = specifier === "@/features/reports/lib/constants"
        ? constants
        : specifier === "@/features/reports/lib/snapshot"
          ? snapshotModule
          : specifier;
      return nextResolve(resolved, context);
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
    assert.match(content, /Kondisi Proyek[\s\S]+Temuan Utama/);
    assert.match(content, /Periode pelaporan: Oktober 2026/);
    assert.match(content, /Handover sign-off: target tidak tercatat; realisasi\/proyeksi 2026-10-20/);
    assert.match(content, /Electrical \(2026-10-16\): rencana 85%; realisasi 0%; status Belum dinilai/);
    assert.match(content, /2026-10-16\): Amber/);
    assert.doesNotMatch(content, /Old status/);
    assert.equal((content.match(/\[SB0[1-6](?: risk register)?\] R-00[1-7]:/g) ?? []).length, 19);
    assert.deepEqual(
      new Set([...content.matchAll(/\[(SB0[1-6])(?: risk register)?\] R-001:/g)].map((match) => match[1])),
      new Set(["SB01", "SB02", "SB03", "SB04", "SB05", "SB06"]),
    );
    assert.match(content, /\[SB05 risk register\] R-001: Delivery delay; status: Open; peringkat: Critical/);
  }
  assert.match(docx, /Lampiran Ringkasan Bukti/);
  assert.match(docx, /Dokumen snapshot/);
  assert.match(pdfText.join(" ").replace(/\s+/g, " "), /Laporan Pemantauan & Jaminan Mutu Proyek/);
});
