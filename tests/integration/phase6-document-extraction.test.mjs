import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { compileModuleGraph } from "./helpers/worker-modules.mjs";
import { parsePromptSourceReferences } from "./helpers/prompt-references.mjs";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const graphSource = (rel) => new URL(rel, import.meta.url).pathname;
const { compiled } = compileModuleGraph(graphSource("../../worker/src/jobs/process-document.ts"));
const findTarget = (suffix) => {
  for (const [sourcePath, entry] of compiled) {
    if (sourcePath.includes(suffix)) return entry.target;
  }
  throw new Error(`compiled module not found: ${suffix}`);
};
const jobModule = findTarget("process-document.ts");
const extractionModule = findTarget("document-extraction.ts");
let processDocumentJob;
let extractDocumentGroups;
let documentSuggestionUpdateFields;
try {
  ({ processDocumentJob } = await import(pathToFileURL(jobModule).href));
  ({ extractDocumentGroups, documentSuggestionUpdateFields } = await import(pathToFileURL(extractionModule).href));
} finally {
  for (const { target } of compiled.values()) {
    try { unlinkSync(target); } catch {}
  }
}

function asArrayBuffer(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function sourceDocument(prefix, count = 5) {
  return Array.from({ length: count }, (_, index) => {
    const metadata = index === 0
      ? "CLASSIFICATION progress_report DATE 2026-06-09 PERIOD 2026-06 WORKSTREAM Electrical ROLE current. "
      : "";
    return `${prefix}-CHUNK-${index} RISK ${metadata}${"delivery evidence detail ".repeat(130)}`;
  }).join("\n\n");
}

function documentContextFromPrompt(prompt) {
  const references = parsePromptSourceReferences(prompt);
  assert.ok(references.length, "the model request includes source references");
  return references;
}
function executiveSummaryContextFromPrompt(prompt) {
  const match = prompt.match(/^EXECUTIVE_SUMMARY_INPUT_JSON=(.+)$/m);
  assert.ok(match, "the model request includes executive summary candidates");
  return JSON.parse(match[1]);
}
function isExecutiveSummaryPrompt(prompt) {
  return prompt.startsWith("Create a concise whole-document assurance summary");
}


function validModelOutput(
  prompt,
  { invalidCitation = false, classificationConfidence = 0.84, suggestedDocumentType = "progress_report" } = {},
) {
  if (isExecutiveSummaryPrompt(prompt)) {
    const input = executiveSummaryContextFromPrompt(prompt);
    return {
      summary_text: "- The project status remains under review.",
      confidence: 0.8,
      source_indexes: input.sources.slice(0, 1).map((source) => source.source_index),
    };
  }

  const sources = documentContextFromPrompt(prompt);
  const source = sources[0];
  const citation = (reference) => ({ source_id: reference.source_id });
  const excerpt = source.text.slice(0, 120);
  if (prompt.startsWith("Classify the entire document")) {
    return {
      document_suggestions: {
        suggested_document_type: suggestedDocumentType,
        suggested_evidence_role: "current",
        classification_confidence: classificationConfidence,
        classification_reason: "The source identifies a progress report.",
        source_id: source.source_id,
      },
      quality_warning: null,
      facts: [{
        fact_type: "risk",
        extracted_text: excerpt,
        original_value: excerpt,
        confidence: 0.81,
        source_id: source.source_id,
      }],
    };
  }
  const sourceId = invalidCitation ? `${source.source_id}-missing` : source.source_id;
  const metadata = source.text.includes("CLASSIFICATION")
    ? {
        suggested_document_date: "2026-06-09",
        detected_reporting_period: "2026-06-01",
        suggested_workstream: "Electrical",
        source_id: sourceId,
      }
    : {
        suggested_document_date: null,
        detected_reporting_period: null,
        suggested_workstream: null,
        source_id: null,
      };
  const facts = [{
    fact_type: "risk",
    extracted_text: excerpt,
    original_value: excerpt,
    confidence: 0.81,
    source_id: sourceId,
  }];
  return {
    facts,
    summary: {
      summary_text: `Source group summary: ${excerpt}`,
      confidence: 0.79,
      quality_warning: null,
      sources: [citation(source)],
    },
    health_snapshots: [
      { dimension: "overall", score: null, status: "insufficient_evidence", evidence_coverage: 0, status_text: "No overall health evidence in this group.", source_summary: "No overall health evidence in this group.", snapshot_date: null, source_id: null },
      { dimension: "schedule", score: null, status: "insufficient_evidence", evidence_coverage: 0, status_text: "No schedule evidence in this group.", source_summary: "No schedule evidence in this group.", snapshot_date: null, source_id: null },
      { dimension: "cost", score: null, status: "insufficient_evidence", evidence_coverage: 0, status_text: "No cost evidence in this group.", source_summary: "No cost evidence in this group.", snapshot_date: null, source_id: null },
      { dimension: "risk", score: null, status: "insufficient_evidence", evidence_coverage: 0, status_text: "No risk status evidence in this group.", source_summary: "No risk status evidence in this group.", snapshot_date: null, source_id: null },
      { dimension: "governance", score: null, status: "insufficient_evidence", evidence_coverage: 0, status_text: "No governance evidence in this group.", source_summary: "No governance evidence in this group.", snapshot_date: null, source_id: null },
      { dimension: "audit_readiness", score: null, status: "insufficient_evidence", evidence_coverage: 0, status_text: "No audit evidence in this group.", source_summary: "No audit evidence in this group.", snapshot_date: null, source_id: null },
    ],
    alerts: [],
    actions: [],
    // Both group tasks receive the full object; the worker's group task is
    // decomposed into analysis + domain prompts over the same sources, and the
    // validator reads only the fields each task is asked for. Decomposition
    // behavior (a group whose analysis output lost its cost rows, for example)
    // is covered by dedicated decomposition tests.
    cost_observations: [],
    assurance_observations: {
      milestones: [],
      progress: [],
      risk_snapshots: [],
      risk_register_statements: [],
    },
    group_metadata_suggestions: metadata,
  };
}



function modelResponseContent(content) {
  return new Response(
    JSON.stringify({ message: { content } }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function modelResponse(value) {
  return modelResponseContent(JSON.stringify(value));
}

function memoryGroupStore() {
  const rows = new Map();
  return {
    rows,
    async loadGroups() {
      // Return the whole document cache to prove aggregation still filters exact current keys.
      return [...rows.values()];
    },
    async saveGroup(row) {
      const completedRowIsValid =
        row.status === "completed" &&
        row.result !== null &&
        typeof row.result === "object" &&
        !Array.isArray(row.result) &&
        row.lastError === null;
      const failedRowIsValid =
        row.status === "failed" &&
        row.result === null &&
        row.lastError !== null;
      if (!completedRowIsValid && !failedRowIsValid) {
        throw new Error("document_extraction_groups check constraint violated");
      }
      rows.set(row.groupKey, row);
    },
  };
}

async function withLocalOllama(fetchMock, run) {
  const envKeys = ["XASS_LLM_PROVIDER", "OLLAMA_BASE_URL", "OLLAMA_MODEL"];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const savedFetch = globalThis.fetch;
  process.env.XASS_LLM_PROVIDER = "ollama";
  process.env.OLLAMA_BASE_URL = "http://ollama.test";
  process.env.OLLAMA_MODEL = "test-model";
  globalThis.fetch = fetchMock;
  try {
    return await run();
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
}

function job(fileBuffer, overrides = {}) {
  return {
    jobId: "job-1",
    projectId: "project-1",
    documentId: "document-1",
    fileName: "progress-report.txt",
    title: "Progress Report",
    documentTypeHint: "project_plan",
    documentDateHint: "2026-06-01",
    reportingPeriodHint: "2026-06-01",
    workstreamHint: "Electrical",
    fileBuffer: asArrayBuffer(fileBuffer),
    ...overrides,
  };
}

test("bounded groups retry only failed work, reuse exact cached outputs, and keep global citations", async () => {
  const store = memoryGroupStore();
  const firstSource = sourceDocument("ORIGINAL");
  let calls = 0;
  let active = 0;
  let maximumActive = 0;
  let failIndexTwo = true;

  await withLocalOllama(async (_url, init) => {
    calls += 1;
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    const request = JSON.parse(init.body);
    assert.equal(request.options.temperature, 0);
    const prompt = request.messages[1].content;
    if (isExecutiveSummaryPrompt(prompt)) {
      await new Promise((resolve) => setTimeout(resolve, 4));
      active -= 1;
      return modelResponse(validModelOutput(prompt));
    }
    const groupChunks = documentContextFromPrompt(prompt);
    await new Promise((resolve) => setTimeout(resolve, 4));
    active -= 1;
    return modelResponse(validModelOutput(prompt, {
      invalidCitation: failIndexTwo && groupChunks[0].chunk_index === 2,
    }));
  }, async () => {
    const partial = await processDocumentJob(job(firstSource), store);
    assert.equal(partial.status, "completed", `${partial.errorCode}: ${partial.errorMessage}`);
    assert.equal(partial.processing_status, "needs_review");
    assert.match(partial.processing_error, /facts\[0\].*excluded/i);
    assert.equal(calls, 9);
    assert.ok(maximumActive <= 2);
    // Every group keeps its validated rows; the one that lost a fact to a
    // rejection stays retryable through its checkpointed warnings.
    const coldRows = [...store.rows.values()];
    assert.equal(coldRows.filter((row) => row.status === "completed").length, 3);
    assert.equal(coldRows.filter((row) => row.status === "failed").length, 0);
    assert.equal(
      coldRows.filter((row) => row.result.quality_warnings.length > 0).length,
      1,
      "exactly the group with an excluded fact carries blocking warnings",
    );

    failIndexTwo = false;
    const beforeRetry = calls;
    const retried = await processDocumentJob(
      job(firstSource, { jobId: "manual-retry-job" }),
      store,
    );
    assert.equal(retried.status, "completed");
    assert.equal(retried.processing_status, "needs_review");
    assert.equal(calls, beforeRetry + 4);
    assert.deepEqual(retried.facts.map((fact) => fact.evidence_chunk_index), [0, 2, 4]);
    assert.equal(new Set(retried.facts.map((fact) => fact.evidence_chunk_index)).size, 3);
    assert.equal(retried.document_suggestions.suggested_document_type, "progress_report");
    assert.equal(retried.document_suggestions.suggested_document_date, "2026-06-09");
    assert.equal(retried.document_suggestions.detected_reporting_period, "2026-06-01");
    assert.equal(retried.document_suggestions.suggested_workstream, "Electrical");

    const suggestionUpdate = documentSuggestionUpdateFields(retried.document_suggestions);
    assert.deepEqual(Object.keys(suggestionUpdate).sort(), [
      "classification_confidence",
      "classification_reason",
      "detected_reporting_period",
      "suggested_document_date",
      "suggested_document_type",
      "suggested_evidence_role",
      "suggested_workstream",
    ]);
    assert.equal(suggestionUpdate.suggested_document_type, "progress_report");
    assert.ok(!Object.keys(suggestionUpdate).some((key) => key.startsWith("confirmed_")));
    assert.equal(retried.document_suggestions.suggested_evidence_role, "current");
    assert.ok(retried.chunks.every((chunk, index) => chunk.chunk_index === index));
    assert.ok(retried.facts.every((fact) =>
      retried.chunks[fact.evidence_chunk_index]?.chunk_text.includes(fact.excerpt),
    ));
    assert.ok(retried.summary_sources.every((source) =>
      retried.chunks[source.evidence_chunk_index]?.chunk_text.includes(source.excerpt),
    ));

    const beforeReplacement = calls;
    const replaced = await processDocumentJob(
      job(sourceDocument("REPLACED"), { jobId: "replacement-job" }),
      store,
    );
    assert.equal(replaced.status, "completed");
    assert.equal(calls, beforeReplacement + 8);
    assert.ok(replaced.facts.some((fact) => fact.extracted_text.includes("REPLACED")));
    assert.ok(replaced.facts.every((fact) => !fact.extracted_text.includes("ORIGINAL")));
    assert.ok([...store.rows.values()].every((row) => /^[0-9a-f]{64}$/.test(row.groupKey)));
  });
});
test("one invalid optional fact preserves validated outputs and marks the document for review", async () => {
  let calls = 0;
  const store = memoryGroupStore();
  await withLocalOllama(async (_url, init) => {
    calls += 1;
    const prompt = JSON.parse(init.body).messages[1].content;
    const output = validModelOutput(prompt);
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(output);
    output.facts.push({ ...output.facts[0], extracted_text: "x".repeat(5001) });
    return modelResponse(output);
  }, async () => {
    const result = await processDocumentJob(
      job(sourceDocument("PARTIAL", 1)),
      store,
    );
    assert.equal(result.status, "completed");
    assert.equal(result.processing_status, "needs_review");
    assert.equal(calls, 5);
    assert.equal(result.facts.length, 1);
    assert.equal(result.summary.summary_text, "- The project status remains under review.");
    assert.equal(result.document_suggestions.suggested_document_type, "progress_report");
    assert.match(result.processing_error, /facts\[1\].*excluded/i);
    assert.match(result.summary.quality_warning, /facts\[1\].*excluded/i);
    // The rejected fact is dropped, not the whole group: every validated row
    // stays checkpointed and the exclusion stays visible as a warning.
    const checkpoint = [...store.rows.values()][0];
    assert.equal(checkpoint.status, "completed");
    assert.equal(checkpoint.lastError, null);
    assert.ok(checkpoint.result, "validated rows survive a sibling rejection");
    assert.equal(checkpoint.result.facts.length, 1);
    assert.match(checkpoint.result.quality_warnings.join(" "), /facts\[1\].*excluded/i);
  });
});
test("a rejected observation keeps its validated sibling and leaves domain coverage incomplete", async () => {
  const store = memoryGroupStore();
  const text = "Progress pekerjaan: 5%. Catatan mingguan proyek tetap dipantau oleh tim lapangan.";
  const healthSnapshots = () => ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"].map((dimension) => ({
    dimension,
    score: null,
    status: "insufficient_evidence",
    evidence_coverage: null,
    status_text: `No validated ${dimension} status in this group.`,
    source_summary: `No ${dimension} evidence in this group.`,
    snapshot_date: null,
    source_id: null,
  }));
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt)) {
      const input = executiveSummaryContextFromPrompt(prompt);
      return modelResponse({
        summary_text: "- Synthetic weekly note.",
        confidence: 0.9,
        source_indexes: [input.sources[0].source_index],
      });
    }
    const sources = documentContextFromPrompt(prompt);
    const sourceId = sources[0].source_id;
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse({
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.9,
          classification_reason: "Weekly progress note.",
          source_id: sourceId,
        },
        quality_warning: null,
      });
    }
    if (prompt.includes("Task: analyze this bounded group")) {
      return modelResponse({
        facts: [],
        summary: {
          summary_text: "- Synthetic weekly note.",
          confidence: 0.8,
          quality_warning: null,
          sources: [{ source_id: sourceId }],
        },
        health_snapshots: healthSnapshots(),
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
    return modelResponse({
      cost_observations: [],
      assurance_observations: {
        milestones: [],
        progress: [
          {
            raw_value: "5%",
            percent: 5,
            scope_level: "project",
            scope_label: null,
            scope_source_id: null,
            period_label: null,
            as_of_date: null,
            excerpt: "Progress pekerjaan: 5%.",
            source_id: sourceId,
          },
          {
            raw_value: "9%",
            percent: 9,
            scope_level: "project",
            scope_label: null,
            scope_source_id: null,
            period_label: null,
            as_of_date: null,
            excerpt: "Progress pekerjaan: 5%.",
            source_id: sourceId,
          },
        ],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  }, async () => {
    const result = await processDocumentJob(job(text), store);
    assert.equal(result.status, "completed");
    assert.equal(result.processing_status, "needs_review");
    const checkpoint = [...store.rows.values()][0];
    assert.equal(checkpoint.status, "completed", "a rejected row never fails the whole group");
    assert.equal(checkpoint.lastError, null);
    assert.ok(checkpoint.result, "the validated row stays checkpointed");
    assert.equal(
      checkpoint.result.assurance_observations.progress.length,
      1,
      "only the rejected row is dropped",
    );
    assert.equal(checkpoint.result.assurance_observations.progress[0].percent, 5);
    assert.match(checkpoint.result.quality_warnings.join(" "), /progress\[1\].*excluded/i);
    const coverage = checkpoint.result.assurance_observation_coverage.find(
      (item) => item.domain === "progress",
    );
    // T06: the accepted 5% row proves the domain with valid provenance, so one
    // excluded minor row no longer downgrades it to unprocessed; the exclusion
    // stays visible in the coverage reason and in quality_warnings.
    assert.equal(
      coverage.state,
      "processed",
      "an accepted provenance-valid row keeps the domain processed despite one excluded row",
    );
    assert.match(coverage.reason, /progress\[1\]/);
    assert.equal(result.assurance_observations.progress.length, 1);
  });
});

test("an optional sheet interpretation warning never makes the group partial or retryable", async () => {
  const store = memoryGroupStore();
  let groupCalls = 0;
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt)) {
      const input = executiveSummaryContextFromPrompt(prompt);
      return modelResponse({
        summary_text: "- Synthetic weekly note.",
        confidence: 0.9,
        source_indexes: [input.sources[0].source_index],
      });
    }
    const sources = documentContextFromPrompt(prompt);
    const sourceId = sources[0].source_id;
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse({
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.9,
          classification_reason: "Weekly progress note.",
          source_id: sourceId,
        },
        quality_warning: null,
      });
    }
    groupCalls += 1;
    if (prompt.includes("Task: analyze this bounded group")) {
      return modelResponse({
        ...validModelOutput(prompt),
        // A candidate-only interpretation on a group the parser never flagged:
        // the suggestion is dropped with a warning, and nothing in the group
        // depends on it.
        sheet_interpretation: {
          interpretation_status: "resolved",
          structure_type: "table",
          sheet_name: "Weekly",
          source_ids: [sourceId],
        },
      });
    }
    return modelResponse({
      cost_observations: [],
      assurance_observations: {
        milestones: [],
        progress: [],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  }, async () => {
    const first = await processDocumentJob(job("Read Me. Synthetic optional-warning source."), store);
    assert.equal(first.status, "completed");
    const checkpoint = [...store.rows.values()][0];
    assert.equal(checkpoint.status, "completed");
    assert.equal(checkpoint.lastError, null);
    assert.match(
      checkpoint.result.quality_warnings.join(" "),
      /sheet_interpretation/,
      "the dropped suggestion is still reported as a warning",
    );
    assert.equal(first.processing_status, "needs_review");
    const callsAfterFirstRun = groupCalls;
    assert.ok(callsAfterFirstRun > 0);
    await processDocumentJob(
      job("Read Me. Synthetic optional-warning source.", { jobId: "optional-warning-warm" }),
      store,
    );
    assert.equal(
      groupCalls,
      callsAfterFirstRun,
      "an optional-only warning does not make the group retryable",
    );
  });
});

