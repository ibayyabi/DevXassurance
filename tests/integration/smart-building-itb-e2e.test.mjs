import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { loadWorkerModules } from "./helpers/worker-modules.mjs";
import { parsePromptSourceReferences } from "./helpers/prompt-references.mjs";

const require = createRequire(import.meta.url);
const resolve = (relative) => fileURLToPath(new URL(relative, import.meta.url));

function loadTsModule(path, dependencies = {}) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", code)(
    (id) => {
      if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
      return dependencies[id];
    },
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const { parseDocumentBuffer, extractDocumentGroups } = await loadWorkerModules();
const analysis = loadTsModule(resolve("../../src/features/assurance/lib/analysis.ts"));
const costEvidence = loadTsModule(resolve("../../src/features/assurance/lib/cost-evidence.ts"));
const costQueries = loadTsModule(resolve("../../src/features/assurance/lib/cost-queries.ts"));
const wbsComparison = loadTsModule(resolve("../../src/features/assurance/lib/wbs-comparison.ts"), {
  "./cost-evidence": costEvidence,
});
const progressRagDefaults = loadTsModule(resolve("../../src/features/assurance/lib/progress-rag-defaults.ts"));
const scheduleComparison = loadTsModule(resolve("../../src/features/assurance/lib/schedule-comparison.ts"), {
  "./analysis": analysis,
  "./wbs-comparison": wbsComparison,
  "./progress-rag-defaults": progressRagDefaults,
});
const riskComparison = loadTsModule(resolve("../../src/features/assurance/lib/risk-comparison.ts"));
const reviewPeriod = loadTsModule(resolve("../../src/features/assurance/lib/review-period.ts"));
const analysisPipeline = loadTsModule(resolve("../../src/features/assurance/lib/analysis-pipeline.ts"), {
  "./analysis": analysis,
  "./cost-evidence": costEvidence,
  "./cost-queries": costQueries,
  "./risk-comparison": riskComparison,
  "./schedule-comparison": scheduleComparison,
  "./wbs-comparison": wbsComparison,
  "./review-period": reviewPeriod,
  "@/lib/db/pool": { query: async () => [], queryOne: async () => null, callRpc: async () => null },
});

const FIXTURE_ROOT = resolve("../../demo-evidence-fixtures/smart-building-itb");
const expected = JSON.parse(readFileSync(`${FIXTURE_ROOT}/expected-results.json`, "utf8"));

const DIMENSIONS = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"];

