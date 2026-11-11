// Debug: which fact carries an out-of-range chunk index in the warm run?
import { loadWorkerModules } from "../../tests/integration/helpers/worker-modules.mjs";
const require = (await import("node:module")).createRequire(import.meta.url);
const JSZip = require("jszip");
const { parseDocumentBuffer, extractDocumentGroups } = await loadWorkerModules();
const DIM = ["overall", "schedule", "cost", "risk", "governance", "audit_readiness"];

function weeklyWorkbook({ week, percent }) {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Info" sheetId="1" r:id="rId1"/><sheet name="Weekly Report" sheetId="2" r:id="rId2"/></sheets></workbook>');
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>');
  zip.file("xl/worksheets/sheet1.xml", '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Subcontractor weekly workbook</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Item</t></is></c><c r="B3" t="inlineStr"><is><t>Description</t></is></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>Template</t></is></c><c r="B4" t="inlineStr"><is><t>Used by each subcontractor for weekly reporting.</t></is></c></row></sheetData></worksheet>');
  zip.file("xl/worksheets/sheet2.xml", '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Weekly progress report</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Subsystem / Scope</t></is></c><c r="B3" t="inlineStr"><is><t>Week</t></is></c><c r="C3" t="inlineStr"><is><t>Cut-off Date</t></is></c><c r="D3" t="inlineStr"><is><t>Actual %</t></is></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>Alarm Kebencanaan</t></is></c><c r="B4" t="inlineStr"><is><t>' + week + '</t></is></c><c r="C4" t="inlineStr"><is><t>2026-10-09</t></is></c><c r="D4" t="inlineStr"><is><t>' + percent + '</t></is></c></row></sheetData></worksheet>');
  return zip;
}
async function workbookBuffer(overrides = {}) {
  const zip = weeklyWorkbook({ week: overrides.week ?? "W4", percent: overrides.percent ?? "12.5%" });
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}
const isGroupPrompt = (prompt) => prompt.startsWith("Extract grounded project assurance intelligence");
const modelResponse = (value) => new Response(JSON.stringify({ message: { content: JSON.stringify(value) } }), { status: 200 });
function validGroupOutput(prompt) {
  const refs = JSON.parse(/^SOURCE_REFERENCES_JSON=(.+)$/m.exec(prompt)[1]);
  const source = refs[0];
  return {
    facts: [{ fact_type: "risk", extracted_text: source.text.slice(0, 100), original_value: source.text.slice(0, 100), confidence: 0.8, source_id: source.source_id }],
    summary: { summary_text: "s", confidence: 0.8, quality_warning: null, sources: [{ source_id: source.source_id }] },
    health_snapshots: DIM.map((d) => ({ dimension: d, score: null, status: "insufficient_evidence", evidence_coverage: null, status_text: "none", source_summary: "none", snapshot_date: null, source_id: null })),
    alerts: [], actions: [], cost_observations: [],
    assurance_observations: { milestones: [], progress: [], risk_snapshots: [], risk_register_statements: [] },
    group_metadata_suggestions: { suggested_document_date: null, detected_reporting_period: null, suggested_workstream: null, source_id: null },
  };
}
process.env.XASS_LLM_PROVIDER = "ollama";
process.env.OLLAMA_BASE_URL = "http://dbg.invalid";
process.env.OLLAMA_MODEL = "m";
const saved = globalThis.fetch;
globalThis.fetch = async (_u, init) => {
  const prompt = JSON.parse(init.body).messages[1].content;
  const refs = JSON.parse(/^SOURCE_REFERENCES_JSON=(.+)$/m.exec(prompt)?.[1] ?? "[]");
  if (prompt.startsWith("Create a concise")) return modelResponse({ summary_text: "- x", confidence: 0.8, source_indexes: [0] });
  if (prompt.startsWith("Classify")) return modelResponse({ document_suggestions: { suggested_document_type: "progress_report", suggested_evidence_role: "current", classification_confidence: 0.9, classification_reason: "x", source_id: refs[0]?.source_id }, quality_warning: null });
  return modelResponse(validGroupOutput(prompt));
};
const store = new Map();
async function extract(buffer, documentId) {
  const parsed = await parseDocumentBuffer("weekly.xlsx", buffer);
  return extractDocumentGroups(
    { jobId: "j", projectId: "p1", documentId, fileName: "weekly.xlsx", title: "t", documentTypeHint: null, documentDateHint: null, reportingPeriodHint: null, workstreamHint: null, fileBuffer: buffer },
    parsed.chunks, parsed.parserMetadata,
    { async loadGroups() { return [...store.values()]; }, async saveGroup(r) { store.set(r.documentId + ":" + r.groupKey, r); } },
  );
}
const w4 = await extract(await workbookBuffer({ week: "W4", percent: "12.5%" }), "document-w4");
const w5 = await extract(await workbookBuffer({ week: "W5", percent: "43.75%" }), "document-w5");
globalThis.fetch = saved;
const w5Parsed = await parseDocumentBuffer("weekly.xlsx", await workbookBuffer({ week: "W5", percent: "43.75%" }));
console.log("w5 chunk count:", w5Parsed.chunks.length, "| chunk texts hash:", w5Parsed.chunks.map((c) => c.chunkText.length).join(","));
console.log("w4 facts:", w4.extraction.facts.map((f) => f.evidence_chunk_index + ":" + f.extracted_text.slice(0, 40)));
console.log("w5 facts:", w5.extraction.facts.map((f) => f.evidence_chunk_index + ":" + f.extracted_text.slice(0, 40)));