test("a group without quality warnings stays completed, cached, and warning-free", async () => {
  const store = memoryGroupStore();
  let groupCalls = 0;
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    groupCalls += prompt.includes("Task: ") ? 1 : 0;
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const first = await processDocumentJob(job("CLEAN. Synthetic clean source block."), store);
    assert.equal(first.status, "completed");
    const checkpoint = [...store.rows.values()][0];
    assert.equal(checkpoint.status, "completed");
    assert.equal(checkpoint.lastError, null);
    assert.equal(checkpoint.result.quality_warnings.length, 0);
    const callsAfterFirstRun = groupCalls;
    const warm = await processDocumentJob(
      job("CLEAN. Synthetic clean source block.", { jobId: "clean-warm" }),
      store,
    );
    assert.equal(warm.status, "completed");
    assert.equal(groupCalls, callsAfterFirstRun, "a clean group is reused without a model call");
  });
});

test("a progress percentage typed as a milestone fact is corrected, while stated milestones and progress survive", async () => {
  const narrative = [
    "WEEKLY ASSURANCE NOTE (synthetic).",
    "Progress pekerjaan: 5%.",
    "Physical progress has reached 25%.",
    "Milestone: topping off gedung direncanakan 3 Februari 2026.",
    "Tower crane erection reached 50% complete.",
    "RISK R-1: Tower crane delivery is Open and rated High.",
  ].join(" ");
  const riskFact = (sourceId) => ({
    fact_type: "risk",
    extracted_text: "Tower crane delivery is Open and rated High",
    original_value: "RISK R-1: Tower crane delivery is Open and rated High",
    confidence: 0.95,
    source_id: sourceId,
  });
  const fakeMilestone = (sourceId) => ({
    fact_type: "milestone",
    extracted_text: "Progress pekerjaan: 5%",
    original_value: "5%",
    confidence: 0.9,
    source_id: sourceId,
  });
  const trueMilestoneId = (sourceId) => ({
    fact_type: "milestone",
    extracted_text: "Milestone: topping off gedung direncanakan 3 Februari 2026",
    original_value: "Milestone: topping off gedung direncanakan 3 Februari 2026",
    confidence: 0.9,
    source_id: sourceId,
  });
  const milestoneMentioningProgress = (sourceId) => ({
    fact_type: "milestone",
    extracted_text: "Tower crane erection reached 50% complete",
    original_value: "Tower crane erection reached 50% complete",
    confidence: 0.9,
    source_id: sourceId,
  });
  const store = memoryGroupStore();
  let analysisCalls = 0;
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt)) {
      const input = executiveSummaryContextFromPrompt(prompt);
      return modelResponse({
        summary_text: "- Synthetic weekly assurance note.",
        confidence: 0.9,
        source_indexes: [input.sources[0].source_index],
      });
    }
    if (prompt.startsWith("Classify the entire document")) {
      const sources = documentContextFromPrompt(prompt);
      return modelResponse({
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.9,
          classification_reason: "The source reports weekly progress and milestones.",
          source_id: sources[0].source_id,
        },
        quality_warning: null,
      });
    }
    const sources = documentContextFromPrompt(prompt);
    const sourceId = sources[0].source_id;
    if (prompt.includes("Task: analyze this bounded group")) {
      analysisCalls += 1;
      return modelResponse({
        facts: analysisCalls === 1
          ? [riskFact(sourceId), fakeMilestone(sourceId)]
          : [riskFact(sourceId), trueMilestoneId(sourceId), milestoneMentioningProgress(sourceId)],
        summary: {
          summary_text: "- Weekly progress, milestones, and risk status.",
          confidence: 0.8,
          quality_warning: null,
          sources: [{ source_id: sourceId }],
        },
        health_snapshots: ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"].map((dimension) => ({
          dimension,
          score: null,
          status: "insufficient_evidence",
          evidence_coverage: null,
          status_text: `No validated ${dimension} status in this group.`,
          source_summary: `No ${dimension} evidence in this group.`,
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
    return modelResponse({
      cost_observations: [],
      assurance_observations: {
        milestones: [],
        progress: [{
          raw_value: "5%",
          percent: 5,
          scope_level: "project",
          scope_label: null,
          scope_source_id: null,
          period_label: null,
          as_of_date: null,
          excerpt: "Progress pekerjaan: 5%.",
          source_id: sourceId,
        }],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  }, async () => {
    const result = await processDocumentJob(
      job(narrative, { documentTypeHint: "progress_report" }),
      store,
    );
    assert.equal(result.status, "completed", result.processing_error);
    assert.equal(result.processing_status, "completed", result.processing_error);
    assert.equal(result.processing_error, null);
    // The mis-typed progress fact is gone; correctly stated milestones (an
    // Indonesian declared milestone and an English completion event that
    // merely mentions a percentage) are both published.
    assert.ok(!result.facts.some((fact) => fact.extracted_text === "Progress pekerjaan: 5%"));
    assert.ok(result.facts.some((fact) =>
      fact.fact_type === "risk" && fact.extracted_text.includes("Tower crane delivery"),
    ));
    assert.ok(result.facts.some((fact) =>
      fact.fact_type === "milestone" && fact.extracted_text.includes("topping off gedung"),
    ));
    assert.ok(result.facts.some((fact) =>
      fact.fact_type === "milestone" && fact.extracted_text.includes("Tower crane erection"),
    ));
    // The same percentage stays available through the progress channel.
    assert.deepEqual(
      result.assurance_observations.progress.map((row) => row.percent),
      [5],
    );
    assert.equal([...store.rows.values()][0].status, "completed");
    assert.ok([...store.rows.values()][0].result !== null, "a corrected group checkpoints as reusable");
  });
});
test("a persistent progress-percentage milestone fact fails the group closed and never publishes as verified", async () => {
  const narrative = [
    "WEEKLY ASSURANCE NOTE (synthetic).",
    "Progress pekerjaan: 5%.",
    "Physical progress has reached 25%.",
    "RISK R-1: Tower crane delivery is Open and rated High.",
  ].join(" ");
  const riskFact = (sourceId) => ({
    fact_type: "risk",
    extracted_text: "Tower crane delivery is Open and rated High",
    original_value: "RISK R-1: Tower crane delivery is Open and rated High",
    confidence: 0.95,
    source_id: sourceId,
  });
  const fakeMilestoneId = (sourceId) => ({
    fact_type: "milestone",
    extracted_text: "Progress pekerjaan: 5%",
    original_value: "5%",
    confidence: 0.9,
    source_id: sourceId,
  });
  const fakeMilestoneEn = (sourceId) => ({
    fact_type: "milestone",
    extracted_text: "Physical progress has reached 25%",
    original_value: "25%",
    confidence: 0.9,
    source_id: sourceId,
  });
  const store = memoryGroupStore();
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt)) {
      const input = executiveSummaryContextFromPrompt(prompt);
      return modelResponse({
        summary_text: "- Synthetic weekly assurance note.",
        confidence: 0.9,
        source_indexes: [input.sources[0].source_index],
      });
    }
    if (prompt.startsWith("Classify the entire document")) {
      const sources = documentContextFromPrompt(prompt);
      return modelResponse({
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.9,
          classification_reason: "The source reports weekly progress.",
          source_id: sources[0].source_id,
        },
        quality_warning: null,
      });
    }
    const sources = documentContextFromPrompt(prompt);
    const sourceId = sources[0].source_id;
    if (prompt.includes("Task: analyze this bounded group")) {
      return modelResponse({
        facts: [riskFact(sourceId), fakeMilestoneId(sourceId), fakeMilestoneEn(sourceId)],
        summary: {
          summary_text: "- Weekly progress and risk status.",
          confidence: 0.8,
          quality_warning: null,
          sources: [{ source_id: sourceId }],
        },
        health_snapshots: ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"].map((dimension) => ({
          dimension,
          score: null,
          status: "insufficient_evidence",
          evidence_coverage: null,
          status_text: `No validated ${dimension} status in this group.`,
          source_summary: `No ${dimension} evidence in this group.`,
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
    return modelResponse({
      cost_observations: [],
      assurance_observations: {
        milestones: [],
        progress: [{
          raw_value: "5%",
          percent: 5,
          scope_level: "project",
          scope_label: null,
          scope_source_id: null,
          period_label: null,
          as_of_date: null,
          excerpt: "Progress pekerjaan: 5%.",
          source_id: sourceId,
        }],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  }, async () => {
    const result = await processDocumentJob(job(narrative), store);
    assert.equal(result.status, "completed");
    // The document is held for human review instead of presenting the
    // unsupported milestone typing as verified extraction output.
    assert.equal(result.processing_status, "needs_review");
    assert.match(result.processing_error, /facts\[1\].*types a progress percentage as a milestone/i);
    assert.match(result.processing_error, /facts\[2\].*types a progress percentage as a milestone/i);
    // Neither the Indonesian nor the English mis-typed fact is published.
    assert.ok(result.facts.every((fact) => fact.fact_type !== "milestone"));
    assert.ok(result.facts.some((fact) =>
      fact.fact_type === "risk" && fact.extracted_text.includes("Tower crane delivery"),
    ));
    // The group checkpoint is failed with no reusable result, so a cache read
    // can never resurrect the rejected fact as a completed extraction.
    const row = [...store.rows.values()][0];
    assert.equal(row.status, "completed");
    assert.equal(row.lastError, null);
    assert.ok(row.result, "the validated risk fact stays checkpointed");
    assert.ok(row.result.facts.some((fact) => fact.fact_type === "risk"));
    assert.match(row.result.quality_warnings.join(" "), /types a progress percentage as a milestone/i);
  });
});

test("whole-document summary prioritizes key assurance facts across extraction groups", async () => {
  const chunks = Array.from({ length: 6 }, (_, chunkIndex) => ({
    chunkIndex,
    chunkText: `Evidence ${chunkIndex}: validated project assurance information.`,
  }));
  let summaryPrompt = "";
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    if (prompt.startsWith("Create a concise whole-document assurance summary")) {
      summaryPrompt = prompt;
      const sources = executiveSummaryContextFromPrompt(prompt).sources;
      return modelResponse({
        summary_text: [
          "- Scope: Alarm Kebencanaan, reporting September–December 2026.",
          "- Baseline approval is pending; reported progress needs review.",
          "- The next critical milestone is the design review on 30 October.",
          "- Top risk: FACP overlap; Amar owns the resolution.",
          "- Evidence and readiness remain incomplete; cached formula results are unavailable.",
        ].join("\n"),
        confidence: 0.88,
        source_indexes: sources.slice(0, 2).map((source) => source.source_index),
      });
    }
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const result = await extractDocumentGroups(
      job("generic-document"),
      chunks,
      { parserVersion: "synthetic-parser" },
      memoryGroupStore(),
    );
    assert.equal(result.ok, true);
    const summary = result.extraction.summary.summary_text;
    assert.match(summaryPrompt, /baseline approval/i);
    assert.match(summaryPrompt, /next critical milestone/i);
    assert.match(summaryPrompt, /top unresolved risk/i);
    assert.match(summaryPrompt, /readiness\/evidence/i);
    assert.match(summaryPrompt, /data-quality caveats/i);
    assert.equal(summary.split("\n").filter((line) => /^[-*]\s/u.test(line)).length, 5);
    assert.ok(summary.trim().split(/\s+/u).length <= 150);
    assert.doesNotMatch(summary, /Source group summary:/);
    assert.deepEqual(
      result.extraction.summary_sources.map((source) => source.evidence_chunk_index),
      [0, 3],
    );
  });
});

test("executive summary retries out-of-contract length and citation indexes", async () => {
  let summaryAttempts = 0;
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    if (isExecutiveSummaryPrompt(prompt)) {
      summaryAttempts += 1;
      if (summaryAttempts === 1) {
        return modelResponse({
          summary_text: Array.from(
            { length: 7 },
            (_, index) => `- Item ${index} ${"detail ".repeat(21)}`,
          ).join("\n"),
          confidence: 0.8,
          source_indexes: [999],
        });
      }
      assert.match(prompt, /summary_text must be at most 150 words/i);
      assert.match(prompt, /source_indexes must contain unique indexes/i);
      return modelResponse(validModelOutput(prompt));
    }
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const result = await processDocumentJob(
      job(sourceDocument("SUMMARY-RETRY", 1), {
        documentTypeHint: "progress_report",
        documentDateHint: "2026-06-09",
      }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed");
    assert.equal(result.processing_status, "completed");
    assert.equal(summaryAttempts, 2);
    assert.equal(result.summary_sources.length, 1);
    assert.doesNotMatch(result.summary.summary_text, /Executive summary unavailable/i);
  });
});

test("failed executive summary synthesis is explicit and does not concatenate group summaries", async () => {
  let summaryAttempts = 0;
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    if (isExecutiveSummaryPrompt(prompt)) {
      summaryAttempts += 1;
      return modelResponse({
        summary_text: "This paragraph is not a valid executive-summary bullet.",
        confidence: 0.8,
        source_indexes: [0],
      });
    }
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const result = await processDocumentJob(
      job(sourceDocument("SUMMARY-FAIL", 1), {
        documentTypeHint: "progress_report",
        documentDateHint: "2026-06-09",
      }),
      memoryGroupStore(),
    );
    assert.equal(result.processing_status, "needs_review");
    assert.equal(summaryAttempts, 2);
    assert.equal(
      result.summary.summary_text,
      "Executive summary unavailable. Review the extracted findings and source evidence.",
    );
    assert.equal(result.summary.confidence, 0);
    assert.deepEqual(result.summary_sources, []);
    assert.match(result.processing_error, /prioritized whole-document summary could not be validated/i);
    assert.doesNotMatch(result.summary.summary_text, /Source group summary:/);
  });
});

