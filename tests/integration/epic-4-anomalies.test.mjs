import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(path, "utf8");

const {
  ANOMALIES_PAGE_SIZE,
  anomalyCategoryLabels,
  anomalySeverityLabels,
  anomalySeverityTones,
  anomalyStatusLabels,
  filterAndSortAnomalies,
  formatAbsenceType,
  formatAnomalyStatus,
  formatImpactRating,
  severityRank,
} = await import("../../src/features/anomalies/lib/constants.ts");

test("anomaly migration defines anomaly, audit, source action link, and RLS contracts", () => {
  const migration = read("supabase/migrations/202606080005_anomaly_management.sql");

  assert.match(migration, /create table public\.anomalies/);
  assert.match(migration, /create table public\.audit_events/);
  assert.match(migration, /source_anomaly_id/);
  assert.match(migration, /missing_field/);
  assert.match(migration, /evidence_absence_type/);
  assert.match(migration, /false_positive/);
  assert.match(migration, /is_project_member\(project_id\)/);
  assert.match(migration, /can_upload_project_evidence\(project_id\)/);
});

test("worker anomaly rules cover missing accountability and signal governance gaps", () => {
  const rules = read("worker/src/rules/anomaly-rules.ts");

  for (const field of ["owner", "dueDate", "status", "escalationPath"]) {
    assert.match(rules, new RegExp(field));
  }

  for (const signal of [
    "Delay without escalation",
    "Cost variance without explanation",
    "Overdue issue without action",
    "Missing approval evidence",
    "Missing review evidence",
  ]) {
    assert.match(rules, new RegExp(signal));
  }

  assert.match(rules, /not_found_in_evidence/);
  assert.match(rules, /confirmed_missing/);
});

test("anomaly workspace supports filters, severity sort, details, and management action forms", () => {
  const page = read("src/app/app/projects/[projectId]/anomalies/page.tsx");
  const component = read("src/features/anomalies/components/anomaly-workspace.tsx");
  const constants = read("src/features/anomalies/lib/constants.ts");
  const actions = read("src/features/anomalies/actions/anomaly-actions.ts");

  assert.match(page, /AnomalyWorkspace/);
  for (const category of ["cost", "schedule", "risk", "governance", "scope"]) {
    assert.match(constants, new RegExp(`"${category}"`));
  }
  assert.match(component, /severityRank/);
  assert.match(component, /createManagementAction/);
  assert.match(component, /markAnomalyFalsePositive/);
  assert.match(component, /markAnomalyReviewed/);
  assert.match(actions, /anomaly_false_positive/);
  assert.match(actions, /management_action_created/);
  assert.match(actions, /audit_events/);
});

test("severity maps to its own pill tone instead of a hardcoded critical tone", () => {
  assert.deepEqual(anomalySeverityTones, {
    critical: "critical",
    high: "warn",
    medium: "neutral",
    low: "neutral",
  });
});

test("anomaly labels and formatters read in Indonesian", () => {
  assert.deepEqual(anomalyCategoryLabels, {
    all: "Semua",
    cost: "Anggaran",
    schedule: "Jadwal",
    risk: "Risiko",
    governance: "Tata kelola",
    scope: "Lingkup",
    accountability: "Akuntabilitas",
  });

  assert.deepEqual(anomalySeverityLabels, {
    all: "Semua keparahan",
    critical: "Kritis",
    high: "Tinggi",
    medium: "Sedang",
    low: "Rendah",
  });

  assert.deepEqual(anomalyStatusLabels, {
    all: "Semua status",
    open: "Terbuka",
    reviewed: "Sudah ditinjau",
    action_created: "Tindakan dibuat",
    false_positive: "Positif palsu",
    dismissed: "Diabaikan",
  });

  assert.equal(formatAnomalyStatus("action_created"), "Tindakan dibuat");
  assert.equal(formatAnomalyStatus("false_positive"), "Positif palsu");
  assert.equal(formatAnomalyStatus("unmapped_state"), "unmapped_state");

  assert.equal(formatImpactRating(null), "Belum dinilai");
  assert.equal(formatImpactRating(undefined), "Belum dinilai");
  assert.equal(formatImpactRating("   "), "Belum dinilai");
  assert.equal(formatImpactRating("CRITICAL"), "Kritis");
  assert.equal(formatImpactRating("Very High"), "Kritis");
  assert.equal(formatImpactRating("sangat tinggi"), "Kritis");
  assert.equal(formatImpactRating("high"), "Tinggi");
  assert.equal(formatImpactRating("Moderate"), "Sedang");
  assert.equal(formatImpactRating("rendah"), "Rendah");
  assert.equal(formatImpactRating(" Tertunda "), "Tertunda");

  assert.equal(formatAbsenceType("not_found_in_evidence"), "Tidak ditemukan pada bukti");
  assert.equal(formatAbsenceType("confirmed_missing"), "Dikonfirmasi tidak ada");
  assert.equal(formatAbsenceType("not_applicable"), "Tidak berlaku");
});

