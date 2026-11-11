import { defineTest, createSimulator, withMockProvider, memoryGroupStore, modelResponse } from "../helpers.mjs";

const ROLE_CUES = {
  approved_baseline: /\b(?:rab|pagu(?:\s+anggaran)?|hps|harga\s+perkiraan|anggaran|biaya\s+dasar)\b/i,
};
const HPS_RULE = {
  headerCue: /\bhps\b|harga\s+perkiraan/i,
  measure: "approved_baseline",
  roleCue: ROLE_CUES.approved_baseline,
};
const RISK_WORDING = /\b(?:risiko|risk|hambatan|kendala|terlambat|delay|berisiko|potensi|masalah|perbedaan|ketidaksesuaian|ketidakkonsistenan|isu|mitigasi|mengganggu|belum\s+(?:dapat|tercantum|ditetapkan|ditentukan|disepakati)|perlu\s+(?:dipastikan|dikonfirmasi)|tidak\s+sesuai)\b/i;
const ACTION_WORDING = /\b(?:akan\s+dilakukan|tindakan|action|pic|tugas|akan)\b/i;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function discoverCue(chunks, pattern) {
  for (const chunk of chunks) {
    for (const line of chunk.chunkText.split(/\r?\n/)) {
      const match = pattern.exec(line);
      if (match) return { term: match[0], line: line.trim(), chunkIndex: chunk.chunkIndex };
    }
  }
  return null;
}

function promptReferences(prompt) {
  const match = prompt.match(/^SOURCE_REFERENCES_JSON=(.+)$/m);
  return match ? JSON.parse(match[1]) : [];
}

function signature(references) {
  return references.map((reference) => reference.source_id).join("\0");
}
function citedExcerptForRisk(row, references, rule) {
  const reference = references.find((candidate) => candidate.source_id === row.source_id);
  const text = reference?.text ?? "";
  const match = rule.textCue.exec(text);
  if (!match) return;
  const start = match.index ?? 0;
  row.name = (match[1] ?? match[0]).slice(0, 80).trim();
  row.raw_value = match[0].slice(0, 200);
  row.excerpt = text.slice(Math.max(0, start - 80), Math.min(text.length, start + match[0].length + 120));
}

function actionsFromReferences(references, rule) {
  const actions = [];
  for (const reference of references) {
    const match = rule.textCue.exec(reference.text ?? "");
    if (!match) continue;
    actions.push({
      title: (match[1] ?? match[0]).slice(0, 80).trim(),
      owner_name: rule.owner ?? null,
      priority: rule.priority ?? "medium",
      status: "open",
      source_id: reference.source_id,
    });
    if (actions.length >= 8) break;
  }
  return actions;
}

function trackedSimulator(rules, onReferences, onGroupPrompt, crossDocumentProbe = null) {
  const simulator = createSimulator(rules);
  let crossDocumentGroupSignature = null;
  return async (url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    const references = promptReferences(prompt);
    for (const reference of references) onReferences(reference);
    const isAnalysis = prompt.includes("Task: analyze this bounded group");
    const isDomain = prompt.includes("Task: collect every source-backed cost and assurance observation");
    if (isAnalysis || isDomain) onGroupPrompt(isAnalysis ? "analysis" : "domain", references);

    const response = await simulator(url, init);
    if (!isAnalysis && !isDomain) return response;
    const payload = await response.json();
    const output = JSON.parse(payload.message.content);

    if (isAnalysis && rules.actionRules?.length) {
      // actions are analysis-owned; the helper's domain-side echo is not merged by the worker.
      output.actions = actionsFromReferences(references, rules.actionRules[0]);
    }
    if (isDomain && rules.riskRules?.length) {
      const riskRows = output.assurance_observations.risk_snapshots;
      for (const row of riskRows) citedExcerptForRisk(row, references, rules.riskRules[0]);
      if (crossDocumentProbe) {
        const foreign = crossDocumentProbe.references.find(
          (candidate) => !references.some((reference) => reference.source_id === candidate.source_id),
        );
        if (!crossDocumentGroupSignature && riskRows.length && foreign) {
          crossDocumentGroupSignature = signature(references);
          crossDocumentProbe.sourceId = foreign.source_id;
          crossDocumentProbe.wording = riskRows[0].excerpt;
          crossDocumentProbe.claimName = riskRows[0].name;
          crossDocumentProbe.claimRawValue = riskRows[0].raw_value;
        }
        if (crossDocumentGroupSignature === signature(references) && riskRows.length) {
          crossDocumentProbe.injected = true;
          output.assurance_observations.risk_snapshots.push({ ...riskRows[0], source_id: crossDocumentProbe.sourceId });
        }
      }
    }
    return modelResponse(output);
  };
}