test("metadata conflicts preserve supported document type and summaries cite relevant sources", async () => {
  const chunks = Array.from({ length: 6 }, (_, chunkIndex) => ({
    chunkIndex,
    chunkText: `CLASSIFICATION source ${chunkIndex}. ${"retained evidence ".repeat(10)}`,
  }));
  const store = memoryGroupStore();
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    const output = validModelOutput(prompt);
    if (prompt.startsWith("Classify the entire document")) return modelResponse(output);
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(output);
    const firstIndex = documentContextFromPrompt(prompt)[0].chunk_index;
    output.group_metadata_suggestions.detected_reporting_period = firstIndex < 3 ? "2026-06-01" : "2026-07-01";
    output.group_metadata_suggestions.suggested_workstream = firstIndex < 3 ? "Electrical" : "Mechanical";
    return modelResponse(output);
  }, async () => {
    const result = await extractDocumentGroups(
      job("synthetic summary coverage"),
      chunks,
      { parserVersion: "synthetic-parser" },
      store,
    );
    assert.equal(result.ok, true);
    assert.equal(result.extraction.document_suggestions.suggested_document_type, "progress_report");
    assert.equal(result.extraction.document_suggestions.classification_confidence, 0.84);
    assert.equal(result.extraction.document_suggestions.detected_reporting_period, null);
    assert.equal(result.extraction.document_suggestions.suggested_workstream, null);
    assert.equal(result.extraction.summary_sources.length, 1);
    assert.doesNotMatch(result.extraction.quality_warnings.join(" "), /summary source coverage is incomplete/i);
    assert.match(result.extraction.quality_warnings.join(" "), /conflicting evidence groups.*reporting_period|detected_reporting_period/i);
  });
});

test("document-level artifact classification survives conflicting chunk groups", async () => {
  const classificationSources = [
    "SUBCONTRACTOR WEEKLY PROGRESS REPORT",
    "Actual progress against baseline; weekly reporting period and blockers.",
  ];
  const chunks = Array.from({ length: 6 }, (_, chunkIndex) => {
    const sheetName = chunkIndex < 3 ? "Read Me" : "Workplan & Gantt";
    const text = `${classificationSources[chunkIndex] ?? `WBS task ${chunkIndex}`} CLASSIFICATION ${"delivery status evidence ".repeat(12)}`;
    return {
      chunkIndex,
      chunkText: text,
      sectionLabel: sheetName,
      sourceLocation: {
        kind: "xlsx",
        sheetName,
        rowStart: chunkIndex + 1,
        rowEnd: chunkIndex + 1,
      },
      sourceReferences: [{
        sourceId: `source-${chunkIndex}`,
        chunkIndex,
        text,
        modelText: text,
        sourceLocation: {
          kind: "xlsx",
          sheetName,
          rowStart: chunkIndex + 1,
          rowEnd: chunkIndex + 1,
        },
      }],
    };
  });
  let classificationCalls = 0;
  const requestKinds = [];
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) {
      classificationCalls += 1;
      requestKinds.push("classification");
      const source = documentContextFromPrompt(prompt).find((item) =>
        item.text.includes("SUBCONTRACTOR WEEKLY PROGRESS REPORT"),
      );
      assert.ok(source, "classification sees the workbook's document-level title");
      return modelResponse({
        document_suggestions: {
          suggested_document_type: "progress_report",
          suggested_evidence_role: "current",
          classification_confidence: 0.91,
          classification_reason: "The workbook identifies itself as a weekly progress report.",
          source_id: source.source_id,
        },
        quality_warning: null,
      });
    }
    if (isExecutiveSummaryPrompt(prompt)) {
      requestKinds.push("summary");
      return modelResponse(validModelOutput(prompt));
    }
    requestKinds.push("group");
    const output = validModelOutput(prompt);
    const source = documentContextFromPrompt(prompt)[0];
    output.document_suggestions = {
      suggested_document_type: source.chunk_index < 3 ? "risk_register" : "project_plan",
      suggested_evidence_role: source.chunk_index < 3 ? "baseline" : "supporting",
      classification_confidence: 0.88,
      classification_reason: "Chunk-local guess.",
      source_id: source.source_id,
    };
    return modelResponse(output);
  }, async () => {
    const result = await extractDocumentGroups(
      job("weekly-report-workbook"),
      chunks,
      { parserVersion: "synthetic-parser", sheetNames: ["Read Me", "Workplan & Gantt"] },
      memoryGroupStore(),
    );
    assert.equal(result.ok, true);
    assert.equal(classificationCalls, 1);
    assert.ok(requestKinds.slice(1, -1).every((kind) => kind === "group"));
    assert.equal(requestKinds.at(-1), "summary");
    assert.equal(result.extraction.document_suggestions.suggested_document_type, "progress_report");
    assert.equal(result.extraction.document_suggestions.suggested_evidence_role, "current");
    assert.equal(result.extraction.document_suggestions.classification_confidence, 0.91);
    assert.doesNotMatch(
      result.extraction.quality_warnings.join(" "),
      /conflicting evidence groups.*suggested_document_type|suggested_evidence_role/i,
    );
  });
});

test("invalid fact citations are excluded with an explicit review warning", async () => {
  const store = memoryGroupStore();
  let analysisCalls = 0;
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) return modelResponse(validModelOutput(prompt));
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(validModelOutput(prompt));
    if (prompt.includes("narrative assurance signals")) {
      analysisCalls += 1;
      if (analysisCalls > 1) assert.ok(prompt.includes("Previous response validation errors"));
    }
    return modelResponse(validModelOutput(prompt, { invalidCitation: true }));
  }, async () => {
    const result = await processDocumentJob(
      job("RISK SOURCE. This evidence is long enough to be retained in a chunk."),
      store,
    );
    assert.equal(result.status, "completed");
    assert.equal(result.processing_status, "needs_review");
    assert.equal(result.facts.length, 0);
    assert.match(result.processing_error, /facts\[0\].*excluded/i);
    assert.equal(analysisCalls, 2);
    const row = [...store.rows.values()][0];
    assert.equal(row.status, "completed");
    assert.match(row.result.quality_warnings.join(" "), /facts\[0\].*excluded/i);
  });
});

test("a valid correction on the final bounded attempt is accepted", async () => {
  let analysisCalls = 0;
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) return modelResponse(validModelOutput(prompt));
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(validModelOutput(prompt));
    if (prompt.includes("narrative assurance signals")) {
      analysisCalls += 1;
      if (analysisCalls > 1) assert.ok(prompt.includes("Previous response validation errors"));
      return modelResponse(validModelOutput(prompt, { invalidCitation: analysisCalls === 1 }));
    }
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const result = await processDocumentJob(
      job(sourceDocument("CORRECTION", 1), {
        documentTypeHint: "progress_report",
        documentDateHint: "2026-06-09",
      }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed");
    assert.equal(result.processing_status, "completed");
    assert.equal(analysisCalls, 2);
    assert.ok(result.facts[0].evidence_chunk_index >= 0);
  });
});

test("low-confidence classification remains reviewable", async () => {
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    return modelResponse(validModelOutput(prompt, { classificationConfidence: 0.62 }));
  }, async () => {
    const result = await processDocumentJob(
      job(sourceDocument("LOW-CONFIDENCE"), {
        documentTypeHint: "progress_report",
        documentDateHint: "2026-06-09",
      }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed");
    assert.equal(result.processing_status, "needs_review");
    assert.match(result.processing_error, /source identifies/);
  });
});

test("missing evidence role remains reviewable", async () => {
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    const output = validModelOutput(prompt);
    if (prompt.startsWith("Classify the entire document")) {
      output.document_suggestions.suggested_evidence_role = null;
    }
    return modelResponse(output);
  }, async () => {
    const result = await processDocumentJob(
      job(sourceDocument("MISSING-ROLE")),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed");
    assert.equal(result.processing_status, "needs_review");
    assert.match(result.processing_error, /artifact type and evidence role/i);
    assert.equal(result.document_suggestions.suggested_document_type, "progress_report");
    assert.equal(result.document_suggestions.suggested_evidence_role, null);
  });
});

test("an unavailable configured provider is a failure, not a fallback analysis", async () => {
  const envKeys = ["XASS_LLM_PROVIDER", "XASS_CLOUD_LLM_API_KEY", "OLLAMA_API_KEY"];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const savedFetch = globalThis.fetch;
  let calls = 0;
  process.env.XASS_LLM_PROVIDER = "openai-compatible";
  delete process.env.XASS_CLOUD_LLM_API_KEY;
  delete process.env.OLLAMA_API_KEY;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error("mock fetch should not be reached");
  };
  try {
    const result = await processDocumentJob(
      job("RISK SOURCE. This evidence is long enough to be retained in a chunk."),
      memoryGroupStore(),
    );
    assert.equal(result.status, "failed");
    assert.equal(result.errorCode, "llm_provider_not_configured");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});
test("provider concurrency stays bounded across simultaneous document jobs", async () => {
  let calls = 0;
  let active = 0;
  let maximumActive = 0;
  await withLocalOllama(async (_url, init) => {
    calls += 1;
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    const prompt = JSON.parse(init.body).messages[1].content;
    await new Promise((resolve) => setTimeout(resolve, 8));
    active -= 1;
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const [first, second] = await Promise.all([
      processDocumentJob(job(sourceDocument("DOC-A")), memoryGroupStore()),
      processDocumentJob(job(sourceDocument("DOC-B")), memoryGroupStore()),
    ]);
    assert.equal(first.status, "completed");
    assert.equal(second.status, "completed");
    assert.equal(calls, 16);
    assert.equal(maximumActive, 2);
  });
});
test("provider concurrency limit follows XASS_PROVIDER_CONCURRENCY", async () => {
  async function maxActiveWithConcurrency(envValue) {
    const had = "XASS_PROVIDER_CONCURRENCY" in process.env;
    const saved = process.env.XASS_PROVIDER_CONCURRENCY;
    if (envValue === undefined) delete process.env.XASS_PROVIDER_CONCURRENCY;
    else process.env.XASS_PROVIDER_CONCURRENCY = envValue;
    try {
      // Fresh module graph per value: the limit is read once at module load.
      const fresh = compileModuleGraph(graphSource("../../worker/src/jobs/process-document.ts"));
      const target = (suffix) => {
        for (const [sourcePath, entry] of fresh.compiled) {
          if (sourcePath.includes(suffix)) return entry.target;
        }
        throw new Error(`compiled module not found: ${suffix}`);
      };
      let run;
      try {
        ({ processDocumentJob: run } = await import(pathToFileURL(target("process-document.ts")).href));
      } finally {
        for (const { target: compiledTarget } of fresh.compiled.values()) {
          try { unlinkSync(compiledTarget); } catch {}
        }
      }
      let active = 0;
      let maximumActive = 0;
      await withLocalOllama(async (_url, init) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        const prompt = JSON.parse(init.body).messages[1].content;
        await new Promise((resolve) => setTimeout(resolve, 8));
        active -= 1;
        return modelResponse(validModelOutput(prompt));
      }, async () => {
        const [first, second] = await Promise.all([
          run(job(sourceDocument("DOC-A")), memoryGroupStore()),
          run(job(sourceDocument("DOC-B")), memoryGroupStore()),
        ]);
        assert.equal(first.status, "completed");
        assert.equal(second.status, "completed");
      });
      return maximumActive;
    } finally {
      if (had) process.env.XASS_PROVIDER_CONCURRENCY = saved;
      else delete process.env.XASS_PROVIDER_CONCURRENCY;
    }
  }
  assert.equal(await maxActiveWithConcurrency(undefined), 2);
  assert.equal(await maxActiveWithConcurrency("3"), 3);
  assert.equal(await maxActiveWithConcurrency("banana"), 2);
});

test("Ollama Cloud and OpenAI-compatible requests use zero temperature", async () => {
  const envKeys = [
    "XASS_LLM_PROVIDER",
    "OLLAMA_API_KEY",
    "OLLAMA_CLOUD_BASE_URL",
    "OLLAMA_CLOUD_MODEL",
    "XASS_CLOUD_LLM_API_KEY",
    "XASS_CLOUD_LLM_BASE_URL",
    "XASS_CLOUD_LLM_MODEL",
  ];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const savedFetch = globalThis.fetch;
  try {
    process.env.OLLAMA_API_KEY = "test-only-key";
    process.env.OLLAMA_CLOUD_BASE_URL = "http://ollama-cloud.test/api";
    process.env.OLLAMA_CLOUD_MODEL = "test-model";
    process.env.XASS_LLM_PROVIDER = "ollama_cloud";
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(init.body);
      assert.equal(request.options.temperature, 0);
      assert.equal(request.format, "json");
      return modelResponse(validModelOutput(request.messages[1].content));
    };
    const cloudResult = await processDocumentJob(job(sourceDocument("CLOUD")), memoryGroupStore());
    assert.equal(cloudResult.status, "completed");

    process.env.XASS_LLM_PROVIDER = "openai-compatible";
    process.env.XASS_CLOUD_LLM_API_KEY = "test-only-key";
    process.env.XASS_CLOUD_LLM_BASE_URL = "http://compatible.test/v1";
    process.env.XASS_CLOUD_LLM_MODEL = "test-model";
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(init.body);
      assert.equal(request.stream, false);
      assert.deepEqual(request.response_format, { type: "json_object" });
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(validModelOutput(request.messages[1].content)) } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const compatibleResult = await processDocumentJob(job(sourceDocument("COMPAT")), memoryGroupStore());
    assert.equal(compatibleResult.status, "completed");
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});


test("Gemini provider uses its configured model and JSON-mode request", async () => {
  const envKeys = ["XASS_LLM_PROVIDER", "GEMINI_API_KEY", "GEMINI_MODEL", "GEMINI_API_BASE_URL"];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const savedFetch = globalThis.fetch;
  process.env.XASS_LLM_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-only-gemini-key";
  process.env.GEMINI_MODEL = "test-gemini-model";
  delete process.env.GEMINI_API_BASE_URL;
  globalThis.fetch = async (url, init) => {
    const target = new URL(url);
    assert.equal(
      target.href,
      "https://generativelanguage.googleapis.com/v1beta/models/test-gemini-model:generateContent",
    );
    assert.equal(target.searchParams.has("key"), false);
    assert.equal(init.headers["x-goog-api-key"], "test-only-gemini-key");
    const request = JSON.parse(init.body);
    assert.equal(
      request.systemInstruction.parts[0].text,
      "You are X-Assurance, an evidence-grounded project assurance analyst. Return only the requested JSON object.",
    );
    assert.equal(request.contents[0].role, "user");
    assert.equal(request.generationConfig.temperature, 0);
    assert.equal(request.generationConfig.responseMimeType, "application/json");
    const prompt = request.contents[0].parts[0].text;
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(validModelOutput(prompt)) }] } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await processDocumentJob(
      job(sourceDocument("GEMINI")),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed");
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});



test("Groq provider uses its configured model and OpenAI-compatible JSON request", async () => {
  const envKeys = ["XASS_LLM_PROVIDER", "GROQ_API_KEY", "GROQ_MODEL", "GROQ_API_BASE_URL"];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const savedFetch = globalThis.fetch;
  process.env.XASS_LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY = "test-only-groq-key";
  process.env.GROQ_MODEL = "test-groq-model";
  process.env.GROQ_API_BASE_URL = "http://groq.test/openai/v1";
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(url).href, "http://groq.test/openai/v1/chat/completions");
    assert.equal(init.headers.Authorization, "Bearer test-only-groq-key");
    const request = JSON.parse(init.body);
    assert.equal(request.model, "test-groq-model");
    assert.equal(request.temperature, 0);
    assert.deepEqual(request.response_format, { type: "json_object" });
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(validModelOutput(request.messages[1].content)) } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await processDocumentJob(
      job(sourceDocument("GROQ")),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed");
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});

test("per-document extraction ceiling allows 32 groups and rejects 33 before model or cache work", async () => {
  const chunks = (count) => Array.from({ length: count }, (_, chunkIndex) => ({
    chunkIndex,
    chunkText: `RISK SOURCE-${chunkIndex} ${"retained evidence ".repeat(10)}`,
  }));
  let calls = 0;
  let cacheLoads = 0;
  const store = {
    async loadGroups() {
      cacheLoads += 1;
      return [];
    },
    async saveGroup() {},
  };
  await withLocalOllama(async (_url, init) => {
    calls += 1;
    const prompt = JSON.parse(init.body).messages[1].content;
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const atLimit = await extractDocumentGroups(
      job("boundary document"),
      chunks(96),
      { parserVersion: "phase6-parser-test" },
      store,
    );
    assert.equal(atLimit.ok, true);
    assert.equal(calls, 66);
    const priorCalls = calls;
    const overLimit = await extractDocumentGroups(
      job("oversized document"),
      chunks(97),
      { parserVersion: "phase6-parser-test" },
      store,
    );
    assert.equal(overLimit.ok, false);
    assert.equal(overLimit.errorCode, "document_extraction_limit_exceeded");
    assert.match(overLimit.errorMessage, /32-group extraction limit/);
    assert.match(overLimit.errorMessage, /original file is retained/);
    assert.equal(calls, priorCalls);
    assert.equal(cacheLoads, 1);
  });
});