function toArrayBuffer(buffer) {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function emptyLlmFetchMock(costResponder = null) {
  const jsonResponse = (obj) =>
    new Response(JSON.stringify({ message: { content: JSON.stringify(obj) } }), { status: 200 });
  return async (_url, init = {}) => {
    const prompt = JSON.parse(String(init.body)).messages?.[1]?.content ?? "";
    const refs = parsePromptSourceReferences(prompt);
    const firstId = refs[0]?.source_id ?? "c0s0";
    if (prompt.startsWith("Create a concise")) {
      return jsonResponse({ summary_text: "- ok", confidence: 0.5, source_indexes: [0] });
    }
    if (prompt.startsWith("Classify")) {
      return jsonResponse({
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.9,
          classification_reason: "fixture",
          source_id: firstId,
        },
        quality_warning: null,
      });
    }
    if (prompt.includes("narrative assurance signals")) {
      return jsonResponse({
        facts: [],
        summary: {
          summary_text: "Fixture extraction.",
          confidence: 0.8,
          quality_warning: null,
          sources: [{ source_id: firstId }],
        },
        health_snapshots: DIMENSIONS.map((dimension) => ({
          dimension,
          score: null,
          status: "insufficient_evidence",
          evidence_coverage: null,
          status_text: "none",
          source_summary: "none",
          snapshot_date: null,
          source_id: null,
        })),
        alerts: [],
        actions: [],
        group_metadata_suggestions: {
          suggested_document_date: null,
          detected_reporting_period: null,
          suggested_workstream: null,
          source_id: null,
        },
      });
    }
    const cost_observations = costResponder ? costResponder(refs, prompt) : [];
    return jsonResponse({
      cost_observations,
      assurance_observations: {
        milestones: [],
        progress: [],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  };
}

async function withMockOllama(fn, costResponder = null) {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = emptyLlmFetchMock(costResponder);
  process.env.XASS_LLM_PROVIDER = "ollama";
  process.env.OLLAMA_BASE_URL = "http://smart-building-itb.invalid";
  process.env.OLLAMA_MODEL = "e2e-test";
  try {
    return await fn();
  } finally {
    globalThis.fetch = savedFetch;
    delete process.env.XASS_LLM_PROVIDER;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.OLLAMA_MODEL;
  }
}

async function extractWorkbook(relativePath, documentId) {
  const buf = readFileSync(`${FIXTURE_ROOT}/${relativePath}`);
  const ab = toArrayBuffer(buf);
  const fileName = relativePath.split("/").pop();
  const parsed = await parseDocumentBuffer(fileName, ab);
  assert.equal(parsed.ok, true, `${relativePath}: ${parsed.ok ? "" : parsed.errorMessage}`);
  const store = {
    rows: new Map(),
    async loadGroups() {
      return [];
    },
    async saveGroup(row) {
      this.rows.set(row.groupKey, row);
    },
  };
  const result = await extractDocumentGroups(
    {
      jobId: `job-${documentId}`,
      projectId: "proj-itb",
      documentId,
      fileName,
      title: fileName,
    },
    parsed.chunks,
    parsed.parserMetadata,
    store,
  );
  assert.equal(result.ok, true, `${relativePath}: ${result.ok ? "" : result.errorMessage}`);
  return { parsed, extraction: result.extraction, contentHash: sha256Hex(buf) };
}

function toAssuranceSource(documentId, role, title, extracted) {
  const { extraction, contentHash } = extracted;
  const rows = [];
  let idx = 0;
  for (const row of extraction.assurance_observations.progress) {
    rows.push({
      id: `${documentId}-p-${idx++}`,
      domain: "progress",
      observation_type: "progress",
      observation: row,
      evidence_chunk_index: row.evidence_chunk_index,
      excerpt: row.excerpt,
      page_number: null,
      section_label: row.source_location?.sheetName ?? null,
      source_location: row.source_location ?? null,
    });
  }
  for (const row of extraction.assurance_observations.milestones) {
    rows.push({
      id: `${documentId}-m-${idx++}`,
      domain: "schedule",
      observation_type: "milestone",
      observation: row,
      evidence_chunk_index: row.evidence_chunk_index,
      excerpt: row.excerpt,
      page_number: null,
      section_label: row.source_location?.sheetName ?? null,
      source_location: row.source_location ?? null,
    });
  }
  for (const row of extraction.assurance_observations.risk_snapshots) {
    rows.push({
      id: `${documentId}-r-${idx++}`,
      domain: "risk",
      observation_type: "risk_snapshot",
      observation: row,
      evidence_chunk_index: row.evidence_chunk_index,
      excerpt: row.excerpt,
      page_number: null,
      section_label: row.source_location?.sheetName ?? null,
      source_location: row.source_location ?? null,
    });
  }
  return {
    document_id: documentId,
    role,
    title,
    source_version: {
      content_hash: contentHash,
      parser_version: extraction.parser_version,
      contract_version: extraction.assurance_observation_contract_version,
    },
    cost_observations: extraction.cost_observations,
    assurance_observations: rows,
    assurance_observation_coverage: extraction.assurance_observation_coverage,
  };
}

const ragToCondition = {
  Green: "on_track",
  Amber: "needs_attention",
  Red: "critical",
};

const sessionSourcesByWeek = new Map();

test("Smart Building ITB W4-W7: all 48 weekly workbooks extract progress, RAG, deltas, and risk coverage", async () => {
  const approvedRule = {
    rule_version: "pmo-rag-v1",
    thresholds: { amber_below_pp: -5, red_below_pp: -10 },
    approved_by: "reviewer-1",
    approved_at: "2026-10-09T08:00:00Z",
  };
  const previousActualByComponent = new Map();
  const cumulativeProgressObs = [];

  await withMockOllama(async () => {
    for (const session of expected.sessions) {
      const currentSources = [];
      for (const [compCode, spec] of Object.entries(session.components)) {
        const docId = `W${session.week}-${compCode}`;
        const extracted = await extractWorkbook(
          `sessions/${session.session}/${spec.report_file}`,
          docId,
        );
        const cov = Object.fromEntries(
          extracted.extraction.assurance_observation_coverage.map((c) => [c.domain, c.state]),
        );
        assert.equal(cov.progress, "processed", `${docId} progress coverage must be processed`);
        const expectedRisksInFile =
          session.risk_summary.new_this_week.filter((id) => id.includes(`-${compCode}-`)).length;
        assert.ok(
          cov.risk === "processed" || (expectedRisksInFile === 0 && cov.risk === "absent"),
          `${docId} risk coverage unexpected: ${cov.risk}`,
        );

        const weekPlanned = extracted.extraction.assurance_observations.progress.find(
          (row) => row.measure_kind === "planned" && row.as_of_date === session.cut_off,
        );
        const weekActual = extracted.extraction.assurance_observations.progress.find(
          (row) => row.measure_kind === "actual" && row.as_of_date === session.cut_off,
        );
        assert.ok(weekPlanned && weekActual, `${docId} must have planned & actual rows on ${session.cut_off}`);
        assert.equal(weekPlanned.scope_level, "wbs");
        assert.equal(weekActual.scope_level, "wbs");
        assert.ok(
          Math.abs(weekPlanned.percent - spec.planned_percent * 100) < 0.05,
          `${docId} planned ${weekPlanned.percent} vs expected ${spec.planned_percent * 100}`,
        );
        assert.ok(
          Math.abs(weekActual.percent - spec.actual_percent * 100) < 0.05,
          `${docId} actual ${weekActual.percent} vs expected ${spec.actual_percent * 100}`,
        );
        assert.equal(
          weekActual.source_rag_claim?.label,
          spec.rag,
          `${docId} deterministic source_rag_claim must equal ${spec.rag}`,
        );

        const src = toAssuranceSource(docId, "current", spec.report_file, extracted);
        currentSources.push(src);
      }
      sessionSourcesByWeek.set(`W${session.week}`, currentSources);

      const sessionReview = analysisPipeline.buildReviewExtraction(currentSources, []);
      const sessionCutoffProgress = sessionReview.extraction.progress.observations.filter(
        (obs) => obs.asOfDate === session.cut_off,
      );
      cumulativeProgressObs.push(...sessionCutoffProgress);

      const statuses = scheduleComparison.buildProgressComputedStatuses({
        observations: sessionReview.extraction.progress.observations,
        wbsMappings: [],
        cutoffDate: session.cut_off,
        rule: approvedRule,
      });
      const cutoffStatuses = statuses.filter(
        (row) => row.asOfDate === session.cut_off && row.scopeLevel === "wbs",
      );
      assert.equal(cutoffStatuses.length, 12, `W${session.week} must produce 12 computed progress statuses`);

      const comparison = scheduleComparison.buildProgressComparison({
        observations: cumulativeProgressObs,
        wbsMappings: [],
        cutoffDate: session.cut_off,
      });

      for (const src of currentSources) {
        const docTitle = src.title;
        const spec = Object.values(session.components).find((item) => item.report_file === docTitle);
        const matchedStatus = cutoffStatuses.find(
          (row) => row.actual?.sourceRef?.documentId === src.document_id,
        );
        assert.ok(matchedStatus, `W${session.week} ${docTitle} must match a computed status row`);
        assert.equal(
          matchedStatus.condition,
          ragToCondition[spec.rag],
          `W${session.week} ${docTitle} RAG ${matchedStatus.condition} vs expected ${spec.rag}`,
        );

        const actualScope = comparison.find(
          (entry) =>
            entry.measureKind === "actual" &&
            entry.scopeLabel === matchedStatus.scopeLabel,
        );
        assert.ok(actualScope?.current, `W${session.week} ${docTitle} must have current actual scope`);
        if (Number(session.week) !== 4) {
          const priorVal = previousActualByComponent.get(matchedStatus.scopeLabel);
          assert.ok(actualScope.prior !== null, `W${session.week} ${matchedStatus.scopeLabel} missing prior`);
          assert.ok(
            Math.abs(actualScope.deltaPercentPoints - (spec.actual_percent * 100 - priorVal)) < 0.1,
            `W${session.week} ${matchedStatus.scopeLabel} delta mismatch`,
          );
        }
        previousActualByComponent.set(matchedStatus.scopeLabel, spec.actual_percent * 100);
      }
    }
  });
});

test("Smart Building ITB baseline schedule: KEGIATAN extracts M1-M7, Komponen scope, and 1-day tasks", async () => {
  await withMockOllama(async () => {
    const extracted = await extractWorkbook("00_baseline/KEGIATAN SMART BUILDING.xlsx", "doc-kegiatan");
    const milestones = extracted.extraction.assurance_observations.milestones;
    assert.equal(milestones.length, 7, "all 7 baseline milestones M1-M7 extract deterministically");
    for (const expectedMilestone of expected.baseline.milestones) {
      const found = milestones.find(
        (m) => m.label === expectedMilestone.name && m.date === expectedMilestone.date,
      );
      assert.ok(found, `missing baseline milestone ${expectedMilestone.id}: ${expectedMilestone.name}`);
      assert.equal(found.scope_level, "project");
    }
    const wbsProgress = extracted.extraction.assurance_observations.progress.filter(
      (p) => p.scope_level === "wbs" && p.scope_label,
    );
    assert.ok(wbsProgress.length > 0, "Komponen cue proves WBS scopes on Task Register rows");

    // Verify 1-day task (Start == Finish, e.g. Task 89 on 2026-10-31) passes due-date
    // validation even when cited on a row whose Start and Finish are identical.
    const oneDayTaskRef = extracted.parsed.chunks
      .flatMap((c) => c.sourceReferences ?? [])
      .find(
        (r) =>
          !r.cell &&
          r.sourceLocation?.sheetName === "Task Register" &&
          r.text.includes("2026-10-31"),
      );
    assert.ok(oneDayTaskRef, "found 1-day Task Register row on 2026-10-31");
  });

  // Synthetic 1-day milestone due-date check through extractDocumentGroups + validateGroupExtraction
  const JSZip = require("jszip");
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Task Register" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Komponen</t></is></c><c r="B1" t="inlineStr"><is><t>Milestone</t></is></c><c r="C1" t="inlineStr"><is><t>Start</t></is></c><c r="D1" t="inlineStr"><is><t>Finish</t></is></c></row>` +
      `<row r="2"><c r="A2" t="inlineStr"><is><t>ALL COMPONENTS</t></is></c><c r="B2" t="inlineStr"><is><t>Checkpoint 60%</t></is></c><c r="C2" t="inlineStr"><is><t>2026-10-31</t></is></c><c r="D2" t="inlineStr"><is><t>2026-10-31</t></is></c></row>` +
      `</sheetData></worksheet>`,
  );
  const oneDayAb = toArrayBuffer(await zip.generateAsync({ type: "nodebuffer" }));
  const oneDayParsed = await parseDocumentBuffer("one-day.xlsx", oneDayAb);
  assert.equal(oneDayParsed.ok, true);
  await withMockOllama(async () => {
    const store = { rows: new Map(), async loadGroups() { return []; }, async saveGroup(r) { this.rows.set(r.groupKey, r); } };
    const ext = await extractDocumentGroups(
      { jobId: "one-day", projectId: "p", documentId: "one-day", fileName: "one-day.xlsx", title: "one-day" },
      oneDayParsed.chunks,
      oneDayParsed.parserMetadata,
      store,
    );
    assert.equal(ext.ok, true);
    const milestones = ext.extraction.assurance_observations.milestones;
    assert.ok(
      milestones.some((m) => m.label === "Checkpoint 60%" && m.date === "2026-10-31"),
      "1-day Start == Finish task extracts cleanly without false ambiguity error",
    );
  });
});

test("Smart Building ITB W4-W7 risks: 97 risks track new/closed/rating_changed and never double-count duplicates", () => {
  const allCounts = {};
  for (const [week, sources] of sessionSourcesByWeek.entries()) {
    const ext = analysisPipeline.buildReviewExtraction(sources, []);
    allCounts[week] = ext.extraction.riskItems.currentSnapshots.length;
  }
  assert.deepEqual(allCounts, { W4: 9, W5: 28, W6: 30, W7: 30 });
  const totalRisks = Object.values(allCounts).reduce((a, b) => a + b, 0);
  assert.equal(totalRisks, 97);

  const compareWeeks = (prevWeek, currWeek, prevCutoff, currCutoff) => {
    const prevSources = sessionSourcesByWeek.get(prevWeek);
    const currSources = sessionSourcesByWeek.get(currWeek);
    const currReview = analysisPipeline.buildReviewExtraction(currSources, []);
    const prevRisk = analysisPipeline.buildPreviousRiskSnapshot({
      current_cutoff: currCutoff,
      review: { id: `rev-${prevWeek}`, reporting_period: prevCutoff, cutoff_precision: "date", status: "findings_ready" },
      sources: prevSources,
      observation_decisions: [],
      gap_reason: null,
    });
    assert.equal(prevRisk.coverageComplete, true, `${prevWeek} risk coverageComplete`);
    assert.equal(prevRisk.cutoffComplete, true, `${prevWeek} risk cutoffComplete`);
    assert.equal(prevRisk.gapReason, null, `${prevWeek} gapReason`);
    const { comparison } = analysisPipeline.buildRiskSnapshotComparison(
      { risk_identity_mappings: [], risk_scale_mappings: [] },
      currReview.extraction,
      prevRisk,
      true,
    );
    return { comparison, currReview };
  };

  const w5 = compareWeeks("W4", "W5", "2026-10-09", "2026-10-16");
  assert.deepEqual(
    w5.comparison.items.filter((i) => i.changeType === "new").map((i) => i.canonicalId).sort(),
    expected.sessions[1].risk_summary.new_this_week.slice().sort(),
  );

  // Fail-closed regression check: incomplete or unprocessed prior risk coverage
  // must never pass buildPreviousRiskSnapshot cleanly.
  const incompleteW4Sources = sessionSourcesByWeek.get("W4").map((src, idx) =>
    idx === 0
      ? {
          ...src,
          assurance_observation_coverage: src.assurance_observation_coverage.map((c) =>
            c.domain === "risk" ? { ...c, state: "unprocessed", processed_groups: 0 } : c,
          ),
        }
      : src,
  );
  const incompletePrev = analysisPipeline.buildPreviousRiskSnapshot({
    current_cutoff: "2026-10-16",
    review: { id: "rev-W4-incomplete", reporting_period: "2026-10-09", cutoff_precision: "date", status: "findings_ready" },
    sources: incompleteW4Sources,
    observation_decisions: [],
    gap_reason: null,
  });
  assert.equal(incompletePrev.coverageComplete, false);
  assert.equal(incompletePrev.cutoffComplete, false);
  assert.equal(incompletePrev.gapReason, "prior_risk_coverage_incomplete");

  const partialAbsentW4Sources = sessionSourcesByWeek.get("W4").map((src, idx) =>
    idx === 0
      ? {
          ...src,
          assurance_observation_coverage: src.assurance_observation_coverage.map((c) =>
            c.domain === "risk"
              ? { ...c, state: "absent", total_groups: 5, processed_groups: 4 }
              : c,
          ),
        }
      : src,
  );
  const partialAbsentPrev = analysisPipeline.buildPreviousRiskSnapshot({
    current_cutoff: "2026-10-16",
    review: { id: "rev-W4-partial-absent", reporting_period: "2026-10-09", cutoff_precision: "date", status: "findings_ready" },
    sources: partialAbsentW4Sources,
    observation_decisions: [],
    gap_reason: null,
  });
  assert.equal(partialAbsentPrev.coverageComplete, false);
  assert.equal(partialAbsentPrev.cutoffComplete, false);
  assert.equal(partialAbsentPrev.gapReason, "prior_risk_coverage_incomplete");

  const w6 = compareWeeks("W5", "W6", "2026-10-16", "2026-10-23");
  assert.deepEqual(
    w6.comparison.items.filter((i) => i.changeType === "new").map((i) => i.canonicalId).sort(),
    expected.sessions[2].risk_summary.new_this_week.slice().sort(),
  );

  const w7 = compareWeeks("W6", "W7", "2026-10-23", "2026-10-30");
  assert.equal(w7.comparison.items.filter((i) => i.changeType === "new").length, 0);
  assert.deepEqual(
    w7.comparison.items.filter((i) => i.changeType === "closed").map((i) => i.canonicalId).sort(),
    expected.sessions[3].risk_summary.closed_this_week.slice().sort(),
  );
  assert.deepEqual(
    w7.comparison.items.filter((i) => i.changeType === "rating_changed").map((i) => i.canonicalId),
    expected.sessions[3].risk_summary.priority_changed_this_week,
  );
  const w7Assessment = analysisPipeline.buildRiskAssessment(
    w7.currReview.extraction,
    w7.comparison,
    w7.currReview.riskStatements,
    analysisPipeline.summarizeObservationCoverage(sessionSourcesByWeek.get("W7")).byRole,
    "2026-10-30",
  );
  assert.ok(w7Assessment.hasCurrentEvidence);

  // T6 #1 regression: identical high/critical risk ID in two separate documents
  // must be deduplicated in buildRiskAssessment rather than double-counted.
  const duplicateRiskObs = (docId, riskId) => ({
    document_id: docId,
    role: "current",
    title: `${docId}.xlsx`,
    source_version: { content_hash: "a".repeat(64), parser_version: "p", contract_version: "c" },
    cost_observations: [],
    assurance_observations: [{
      id: `${docId}-r1`,
      domain: "risk",
      observation_type: "risk_snapshot",
      observation: {
        risk_id: riskId,
        name: "Overlapping panel",
        description: "Overlapping panel",
        status: "Open",
        rating_label: "High",
        rating_value: null,
        scale_label: "Priority",
        owner: null,
        mitigation: null,
        as_of_date: "2026-10-30",
        raw_value: "Overlapping panel",
        excerpt: `ID: ${riskId} | Status: Open | Priority: High`,
      },
      evidence_chunk_index: 0,
      excerpt: `ID: ${riskId} | Status: Open | Priority: High`,
      page_number: null,
      section_label: "Issue Risk & Change",
      source_location: null,
    }],
    assurance_observation_coverage: ["budget", "schedule", "progress", "risk"].map((domain) => ({
      domain,
      state: "processed",
      total_groups: 1,
      processed_groups: 1,
      reason: null,
    })),
  });
  const dupSources = [duplicateRiskObs("doc-1", "R-SB01-001"), duplicateRiskObs("doc-2", "R-SB01-001")];
  const dupReview = analysisPipeline.buildReviewExtraction(dupSources, []);
  const dupComparison = riskComparison.buildRiskComparison({
    previousSnapshots: [],
    currentSnapshots: dupReview.extraction.riskItems.currentSnapshots,
    identityMappings: [],
    scaleMappings: [],
    previousCoverageComplete: false,
    previousCutoffComplete: false,
    currentCoverageComplete: true,
  });
  const dupAssessment = analysisPipeline.buildRiskAssessment(
    dupReview.extraction,
    dupComparison,
    dupReview.riskStatements,
    analysisPipeline.summarizeObservationCoverage(dupSources).byRole,
    "2026-10-30",
  );
  assert.equal(dupAssessment.openHighCount, 1);
  assert.equal(dupAssessment.highRisksMissingControl, 1);
});

test("Cost currency normalization (Rp format -> IDR) and cross-chunk SUM verification", async () => {
  assert.equal(costEvidence.currencyFromNumberFormat('_-[$Rp-421]* #,##0.00_-;\\-[$Rp-421]* #,##0.00_-;_-[$Rp-421]* "-"??_-;_-@'), "IDR");
  assert.equal(costEvidence.currencyFromNumberFormat('_-"Rp"* #,##0_-;\\-"Rp"* #,##0_-;_-"Rp"* "-"??_-;_-@'), "IDR");
  assert.equal(costEvidence.currencyFromNumberFormat('_("Rp."* #,##0_);_("Rp."* \\(#,##0\\);_("Rp."* "-"??_);_(@_)'), "IDR");
  assert.equal(costEvidence.currencyFromNumberFormat("[$USD] #,##0.00"), "USD");
  assert.equal(costEvidence.currencyFromNumberFormat("#,##0.00"), null);

  // Verify real fixture cost workbooks parse Rp number formats & formula metadata
  for (const [relPath, sheet, cellRef, expectedRaw] of [
    ["00_baseline/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx", "Master Hardware", "L33", "1375170793"],
    ["00_baseline/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx", "Estimasi Rincian Pembagian", "E10", "4250383389.3"],
    ["00_baseline/Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx", "Revised ADB Procurement Recap (", "H21", "20400000"],
  ]) {
    const buf = readFileSync(`${FIXTURE_ROOT}/${relPath}`);
    const parsed = await parseDocumentBuffer(relPath.split("/").pop(), toArrayBuffer(buf));
    assert.equal(parsed.ok, true);
    const cell = parsed.chunks
      .filter((c) => c.sourceLocation?.sheetName === sheet)
      .flatMap((c) => c.sourceReferences ?? [])
      .map((r) => r.cell)
      .find((c) => c?.cell === cellRef);
    assert.ok(cell, `${relPath} ${cellRef} must be parsed`);
    assert.equal(cell.rawValue, expectedRaw);
    if (cellRef !== "H21") {
      assert.equal(costEvidence.currencyFromNumberFormat(cell.numberFormat), "IDR");
    }
  }

  // Verify SUM(range) across multiple chunk groups + Rp numberFormat -> "IDR"
  // + formula verification passes cleanly without formula_cache_review_required.
  const JSZip = require("jszip");
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Cost" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<numFmts count="1"><numFmt numFmtId="164" formatCode="_-[$Rp-421]* #,##0_-"/></numFmts>` +
      `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
      `<fills count="1"><fill><patternFill patternType="none"/></fill></fills>` +
      `<borders count="1"><border/></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" applyNumberFormat="1" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>` +
      `</styleSheet>`,
  );
  const rowsXml = [];
  rowsXml.push(`<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Approved Baseline (RAB)</t></is></c></row>`);
  for (let i = 2; i <= 15; i++) {
    rowsXml.push(
      `<row r="${i}"><c r="A${i}" t="inlineStr"><is><t>${"Long specification description ".repeat(4)} item ${i}</t></is></c>` +
        `<c r="B${i}" s="1"><v>${i * 1000000}</v></c></row>`,
    );
  }
  const sumExpected = (14 * (2 + 15) * 1000000) / 2; // 119000000
  rowsXml.push(
    `<row r="16"><c r="A16" t="inlineStr"><is><t>Approved Baseline Total</t></is></c>` +
      `<c r="B16" s="1"><f>SUM(B2:B15)</f><v>${sumExpected}</v></c></row>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml.join("")}</sheetData></worksheet>`,
  );
  const costAb = toArrayBuffer(await zip.generateAsync({ type: "nodebuffer" }));
  const costParsed = await parseDocumentBuffer("rab-sum.xlsx", costAb);
  assert.equal(costParsed.ok, true);
  let extracted = null;
  await withMockOllama(
    async () => {
      const store = { rows: new Map(), async loadGroups() { return []; }, async saveGroup(r) { this.rows.set(r.groupKey, r); } };
      const res = await extractDocumentGroups(
        { jobId: "rab", projectId: "p", documentId: "rab", fileName: "rab-sum.xlsx", title: "rab-sum" },
        costParsed.chunks,
        costParsed.parserMetadata,
        store,
      );
      assert.equal(res.ok, true);
      extracted = res.extraction;
    },
    (refs) => {
      const ref = refs.find(
        (item) => item.source_location?.cellRangeStart === "B16" && item.source_location?.cellRangeEnd === "B16",
      );
      if (!ref) return [];
      return [{
        measure: "approved_baseline",
        source_value: String(sumExpected),
        scope_level: "project",
        scope_label: null,
        scope_source_id: null,
        period_label: null,
        as_of_date: null,
        status_label: "Approved",
        excerpt: ref.text,
        source_id: ref.source_id,
      }];
    },
  );
  assert.equal(extracted.cost_observations.length, 1);
  assert.equal(extracted.cost_observations[0].normalized_amount, sumExpected);
  assert.equal(extracted.cost_observations[0].currency, "IDR");
  assert.ok(
    !extracted.quality_warnings.some((w) => w.includes("formula_cache_review_required")),
    `verified SUM formula should publish cleanly without formula_cache_review_required: ${extracted.quality_warnings.join(" | ")}`,
  );
});