function createTrackedStore() {
  const store = memoryGroupStore();
  const loads = [];
  return {
    rows: store.rows,
    loads,
    async loadGroups(projectId, documentId, groupKeys) {
      loads.push({ projectId, documentId, groupKeys: [...groupKeys] });
      return store.loadGroups(projectId, documentId, groupKeys);
    },
    async saveGroup(row) {
      return store.saveGroup(row);
    },
  };
}

function makeJob(file, id, projectId) {
  return {
    jobId: `job-t5-${id}`,
    projectId,
    documentId: `doc-t5-${id}`,
    fileName: file.relative.split("/").pop(),
    title: "Automatic multi-document extraction",
    documentTypeHint: null,
    documentDateHint: null,
    reportingPeriodHint: null,
    workstreamHint: null,
  };
}

async function runDocument(ctx, file, id, rules, store, projectId, crossDocumentProbe = null, parsedOverride = null) {
  const parsed = parsedOverride ?? await ctx.parse(file.path);
  const references = new Map();
  const groupPrompts = { analysis: new Set(), domain: new Set() };
  const fetchMock = trackedSimulator(
    rules,
    (reference) => references.set(reference.source_id, reference),
    (task, refs) => groupPrompts[task].add(signature(refs)),
    crossDocumentProbe,
  );
  if (!parsed.ok) return { file, parsed, result: null, references, groupPrompts, load: null, projectId };
  const loadIndex = store.loads.length;
  const result = await withMockProvider(fetchMock, () =>
    ctx.modules.extractDocumentGroups(makeJob(file, id, projectId), parsed.chunks, parsed.parserMetadata, store),
  );
  return { file, parsed, result, references, groupPrompts, load: store.loads[loadIndex] ?? null, projectId };
}

function publishedObservations(extraction) {
  const assurance = extraction.assurance_observations ?? {};
  return [
    ...(extraction.cost_observations ?? []),
    ...(extraction.actions ?? []),
    ...(extraction.facts ?? []),
    ...(extraction.alerts ?? []),
    ...(assurance.progress ?? []),
    ...(assurance.milestones ?? []),
    ...(assurance.risk_snapshots ?? []),
    ...(assurance.risk_register_statements ?? []),
  ];
}
function sourceIdsOf(row) {
  return [
    ...(typeof row.source_id === "string" ? [row.source_id] : []),
    ...(typeof row.scope_source_id === "string" ? [row.scope_source_id] : []),
    ...(row.scope_provenance ?? []).map((item) => item.source_id).filter((id) => typeof id === "string"),
  ];
}

function referenceForObservation(entry, row) {
  if (typeof row.source_id === "string") return entry.references.get(row.source_id) ?? null;
  const locations = [row.source_location, row.value_source_location].filter(Boolean);
  const reference = [...entry.references.values()].find((candidate) =>
    candidate.chunk_index === row.evidence_chunk_index &&
    (locations.some((location) => JSON.stringify(candidate.source_location) === JSON.stringify(location)) ||
      (row.excerpt && (candidate.text ?? "").includes(row.excerpt))),
  );
  if (reference) return reference;
  return sourceIdsOf(row).map((sourceId) => entry.references.get(sourceId)).find(Boolean) ?? null;
}

function observationResolves(entry, row) {
  return sourceIdsOf(row).every((sourceId) => entry.references.has(sourceId)) &&
    Boolean(referenceForObservation(entry, row));
}