test("source IDs resolve to exact canonical citations while the model sees compact references", async () => {
  const canonical = "Status: At risk [raw value: 0.25; number format: 0%]";
  const compact = "Status: At risk (25%)";
  const sourceLocation = {
    kind: "xlsx",
    sheetName: "Weekly",
    rowStart: 12,
    rowEnd: 12,
    cellRangeStart: "B12",
    cellRangeEnd: "B12",
  };
  const chunks = [{
    chunkIndex: 0,
    chunkText: canonical,
    sourceLocation,
    sourceReferences: [{
      sourceId: "c0s0",
      chunkIndex: 0,
      text: canonical,
      modelText: compact,
      sourceLocation,
    }],
  }];
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(validModelOutput(prompt));
    const sources = documentContextFromPrompt(prompt);
    assert.deepEqual(sources, [{
      source_id: "c0s0",
      chunk_index: 0,
      source_location: sourceLocation,
      text: compact,
    }]);
    assert.ok(!prompt.includes(canonical));
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const result = await extractDocumentGroups(
      job("source-ID-mapping"),
      chunks,
      { parserVersion: "synthetic-parser" },
      memoryGroupStore(),
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.extraction.facts.map(({ evidence_chunk_index, excerpt }) => ({
      evidence_chunk_index,
      excerpt,
    })), [{ evidence_chunk_index: 0, excerpt: canonical }]);
    assert.deepEqual(result.extraction.summary_sources.map(({ evidence_chunk_index, excerpt }) => ({
      evidence_chunk_index,
      excerpt,
    })), [{ evidence_chunk_index: 0, excerpt: canonical }]);
  });
});
test("accepts a complete JSON object with plain trailing commentary and escaped strings", async () => {
  let calls = 0;
  await withLocalOllama(async (_url, init) => {
    calls += 1;
    const prompt = JSON.parse(init.body).messages[1].content;
    const output = JSON.stringify(validModelOutput(prompt));
    return modelResponseContent(`${output}\nExtraction completed.`);
  }, async () => {
    const source = `RISK SOURCE has {braces}, [brackets], "quoted text", and \\ escaped text. ${"evidence detail ".repeat(40)}`;
    const result = await processDocumentJob(job(source), memoryGroupStore());
    assert.equal(result.status, "completed");
    assert.equal(calls, 4);
    assert.ok(result.facts[0].excerpt.includes("{braces}"));
  });
});

test("rejects leading prose, truncated objects, and extra JSON values or containers", async () => {
  const invalidResponses = [
    ["leading prose", (json) => `Here is the JSON:\n${json}`],
    ["unseparated commentary", (json) => `${json}Commentary`],
    ["truncated object", (json) => json.slice(0, -1)],
    ["second object", (json) => `${json}\n{"extra":true}`],
    ["second array", (json) => `${json}\n[{"extra":true}]`],
    ["second primitive", (json) => `${json}\ntrue`],
  ];
  for (const [name, prepare] of invalidResponses) {
    let calls = 0;
    await withLocalOllama(async (_url, init) => {
      calls += 1;
      const prompt = JSON.parse(init.body).messages[1].content;
      if (prompt.startsWith("Classify the entire document")) {
        return modelResponse(validModelOutput(prompt));
      }
      return modelResponseContent(prepare(JSON.stringify(validModelOutput(prompt))));
    }, async () => {
      const result = await processDocumentJob(
        job(`RISK ${name} source. ${"retained evidence ".repeat(20)}`),
        memoryGroupStore(),
      );
      assert.equal(result.status, "failed", name);
      assert.equal(result.errorCode, "llm_group_extraction_failed", name);
      assert.match(result.errorMessage, /invalid JSON/, name);
      // One classification call plus two analysis attempts; the domain call is
      // skipped because the analysis task never returned a usable JSON object.
      assert.equal(calls, 3, name);
    });
  }
});

test("trailing commentary does not bypass extraction schema validation", async () => {
  let calls = 0;
  await withLocalOllama(async (_url, init) => {
    calls += 1;
    const prompt = JSON.parse(init.body).messages[1].content;
    const output = validModelOutput(prompt);
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(validModelOutput(prompt));
    output.facts[0].confidence = 1.5;
    return modelResponseContent(`${JSON.stringify(output)}\nExtraction completed.`);
  }, async () => {
    const result = await processDocumentJob(
      job(`RISK schema source. ${"retained evidence ".repeat(20)}`),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed");
    assert.equal(result.processing_status, "needs_review");
    assert.equal(result.facts.length, 0);
    assert.match(result.processing_error, /facts\[0\]\.confidence/);
    assert.equal(calls, 5);
  });
});

test("normalizes known document type labels but rejects unsupported categories", async () => {
  for (const suggestedDocumentType of ["Progress Report", "PROGRESS-REPORT"]) {
    await withLocalOllama(async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[1].content;
      return modelResponse(validModelOutput(prompt, { suggestedDocumentType }));
    }, async () => {
      const result = await processDocumentJob(
        job(sourceDocument("CLASSIFICATION", 1)),
        memoryGroupStore(),
      );
      assert.equal(result.status, "completed");
      assert.equal(result.document_suggestions.suggested_document_type, "progress_report");
    });
  }

  for (const suggestedDocumentType of ["project charter", "unknown"]) {
    let calls = 0;
    await withLocalOllama(async (_url, init) => {
      calls += 1;
      const prompt = JSON.parse(init.body).messages[1].content;
      return modelResponse(validModelOutput(prompt, { suggestedDocumentType }));
    }, async () => {
      const result = await processDocumentJob(
        job(sourceDocument("CLASSIFICATION", 1)),
        memoryGroupStore(),
      );
      assert.equal(result.status, "completed");
      assert.equal(result.processing_status, "needs_review");
      assert.equal(result.document_suggestions.suggested_document_type, null);
      assert.match(result.processing_error, /not a supported document type/i);
      assert.equal(calls, 5);
    });
  }
});

const costSource =
  "COST EVIDENCE Approved project budget USD 1,250,000 approved on 2026-01-05. " +
  "Estimate at completion is USD 1,312,500 for October 2026. " +
  "Actual cost to date USD 600,000. Committed cost is about USD 1.2 million. " +
  "WBS 1.2 Build, code 1.2, parent 1, Build phase: Construction of the core platform. Estimate at completion for WBS 1.2 Build is USD 900,000.";

function costModelOutput(prompt, observations) {
  const group = validModelOutput(prompt);
  if (isExecutiveSummaryPrompt(prompt)) return group;
  const sourceId = documentContextFromPrompt(prompt)[0].source_id;
  return {
    ...group,
    cost_observations: observations.map((observation) => ({
      scope_level: "project",
      scope_label: null,
      period_label: null,
      as_of_date: null,
      status_label: null,
      source_id: sourceId,
      ...observation,
    })),
  };
}

async function extractCostObservations(observations, source = costSource) {
  return await withLocalOllama(
    async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[1].content;
      return modelResponse(costModelOutput(prompt, observations));
    },
    async () =>
      await extractDocumentGroups(
        job(source, { fileName: "cost-report.txt", title: "Cost Report" }),
        [{ chunkIndex: 0, chunkText: source, sectionLabel: "Cost summary" }],
        { parserVersion: "cost-evidence-test-v1" },
        memoryGroupStore(),
      ),
  );
}

test("cost observations keep the source value and carry deterministic normalization", async () => {
  const outcome = await extractCostObservations([
    {
      measure: "approved_baseline",
      source_value: "USD 1,250,000",
      status_label: "Approved",
      as_of_date: "2026-01-05",
    },
    {
      measure: "eac",
      source_value: "USD 1,312,500",
      period_label: "October 2026",
    },
    { measure: "actual_to_date", source_value: "USD 600,000" },
    { measure: "committed", source_value: "USD 1.2 million" },
    {
      measure: "eac",
      source_value: "USD 1,312,500",
      scope_label: "Project total",
      period_label: "Restated",
    },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  const observations = outcome.extraction.cost_observations;
  assert.deepEqual(
    observations.map((observation) => [
      observation.measure,
      observation.source_value,
      observation.normalized_amount,
      observation.currency,
    ]),
    [
      ["approved_baseline", "USD 1,250,000", 1_250_000, "USD"],
      ["eac", "USD 1,312,500", 1_312_500, "USD"],
      ["actual_to_date", "USD 600,000", 600_000, "USD"],
      // A scale word stays unread, so the value remains an uncompared source value.
      ["committed", "USD 1.2 million", null, "USD"],
    ],
  );
  assert.equal(observations[0].status_label, "Approved");
  assert.equal(observations[0].as_of_date, "2026-01-05");
  assert.equal(observations[1].period_label, "October 2026");
  // A project total has one scope, so a stated label is dropped there and the
  // restated duplicate of the same reported value collapses into one row.
  assert.equal(observations.length, 4);
  assert.deepEqual(
    observations.map((item) => item.scope_label),
    [null, null, null, null],
  );
  assert.equal(observations[1].evidence_chunk_index, 0);
  assert.ok(costSource.includes(observations[1].excerpt));
});

test("cost currency stays unknown when the cited context has unrelated currency mentions", async () => {
  const source =
    "Approved baseline amount: 100 | Reporting currency: USD | Legacy currency: IDR";
  const outcome = await extractCostObservations([
    { measure: "approved_baseline", source_value: "100" },
  ], source);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  assert.equal(outcome.extraction.cost_observations.length, 1);
  assert.equal(outcome.extraction.cost_observations[0].normalized_amount, 100);
  assert.equal(outcome.extraction.cost_observations[0].currency, null);
});

// A cited spreadsheet cell carries its own number format. That format may
// resolve a value whose wording is silent about currency, but it must never
// overrule wording that names one, never break a tie, and never bypass the
// formula-freshness guard.
const rpNumberFormat = '_-[$Rp-421]* #,##0.00_-;\\-[$Rp-421]* #,##0.00_-;_-[$Rp-421]* "-"??_-;_-@';
const usdNumberFormat = "[$USD] #,##0.00";

function citedCostCell({ value, numberFormat, cell = "B5" }) {
  return {
    sheetName: "Cost",
    tableNumber: 0,
    row: 5,
    column: cell.replace(/\d+$/u, ""),
    cell,
    label: "Approved Baseline",
    value,
    rawValue: value,
    dateIso: null,
    numberFormat,
  };
}

function citedCostLocation(cellRangeEnd = "B5") {
  return {
    kind: "xlsx",
    sheetName: "Cost",
    tableNumber: 0,
    rowStart: 5,
    rowEnd: 5,
    cellRangeStart: "B5",
    cellRangeEnd,
  };
}

async function extractCitedCostObservation({ text, reference, formulaCells = [], observation }) {
  const chunks = [{
    chunkIndex: 0,
    chunkText: text,
    sectionLabel: "Cost",
    ...(formulaCells.length ? { formulaCells } : {}),
    sourceReferences: [{ sourceId: "cited", chunkIndex: 0, text, modelText: text, ...reference }],
  }];
  const outcome = await withLocalOllama(
    async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[1].content;
      const group = validModelOutput(prompt);
      if (isExecutiveSummaryPrompt(prompt)) return modelResponse(group);
      const sourceId = documentContextFromPrompt(prompt)[0].source_id;
      return modelResponse({
        ...group,
        cost_observations: [{
          scope_level: "project",
          scope_label: null,
          period_label: null,
          as_of_date: null,
          status_label: null,
          source_id: sourceId,
          ...observation,
        }],
      });
    },
    async () => await extractDocumentGroups(
      job(text, { fileName: "cost.xlsx", title: "Cost" }),
      chunks,
      { parserVersion: "cost-evidence-test-v1" },
      memoryGroupStore(),
    ),
  );
  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  assert.equal(
    outcome.extraction.cost_observations.length,
    1,
    outcome.extraction.quality_warnings.join(" "),
  );
  return outcome.extraction.cost_observations[0];
}

test("a cited cell number format resolves currency only when the wording is silent", async () => {
  // Silent wording + Rp format: the format fills the gap.
  let observation = await extractCitedCostObservation({
    text: "Approved baseline amount: 100",
    reference: { sourceLocation: citedCostLocation(), cell: citedCostCell({ value: "100", numberFormat: rpNumberFormat }) },
    observation: { measure: "approved_baseline", source_value: "100" },
  });
  assert.deepEqual([observation.normalized_amount, observation.currency], [100, "IDR"]);

  // Silent wording + dollar format: the format still decides.
  observation = await extractCitedCostObservation({
    text: "Approved baseline amount: 100",
    reference: { sourceLocation: citedCostLocation(), cell: citedCostCell({ value: "100", numberFormat: usdNumberFormat }) },
    observation: { measure: "approved_baseline", source_value: "100" },
  });
  assert.deepEqual([observation.normalized_amount, observation.currency], [100, "USD"]);

  // Named currency + agreeing format.
  observation = await extractCitedCostObservation({
    text: "Approved baseline amount: Rp 100",
    reference: { sourceLocation: citedCostLocation(), cell: citedCostCell({ value: "Rp 100", numberFormat: rpNumberFormat }) },
    observation: { measure: "approved_baseline", source_value: "Rp 100" },
  });
  assert.deepEqual([observation.normalized_amount, observation.currency], [100, "IDR"]);

  // An ambiguous symbol is a stated currency, not silence: the cited format
  // may not turn it into a code.
  observation = await extractCitedCostObservation({
    text: "Approved baseline amount: $ 100",
    reference: { sourceLocation: citedCostLocation(), cell: citedCostCell({ value: "$ 100", numberFormat: rpNumberFormat }) },
    observation: { measure: "approved_baseline", source_value: "$ 100" },
  });
  assert.deepEqual([observation.normalized_amount, observation.currency], [100, null]);

  // Named currency contradicted by the cited format: neither side is trusted.
  observation = await extractCitedCostObservation({
    text: "Approved baseline amount: USD 100",
    reference: { sourceLocation: citedCostLocation(), cell: citedCostCell({ value: "USD 100", numberFormat: rpNumberFormat }) },
    observation: { measure: "approved_baseline", source_value: "USD 100" },
  });
  assert.deepEqual([observation.normalized_amount, observation.currency], [100, null]);

  // Stored scientific-notation value with an accounting Rp format stays exact.
  observation = await extractCitedCostObservation({
    text: "Approved baseline amount: 6.802375321E9",
    reference: { sourceLocation: citedCostLocation(), cell: citedCostCell({ value: "6.802375321E9", numberFormat: rpNumberFormat }) },
    observation: { measure: "approved_baseline", source_value: "6.802375321E9" },
  });
  assert.deepEqual([observation.normalized_amount, observation.currency], [6_802_375_321, "IDR"]);
});

test("competing cell formats in a cited row never resolve a currency by first match", async () => {
  for (const value of ["100"]) {
    const observation = await extractCitedCostObservation({
      text: `Approved baseline amount: ${value} | Contingency: 100`,
      reference: {
        sourceLocation: { ...citedCostLocation("C5"), cellRangeStart: "B5" },
        rowCells: [
          citedCostCell({ value: "100", numberFormat: rpNumberFormat, cell: "B5" }),
          citedCostCell({ value: "100", numberFormat: usdNumberFormat, cell: "C5" }),
        ],
      },
      observation: { measure: "approved_baseline", source_value: value },
    });
    assert.deepEqual([observation.normalized_amount, observation.currency], [100, null], value);
  }
});

test("a cached formula result keeps the cost currency null until its freshness is established", async () => {
  const observation = await extractCitedCostObservation({
    text: "Approved baseline amount: 100",
    reference: { sourceLocation: citedCostLocation(), cell: citedCostCell({ value: "100", numberFormat: rpNumberFormat }) },
    formulaCells: [{
      sheetName: "Cost",
      cellReference: "B5",
      formula: "=VLOOKUP(A5,Lookup!A:B,2,FALSE)",
      formulaCacheStatus: "cached_value",
      formulaCacheType: "number",
      formulaCacheRaw: "100",
      cacheProvenance: "stored_cached_result",
      rowStart: 5,
      rowEnd: 5,
    }],
    observation: { measure: "approved_baseline", source_value: "100" },
  });
  assert.deepEqual([observation.normalized_amount, observation.currency], [null, null]);
});

const indonesianCostSource =
  "RINCIAN ANGGARAN BIAYA (RAB) Pagu Anggaran Rp 1.309.670.793 untuk hardware. " +
  "Nilai Kontrak Rp 6.802.375.321. HPS Rp 1.350.000.000. " +
  "Realisasi biaya sampai saat ini Rp 450.000.000. Terbayar Rp 200.000.000. " +
  "Pengajuan Pembelian (purchase order) senilai Rp 1.375.170.793. " +
  "Proyeksi biaya penyelesaian Rp 1.320.000.000. " +
  "Catatan lokasi: luas lahan parkir sepeda motor adalah 4.500 m2, dekat gedung utama.";

function indonesianCostModelOutput(prompt, observations) {
  const group = validModelOutput(prompt);
  if (isExecutiveSummaryPrompt(prompt)) return group;
  const sourceId = documentContextFromPrompt(prompt)[0].source_id;
  return {
    ...group,
    cost_observations: observations.map((observation) => ({
      scope_level: "project",
      scope_label: null,
      period_label: null,
      as_of_date: null,
      status_label: null,
      source_id: sourceId,
      ...observation,
    })),
  };
}

async function extractIndonesianCostObservations(observations) {
  return await withLocalOllama(
    async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[1].content;
      return modelResponse(indonesianCostModelOutput(prompt, observations));
    },
    async () =>
      await extractDocumentGroups(
        job(indonesianCostSource, { fileName: "rab.txt", title: "RAB" }),
        [{ chunkIndex: 0, chunkText: indonesianCostSource, sectionLabel: "RAB" }],
        { parserVersion: "cost-evidence-test-v1" },
        memoryGroupStore(),
      ),
  );
}

