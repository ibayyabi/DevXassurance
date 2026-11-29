import assert from "node:assert/strict";
import test from "node:test";

import {
  costCurrencyWithCitedFormat,
  evaluateProjectBudget,
  normalizeCostAmount,
  normalizeCostCurrency,
  resolveCostCurrency,
  selectAcceptedCostBaseline,
  selectReportedEac,
} from "../../src/features/assurance/lib/cost-evidence.ts";

import { costObservationColumns, mapCostObservationRow } from "../../src/features/assurance/lib/cost-queries.ts";

function observation(overrides = {}) {
  return {
    id: "obs-1",
    documentId: "doc-current",
    documentTitle: "October finance report",
    measure: "eac",
    sourceValue: "USD 1,000,000",
    normalizedAmount: 1_000_000,
    currency: "USD",
    scopeLevel: "project",
    scopeLabel: null,
    periodLabel: "October 2026",
    asOfDate: "2026-10-31",
    statusLabel: null,
    evidenceChunkIndex: 3,
    excerpt: "Estimate at completion is USD 1,000,000 for the project total.",
    pageNumber: 4,
    sectionLabel: "Cost summary",
    sourceLocation: { sheetName: "Cost", rowStart: 12 },
    ...overrides,
  };
}

function baseline(overrides = {}) {
  return {
    id: "baseline-1",
    scopeLevel: "project",
    scopeLabel: null,
    amount: 1_000_000,
    currency: "USD",
    effectiveDate: "2026-01-01",
    state: "accepted",
    observationId: "obs-baseline",
    sourceDocumentId: "doc-baseline",
    approvalNote: null,
    approvedAt: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

function budget(overrides = {}) {
  return evaluateProjectBudget({
    baseline: baseline(),
    baselineObservation: observation({
      id: "obs-baseline",
      documentId: "doc-baseline",
      documentTitle: "Approved baseline v1",
      measure: "approved_baseline",
      sourceValue: "USD 1,000,000",
      excerpt: "Approved project budget USD 1,000,000.",
    }),
    eac: selectReportedEac([observation()]),
    separateMeasures: [],
    ...overrides,
  });
}

test("normalization reads unambiguous source values and refuses the rest", () => {
  assert.equal(normalizeCostAmount("USD 1,250,000.00"), 1_250_000);
  assert.equal(normalizeCostAmount("Rp 1.250.000"), 1_250_000);
  assert.equal(normalizeCostAmount("Rp. 1.250.000"), 1_250_000);
  assert.equal(normalizeCostAmount("IDR 1.250.000,50"), 1_250_000.5);
  // Excel scientific-notation amounts (real procurement workbooks render
  // literal HPS values this way) expand to their plain decimal form.
  assert.equal(normalizeCostAmount("3.8E7"), 38_000_000);
  assert.equal(normalizeCostAmount("1.0767E7"), 10_767_000);
  assert.equal(normalizeCostAmount("1,0767E7"), 10_767_000);
  assert.equal(normalizeCostAmount("-2.5E3"), -2_500);
  assert.equal(normalizeCostAmount("2.5E-3"), 0.0025);
  assert.equal(normalizeCostAmount("1.2.3E7"), null);
  assert.equal(normalizeCostAmount("1,2 juta"), null);
  assert.equal(normalizeCostCurrency("Approved budget of USD 980,000"), "USD");
  assert.equal(normalizeCostCurrency("Rp. 1.250.000"), "IDR");
  assert.equal(normalizeCostCurrency("Rp 1.250.000"), "IDR");
  assert.equal(normalizeCostAmount("EAC: 500 | Currency: USD"), 500);
  assert.equal(normalizeCostCurrency("EAC: 500 | Currency: USD"), "USD");
  assert.equal(normalizeCostCurrency("EAC: 500 | Currency: USD | Legacy currency: IDR"), null);
  assert.equal(
    normalizeCostCurrency("Approved baseline amount: 100 | Reporting currency: USD | Legacy currency: IDR"),
    null,
  );
  assert.equal(normalizeCostCurrency("100 | Reporting currency: USD"), null);

  // A scale word, an ambiguous symbol, and an inconsistent layout stay unread.
  assert.equal(normalizeCostAmount("USD 1.2 million"), null);
  assert.equal(normalizeCostAmount("12.34.567"), null);
  assert.equal(normalizeCostCurrency("$1,000"), null);
  assert.equal(normalizeCostCurrency("¥1,000"), null);
  assert.equal(normalizeCostCurrency("JPY 1,000"), "JPY");
  assert.equal(normalizeCostCurrency("CNY 1,000"), "CNY");
  assert.equal(normalizeCostCurrency("Total EAC is 1,250,000"), null);
});

test("reads IDR amounts and Excel accounting annotations from Smart Building workbooks", () => {
  // Perhitungan…, Estimasi Rincian Pembagian!D5 (Nilai Kontrak).
  const contractFormat = '_("Rp."* #,##0_);_("Rp."* \\(#,##0\\);_("Rp."* "-"??_);_(@_)';
  const contract = `Nilai Kontrak: 6.802375321E9 [number format: ${contractFormat}] [raw value: 6.802375321E9; number format: ${contractFormat}]`;
  assert.equal(normalizeCostAmount(contract), 6_802_375_321);
  assert.equal(normalizeCostCurrency(contract), "IDR");

  // Pengajuan…, Master Hardware!L4 and Q2 (OOXML stored values/styles).
  const localeFormat = '_-[$Rp-421]* #,##0.00_-;\\-[$Rp-421]* #,##0.00_-;_-[$Rp-421]* "-"??_-;_-@';
  const quotedFormat = '_-"Rp"* #,##0_-;\\-"Rp"* #,##0_-;_-"Rp"* "-"??_-;_-@';
  for (const [value, format, amount] of [
    ["1.0767E7", localeFormat, 10_767_000],
    ["461769.0", quotedFormat, 461_769],
  ]) {
    const cell = `${value} [number format: ${format}]`;
    assert.equal(normalizeCostCurrency(cell), "IDR");
    assert.equal(normalizeCostAmount(cell), amount);
  }
  assert.equal(normalizeCostCurrency("Rp. 6.802375321E9"), "IDR");
  assert.equal(normalizeCostAmount("IDR 6.802375321E9"), 6_802_375_321);
  assert.equal(normalizeCostAmount("9E9999999"), null);
  assert.equal(normalizeCostCurrency(`USD 100 [number format: ${contractFormat}]`), null);
  assert.equal(normalizeCostCurrency(`100 or 200 [number format: ${contractFormat}]`), null);
});

test("currency resolution separates silence from conflict before a cited format", () => {
  // `absent` means the wording names no currency at all, so a cited worksheet
  // format may still resolve it. A stated but unresolved currency is a
  // conflict: the format may not reinterpret it.
  assert.deepEqual(resolveCostCurrency("Total EAC is 1,250,000"), { kind: "absent" });
  assert.deepEqual(resolveCostCurrency("USD 1,250,000"), { kind: "resolved", code: "USD" });
  assert.deepEqual(
    resolveCostCurrency("EAC: 500 | Currency: USD | Legacy currency: IDR"),
    { kind: "ambiguous" },
  );
  assert.deepEqual(resolveCostCurrency("$1,000"), { kind: "ambiguous" });
  assert.deepEqual(resolveCostCurrency("100 or 200"), { kind: "ambiguous" });

  // The cited format fills only silence, agrees with a named currency, and
  // never breaks a tie or overrules a contradiction.
  assert.equal(
    costCurrencyWithCitedFormat(resolveCostCurrency("Approved baseline amount: 1,250,000"), "IDR"),
    "IDR",
  );
  assert.equal(costCurrencyWithCitedFormat(resolveCostCurrency("USD 1,250,000"), "USD"), "USD");
  assert.equal(costCurrencyWithCitedFormat(resolveCostCurrency("USD 1,250,000"), "IDR"), null);
  assert.equal(
    costCurrencyWithCitedFormat(
      resolveCostCurrency("EAC: 500 | Currency: USD | Legacy currency: IDR"),
      "IDR",
    ),
    null,
  );
});


test("cost observation query returns persisted scope source provenance", () => {
  const row = mapCostObservationRow({
    id: "observation-1",
    document_id: "document-1",
    measure: "eac",
    source_value: "IDR 100",
    normalized_amount: 100,
    currency: "IDR",
    scope_level: "wbs",
    scope_label: "Alarm Kebencanaan",
    scope_source_id: "subject-value",
    scope_provenance: [
      {
        kind: "declared_subject_key",
        source_id: "subject-key",
        sheet_name: "Project Info",
        cell_reference: "A5",
        excerpt: "Subsystem / Scope",
      },
      {
        kind: "declared_subject",
        source_id: "subject-value",
        sheet_name: "Project Info",
        cell_reference: "B5",
        excerpt: "Alarm Kebencanaan",
      },
      {
        kind: "sheet_title",
        source_id: "weekly-title",
        sheet_name: "Weekly Report",
        cell_reference: "A1",
        excerpt: "Weekly progress report - Alarm Kebencanaan",
      },
    ],
    wbs_code: null,
    wbs_parent_code: null,
    wbs_name: null,
    scope_description: null,
    period_label: "W4",
    as_of_date: "2026-10-09",
    status_label: null,
    evidence_chunk_index: 0,
    excerpt: "EAC: IDR 100",
    page_number: null,
    section_label: null,
    source_location: null,
    documents: { title: "Weekly Report" },
  });
  assert.match(costObservationColumns, /c\.scope_source_id, c\.scope_provenance/);
  assert.equal(row.scopeSourceId, "subject-value");
  assert.deepEqual(
    row.scopeProvenance.map(({ kind, sourceId, sheetName, cellReference, excerpt }) =>
      [kind, sourceId, sheetName, cellReference, excerpt],
    ),
    [
      ["declared_subject_key", "subject-key", "Project Info", "A5", "Subsystem / Scope"],
      ["declared_subject", "subject-value", "Project Info", "B5", "Alarm Kebencanaan"],
      ["sheet_title", "weekly-title", "Weekly Report", "A1", "Weekly progress report - Alarm Kebencanaan"],
    ],
  );
});
test("only an accepted baseline effective by the reviewed period is selected", () => {
  const selected = selectAcceptedCostBaseline(
    [
      baseline({ id: "old", effectiveDate: "2026-01-01" }),
      baseline({ id: "newer", effectiveDate: "2026-06-01" }),
      baseline({ id: "future", effectiveDate: "2026-12-01" }),
      baseline({ id: "replaced", effectiveDate: "2026-07-01", state: "superseded" }),
    ],
    { asOf: "2026-10-31" },
  );

  assert.equal(selected.id, "newer");
  assert.equal(selectAcceptedCostBaseline([], { asOf: "2026-10-31" }), null);
  assert.equal(
    selectAcceptedCostBaseline([baseline({ state: "superseded" })], { asOf: "2026-10-31" }),
    null,
  );
});

test("a reported EAC is read only from EAC observations, and conflicts stay unresolved", () => {
  assert.equal(
    selectReportedEac([
      observation({ measure: "actual_to_date", normalizedAmount: 400_000 }),
      observation({ measure: "committed", normalizedAmount: 700_000 }),
    ]).state,
    "missing",
  );

  const reported = selectReportedEac([observation()]);
  assert.equal(reported.state, "reported");
  assert.equal(reported.amount, 1_000_000);

  assert.equal(
    selectReportedEac([observation(), observation({ id: "obs-2", normalizedAmount: 1_100_000 })])
      .state,
    "conflicting",
  );

  // An unreadable amount is not a comparable EAC.
  assert.equal(
    selectReportedEac([observation({ normalizedAmount: null, currency: null })]).state,
    "missing",
  );
});

test("missing EAC is an evidence gap and never compares against actual cost", () => {
  const finding = budget({
    eac: selectReportedEac([]),
    separateMeasures: [
      observation({
        id: "obs-actual",
        measure: "actual_to_date",
        sourceValue: "USD 1,400,000",
        normalizedAmount: 1_400_000,
      }),
    ],
  });

  assert.equal(finding.condition, "more_evidence_required");
  assert.equal(finding.variance.reason, "eac_not_reported");
  assert.equal(finding.currentValue, null);
  assert.match(finding.explanation, /Actual and committed costs are not a substitute/);
  assert.match(finding.explanation, /Kept separate, not compared/);
});

test("an unaccepted baseline keeps Budget unready whatever the document claims", () => {
  const finding = budget({ baseline: null, baselineObservation: null });

  assert.equal(finding.condition, "more_evidence_required");
  assert.equal(finding.variance.reason, "baseline_not_accepted");
  assert.match(finding.explanation, /approved label does not activate a baseline/);
});

test("conflicting reported EACs stay unready rather than picking one", () => {
  const finding = budget({
    eac: selectReportedEac([
      observation(),
      observation({ id: "obs-2", normalizedAmount: 1_100_000 }),
    ]),
  });

  assert.equal(finding.condition, "more_evidence_required");
  assert.equal(finding.variance.reason, "eac_conflicting");
});

test("differing currencies are preserved and marked not comparable, without conversion", () => {
  const finding = budget({
    eac: selectReportedEac([
      observation({ sourceValue: "IDR 1.000.000", currency: "IDR", normalizedAmount: 1_000_000 }),
    ]),
  });

  assert.equal(finding.condition, "more_evidence_required");
  assert.equal(finding.variance.comparable, false);
  assert.equal(finding.variance.reason, "currency_mismatch");
  assert.equal(finding.baselineValue.currency, "USD");
  assert.equal(finding.currentValue.currency, "IDR");
  assert.equal(finding.variance.percent, undefined);
});

test("a non-positive accepted baseline cannot produce a percentage variance", () => {
  const finding = budget({ baseline: baseline({ amount: 0 }) });

  assert.equal(finding.condition, "more_evidence_required");
  assert.equal(finding.variance.reason, "baseline_not_positive");
});

test("budget thresholds are deterministic at 0%, 5%, and above 5%", () => {
  const at = (amount) =>
    budget({ eac: selectReportedEac([observation({ normalizedAmount: amount })]) }).condition;

  assert.equal(at(1_000_000), "on_track");
  assert.equal(at(999_999), "on_track");
  assert.equal(at(1_000_001), "needs_attention");
  assert.equal(at(1_050_000), "needs_attention");
  assert.equal(at(1_050_001), "critical");
});

test("a comparable budget finding cites both sources with their exact locations", () => {
  const finding = budget();

  assert.equal(finding.condition, "on_track");
  assert.equal(finding.variance.comparable, true);
  assert.equal(finding.variance.percent, 0);
  assert.deepEqual(
    finding.sourceExcerpts.map((source) => [source.role, source.documentId, source.pageNumber]),
    [
      ["baseline", "doc-baseline", 4],
      ["current", "doc-current", 4],
    ],
  );
  assert.deepEqual(finding.sourceExcerpts[1].sourceLocation, { sheetName: "Cost", rowStart: 12 });
  assert.equal(finding.currentValue.source_value, "USD 1,000,000");
  assert.equal(finding.baselineValue.effective_date, "2026-01-01");
});