function cacheWasFresh(entry) {
  const expectedGroups = entry.load?.groupKeys?.length ?? 0;
  const analysis = entry.groupPrompts.analysis;
  const domain = entry.groupPrompts.domain;
  return expectedGroups > 0 &&
    analysis.size === expectedGroups &&
    domain.size === expectedGroups &&
    [...analysis].every((group) => domain.has(group));
}

export default defineTest({
  id: "T5-flow",
  async run(ctx) {
    const weeklyFile = ctx.corpus.FIXTURE_CORPUS.find(
      (file) => file.relative.endsWith("/sessions/2026-10-09_w4/01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx"),
    );
    const momFile = ctx.corpus.FIXTURE_CORPUS.find(
      (file) => file.relative.endsWith("/sessions/2026-10-09_w4/MoM_2026-10-09_Diskusi_Teknis.docx"),
    );
    const costFile = ctx.corpus.REAL_CORPUS.find(
      (file) => file.relative === "DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx",
    );
    if (!weeklyFile || !momFile || !costFile) {
      ctx.add({
        id: "T5.1-documents-present",
        test: "T5-flow",
        domain: "flow",
        layer: "parse",
        doc: "W4 + MoM + cost workbook",
        status: "fail",
        fixable: "test",
        expected: "the specified W4 workbook, W4 MoM, and HPS cost workbook are present",
        actual: `weekly=${Boolean(weeklyFile)}; mom=${Boolean(momFile)}; cost=${Boolean(costFile)}`,
      });
      return;
    }

    const projectId = "t5-single-project";
    const store = createTrackedStore();
    const weekly = await runDocument(ctx, weeklyFile, "weekly", {}, store, projectId);
    const weeklyReferences = [...weekly.references.values()];
    const momParsed = await ctx.parse(momFile.path);
    const riskCue = momParsed.ok ? discoverCue(momParsed.chunks, RISK_WORDING) : null;
    const actionCue = momParsed.ok ? discoverCue(momParsed.chunks, ACTION_WORDING) : null;
    const riskRule = riskCue ? { textCue: new RegExp(`(${escapeRegex(riskCue.term)})`, "i") } : null;
    const actionRule = actionCue ? { textCue: new RegExp(`(${escapeRegex(actionCue.term)})`, "i") } : null;
    const crossDocumentProbe = { references: weeklyReferences, injected: false, sourceId: null, wording: null };
    const mom = await runDocument(
      ctx,
      momFile,
      "mom",
      { riskRules: riskRule ? [riskRule] : [], actionRules: actionRule ? [actionRule] : [] },
      store,
      projectId,
      crossDocumentProbe,
      momParsed,
    );
    const cost = await runDocument(ctx, costFile, "cost", { costRules: [HPS_RULE] }, store, projectId);
    const entries = [weekly, mom, cost];
    const extractions = entries.map((entry) => entry.result?.ok ? entry.result.extraction : null);
    const progressRows = extractions[0]?.assurance_observations.progress ?? [];
    const riskRows = extractions[1]?.assurance_observations.risk_snapshots ?? [];
    const actionRows = extractions[1]?.actions ?? [];
    const costRows = extractions[2]?.cost_observations ?? [];
    const observations = entries.flatMap((entry, index) =>
      extractions[index] ? publishedObservations(extractions[index]).map((row) => ({ entry, row })) : [],
    );
    const citationChecks = observations.map(({ entry, row }) => ({
      document: entry.file.relative,
      source_id: referenceForObservation(entry, row)?.source_id ?? null,
      resolves: observationResolves(entry, row),
      excerpt: row.excerpt ?? null,
    }));
    const ownDocumentCitations = citationChecks.every((check) => check.resolves);
    const oneProject = new Set(entries.map((entry) => entry.projectId)).size === 1;
    const distinctDomains = [
      progressRows.length > 0 ? "progress" : null,
      riskRows.length > 0 && actionRows.length > 0 ? "risk+action" : null,
      costRows.length > 0 ? "cost" : null,
    ].filter(Boolean);
    const allGroupCachesFresh = entries.every(cacheWasFresh);
    const allExtractionsSucceeded = extractions.every(Boolean);

    ctx.add({
      id: "T5.1-merged-domain-flow",
      test: "T5-flow",
      domain: "multi-domain",
      layer: "validate",
      doc: entries.map((entry) => entry.file.relative).join("; "),
      status: allExtractionsSucceeded && oneProject && distinctDomains.length >= 3 && ownDocumentCitations ? "pass" : "fail",
      fixable: "product",
      expected: "one project yields deterministic progress, cited MoM risk/action, and HPS cost observations; every observation cites its own document",
      actual: `projectIds=${[...new Set(entries.map((entry) => entry.projectId))].join(",")}; progress=${progressRows.length}; risks=${riskRows.length}; actions=${actionRows.length}; costs=${costRows.length}; domains=${distinctDomains.join(",")}; own-document citations=${ownDocumentCitations}`,
      details: {
        deterministicProgressSample: progressRows[0] ?? null,
        riskSample: riskRows[0] ?? null,
        actionSample: actionRows[0] ?? null,
        costSample: costRows[0] ?? null,
        momRiskCue: riskCue,
        momActionCue: actionCue,
        observationCount: observations.length,
        unresolvedCitations: citationChecks.filter((check) => !check.resolves).slice(0, 5),
      },
    });

    ctx.add({
      id: "T5.2-first-pass-fresh-groups",
      test: "T5-flow",
      domain: "cache",
      layer: "extract",
      doc: entries.map((entry) => entry.file.relative).join("; "),
      status: allGroupCachesFresh ? "pass" : "fail",
      fixable: "product",
      expected: "the shared project store reuses zero groups on this first pass; each document sends analysis and domain prompts for every requested group",
      actual: entries.map((entry) => {
        const groups = entry.load?.groupKeys?.length ?? 0;
        return `${entry.file.relative.split("/").pop()}: ${groups} groups, ${entry.groupPrompts.analysis.size} unique analysis prompts, ${entry.groupPrompts.domain.size} unique domain prompts`;
      }).join("; "),
      details: { groupLoads: entries.map((entry) => entry.load), storeRowsAfterPass: store.rows.size, allGroupsFresh: allGroupCachesFresh },
    });

    const momWarnings = extractions[1]?.quality_warnings ?? [];
    const crossDocumentRefusal = momWarnings.find(
      (warning) => warning.includes("risk_snapshots[") && warning.includes("source_id must reference a supplied source"),
    );
    const validWitnessPublished = riskRows.some((row) =>
      row.name === crossDocumentProbe.claimName &&
      row.raw_value === crossDocumentProbe.claimRawValue &&
      row.excerpt === crossDocumentProbe.wording,
    );
    // Source ids are chunk-local ("c4s0" exists in BOTH documents by
    // construction), so id-string presence in the MoM set is expected, not a
    // leak. The validator's refusal of the foreign id — whose wording belongs
    // to the W4 document — is what proves cross-document isolation.
    const crossDocumentPassed = crossDocumentProbe.injected && Boolean(crossDocumentRefusal) &&
      validWitnessPublished && crossDocumentProbe.sourceId !== null;
    ctx.add({
      id: "T5.3-cross-document-citation-refused",
      test: "T5-flow",
      domain: "honesty",
      layer: "validate",
      doc: `${weeklyFile.relative} → ${momFile.relative}`,
      status: crossDocumentPassed ? "pass" : "fail",
      fixable: "product",
      expected: "a risk observation whose wording comes from the W4 document, injected into the MoM extraction under the colliding chunk-local id (c4s0), is excluded with a validator refusal — isolation is proven by the refusal, not by id-string presence",
      actual: `injected=${crossDocumentProbe.injected}; foreign source_id=${crossDocumentProbe.sourceId ?? "none"}; valid witness published=${validWitnessPublished}; refusal=${crossDocumentRefusal ?? "none"}`,
      details: { source_id: crossDocumentProbe.sourceId, wording: crossDocumentProbe.wording, validatorRefusal: crossDocumentRefusal ?? null },
    });
  },
});
