import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  classifyPortfolioHealth,
  deriveProjectPortfolioCondition,
  formatPortfolioDate,
  formatPortfolioPeriod,
  getPortfolioHealthPresentation,
  localizePortfolioHeadline,
  portfolioDomainConditionMeta,
  portfolioDomainLabels,
  summarizeDomainConditions,
  summarizePortfolioCounts,
} from "../../src/features/projects/lib/portfolio.ts";

const read = (path) => readFileSync(path, "utf8");

test("summarizeDomainConditions respects critical > needs_attention > more_evidence_required > on_track", () => {
  assert.deepEqual(summarizeDomainConditions([]), {
    condition: null,
    headline: null,
  });

  assert.deepEqual(
    summarizeDomainConditions([
      { domain: "budget", condition: "more_evidence_required", headline: "Need baseline" },
      { domain: "schedule", condition: "needs_attention", headline: "Slip 5 days" },
      { domain: "risk", condition: "critical", headline: "Critical risk open" },
    ]),
    { condition: "critical", headline: "Critical risk open" },
  );

  assert.deepEqual(
    summarizeDomainConditions([
      { domain: "budget", condition: "on_track", headline: "Within budget" },
      { domain: "schedule", condition: "needs_attention", headline: "Slip 5 days" },
      { domain: "risk", condition: "more_evidence_required", headline: "Risk gap" },
    ]),
    { condition: "needs_attention", headline: "Slip 5 days" },
  );

  assert.deepEqual(
    summarizeDomainConditions([
      { domain: "budget", condition: "on_track", headline: "Within budget" },
      { domain: "schedule", condition: "more_evidence_required", headline: "Schedule gap" },
    ]),
    { condition: "more_evidence_required", headline: "Schedule gap" },
  );

  assert.deepEqual(
    summarizeDomainConditions([
      { domain: "budget", condition: "on_track", headline: "Within budget" },
      { domain: "schedule", condition: "on_track", headline: "On schedule" },
      { domain: "risk", condition: "on_track", headline: "Risks controlled" },
    ]),
    { condition: "on_track", headline: "Within budget" },
  );
});

test("deriveProjectPortfolioCondition prioritizes automatic snapshot on same or newer cutoff and falls back safely", () => {
  // Same cutoff: automatic snapshot wins over manual review
  const sameCutoff = deriveProjectPortfolioCondition({
    fallbackHealthStatus: null,
    fallbackUpdatedAt: "2026-10-01T00:00:00Z",
    latestSnapshot: {
      cutoff: "2026-10-16",
      status: "partial",
      publishedAt: "2026-10-17T08:00:00Z",
      findings: [
        { domain: "budget", condition: "on_track", headline: "Anggaran terkendali" },
        { domain: "schedule", condition: "needs_attention", headline: "Schedule comparison needs more evidence" },
      ],
    },
    latestReview: {
      reportingPeriod: "2026-10",
      status: "completed",
      updatedAt: "2026-10-12T08:00:00Z",
      hasPublishedSuccess: true,
      findings: [{ domain: "budget", condition: "critical", headline: "Manual review critical" }],
    },
  });

  assert.equal(sameCutoff.healthStatus, "needs_attention");
  assert.equal(sameCutoff.reportingPeriod, "2026-10-16");
  assert.equal(sameCutoff.snapshotStatus, "partial");
  assert.equal(sameCutoff.updatedAt, "2026-10-17T08:00:00Z");
  assert.equal(sameCutoff.domainFindings.length, 2);

  // Newer manual review wins over older snapshot
  const newerReview = deriveProjectPortfolioCondition({
    fallbackHealthStatus: null,
    fallbackUpdatedAt: null,
    latestSnapshot: {
      cutoff: "2026-09-30",
      status: "complete",
      publishedAt: "2026-10-01T08:00:00Z",
      findings: [{ domain: "budget", condition: "on_track", headline: "Old snapshot" }],
    },
    latestReview: {
      reportingPeriod: "2026-10",
      status: "completed",
      updatedAt: "2026-10-20T08:00:00Z",
      hasPublishedSuccess: true,
      findings: [{ domain: "risk", condition: "critical", headline: "Risiko kritis terbaru" }],
    },
  });

  assert.equal(newerReview.healthStatus, "critical");
  assert.equal(newerReview.reportingPeriod, "2026-10");
  assert.equal(newerReview.snapshotStatus, null);
  assert.equal(newerReview.assuranceHeadline, "Risiko kritis terbaru");

  // Failed snapshot with no findings does not invent healthy status or numbers
  const failedSnapshot = deriveProjectPortfolioCondition({
    fallbackHealthStatus: null,
    fallbackUpdatedAt: "2026-10-18T00:00:00Z",
    latestSnapshot: {
      cutoff: "2026-10-16",
      status: "failed",
      publishedAt: null,
      findings: [],
    },
    latestReview: {
      reportingPeriod: "2026-10",
      status: "analysis_failed",
      updatedAt: "2026-10-15T00:00:00Z",
      hasPublishedSuccess: false,
      findings: [{ domain: "budget", condition: "on_track", headline: "Ignored failed review" }],
    },
  });

  assert.equal(failedSnapshot.healthStatus, "more_evidence_required");
  assert.equal(failedSnapshot.assuranceHeadline, "Asesmen otomatis gagal diproses");
  assert.equal(failedSnapshot.snapshotStatus, "failed");
  assert.deepEqual(failedSnapshot.domainFindings, []);

  // Empty state never fabricates on_track or invented numbers
  const emptyState = deriveProjectPortfolioCondition({
    fallbackHealthStatus: null,
    fallbackUpdatedAt: null,
    latestSnapshot: null,
    latestReview: null,
  });

  assert.deepEqual(emptyState, {
    healthStatus: null,
    assuranceHeadline: null,
    reportingPeriod: null,
    updatedAt: null,
    snapshotStatus: null,
    domainFindings: [],
  });
});