test("Indonesian procurement wording (RAB/pagu/HPS/terbayar/PO/proyeksi) is recognized as its cost measure", async () => {
  const outcome = await extractIndonesianCostObservations([
    { measure: "approved_baseline", source_value: "Rp 1.309.670.793" },
    { measure: "actual_to_date", source_value: "Rp 450.000.000" },
    { measure: "committed", source_value: "Rp 1.375.170.793" },
    { measure: "eac", source_value: "Rp 1.320.000.000" },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  const observations = outcome.extraction.cost_observations;
  assert.deepEqual(
    observations.map((observation) => observation.measure),
    ["approved_baseline", "actual_to_date", "committed", "eac"],
  );
  assert.equal(
    outcome.extraction.quality_warnings.filter((warning) => warning.includes("measure does not match")).length,
    0,
    outcome.extraction.quality_warnings.join(" "),
  );
});

test("a cost value with no recognizable role wording nearby is still excluded after the vocabulary expansion", async () => {
  const outcome = await extractIndonesianCostObservations([
    // "Luas bangunan" (building floor area) sits far from every cost-role
    // cue; claiming it as an approved baseline must still be rejected.
    { measure: "approved_baseline", source_value: "4.500 m2" },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  assert.deepEqual(outcome.extraction.cost_observations, []);
  assert.ok(
    outcome.extraction.quality_warnings.some((warning) => warning.includes("measure does not match")),
    outcome.extraction.quality_warnings.join(" "),
  );
});

const milestoneSource =
  "MASTER GANTT Kick-off: 18 September 2026. DM: 31-Oct-2026. " +
  "Administrative closeout: 31 December 2026. Baseline disetujui: 18 September 2026 (kick-off). " +
  "Catatan lokasi: kantor proyek berjarak 4.500 m2 dari pintu utama.";

function milestoneModelOutput(prompt, milestones) {
  const group = validModelOutput(prompt);
  if (isExecutiveSummaryPrompt(prompt)) return group;
  const sourceId = documentContextFromPrompt(prompt)[0].source_id;
  return {
    ...group,
    assurance_observations: {
      ...group.assurance_observations,
      milestones: milestones.map((milestone) => ({
        scope_level: "project",
        scope_label: null,
        period_label: null,
        as_of_date: null,
        date: null,
        source_id: sourceId,
        ...milestone,
      })),
    },
  };
}

async function extractMilestones(milestones) {
  return await withLocalOllama(
    async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[1].content;
      return modelResponse(milestoneModelOutput(prompt, milestones));
    },
    async () =>
      await extractDocumentGroups(
        job(milestoneSource, { fileName: "gantt.txt", title: "Master Gantt" }),
        [{ chunkIndex: 0, chunkText: milestoneSource, sectionLabel: "Master Gantt" }],
        { parserVersion: "milestone-date-test-v1" },
        memoryGroupStore(),
      ),
  );
}

test("milestone dates written as 'D Month YYYY' or 'D-Mon-YYYY' are normalized to ISO, not left null", async () => {
  const outcome = await extractMilestones([
    { label: "Kick-off", raw_date: "18 September 2026", excerpt: "Kick-off: 18 September 2026" },
    { label: "DM", raw_date: "31-Oct-2026", excerpt: "DM: 31-Oct-2026" },
    { label: "Administrative closeout", raw_date: "31 December 2026", excerpt: "Administrative closeout: 31 December 2026" },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  const milestones = outcome.extraction.assurance_observations.milestones;
  assert.deepEqual(
    milestones.map((milestone) => milestone.date),
    ["2026-09-18", "2026-10-31", "2026-12-31"],
  );
});

test("a milestone raw_date with a trailing non-date remark still normalizes, ignoring the remark", async () => {
  const outcome = await extractMilestones([
    {
      label: "Baseline disetujui",
      raw_date: "18 September 2026 (kick-off)",
      excerpt: "Baseline disetujui: 18 September 2026 (kick-off)",
    },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  const milestones = outcome.extraction.assurance_observations.milestones;
  assert.equal(milestones.length, 1);
  assert.equal(milestones[0].date, "2026-09-18");
  assert.equal(milestones[0].raw_date, "18 September 2026 (kick-off)");
});

test("a milestone raw_date with no recognizable date wording stays a gap (date: null), not a guess", async () => {
  const outcome = await extractMilestones([
    // Not a date at all; must never be coerced into one.
    {
      label: "Catatan lokasi",
      raw_date: "4.500 m2 dari pintu utama",
      excerpt: "Catatan lokasi: kantor proyek berjarak 4.500 m2 dari pintu utama",
    },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  const milestones = outcome.extraction.assurance_observations.milestones;
  assert.equal(milestones.length, 1);
  assert.equal(milestones[0].date, null);
  assert.equal(milestones[0].raw_date, "4.500 m2 dari pintu utama");
});

test("a stage-counter period label never fabricates a record date while genuine cut-off, as-of, due, and period wording stay accepted", async () => {
  // One chunk per scenario so each citation's narrative is judged in isolation.
  const stagedChunks = [
    // Fabrication: the only record-cue wording is a stage counter whose tail
    // looks like a date; the ISO string is a document number, not a date.
    "Berita Acara No. 12/AST/2026-01-02. Periode: Tahap 2 Januari 2026. Actual cost to date USD 600,000.",
    // Duplicate wording of the same date: a genuine cut-off plus the stage form.
    "Cut-off: 2026-01-02. Periode: Tahap 2 Januari 2026. Actual cost to date USD 600,000.",
    // Valid spaced form with no ISO duplicate: nothing fabricates 2026-01-02.
    "Baseline disetujui as of 2 Januari 2026: USD 500,000.",
    // A plain-date period field is not a date fabrication, and due wording
    // still proves a milestone date.
    "Periode: 2 Januari 2026. Progress pekerjaan: 5%. Due date penyelesaian struktur: 3 Februari 2026.",
  ];
  const chunks = stagedChunks.map((chunkText, chunkIndex) => ({
    chunkIndex,
    chunkText,
    sectionLabel: "Laporan",
  }));

  const outcome = await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document") || isExecutiveSummaryPrompt(prompt)) {
      return modelResponse(validModelOutput(prompt));
    }
    const range = /global source chunk indexes (\d+)-(\d+)/.exec(prompt);
    const [start, end] = range ? [Number(range[1]), Number(range[2])] : [0, Infinity];
    const sourceIdByChunk = new Map(
      documentContextFromPrompt(prompt).map((reference) => [reference.chunk_index, reference.source_id]),
    );
    const chunkOf = (sourceId) =>
      [...sourceIdByChunk.entries()].find(([, id]) => id === sourceId)?.[0];
    const inRange = (observation) => {
      const chunkIndex = chunkOf(observation.source_id);
      return chunkIndex !== undefined && chunkIndex >= start && chunkIndex <= end;
    };
    const cost = (chunkIndex, observation) => ({
      scope_level: "project",
      scope_label: null,
      period_label: null,
      as_of_date: null,
      status_label: null,
      source_id: sourceIdByChunk.get(chunkIndex),
      ...observation,
    });
    const milestone = (chunkIndex, observation) => ({
      scope_level: "project",
      scope_label: null,
      period_label: null,
      as_of_date: null,
      date: null,
      source_id: sourceIdByChunk.get(chunkIndex),
      ...observation,
    });
    return modelResponse({
      ...validModelOutput(prompt),
      cost_observations: [
        // Claims the fabricated stage-tail date as its cut-off: must be excluded.
        cost(0, { measure: "actual_to_date", source_value: "USD 600,000", as_of_date: "2026-01-02", excerpt: "Berita Acara No. 12/AST/2026-01-02." }),
        // Same date, but the cited narrative states it in a genuine cut-off field
        // next to the duplicate stage form: must be accepted.
        cost(1, { measure: "actual_to_date", source_value: "USD 600,000", as_of_date: "2026-01-02", excerpt: "Cut-off: 2026-01-02." }),
        // The spaced "as of 2 Januari 2026" wording states no ISO date, so the
        // row stays valid with a null cut-off (a gap, not a guess).
        cost(2, { measure: "approved_baseline", source_value: "USD 500,000", as_of_date: null, excerpt: "Baseline disetujui as of 2 Januari 2026: USD 500,000." }),
        // Normalizing the spaced wording into an ISO cut-off claim is still
        // rejected: the ISO form is absent from the cited source.
        cost(2, { measure: "approved_baseline", source_value: "USD 500,000", as_of_date: "2026-01-02", excerpt: "Baseline disetujui as of 2 Januari 2026: USD 500,000." }),
      ].filter(inRange),
      assurance_observations: {
        milestones: [
          // Claims the stage counter as its date: the row is retained for review
          // but no day is derived (a gap, not a guess).
          milestone(0, { label: "Tahap 2", raw_date: "2 Januari 2026", excerpt: "Periode: Tahap 2 Januari 2026." }),
          // The due-date wording proves the milestone reading.
          milestone(3, { label: "Penyelesaian struktur", raw_date: "3 Februari 2026", excerpt: "Due date penyelesaian struktur: 3 Februari 2026." }),
        ].filter(inRange),
        progress: [{
          raw_value: "5%",
          percent: 5,
          scope_level: "project",
          scope_label: null,
          period_label: null,
          as_of_date: null,
          excerpt: "Periode: 2 Januari 2026. Progress pekerjaan: 5%.",
          source_id: sourceIdByChunk.get(3),
        }].filter(inRange),
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  }, async () =>
    await extractDocumentGroups(
      job(stagedChunks.join("\n\n"), { fileName: "laporan.txt", title: "Laporan Mingguan" }),
      chunks,
      { parserVersion: "stage-counter-date-test-v1" },
      memoryGroupStore(),
    ));

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  const extraction = outcome.extraction;
  if (process.env.DEBUG_STAGE_COUNTER) {
    console.log("COSTS", JSON.stringify(extraction.cost_observations.map((o) => [o.measure, o.as_of_date])));
    console.log("MILESTONES", JSON.stringify(extraction.assurance_observations.milestones.map((m) => [m.label, m.date])));
    console.log("WARNINGS", JSON.stringify(extraction.quality_warnings, null, 2));
  }
  // The genuine cut-off and the gap-only spaced-form row survive; the
  // fabricated stage-tail cut-off and the ISO-claim without ISO wording are
  // excluded, not accepted.
  assert.deepEqual(
    extraction.cost_observations.map((observation) => [observation.measure, observation.as_of_date]),
    [["actual_to_date", "2026-01-02"], ["approved_baseline", null]],
  );
  assert.ok(
    extraction.quality_warnings.some((warning) =>
      warning.includes("cost_observations[0]") &&
      warning.includes("cannot be attributed to an explicitly labelled record date"),
    ),
    extraction.quality_warnings.join(" "),
  );
  assert.ok(
    extraction.quality_warnings.some((warning) =>
      warning.includes("cost_observations[3]") &&
      warning.includes("is not present in the cited source"),
    ),
    extraction.quality_warnings.join(" "),
  );
  // The stage counter states no day: its milestone row is retained but the
  // derived date stays null (a gap, not a guess). The due-date milestone is
  // derived normally.
  assert.deepEqual(
    extraction.assurance_observations.milestones.map((milestone) => [milestone.label, milestone.date]),
    [["Tahap 2", null], ["Penyelesaian struktur", "2026-02-03"]],
  );
  assert.deepEqual(
    extraction.assurance_observations.progress.map((progress) => [progress.percent, progress.period_label]),
    [[5, null]],
  );
});

// Variant C integration through the real parser + production extraction path
// with a fake provider. One workbook holds a structured XLSX table whose rows
// mix a provable progress row, an unrecognized milestone row (raw-text dates
// without record/due role cues), and a stored-formula percent that must stay
// review; a second group adds narrative text so deterministic coverage stays
// incomplete there. The fake domain task echoes narrative-only rows when the
// prompt says structured rows were derived, and structured+narrative rows
// otherwise, so each run proves which ownership contract the worker applied.
test("deterministic-first ownership: derived rows are never dropped, incomplete coverage sends structured rows to the model, complete coverage keeps only narrative rows, and a validator failure falls back instead of claiming coverage", async () => {
  const JSZip = require("jszip");
  const cell = (reference, value) => `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const numberCell = (reference, value) => `<c r="${reference}"><v>${value}</v></c>`;
  const rowXml = (rowNumber, values) =>
    `<row r="${rowNumber}">${values.map((value) => value ?? "").join("")}</row>`;
  // Sheet 1 "Weekly": header A3:F3, data rows 4-6.
  // Row 4: provable — labeled scope, period week, cut-off date, Actual %.
  // Row 5: unrecognized milestone — raw-text ISO date columns with no
  //   record/due label ("Info Date"), so milestone/date attribution fails and
  //   the row must stay on the model route (no silent absence).
  // Row 6: percent lives in a stored-formula cell whose freshness is
  //   unestablished — the row must never be deterministically accepted.
  const weeklySheet = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1">${cell("A1", "Weekly progress report")}</row>` +
    `<row r="3">${["Subsystem / Scope", "Week", "Cut-off Date", "Actual %", "Milestone", "Due Date"]
      .map((value, index) => cell(`${String.fromCharCode(65 + index)}3`, value)).join("")}</row>` +
    rowXml(4, [cell("A4", "Alarm Kebencanaan"), cell("B4", "W4"), cell("C4", "2026-10-09"), cell("D4", "12.5%"), "", ""]) +
    rowXml(5, [cell("A5", "Kamera Pengawasan"), cell("B5", "W4"), cell("C5", "2026-10-09"), "", cell("E5", "Tower crane delivery"), cell("F5", "2026-02-03"), numberCell("G5", 7)]) +
    rowXml(6, [cell("A6", "Kontrol Akses"), cell("B6", "W4"), cell("C6", "2026-10-09"), `<c r="D6"><f>D4*2</f><v>25</v></c>`, "", ""]) +
    `</sheetData></worksheet>`;
  // Group 2 is plain text (a separate .txt file parsed by the real parser) so
  // its chunk stays truly narrative (no XLSX rowCells): the model's narrative
  // rows for it must be accepted.
  const narrativeText =
    "Weekly narrative notes. Physical progress: 30%. The foundations milestone completed on 2026-02-20. " +
    "Delivery evidence detail. ".repeat(6);
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Weekly" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file("xl/worksheets/sheet1.xml", weeklySheet);
  const workbook = await zip.generateAsync({ type: "nodebuffer" });

  const analysisOutput = (references) => ({
    facts: [],
    summary: {
      summary_text: "Source-backed assurance evidence for this group.",
      confidence: 0.8,
      quality_warning: null,
      sources: [{ source_id: references[0].source_id }],
    },
    health_snapshots: ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"].map((dimension) => ({
      dimension, score: null, status: "insufficient_evidence", evidence_coverage: 0,
      status_text: "none", source_summary: "none", snapshot_date: null, source_id: null,
    })),
    alerts: [],
    actions: [],
    group_metadata_suggestions: {
      suggested_document_date: null, detected_reporting_period: null,
      suggested_workstream: null, source_id: null,
    },
  });
  const narrativeRows = (references) => {
    const narrative = references.find((reference) => reference.text.includes("Physical progress: 30%"));
    return narrative
      ? {
        milestones: [{
          label: "Foundations milestone", raw_date: "2026-02-20", date: null,
          scope_level: "unknown", scope_label: null, scope_source_id: null,
          period_label: null, as_of_date: null,
          excerpt: "The foundations milestone completed on 2026-02-20.",
          source_id: narrative.source_id,
        }],
        progress: [{
          raw_value: "30%", percent: 30,
          scope_level: "unknown", scope_label: null, scope_source_id: null,
          period_label: null, as_of_date: null,
          excerpt: "Physical progress: 30%.",
          source_id: narrative.source_id,
        }],
      }
      : { milestones: [], progress: [] };
  };

  // Run 1 — the workbook alone: the structured group derives the provable
  // progress and due-date milestone rows deterministically; the formula row
  // and the bare-number milestone stay unresolved (review, model route). The
  // separate narrative .txt then proves the model route still reports its own
  // rows alongside determinism.
  let run1DomainPromptHasStructuredRule = null;
  const run1 = await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) return modelResponse(validModelOutput(prompt));
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(validModelOutput(prompt));
    if (prompt.includes("narrative assurance signals")) return modelResponse(analysisOutput(documentContextFromPrompt(prompt)));
    run1DomainPromptHasStructuredRule = prompt.includes("Structured (spreadsheet) progress and milestone rows are yours to report");
    const references = documentContextFromPrompt(prompt);
    return modelResponse({
      cost_observations: [],
      assurance_observations: {
        ...narrativeRows(references),
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  }, async () => {
    const result = await processDocumentJob(
      job(workbook, { fileName: "weekly.xlsx", title: "Weekly Progress Report" }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed", `${result.errorCode ?? ""} ${result.processing_error ?? ""}`);
    const narrative = await processDocumentJob(
      job(Buffer.from(narrativeText, "utf8"), {
        fileName: "notes.txt", title: "Weekly narrative notes", jobId: "notes-job",
        projectId: "project-1", documentId: "document-notes",
      }),
      memoryGroupStore(),
    );
    assert.equal(narrative.status, "completed", `${narrative.errorCode ?? ""} ${narrative.processing_error ?? ""}`);
    return { result, narrative };
  });

  // The workbook's structured group: derived progress row keeps its cut-off;
  // the unrecognized bare-number cell and the cached-formula percent stay
  // unresolved (never deterministically accepted, never silently absent).
  assert.equal(run1.result.assurance_observations.progress.length, 1, JSON.stringify(run1.result.assurance_observations.progress));
  const derivedRow = run1.result.assurance_observations.progress[0];
  assert.equal(derivedRow.percent, 12.5);
  assert.equal(derivedRow.as_of_date, "2026-10-09");
  assert.equal(derivedRow.source_location?.kind, "xlsx");
  assert.ok(!run1.result.assurance_observations.progress.some((row) => row.percent === 25));
  // The workbook run stays flagged for review: unresolved formula cells force
  // formula review messaging and the ambiguous XLSX group needs a candidate
  // interpretation, so absence of the formula percent is never read as
  // evidence there is none.
  assert.match(
    run1.result.processing_error ?? "",
    /Formula results are unavailable|ambiguous XLSX group/i,
  );
  const milestoneDates = run1.result.assurance_observations.milestones.map((milestone) => milestone.date);
  assert.ok(milestoneDates.includes("2026-02-03"), JSON.stringify(run1.result.assurance_observations.milestones));
  const coverage1 = Object.fromEntries(run1.result.assurance_observation_coverage.map((row) => [row.domain, row.state]));
  // The ambiguous workbook group keeps the domains it actually speaks for at
  // ambiguous_conflicting — the group's headers/sheet name carry schedule
  // ("Milestone", "Due Date") and progress ("Actual %", "Weekly") cues — while
  // risk, which the workbook has no signal for, stays absent instead of being
  // blanket-poisoned by the candidate ambiguity.
  assert.equal(coverage1.schedule, "ambiguous_conflicting");
  assert.equal(coverage1.progress, "ambiguous_conflicting");
  assert.equal(coverage1.risk, "absent");
  // The workbook's structured group told the domain task it owns structured
  // rows (coverage incomplete: formula row + unrecognized milestone row).
  assert.equal(run1DomainPromptHasStructuredRule, true);
  // The narrative document's own run accepts the model's narrative rows —
  // the model route still reports what it finds.
  assert.ok(run1.narrative.assurance_observations.progress.some((row) => row.percent === 30), JSON.stringify(run1.narrative.assurance_observations.progress));
  assert.ok(run1.narrative.assurance_observations.milestones.some((milestone) => milestone.date === "2026-02-20"), JSON.stringify(run1.narrative.assurance_observations.milestones));

  // Run 2 — the same workbook cached/failed deliberately: a domain payload
  // that fails validation must fall back to the full model route (attempt 2
  // narrates), never reduce the group to silently-absent rows.
  let run2DomainCalls = 0;
  const run2 = await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) return modelResponse(validModelOutput(prompt));
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(validModelOutput(prompt));
    if (prompt.includes("narrative assurance signals")) {
      return modelResponse(analysisOutput(documentContextFromPrompt(prompt)));
    }
    run2DomainCalls += 1;
    const references = documentContextFromPrompt(prompt);
    const base = {
      cost_observations: [],
      assurance_observations: {
        ...narrativeRows(references),
        risk_snapshots: [],
        risk_register_statements: [],
      },
    };
    if (run2DomainCalls === 1) {
      // Invalid domain output: a broken citation on the narrative milestone.
      base.assurance_observations.milestones = base.assurance_observations.milestones.map((row) => ({
        ...row, source_id: `${row.source_id}-missing`,
      }));
      return modelResponse(base);
    }
    return modelResponse(base);
  }, async () => {
    const result = await processDocumentJob(
      job(workbook, { fileName: "weekly.xlsx", title: "Weekly Progress Report", jobId: "retry-job" }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed", `${result.errorCode ?? ""} ${result.processing_error ?? ""}`);
    return result;
  });
  assert.ok(run2DomainCalls >= 2, "the failing domain attempt retried instead of failing the group");
  assert.equal(run2.assurance_observations.progress.length, 1);
  assert.ok(run2.assurance_observations.progress.some((row) => row.source_location?.kind === "xlsx" && row.percent === 12.5));
  assert.ok(
    run2.assurance_observations.milestones.some((milestone) => milestone.date === "2026-02-03"),
    JSON.stringify(run2.assurance_observations.milestones),
  );
});

test("a cost value absent from its cited source is excluded, not accepted", async () => {
  const outcome = await extractCostObservations([
    { measure: "eac", source_value: "USD 9,999,999" },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  assert.deepEqual(outcome.extraction.cost_observations, []);
  assert.ok(
    outcome.extraction.quality_warnings.some((warning) =>
      warning.includes("cost_observations[0]") &&
      warning.includes("source_value is not present in the cited source"),
    ),
    outcome.extraction.quality_warnings.join(" "),
  );
});

test("an unknown cost measure or scope is excluded with a review warning", async () => {
  const outcome = await extractCostObservations([
    { measure: "forecast", source_value: "USD 1,312,500" },
    { measure: "eac", source_value: "USD 1,312,500", scope_level: "wbs", scope_label: null },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  assert.deepEqual(outcome.extraction.cost_observations, []);
  assert.ok(
    outcome.extraction.quality_warnings.some((warning) => warning.includes("measure is invalid")),
  );
  assert.ok(
    outcome.extraction.quality_warnings.some((warning) =>
      warning.includes("scope_label is required for a work-package cost value"),
    ),
  );
});

test("a WBS cost value captures the work-package identity, and a project total drops it", async () => {
  const outcome = await extractCostObservations([
    {
      measure: "eac",
      source_value: "USD 900,000",
      scope_level: "wbs",
      scope_label: "1.2 Build",
      wbs_code: "1.2",
      wbs_parent_code: "1",
      wbs_name: "Build phase",
      scope_description: "Construction of the core platform",
    },
    // A project total carries no work-package identity even if one is stated.
    {
      measure: "approved_baseline",
      source_value: "USD 1,250,000",
      wbs_code: "1",
      wbs_name: "Whole project",
      scope_description: "Everything",
    },
  ]);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  const observations = outcome.extraction.cost_observations;

  const wbs = observations.find((observation) => observation.scope_level === "wbs");
  assert.ok(wbs, "expected a WBS observation");
  assert.deepEqual(
    [wbs.wbs_code, wbs.wbs_parent_code, wbs.wbs_name, wbs.scope_description],
    ["1.2", "1", "Build phase", "Construction of the core platform"],
  );
  assert.equal(wbs.scope_label, "1.2 Build");

  const project = observations.find((observation) => observation.scope_level === "project");
  assert.ok(project, "expected a project observation");
  assert.deepEqual(
    [project.wbs_code, project.wbs_parent_code, project.wbs_name, project.scope_description],
    [null, null, null, null],
  );
});

test("a task mention inside a cost citation does not prove WBS scope", async () => {
  const source =
    "Approved baseline amount: USD 100. Task: Alarm Kebencanaan | Progress: 20%.";
  const outcome = await extractCostObservations([
    {
      measure: "approved_baseline",
      source_value: "USD 100",
      scope_level: "wbs",
      scope_label: "Alarm Kebencanaan",
    },
  ], source);

  assert.equal(outcome.ok, true, `${outcome.errorCode}: ${outcome.errorMessage}`);
  assert.deepEqual(outcome.extraction.cost_observations, []);
  assert.match(
    outcome.extraction.quality_warnings.join(" "),
    /scope_label must be supported by a structural scope source/,
  );
});

test("a provider quota defers the remaining groups for retry instead of reporting absent evidence", async () => {
  const store = memoryGroupStore();
  const source = sourceDocument("QUOTA");
  let quotaExhausted = true;
  let groupCalls = [];
  let releaseFirstGroup;
  const firstGroupGate = new Promise((resolve) => { releaseFirstGroup = resolve; });
  let markFirstDomainStarted;
  const firstDomainStarted = new Promise((resolve) => { markFirstDomainStarted = resolve; });
  let markDeferredCheckpoint;
  const deferredCheckpointSaved = new Promise((resolve) => { markDeferredCheckpoint = resolve; });
  const saveGroup = store.saveGroup.bind(store);
  store.saveGroup = async (row) => {
    await saveGroup(row);
    if (row.status === "failed") markDeferredCheckpoint();
  };

  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    if (isExecutiveSummaryPrompt(prompt)) return modelResponse(validModelOutput(prompt));
    const chunkIndex = documentContextFromPrompt(prompt)[0].chunk_index;
    groupCalls.push(chunkIndex);
    if (quotaExhausted && chunkIndex === 0 && prompt.includes("Task: collect every source-backed cost")) {
      markFirstDomainStarted();
      await firstGroupGate;
    }
    if (quotaExhausted && chunkIndex === 2) {
      await firstDomainStarted;
      return new Response(JSON.stringify({ error: "quota exceeded" }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    }
    return modelResponse(validModelOutput(prompt));
  }, async () => {
    const firstAttempt = processDocumentJob(job(source, { fileName: "quota.txt" }), store);
    let timeout;
    try {
      await Promise.race([
        deferredCheckpointSaved,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("429 group was not checkpointed")), 5_000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      releaseFirstGroup();
    }
    const deferred = await firstAttempt;
    assert.equal(deferred.status, "failed");
    assert.equal(deferred.errorCode, "llm_provider_transient_failure");

    const firstAttemptRows = [...store.rows.values()];
    const deferredRow = firstAttemptRows.find((row) => row.status === "failed");
    assert.ok(deferredRow, "the 429 group remains deferred instead of becoming absent");
    const completedBeforeRetry = firstAttemptRows.filter((row) => row.status === "completed");
    assert.ok(completedBeforeRetry.length, "some completed groups are checkpointed for reuse");
    const completedGroupKeys = new Set(completedBeforeRetry.map((row) => row.groupKey));
    const completedStartChunks = new Set(completedBeforeRetry.map((row) => row.chunkStartIndex));
    assert.equal(deferredRow.result, null);
    assert.ok(deferredRow.attemptCount >= 1);
    assert.match(deferredRow.lastError, /HTTP 429/);

    // The typed transient failure leaves evidence unclassified; it is not an
    // absence result. Previously completed checkpoints are the retry boundary.
    quotaExhausted = false;
    groupCalls = [];
    const retried = await processDocumentJob(job(source, { fileName: "quota.txt" }), store);
    assert.equal(retried.status, "completed", `${retried.errorCode}: ${retried.errorMessage}`);
    const retryStartChunks = new Set(groupCalls);
    assert.ok(
      [...completedStartChunks].every((chunkIndex) => !retryStartChunks.has(chunkIndex)),
      "retry does not send groups with completed checkpoints",
    );
    const resumedGroups = [...store.rows.values()].filter(
      (row) => row.status === "completed" && !completedGroupKeys.has(row.groupKey),
    );
    assert.ok(
      resumedGroups.some((row) => row.groupKey === deferredRow.groupKey),
      "retry sends the group deferred by HTTP 429",
    );
    assert.ok(
      resumedGroups.some((row) => row.groupKey !== deferredRow.groupKey),
      "retry also sends a group that had not started before deferral",
    );
    assert.ok(
      resumedGroups.every((row) => retryStartChunks.has(row.chunkStartIndex)),
      "every newly completed group was actually sent on retry",
    );
    assert.deepEqual(
      [...new Set([...store.rows.values()].map((row) => row.status))],
      ["completed"],
    );
  });
});


test("structured assurance preserves source versions and excludes unsupported progress", async () => {
  const source = "Progress: 8% — June 2026. Risk R-1: Delay is Open and rated High.";
  for (const percent of [8, 80]) {
    const outcome = await withLocalOllama(async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[1].content;
      if (prompt.startsWith("Classify the entire document") || isExecutiveSummaryPrompt(prompt)) {
        return modelResponse(validModelOutput(prompt));
      }
      const sourceId = documentContextFromPrompt(prompt)[0].source_id;
      return modelResponse({
        ...validModelOutput(prompt),
        assurance_observations: {
          milestones: [],
          progress: [{
            raw_value: "8%", percent, scope_level: "project", scope_label: null,
            period_label: "June 2026", as_of_date: null,
            excerpt: "Progress: 8% — June 2026.", source_id: sourceId,
          }],
          risk_snapshots: [{
            risk_id: "R-1", name: "Delay", description: null, status: "Open",
            rating_label: "High", rating_value: null, scale_label: null,
            owner: null, mitigation: null, mitigation_due_date: null,
            raw_mitigation_due_date: null, wbs: null, period_label: null, as_of_date: null,
            raw_value: "Risk R-1: Delay is Open and rated High.",
            excerpt: "Risk R-1: Delay is Open and rated High.", source_id: sourceId,
          }],
          risk_register_statements: [],
        },
      });
    }, async () => await extractDocumentGroups(
      job(source),
      [{ chunkIndex: 0, chunkText: source }],
      { parserVersion: "structured-assurance-test-v1" },
      memoryGroupStore(),
    ));
    assert.equal(outcome.ok, true);
    const extraction = outcome.extraction;
    assert.match(extraction.source_content_hash, /^[0-9a-f]{64}$/);
    assert.equal(extraction.parser_version, "structured-assurance-test-v1");
    assert.equal(extraction.assurance_observation_contract_version, "pmo-assurance-observations/1");
    assert.deepEqual(extraction.assurance_observations.progress.map((item) => item.percent), percent === 8 ? [8] : []);
    assert.equal(extraction.assurance_observations.risk_snapshots.length, 1);
    const coverage = Object.fromEntries(extraction.assurance_observation_coverage.map((row) => [row.domain, row.state]));
    assert.equal(coverage.progress, percent === 8 ? "processed" : "unprocessed");
    assert.equal(coverage.risk, "processed");
  }
});

// A per-cell XLSX reference pins one exact cell, so an unresolved formula in a
// sibling cell on the same row must not disqualify it. The formula cell itself
// and the full-row reference that spans its column stay disqualifying.
test("a per-cell citation survives a sibling cell's unresolved formula while the formula cell and its row citation stay rejected", async () => {
  const rowLocation = {
    kind: "xlsx",
    sheetName: "Weekly",
    tableNumber: 0,
    rowStart: 12,
    rowEnd: 12,
    cellRangeStart: "A12",
    cellRangeEnd: "C12",
  };
  const cellReference = (sourceId, column, text) => ({
    sourceId,
    chunkIndex: 0,
    text,
    modelText: text,
    sourceLocation: {
      ...rowLocation,
      cellRangeStart: `${column}12`,
      cellRangeEnd: `${column}12`,
    },
  });
  const rowText = "Progress: 25% | Cost: 1,000 | Remaining: =B12*2 (no cached value)";
  const chunks = [{
    chunkIndex: 0,
    chunkText: rowText,
    sectionLabel: "Weekly",
    sourceLocation: rowLocation,
    formulaCells: [{
      sheetName: "Weekly",
      cellReference: "C12",
      formula: "=B12*2",
      formulaCacheStatus: "missing_cache",
      formulaCacheType: null,
      formulaCacheRaw: null,
      cacheProvenance: null,
      rowStart: 12,
      rowEnd: 12,
    }],
    sourceReferences: [
      { sourceId: "c0s0", chunkIndex: 0, text: rowText, modelText: rowText, sourceLocation: rowLocation },
      cellReference("c0s1", "A", "Progress: 25%"),
      cellReference("c0s2", "B", "Cost: 1,000"),
      cellReference("c0s3", "C", "Remaining: =B12*2 (no cached value); formula cache: missing_cache"),
    ],
  }];

  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document") || isExecutiveSummaryPrompt(prompt)) {
      return modelResponse(validModelOutput(prompt));
    }
    const output = validModelOutput(prompt);
    output.facts = [
      // Milestone-shaped claims: a bare "Progress: 25%" is no longer accepted as
      // a milestone fact, so the fixture states a milestone that carries the
      // same source-backed percentage. A literal cell in column A, disjoint
      // from the unresolved formula in C.
      { fact_type: "milestone", extracted_text: "Topping off reached 25% complete", original_value: "Topping off reached 25% complete", confidence: 0.8, source_id: "c0s1" },
      // The retained full-row reference spans the formula column.
      { fact_type: "milestone", extracted_text: "Topping off reached 25% complete", original_value: "Topping off reached 25% complete", confidence: 0.8, source_id: "c0s0" },
      // The unresolved formula cell itself.
      { fact_type: "milestone", extracted_text: "Topping off reached 25% complete", original_value: "Topping off reached 25% complete", confidence: 0.8, source_id: "c0s3" },
    ];
    const progressCandidate = (source_id) => ({
      raw_value: "25%", percent: 25, scope_level: "project", scope_label: null,
      period_label: null, as_of_date: null, excerpt: "Progress: 25%", source_id,
    });
    output.assurance_observations.progress = [
      progressCandidate("c0s1"),
      progressCandidate("c0s0"),
      progressCandidate("c0s3"),
    ];
    return modelResponse(output);
  }, async () => {
    const result = await extractDocumentGroups(
      job("formula-guard-per-cell"),
      chunks,
      { parserVersion: "formula-guard-test-v1" },
      memoryGroupStore(),
    );
    assert.equal(result.ok, true, `${result.errorCode}: ${result.errorMessage}`);
    assert.deepEqual(
      result.extraction.facts.map((fact) => [fact.extracted_text, fact.evidence_chunk_index]),
      [["Topping off reached 25% complete", 0]],
    );
    const progress = result.extraction.assurance_observations.progress;
    assert.equal(progress.length, 1);
    assert.equal(progress[0]?.source_location?.cellRangeStart, "A12");
    assert.equal(progress[0]?.measure_kind, "unspecified");
    assert.equal(progress[0]?.period_basis, null);
    const warnings = result.extraction.quality_warnings.join(" ");
    assert.doesNotMatch(warnings, /facts\[0\]/);
    assert.match(warnings, /facts\[1\] was excluded because facts\[1\]\.source_id cites formula_result_unavailable/);
    assert.match(warnings, /facts\[2\] was excluded because facts\[2\]\.source_id cites formula_result_unavailable/);
    assert.match(warnings, /progress\[1\] was excluded/);
    assert.match(warnings, /progress\[2\] was excluded/);
    // An unresolved formula still keeps every evidence domain unprocessed.
    assert.deepEqual(
      result.extraction.assurance_observation_coverage.map((row) => row.state),
      ["unprocessed", "unprocessed", "unprocessed", "unprocessed"],
    );
  });
});

// A reference without a column range (non-XLSX, the synthetic fallback, or an
// older persisted payload) keeps the conservative row-only rule.
test("a citation without a column range stays conservative when its row has an unresolved formula", async () => {
  const sourceLocation = { kind: "xlsx", sheetName: "Legacy", rowStart: 12, rowEnd: 12 };
  const text = "Legacy: 42 units";
  const chunks = [{
    chunkIndex: 0,
    chunkText: text,
    sectionLabel: "Legacy",
    sourceLocation,
    formulaCells: [{
      sheetName: "Legacy",
      cellReference: "B12",
      formula: "=SUM(A12:A11)",
      formulaCacheStatus: "cached_error",
      formulaCacheType: "error",
      formulaCacheRaw: "#DIV/0!",
      cacheProvenance: null,
      rowStart: 12,
      rowEnd: 12,
    }],
    sourceReferences: [{ sourceId: "c0s0", chunkIndex: 0, text, modelText: text, sourceLocation }],
  }];

  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document") || isExecutiveSummaryPrompt(prompt)) {
      return modelResponse(validModelOutput(prompt));
    }
    const output = validModelOutput(prompt);
    output.facts = [
      { fact_type: "risk", extracted_text: text, original_value: text, confidence: 0.8, source_id: "c0s0" },
    ];
    return modelResponse(output);
  }, async () => {
    const result = await extractDocumentGroups(
      job("formula-guard-legacy"),
      chunks,
      { parserVersion: "formula-guard-test-v1" },
      memoryGroupStore(),
    );
    assert.equal(result.ok, true, `${result.errorCode}: ${result.errorMessage}`);
    assert.deepEqual(result.extraction.facts, []);
    assert.match(
      result.extraction.quality_warnings.join(" "),
      /facts\[0\] was excluded because facts\[0\]\.source_id cites formula_result_unavailable/,
    );
  });
});

test("openai-compatible requests forward XASS_LLM_REASONING_EFFORT when configured and omit it when unset", async () => {
  const envKeys = [
    "XASS_LLM_PROVIDER",
    "XASS_CLOUD_LLM_API_KEY",
    "XASS_CLOUD_LLM_BASE_URL",
    "XASS_CLOUD_LLM_MODEL",
    "XASS_LLM_REASONING_EFFORT",
    "XASS_LLM_DISABLE_RESPONSE_FORMAT",
  ];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const savedFetch = globalThis.fetch;
  try {
    process.env.XASS_LLM_PROVIDER = "openai-compatible";
    process.env.XASS_CLOUD_LLM_API_KEY = "test-only-key";
    process.env.XASS_CLOUD_LLM_BASE_URL = "http://openai-compat.test/v1";
    process.env.XASS_CLOUD_LLM_MODEL = "deepseek-v4.1-flash";
    process.env.XASS_LLM_DISABLE_RESPONSE_FORMAT = "1";

    const bodies = [];
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(init.body);
      bodies.push(request);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(validModelOutput(request.messages[1].content)) } }] }),
        { status: 200 },
      );
    };

    delete process.env.XASS_LLM_REASONING_EFFORT;
    const withoutReasoning = await processDocumentJob(job(sourceDocument("NO-EFFORT", 1)), memoryGroupStore());
    assert.equal(withoutReasoning.status, "completed");
    assert.equal(bodies.every((body) => !("reasoning_effort" in body) && !("response_format" in body)), true);

    bodies.length = 0;
    process.env.XASS_LLM_REASONING_EFFORT = "none";
    const withReasoning = await processDocumentJob(job(sourceDocument("WITH-EFFORT", 1)), memoryGroupStore());
    assert.equal(withReasoning.status, "completed");
    assert.equal(bodies.length > 0 && bodies.every((body) => body.reasoning_effort === "none"), true);
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});

