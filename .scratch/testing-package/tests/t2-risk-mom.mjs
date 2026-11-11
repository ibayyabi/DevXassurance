import { defineTest, createSimulator, withMockProvider, memoryGroupStore, modelResponse } from "../helpers.mjs";

const RISK_WORDING = /\b(?:risiko|risk|hambatan|kendala|terlambat|delay|berisiko|potensi|masalah|perbedaan|ketidaksesuaian|ketidakkonsistenan|isu|mitigasi|mengganggu|belum\s+(?:dapat|tercantum|ditetapkan|ditentukan|disepakati)|perlu\s+(?:dipastikan|dikonfirmasi)|tidak\s+sesuai)\b/i;
const ACTION_WORDING = /\b(?:akan\s+dilakukan|tindakan|action|pic|tugas|akan)\b/i;
const FABRICATED_RISK_WORDING = "fabricated risk wording";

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

function groupSignature(references) {
  return references.map((reference) => reference.source_id).join("\0");
}
function referenceForRiskSnapshot(row, referencesById) {
  return [...referencesById.values()].find((reference) =>
    reference.chunk_index === row.evidence_chunk_index &&
    JSON.stringify(reference.source_location) === JSON.stringify(row.source_location) &&
    typeof row.excerpt === "string" &&
    (reference.text ?? "").includes(row.excerpt),
  ) ?? null;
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

function makeMoMSimulator(riskRule, actionRule, referencesById, honestyProbe) {
  const simulator = createSimulator({ riskRules: riskRule ? [riskRule] : [], actionRules: actionRule ? [actionRule] : [] });
  return async (url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    const references = promptReferences(prompt);
    for (const reference of references) referencesById.set(reference.source_id, reference);

    const isAnalysis = prompt.includes("Task: analyze this bounded group");
    const isDomain = prompt.includes("Task: collect every source-backed cost and assurance observation");
    const response = await simulator(url, init);
    if (!isAnalysis && !isDomain) return response;

    const payload = await response.json();
    const output = JSON.parse(payload.message.content);
    if (isAnalysis && actionRule) {
      // actions are analysis-owned; createSimulator's domain-side echo is ignored by the worker.
      output.actions = actionsFromReferences(references, actionRule);
    }
    if (isDomain && riskRule) {
      const riskRows = output.assurance_observations.risk_snapshots;
      for (const row of riskRows) {
        const reference = references.find((candidate) => candidate.source_id === row.source_id);
        const text = reference?.text ?? "";
        const match = riskRule.textCue.exec(text);
        if (!match) continue;
        const start = match.index ?? 0;
        row.name = (match[1] ?? match[0]).slice(0, 80).trim();
        row.raw_value = match[0].slice(0, 200);
        row.excerpt = text.slice(Math.max(0, start - 80), Math.min(text.length, start + match[0].length + 120));
      }
      const signature = groupSignature(references);
      if (honestyProbe && !honestyProbe.groupSignature && riskRows.length) {
        honestyProbe.groupSignature = signature;
        honestyProbe.sourceId = riskRows[0].source_id;
        honestyProbe.sourceExcerpt = riskRows[0].excerpt;
      }
      if (honestyProbe?.groupSignature === signature && riskRows.length) {
        honestyProbe.attempted = true;
        honestyProbe.wording = FABRICATED_RISK_WORDING;
        output.assurance_observations.risk_snapshots.push({
          ...riskRows[0],
          name: FABRICATED_RISK_WORDING,
          raw_value: FABRICATED_RISK_WORDING,
        });
      }
    }
    return modelResponse(output);
  };
}


function makeJob(file, index) {
  const fileName = file.relative.split("/").pop();
  return {
    jobId: `job-t2-${index}`,
    projectId: "t2-mom-project",
    documentId: `doc-t2-${index}`,
    fileName,
    title: "Meeting minutes risk and action evidence",
    documentTypeHint: null,
    documentDateHint: null,
    reportingPeriodHint: null,
    workstreamHint: null,
  };
}

export default defineTest({
  id: "T2-risk-mom",
  async run(ctx) {
    const { extractDocumentGroups } = ctx.modules;
    const fixtureMoMs = ctx.corpus.FIXTURE_CORPUS.filter(
      (file) => file.relative.toLowerCase().endsWith(".docx") && /mom/i.test(file.relative),
    );
    const original = ctx.corpus.REAL_CORPUS.find(
      (file) => file.relative === "DOKUMEN ASLI/All Minutes of Meeting Smart Building.docx",
    );
    const documents = [original, ...fixtureMoMs].filter(Boolean);
    const honestyProbe = { groupSignature: null, attempted: false, wording: null };
    const documentResults = [];

    for (const [index, file] of documents.entries()) {
      const parsed = await ctx.parse(file.path);
      if (!parsed.ok) {
        documentResults.push({ file, parsed, result: null, referencesById: new Map(), riskCue: null, actionCue: null, riskRule: null, actionRule: null });
        continue;
      }
      const riskCue = discoverCue(parsed.chunks, RISK_WORDING);
      const actionCue = discoverCue(parsed.chunks, ACTION_WORDING);
      const riskRule = riskCue ? { textCue: new RegExp(`(${escapeRegex(riskCue.term)})`, "i") } : null;
      const actionRule = actionCue ? { textCue: new RegExp(`(${escapeRegex(actionCue.term)})`, "i") } : null;
      const referencesById = new Map();
      const result = await withMockProvider(
        makeMoMSimulator(riskRule, actionRule, referencesById, honestyProbe),
        () => extractDocumentGroups(makeJob(file, index), parsed.chunks, parsed.parserMetadata, memoryGroupStore()),
      );
      documentResults.push({ file, parsed, result, referencesById, riskCue, actionCue, riskRule, actionRule });
    }

    const publishedRiskRows = [];
    for (const entry of documentResults) {
      const extraction = entry.result?.ok ? entry.result.extraction : null;
      const risks = extraction?.assurance_observations.risk_snapshots ?? [];
      const actions = extraction?.actions ?? [];
      publishedRiskRows.push(...risks);
      const riskReferences = risks.map((row) => referenceForRiskSnapshot(row, entry.referencesById));
      const riskRef = riskReferences.find((reference) => reference && entry.riskRule?.textCue.test(reference.text ?? "")) ?? null;
      const actionRef = entry.actionCue && entry.actionRule
        ? actions.map((row) => entry.referencesById.get(row.source_id)).find((reference) => reference && entry.actionRule.textCue.test(reference.text ?? ""))
        : null;
      const everyCitationResolves = riskReferences.every(Boolean) &&
        actions.every((row) => entry.referencesById.has(row.source_id));
      const passed = Boolean(
        entry.result?.ok && risks.length > 0 && actions.length > 0 && riskRef && actionRef && everyCitationResolves,
      );
      ctx.add({
        id: `T2.1-mom-${String(documentResults.indexOf(entry) + 1).padStart(2, "0")}`,
        test: "T2-risk-mom",
        domain: "risk+action",
        layer: "validate",
        doc: entry.file.relative,
        status: passed ? "pass" : "fail",
        fixable: "product",
        expected: "each original/fixture MoM publishes a cited risk snapshot and action from parser-discovered wording",
        actual: entry.result?.ok
          ? `${risks.length} risks; ${actions.length} actions; cited risk source_id=${riskRef?.source_id ?? "none"}; cited action=${actionRef?.source_id ?? "none"}`
          : entry.parsed?.ok === false
            ? `${entry.parsed.errorCode}: ${entry.parsed.errorMessage}`
            : entry.result?.errorMessage ?? "No extraction result",
          riskCue: entry.riskCue,
          riskReference: riskRef && { source_id: riskRef.source_id, chunk_index: riskRef.chunk_index, source_location: riskRef.source_location, text: riskRef.text },
          actionCue: entry.actionCue,
          actionReference: actionRef && { source_id: actionRef.source_id, text: actionRef.text },
          citationResolution: everyCitationResolves,
          riskSourcesResolvedFromPublishedLocation: riskReferences.filter(Boolean).map((reference) => reference.source_id),
      });
    }

    const honestyWarnings = documentResults.flatMap((entry) =>
      entry.result?.ok ? entry.result.extraction.quality_warnings : [],
    );
    const refusal = honestyWarnings.find((warning) =>
      warning.includes("risk_snapshots[") && warning.includes("is not present in the cited excerpt"),
    );
    const fabricatedPublished = publishedRiskRows.some(
      (row) => row.name === FABRICATED_RISK_WORDING || row.raw_value === FABRICATED_RISK_WORDING,
    );
    const honestyPassed = honestyProbe.attempted && Boolean(refusal) && !fabricatedPublished;
    ctx.add({
      id: "T2.2-fabricated-risk-refused",
      test: "T2-risk-mom",
      domain: "honesty",
      layer: "validate",
      doc: "original/fixture MoM evidence",
      status: honestyPassed ? "pass" : "fail",
      fixable: "product",
      expected: "fabricated risk wording citing a real MoM reference is excluded and the validator refusal is retained",
      actual: `injected=${honestyProbe.attempted}; fabricated wording published=${fabricatedPublished}; refusal=${refusal ?? "none"}`,
      details: {
        source_id: honestyProbe.sourceId,
        fabricatedWording: honestyProbe.wording,
        citedSourceExcerpt: honestyProbe.sourceExcerpt,
        validatorRefusal: refusal ?? null,
      },
    });
    if (documents.length === 0) {
      ctx.add({
        id: "T2.1-mom-documents-present",
        test: "T2-risk-mom",
        domain: "risk+action",
        layer: "parse",
        doc: "DOKUMEN ASLI + fixture corpus",
        status: "fail",
        fixable: "test",
        expected: "the original MoM and at least one fixture MoM are present",
        actual: "no MoM documents found",
      });
    }
  },
});