test("summarizePortfolioCounts and presentation helpers cover all buckets in Indonesian", () => {
  const counts = summarizePortfolioCounts([
    { healthStatus: "critical" },
    { healthStatus: "needs_attention" },
    { healthStatus: "amber" },
    { healthStatus: "on_track" },
    { healthStatus: "more_evidence_required" },
    { healthStatus: null },
  ]);

  assert.deepEqual(counts, {
    total: 6,
    critical: 1,
    attention: 2,
    onTrack: 1,
    incomplete: 2,
  });
  assert.equal(counts.critical + counts.attention + counts.onTrack + counts.incomplete, counts.total);

  assert.equal(classifyPortfolioHealth("red"), "critical");
  assert.equal(classifyPortfolioHealth("warning"), "attention");
  assert.equal(classifyPortfolioHealth("healthy"), "onTrack");
  assert.equal(classifyPortfolioHealth(null), "incomplete");

  assert.deepEqual(getPortfolioHealthPresentation("critical"), {
    label: "Kritis",
    tone: "critical",
  });
  assert.deepEqual(getPortfolioHealthPresentation("needs_attention"), {
    label: "Perlu perhatian",
    tone: "warn",
  });
  assert.deepEqual(getPortfolioHealthPresentation("on_track"), {
    label: "Sesuai rencana",
    tone: "ok",
  });
  assert.deepEqual(getPortfolioHealthPresentation("more_evidence_required"), {
    label: "Bukti belum lengkap",
    tone: "neutral",
  });
  assert.deepEqual(getPortfolioHealthPresentation(null), {
    label: "Menunggu bukti",
    tone: "neutral",
  });

  assert.equal(portfolioDomainLabels.budget, "Anggaran");
  assert.equal(portfolioDomainLabels.schedule, "Jadwal");
  assert.equal(portfolioDomainLabels.risk, "Risiko");
  assert.equal(portfolioDomainConditionMeta.on_track.label, "Sesuai rencana");
  assert.equal(portfolioDomainConditionMeta.needs_attention.label, "Perlu perhatian");
  assert.equal(portfolioDomainConditionMeta.critical.label, "Kritis");
  assert.equal(
    portfolioDomainConditionMeta.more_evidence_required.label,
    "Perlu bukti tambahan",
  );
});