test("accepts JSON wrapped in an outer markdown fence while still rejecting extra JSON values", async () => {
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    return modelResponseContent(`\`\`\`json\n${JSON.stringify(validModelOutput(prompt))}\n\`\`\``);
  }, async () => {
    const result = await processDocumentJob(job(sourceDocument("FENCED", 1)), memoryGroupStore());
    assert.equal(result.status, "completed");
    assert.equal(result.facts.length, 1);
  });

  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (prompt.startsWith("Classify the entire document")) return modelResponse(validModelOutput(prompt));
    return modelResponseContent(`\`\`\`json\n${JSON.stringify(validModelOutput(prompt))}\n{"extra":true}\n\`\`\``);
  }, async () => {
    const rejected = await processDocumentJob(job(sourceDocument("FENCED-EXTRA", 1)), memoryGroupStore());
    assert.equal(rejected.status, "failed");
    assert.equal(rejected.errorCode, "llm_group_extraction_failed");
  });
});

test("XASS_EXTRACTION_MAX_GROUP_ATTEMPTS=1 and XASS_EXTRACTION_REUSE_PARTIAL_CACHE=1 skip double group retries", async () => {
  const keys = ["XASS_EXTRACTION_MAX_GROUP_ATTEMPTS", "XASS_EXTRACTION_REUSE_PARTIAL_CACHE"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.XASS_EXTRACTION_MAX_GROUP_ATTEMPTS = "1";
    process.env.XASS_EXTRACTION_REUSE_PARTIAL_CACHE = "1";
    const store = memoryGroupStore();
    let calls = 0;
    const text = sourceDocument("SINGLE-ATTEMPT", 1);
    const mock = async (_url, init) => {
      calls += 1;
      const prompt = JSON.parse(init.body).messages[1].content;
      const output = validModelOutput(prompt);
      if (!isExecutiveSummaryPrompt(prompt) && !prompt.startsWith("Classify the entire document") && Array.isArray(output.facts)) {
        output.facts.push({ ...output.facts[0], extracted_text: "x".repeat(5001) });
      }
      return modelResponse(output);
    };
    const cold = await withLocalOllama(mock, () => processDocumentJob(job(text), store));
    assert.equal(cold.status, "completed");
    assert.equal(cold.processing_status, "needs_review");
    // 1 classify + 2 group calls (analysis + domain, no second correction loop) + 1 summary = 4 calls.
    assert.equal(calls, 4);

    const warmCallsStart = calls;
    const warm = await withLocalOllama(mock, () => processDocumentJob(job(text), store));
    assert.equal(warm.status, "completed");
    // Warm run reuses the partial completed group: only classify + summary = 2 calls.
    assert.equal(calls - warmCallsStart, 2);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test("optional-only group warnings do not demote a document to needs_review", async () => {
  const store = memoryGroupStore();
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt) || prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    const sources = documentContextFromPrompt(prompt);
    const output = validModelOutput(prompt);
    if (prompt.includes("Task: analyze this bounded group")) {
      return modelResponse({
        ...output,
        sheet_interpretation: {
          interpretation_status: "resolved",
          structure_type: "table",
          sheet_name: "Weekly",
          source_ids: [sources[0].source_id],
        },
      });
    }
    return modelResponse(output);
  }, async () => {
    const result = await processDocumentJob(
      job(sourceDocument("OPT-ONLY", 1), {
        documentTypeHint: "progress_report",
        documentDateHint: "2026-06-09",
        reportingPeriodHint: "2026-06-01",
        workstreamHint: "Electrical",
      }),
      store,
    );
    assert.equal(result.status, "completed", result.processing_error ?? "");
    assert.equal(result.processing_status, "completed");
    assert.equal(result.processing_error, null);
    const checkpoint = [...store.rows.values()][0];
    assert.match(checkpoint.result.quality_warnings.join(" "), /sheet_interpretation/);
  });
});