test("filterAndSortAnomalies filters, sorts by severity, and pages in chunks", () => {
  const categories = ["cost", "schedule", "risk", "governance", "scope", "accountability"];
  const severities = ["critical", "high", "medium", "low"];
  const statuses = ["open", "reviewed", "action_created", "false_positive", "dismissed"];
  const items = Array.from({ length: 120 }, (_, index) => ({
    id: `anomaly-${index}`,
    category: categories[index % categories.length],
    severity: severities[index % severities.length],
    status: statuses[index % statuses.length],
    title: `Anomali ${index}`,
    affectedItem: index % 3 === 0 ? "Pemilik belum tercatat" : "Lingkup WBS 4.2",
    explanation: index % 5 === 0 ? "Penjelasan khusus" : "",
  }));

  const all = filterAndSortAnomalies(items, {
    category: "all",
    severity: "all",
    status: "all",
    query: "",
  });
  assert.equal(all.length, 120);
  for (let index = 1; index < all.length; index += 1) {
    assert.ok(
      severityRank[all[index - 1].severity] >= severityRank[all[index].severity],
      `severity order broken at ${index}`,
    );
  }
  assert.equal(items[0].id, "anomaly-0", "input order must not be mutated");

  const byCategory = filterAndSortAnomalies(items, {
    category: "risk",
    severity: "all",
    status: "all",
    query: "",
  });
  assert.equal(byCategory.length, 20);
  assert.ok(byCategory.every((item) => item.category === "risk"));

  const bySeverity = filterAndSortAnomalies(items, {
    category: "all",
    severity: "high",
    status: "all",
    query: "",
  });
  assert.equal(bySeverity.length, 30);
  assert.ok(bySeverity.every((item) => item.severity === "high"));

  const byStatus = filterAndSortAnomalies(items, {
    category: "all",
    severity: "all",
    status: "open",
    query: "",
  });
  assert.equal(byStatus.length, 24);

  const byAffectedItem = filterAndSortAnomalies(items, {
    category: "all",
    severity: "all",
    status: "all",
    query: "PEMILIK",
  });
  assert.equal(byAffectedItem.length, 40);
  assert.ok(byAffectedItem.every((item) => item.affectedItem.includes("Pemilik")));

  const byExplanation = filterAndSortAnomalies(items, {
    category: "all",
    severity: "all",
    status: "all",
    query: "penjelasan",
  });
  assert.equal(byExplanation.length, 24);

  const combined = filterAndSortAnomalies(items, {
    category: "cost",
    severity: "critical",
    status: "open",
    query: "",
  });
  assert.ok(
    combined.every(
      (item) =>
        item.category === "cost" && item.severity === "critical" && item.status === "open",
    ),
  );

  assert.equal(ANOMALIES_PAGE_SIZE, 20);
  assert.equal(all.slice(0, ANOMALIES_PAGE_SIZE).length, 20);
});

test("anomaly workspace renders localized severity and paged rows", () => {
  const component = read("src/features/anomalies/components/anomaly-workspace.tsx");

  assert.doesNotMatch(component, /tone="critical"/);
  for (const token of [
    "anomalySeverityTones",
    "formatAnomalyStatus",
    "formatImpactRating",
    "formatAbsenceType",
    "filterAndSortAnomalies",
    "ANOMALIES_PAGE_SIZE",
    "Muat lebih banyak",
    "aria-pressed",
  ]) {
    assert.ok(component.includes(token), `workspace should use ${token}`);
  }
  assert.match(component, /visibleAnomalies\.slice\(0, visibleCount\)/);
  assert.ok(component.includes("key={anomaly.id}"));
  for (const field of ["projectId", "anomalyId", "title", "ownerName", "dueDate", "priority"]) {
    assert.match(component, new RegExp(`name="${field}"`));
  }
});

test("anomalies page uses the shared page header without route-level spacing hacks", () => {
  const page = read("src/app/app/projects/[projectId]/anomalies/page.tsx");

  assert.match(page, /PageHeader/);
  assert.match(page, /mx-auto w-full max-w-\[1400px\] space-y-4/);
  assert.match(page, /Pemantauan pengecualian/);
  assert.match(page, /initialSelectedId/);
  assert.doesNotMatch(page, /className="mb-5"/);
});