test("localizePortfolioHeadline, formatPortfolioPeriod, and formatPortfolioDate format deterministically", () => {
  assert.equal(
    localizePortfolioHeadline("Budget comparison needs an accepted cost baseline before scoring"),
    "Menunggu persetujuan acuan baseline biaya",
  );
  assert.equal(
    localizePortfolioHeadline("Schedule comparison needs more evidence on forecast"),
    "Proyeksi selesai belum dilaporkan pada laporan mingguan",
  );
  assert.equal(
    localizePortfolioHeadline("Risk condition needs current evidence"),
    "Cakupan register risiko belum lengkap",
  );
  assert.equal(
    localizePortfolioHeadline("No usable published evidence for this cut-off"),
    "Belum ada laporan berjalan untuk cut-off ini",
  );
  assert.equal(localizePortfolioHeadline("Keterangan khusus proyek"), "Keterangan khusus proyek");
  assert.equal(localizePortfolioHeadline(null), null);

  assert.equal(formatPortfolioPeriod("2026-10-16"), "16 Oktober 2026");
  assert.equal(formatPortfolioPeriod("2026-10"), "Oktober 2026");
  assert.equal(formatPortfolioPeriod(null), "");

  assert.equal(formatPortfolioDate(null), "Belum ada asesmen");
  assert.equal(formatPortfolioDate("not-a-date"), "Belum ada asesmen");
  assert.match(formatPortfolioDate("2026-10-16T08:00:00Z"), /2026/);
});

test("Track B files use Indonesian localization, automatic snapshot queries, and shared UI primitives", () => {
  const queries = read("src/features/projects/lib/queries.ts");
  const projectsPage = read("src/app/app/projects/page.tsx");
  const projectCard = read("src/features/projects/components/project-card.tsx");
  const deleteBtn = read("src/features/projects/components/delete-project-button.tsx");
  const membersPage = read("src/app/app/projects/[projectId]/members/page.tsx");
  const membersWorkspace = read("src/features/projects/components/project-members-workspace.tsx");
  const memberActions = read("src/features/projects/actions/member-actions.ts");

  assert.match(queries, /from public\.assurance_assessment_snapshots/);
  assert.match(queries, /superseded_at is null/);
  assert.match(queries, /deriveProjectPortfolioCondition/);
  assert.doesNotMatch(queries, /Assigned organization/);
  assert.doesNotMatch(queries, /supabase/i);

  assert.match(projectsPage, /XAssurance PMO/);
  assert.match(projectsPage, /Portofolio proyek/);
  assert.match(projectsPage, /Proyek mana yang perlu perhatian\?/);
  assert.match(projectsPage, /Bukti belum lengkap/);
  assert.match(projectsPage, /Buat proyek baru/);
  assert.doesNotMatch(projectsPage, /What needs your attention\?|No projects yet|Create a project|Open project/);

  assert.match(projectCard, /StatusPill/);
  assert.match(projectCard, /Buka proyek/);
  assert.match(projectCard, /Perlu pembaruan snapshot/);
  assert.doesNotMatch(projectCard, /Open project|No assessment yet|Evidence incomplete|Awaiting evidence/);

  assert.match(deleteBtn, /Hapus proyek/);
  assert.doesNotMatch(deleteBtn, /Delete "/);

  assert.match(membersPage, /PageHeader/);
  assert.match(membersPage, /Tim & anggota proyek/);
  assert.doesNotMatch(membersPage, /className="mb-5"/);

  assert.match(membersWorkspace, /SectionCard/);
  assert.match(membersWorkspace, /Notice/);
  assert.match(membersWorkspace, /nama@perusahaan\.com/);
  assert.match(membersWorkspace, /aria-label=\{`Peran untuk \$\{member\.email\}`\}/);

  assert.match(memberActions, /Masukkan email dan peran proyek yang valid\./);
  assert.match(memberActions, /berhasil ditambahkan sebagai anggota proyek\./);
  assert.doesNotMatch(memberActions, /Add an email and valid project role|Supabase auth user/);
});