test("conflicting suggested_workstream across groups stays non-blocking, while detected_reporting_period conflict still triggers needs_review", async () => {
  const workstreamOnlyText = sourceDocument("WS-CONFLICT", 6);
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt) || prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    const firstIndex = documentContextFromPrompt(prompt)[0].chunk_index;
    const output = validModelOutput(prompt);
    const source = documentContextFromPrompt(prompt)[0];
    output.group_metadata_suggestions = {
      suggested_document_date: "2026-06-09",
      detected_reporting_period: "2026-06-01",
      suggested_workstream: firstIndex < 3 ? "Electrical" : "Mechanical",
      source_id: source.source_id,
    };
    return modelResponse(output);
  }, async () => {
    const result = await processDocumentJob(
      job(workstreamOnlyText, {
        documentTypeHint: "progress_report",
        documentDateHint: "2026-06-09",
        reportingPeriodHint: "2026-06-01",
      }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed", result.processing_error ?? "");
    assert.equal(result.processing_status, "completed");
    assert.equal(result.processing_error, null);
  });

  const periodConflictText = sourceDocument("PERIOD-CONFLICT", 6);
  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt) || prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    const firstIndex = documentContextFromPrompt(prompt)[0].chunk_index;
    const output = validModelOutput(prompt);
    const source = documentContextFromPrompt(prompt)[0];
    output.group_metadata_suggestions = {
      suggested_document_date: "2026-06-09",
      detected_reporting_period: firstIndex < 3 ? "2026-06-01" : "2026-07-01",
      suggested_workstream: "Electrical",
      source_id: source.source_id,
    };
    return modelResponse(output);
  }, async () => {
    const result = await processDocumentJob(
      job(periodConflictText, {
        documentTypeHint: "progress_report",
        documentDateHint: "2026-06-09",
        workstreamHint: "Electrical",
      }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed", result.processing_error ?? "");
    assert.equal(result.processing_status, "needs_review");
    assert.match(result.processing_error ?? "", /Conflicting evidence groups disagreed on detected_reporting_period/);
  });
});

test("guarded-blank cached_empty formulas do not trigger needs_review", async () => {
  const JSZip = require("jszip");
  const cell = (reference, value) => `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1">${cell("A1", "Weekly progress report")}</row>` +
    `<row r="3">${["Subsystem / Scope", "Week", "Cut-off Date", "Actual %", "Variance"]
      .map((value, index) => cell(`${String.fromCharCode(65 + index)}3`, value)).join("")}</row>` +
    `<row r="4">${cell("A4", "Alarm Kebencanaan")}${cell("B4", "W4")}${cell("C4", "2026-10-09")}${cell("D4", "12.5%")}<c r="E4"><f>IF(D4="","",D4-0.1)</f><v>0.025</v></c></row>` +
    `<row r="5"><c r="E5" t="str"><f>IF(D5="","",D5-C5)</f><v></v></c></row>` +
    `</sheetData></worksheet>`;
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Weekly" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file("xl/worksheets/sheet1.xml", sheetXml);
  const workbook = await zip.generateAsync({ type: "nodebuffer" });

  await withLocalOllama(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt) || prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    const sources = documentContextFromPrompt(prompt);
    if (prompt.includes("Task: analyze this bounded group")) {
      return modelResponse({
        facts: [],
        summary: {
          summary_text: "Alarm Kebencanaan actual progress 12.5% as of 2026-10-09.",
          confidence: 0.9,
          quality_warning: null,
          sources: [{ source_id: sources[0].source_id }],
        },
        health_snapshots: ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"].map((dimension) => ({
          dimension,
          score: null,
          status: "insufficient_evidence",
          evidence_coverage: 0,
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
    return modelResponse({
      cost_observations: [],
      assurance_observations: {
        milestones: [],
        progress: [],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  }, async () => {
    const result = await processDocumentJob(
      job(workbook, {
        fileName: "guarded-blank.xlsx",
        title: "Guarded Blank Weekly",
        documentTypeHint: null,
        documentDateHint: null,
        reportingPeriodHint: null,
        workstreamHint: null,
      }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed", result.processing_error ?? "");
    assert.equal(result.processing_status, "completed", result.processing_error ?? "");
    assert.equal(result.processing_error, null);
    assert.ok(
      result.chunks.some((chunk) =>
        (chunk.parser_metadata.formulaCells ?? []).some((formula) =>
          formula.formulaCacheStatus === "cached_empty" ||
          // T06: the parser re-derives a same-sheet guarded blank into a
          // proven blank, so it surfaces as computed_same_sheet with an empty
          // result instead of an unavailable cached_empty one.
          (formula.formulaCacheStatus === "computed_same_sheet" && formula.formulaCacheRaw === "")),
      ),
      "guarded-blank cached_empty cell was still parsed",
    );
  });
});

test("direct cross-sheet references to guarded-blank cached_empty formulas do not trigger needs_review, while unguarded targets still do", async () => {
  const JSZip = require("jszip");
  const cell = (reference, value) => `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const buildWorkbook = async (summaryFormula, targetFormula) => {
    const weeklyXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1">${cell("A1", "Weekly progress report")}</row>` +
      `<row r="3">${["Subsystem / Scope", "Week", "Cut-off Date", "Actual %", "Variance"]
        .map((value, index) => cell(`${String.fromCharCode(65 + index)}3`, value)).join("")}</row>` +
      `<row r="4">${cell("A4", "Alarm Kebencanaan")}${cell("B4", "W4")}${cell("C4", "2026-10-09")}${cell("D4", "12.5%")}<c r="E4"><f>IF(D4="","",D4-0.1)</f><v>0.025</v></c></row>` +
      `<row r="5"><c r="E5" t="str"><f>${targetFormula}</f><v></v></c></row>` +
      `</sheetData></worksheet>`;
    const summaryXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1">${cell("A1", "PM Summary")}</row>` +
      `<row r="3">${cell("A3", "Subsystem")}${cell("B3", "Status")}</row>` +
      `<row r="4">${cell("A4", "Alarm Kebencanaan")}<c r="B4" t="str"><f>${summaryFormula}</f><v></v></c></row>` +
      `</sheetData></worksheet>`;
    const zip = new JSZip();
    zip.file("xl/workbook.xml", `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Weekly" sheetId="1" r:id="rId1"/><sheet name="PM Summary" sheetId="2" r:id="rId2"/></sheets></workbook>`);
    zip.file("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`);
    zip.file("xl/worksheets/sheet1.xml", weeklyXml);
    zip.file("xl/worksheets/sheet2.xml", summaryXml);
    return await zip.generateAsync({ type: "nodebuffer" });
  };

  const mock = async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    if (isExecutiveSummaryPrompt(prompt) || prompt.startsWith("Classify the entire document")) {
      return modelResponse(validModelOutput(prompt));
    }
    const sources = documentContextFromPrompt(prompt);
    if (prompt.includes("Task: analyze this bounded group")) {
      return modelResponse({
        facts: [],
        summary: {
          summary_text: "Alarm Kebencanaan actual progress 12.5% as of 2026-10-09.",
          confidence: 0.9,
          quality_warning: null,
          sources: [{ source_id: sources[0].source_id }],
        },
        health_snapshots: ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"].map((dimension) => ({
          dimension,
          score: null,
          status: "insufficient_evidence",
          evidence_coverage: 0,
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
    return modelResponse({
      cost_observations: [],
      assurance_observations: {
        milestones: [],
        progress: [],
        risk_snapshots: [],
        risk_register_statements: [],
      },
    });
  };

  const cleanWorkbook = await buildWorkbook("'Weekly'!E5", 'IF(D5="","",D5-C5)');
  await withLocalOllama(mock, async () => {
    const result = await processDocumentJob(
      job(cleanWorkbook, {
        fileName: "guarded-blank-ref.xlsx",
        title: "Guarded Blank Ref",
        documentTypeHint: null,
        documentDateHint: null,
        reportingPeriodHint: null,
        workstreamHint: null,
      }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed", result.processing_error ?? "");
    assert.equal(result.processing_status, "completed", result.processing_error ?? "");
    assert.equal(result.processing_error, null);
  });

  const unguardedWorkbook = await buildWorkbook("'Weekly'!E5", "B5+C5");
  await withLocalOllama(mock, async () => {
    const result = await processDocumentJob(
      job(unguardedWorkbook, {
        fileName: "unguarded-blank-ref.xlsx",
        title: "Unguarded Blank Ref",
        documentTypeHint: null,
        documentDateHint: null,
        reportingPeriodHint: null,
        workstreamHint: null,
      }),
      memoryGroupStore(),
    );
    assert.equal(result.status, "completed", result.processing_error ?? "");
    assert.equal(result.processing_status, "needs_review");
    assert.match(result.processing_error ?? "", /Formula results are unavailable/);
  });
});

// A group assembled from several chunks can legitimately hold more accepted
// rows than one provider answer may carry. The group is split in half, each
// half is validated under the unchanged per-array cap, and the halves merge with
// every accepted row kept; the merged checkpoint must also reload from the
// cache, where the cap scales with the group's own chunk count. A single chunk
// has no smaller shape and still fails closed.
test("a multi-chunk group over the facts cap is split, merged without truncation, and reloads from its checkpoint", async () => {
  const chunkLabels = ["ALPHA-CHUNK", "BRAVO-CHUNK"];
  const chunkTexts = chunkLabels.map((label) =>
    `${label} delivery evidence. ${"Site inspection notes were recorded.".repeat(20)}`,
  );
  const chunks = chunkTexts.map((chunkText, chunkIndex) => ({
    chunkIndex,
    chunkText,
    sectionLabel: "Weekly status",
  }));
  const factsFor = (prompt) => {
    const source = documentContextFromPrompt(prompt)[0];
    const count = chunkLabels.every((label) => prompt.includes(label)) ? 51 : 30;
    return Array.from({ length: count }, (_, index) => ({
      fact_type: "issue",
      extracted_text: `Reviewed delivery evidence row ${String.fromCharCode(97 + (index % 26))} on site.`,
      original_value: `Reviewed delivery evidence row ${String.fromCharCode(97 + (index % 26))} on site.`,
      confidence: 0.8,
      source_id: source.source_id,
    }));
  };
  const run = async (store, counters) => await withLocalOllama(
    async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[1].content;
      if (isExecutiveSummaryPrompt(prompt) || prompt.startsWith("Classify the entire document")) {
        return modelResponse(validModelOutput(prompt));
      }
      counters.group += 1;
      return modelResponse({ ...validModelOutput(prompt), facts: factsFor(prompt) });
    },
    async () => await extractDocumentGroups(
      job(chunkTexts.join("\n\n"), { fileName: "weekly-multi-chunk.txt", title: "Weekly Status" }),
      chunks,
      { parserVersion: "multi-chunk-cap-test-v1" },
      store,
    ),
  );

  const store = memoryGroupStore();
  const first = await run(store, { group: 0 });
  assert.equal(first.ok, true, `${first.errorCode}: ${first.errorMessage}`);
  assert.equal(first.extraction.facts.length, 60, "every validated fact of both halves is kept");
  const completed = [...store.rows.values()].filter((row) => row.status === "completed");
  assert.equal(completed.length, 1, "the split halves checkpoint as one group result");
  assert.equal(completed[0].result.facts.length, 60, "the checkpointed result holds no truncated or dropped fact");

  const secondRun = { group: 0 };
  const second = await run(store, secondRun);
  assert.equal(second.ok, true, `${second.errorCode}: ${second.errorMessage}`);
  assert.equal(second.extraction.facts.length, 60);
  assert.equal(secondRun.group, 0, "the merged checkpoint reloads under the per-chunk cap instead of re-extracting");

  const single = await withLocalOllama(
    async (_url, init) => {
      const prompt = JSON.parse(init.body).messages[1].content;
      if (isExecutiveSummaryPrompt(prompt) || prompt.startsWith("Classify the entire document")) {
        return modelResponse(validModelOutput(prompt));
      }
      const source = documentContextFromPrompt(prompt)[0];
      return modelResponse({
        ...validModelOutput(prompt),
        facts: Array.from({ length: 51 }, (_, index) => ({
          fact_type: "issue",
          extracted_text: `Reviewed delivery evidence row ${String.fromCharCode(97 + (index % 26))} on site.`,
          original_value: `Reviewed delivery evidence row ${String.fromCharCode(97 + (index % 26))} on site.`,
          confidence: 0.8,
          source_id: source.source_id,
        })),
      });
    },
    async () => await extractDocumentGroups(
      job(chunkTexts[0], { fileName: "weekly-single-chunk.txt", title: "Weekly Status" }),
      [chunks[0]],
      { parserVersion: "multi-chunk-cap-test-v1" },
      memoryGroupStore(),
    ),
  );
  assert.equal(single.ok, false, "a single-chunk group cannot be split and fails closed");
  assert.ok(
    single.errorMessage.includes("facts must be an array with at most 50 entries"),
    single.errorMessage,
  );
});

// A workbook row can repeat the same amount under several headers. Only the
// occurrence whose own header states the cost role decides the measure; an
// occurrence with no role wording before it proves nothing and is skipped.
test("a repeated amount in an XLSX row is matched by the occurrence that states its cost role", async () => {
  const text = "Nama Barang/Paket: Alarm Kebencanaan | Harga Satuan: 6.1E7 | HPS (Harga Perkiraan Sendiri): 6.1E7";
  const rowCell = (cell, label, value, numberFormat = null) => ({
    sheetName: "RAB",
    tableNumber: 0,
    row: 5,
    column: cell.replace(/\d+$/u, ""),
    cell,
    label,
    value,
    rawValue: value,
    dateIso: null,
    numberFormat,
  });
  const rowLocation = {
    kind: "xlsx",
    sheetName: "RAB",
    tableNumber: 0,
    rowStart: 5,
    rowEnd: 5,
    cellRangeStart: "A5",
    cellRangeEnd: "C5",
  };
  const scopeColumnCell = rowCell("A5", "Nama Barang/Paket", "Alarm Kebencanaan");
  const rowCells = [
    scopeColumnCell,
    rowCell("B5", "Harga Satuan", "6.1E7", rpNumberFormat),
    rowCell("C5", "HPS (Harga Perkiraan Sendiri)", "6.1E7", rpNumberFormat),
  ];

  const extracted = await extractCitedCostObservation({
    text,
    reference: { sourceLocation: rowLocation, rowCells },
    observation: { measure: "approved_baseline", source_value: "6.1E7" },
  });
  assert.equal(extracted.measure, "approved_baseline");
  assert.equal(extracted.source_value, "6.1E7");

  const conflicting = await extractCostObservations(
    [{ measure: "approved_baseline", source_value: "100" }],
    "Actual: 100 | Budget: 100",
  );
  assert.equal(conflicting.ok, true, `${conflicting.errorCode}: ${conflicting.errorMessage}`);
  assert.deepEqual(conflicting.extraction.cost_observations, [], "two different roles for the same value stay rejected");
  assert.ok(
    conflicting.extraction.quality_warnings.some((warning) => warning.includes("measure does not match")),
    conflicting.extraction.quality_warnings.join(" "),
  );

  const area = await extractIndonesianCostObservations([
    { measure: "approved_baseline", source_value: "4.500 m2" },
  ]);
  assert.equal(area.ok, true, `${area.errorCode}: ${area.errorMessage}`);
  assert.deepEqual(area.extraction.cost_observations, [], "an area with no cost-role wording stays rejected");
});

// A work-package scope stated by a column of the cited row is proven by that
// row: scope_source_id may be omitted or may cite the exact scope cell, and any
// other provenance id is still rejected.
test("a row-column cost scope accepts its own scope cell as scope_source_id and rejects any other", async () => {
  const text = "Nama Barang/Paket: Alarm Kebencanaan | Harga Satuan: 6.1E7 | HPS (Harga Perkiraan Sendiri): 6.1E7";
  const rowCell = (cell, label, value) => ({
    sheetName: "RAB",
    tableNumber: 0,
    row: 5,
    column: cell.replace(/\d+$/u, ""),
    cell,
    label,
    value,
    rawValue: value,
    dateIso: null,
    numberFormat: null,
  });
  const rowLocation = {
    kind: "xlsx",
    sheetName: "RAB",
    tableNumber: 0,
    rowStart: 5,
    rowEnd: 5,
    cellRangeStart: "A5",
    cellRangeEnd: "C5",
  };
  const scopeColumnCell = rowCell("A5", "Nama Barang/Paket", "Alarm Kebencanaan");
  const rowCells = [
    scopeColumnCell,
    rowCell("B5", "Harga Satuan", "6.1E7"),
    rowCell("C5", "HPS (Harga Perkiraan Sendiri)", "6.1E7"),
  ];
  const scopeCellReference = {
    sourceId: "row-5-a5",
    chunkIndex: 0,
    text: "Alarm Kebencanaan",
    modelText: "Alarm Kebencanaan",
    sourceLocation: { ...rowLocation, cellRangeStart: "A5", cellRangeEnd: "A5" },
    cell: scopeColumnCell,
  };
  const extract = async (scopeSourceId, store = memoryGroupStore(), counters = { groupCalls: 0 }) => {
    const chunks = [{
      chunkIndex: 0,
      chunkText: text,
      sectionLabel: "RAB",
      sourceReferences: [
        { sourceId: "row-5", chunkIndex: 0, text, modelText: text, sourceLocation: rowLocation, rowCells },
        scopeCellReference,
      ],
    }];
    return await withLocalOllama(
      async (_url, init) => {
        const prompt = JSON.parse(init.body).messages[1].content;
        const base = validModelOutput(prompt);
        if (isExecutiveSummaryPrompt(prompt) || prompt.startsWith("Classify the entire document")) {
          return modelResponse(base);
        }
        counters.groupCalls += 1;
        return modelResponse({
          ...base,
          cost_observations: [{
            measure: "approved_baseline",
            source_value: "6.1E7",
            scope_level: "wbs",
            scope_label: "Alarm Kebencanaan",
            scope_source_id: scopeSourceId,
            wbs_code: null,
            wbs_parent_code: null,
            wbs_name: null,
            scope_description: null,
            period_label: null,
            as_of_date: null,
            status_label: null,
            source_id: "row-5",
          }],
        });
      },
      async () => await extractDocumentGroups(
        job(text, { fileName: "rab.xlsx", title: "RAB" }),
        chunks,
        { parserVersion: "row-scope-test-v1" },
        store,
      ),
    );
  };

  const withoutScopeId = await extract(null);
  assert.equal(withoutScopeId.ok, true, `${withoutScopeId.errorCode}: ${withoutScopeId.errorMessage}`);
  assert.equal(withoutScopeId.extraction.cost_observations.length, 1, withoutScopeId.extraction.quality_warnings.join(" "));
  assert.deepEqual(
    withoutScopeId.extraction.cost_observations[0].scope_provenance.map((entry) => entry.kind),
    ["cited_row_column"],
  );
  assert.equal(withoutScopeId.extraction.cost_observations[0].scope_source_id, undefined);

  const sharedStore = memoryGroupStore();
  const counters = { groupCalls: 0 };
  const withScopeCell = await extract("row-5-a5", sharedStore, counters);
  assert.equal(withScopeCell.ok, true, `${withScopeCell.errorCode}: ${withScopeCell.errorMessage}`);
  assert.equal(withScopeCell.extraction.cost_observations.length, 1, withScopeCell.extraction.quality_warnings.join(" "));
  assert.deepEqual(
    withScopeCell.extraction.cost_observations[0].scope_provenance.map((entry) => entry.kind),
    ["cited_row_column"],
  );
  assert.equal(withScopeCell.extraction.cost_observations[0].scope_source_id, undefined);
  assert.ok(counters.groupCalls > 0);

  // Cache reload narrows citation to value cell (C5..C5) without source_id AND
  // Postgres jsonb reorders keys (length-first, then ASCII); cited_row_column
  // provenance must still resolve from the same sheet row on reload.
  for (const row of sharedStore.rows.values()) {
    const cost = row.result?.cost_observations?.[0];
    if (cost?.source_location && typeof cost.source_location === "object") {
      const entries = Object.entries(cost.source_location).sort(([a], [b]) =>
        a.length - b.length || (a < b ? -1 : a > b ? 1 : 0),
      );
      cost.source_location = Object.fromEntries(entries);
    }
  }
  const reloadCounters = { groupCalls: 0 };
  const cachedReload = await extract("row-5-a5", sharedStore, reloadCounters);
  assert.equal(cachedReload.ok, true, `${cachedReload.errorCode}: ${cachedReload.errorMessage}`);
  assert.equal(reloadCounters.groupCalls, 0);
  assert.equal(cachedReload.extraction.cost_observations.length, 1, cachedReload.extraction.quality_warnings.join(" "));
  assert.deepEqual(
    cachedReload.extraction.cost_observations[0].scope_provenance.map((entry) => entry.kind),
    ["cited_row_column"],
  );
  assert.equal(cachedReload.extraction.cost_observations[0].scope_source_id, undefined);

  const mismatched = await extract("row-5");
  assert.equal(mismatched.ok, true, `${mismatched.errorCode}: ${mismatched.errorMessage}`);
  assert.deepEqual(mismatched.extraction.cost_observations, []);
  assert.ok(
    mismatched.extraction.quality_warnings.some((warning) =>
      warning.includes("scope_source_id must cite the matching declared subject value cell"),
    ),
    mismatched.extraction.quality_warnings.join(" "),
  );
});
