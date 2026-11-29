import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = fileURLToPath(new URL("../../src/features/documents/actions/document-actions.ts", import.meta.url));
const temporaryDirectory = mkdtempSync(join(tmpdir(), "xass-document-summary-test-"));
const modulePath = join(temporaryDirectory, "document-actions.mjs");
const queryMock = join(temporaryDirectory, "queries.mjs");
const poolMock = join(temporaryDirectory, "pool.mjs");
const storageMock = join(temporaryDirectory, "minio.mjs");
const modelMock = join(temporaryDirectory, "ollama.mjs");
const cacheMock = join(temporaryDirectory, "next-cache.mjs");
const stubs = join(temporaryDirectory, "stubs.mjs");
const compile = (text) => ts.transpileModule(text, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;

writeFileSync(queryMock, `
let context;
export function configureContext(next) { context = next; }
export async function requireProjectMembership(projectId) {
  if (!context || projectId !== context.projectId) throw new Error('not a project member');
  return { membership: { role: 'owner' }, user: { id: 'user-a' } };
}
`);
writeFileSync(poolMock, `
let dispatcher = async () => [];
let statements = [];
export function configurePool(next) { dispatcher = next; statements = []; }
export function poolStatements() { return statements; }
export async function query(sql, params) {
  statements.push({ sql, params });
  return dispatcher(sql, params);
}
export async function queryOne(sql, params) {
  const rows = await query(sql, params);
  return rows.length > 0 ? rows[0] : null;
}
export async function withTransaction(fn) {
  return fn({
    async query(sql, params) {
      statements.push({ sql, params });
      return { rows: await dispatcher(sql, params) };
    },
  });
}
export async function callRpc(fnName, args) { statements.push({ sql: fnName, args }); return null; }
export async function callRpcRows(fnName, args) { return callRpc(fnName, args); }
export const CURRENT_USER_GUC = 'app.current_user_id';
`);
writeFileSync(storageMock, `
export const DEFAULT_BUCKET = 'project-evidence';
export const REPORTS_BUCKET = 'project-reports';
export async function putObject() { throw new Error('no storage in summary tests'); }
export async function getObject() { throw new Error('no storage in summary tests'); }
export async function deleteObject() {}
export async function createPresignedPutUrl() { return ''; }
export async function createPresignedGetUrl() { return ''; }
export async function signalStorageObjectChanged() {}
`);
writeFileSync(modelMock, `
let handler = async () => ({ ok: false, warning: 'unavailable', provider: 'ollama_cloud', model: 'gpt-oss:20b' });
let calls = [];
export function configureModel(next) { handler = next; calls = []; }
export function modelCalls() { return calls; }
export async function runOllamaChat(input) { calls.push(input); return handler(input); }
`);
writeFileSync(cacheMock, `export function revalidatePath() {}`);
writeFileSync(stubs, `
export function parseDocumentTypeHint() { return null; }
export function parseOptionalDate() { return null; }
export function parseOptionalReportingPeriod() { return null; }
export function parseOptionalWorkstream() { return null; }
export async function persistConfirmedDocumentMetadata() { return null; }
export function shouldPromoteReviewedDocument() { return false; }
export function canManageProject() { return true; }
export const documentTypes = [];
`);
writeFileSync(modulePath, compile(readFileSync(source, "utf8"))
  .replace('from "@/features/documents/lib/metadata"', `from "${pathToFileURL(stubs).href}"`)
  .replace('from "@/features/assurance/lib/evidence-readiness"', `from "${pathToFileURL(stubs).href}"`)
  .replace('from "next/cache"', `from "${pathToFileURL(cacheMock).href}"`)
  .replace('from "@/features/projects/lib/queries"', `from "${pathToFileURL(queryMock).href}"`)
  .replace('from "@/features/projects/lib/roles"', `from "${pathToFileURL(stubs).href}"`)
  .replace('from "@/features/documents/lib/constants"', `from "${pathToFileURL(stubs).href}"`)
  .replace('from "@/lib/ai/ollama"', `from "${pathToFileURL(modelMock).href}"`)
  .replace('from "@/lib/db/pool"', `from "${pathToFileURL(poolMock).href}"`)
  .replace('from "@/lib/storage/minio"', `from "${pathToFileURL(storageMock).href}"`));

let generateDocumentSummary;
let configureContext;
let configurePool;
let poolStatements;
let configureModel;
let modelCalls;
try {
  ({ generateDocumentSummary } = await import(pathToFileURL(modulePath).href));
  ({ configureContext } = await import(pathToFileURL(queryMock).href));
  ({ configurePool, poolStatements } = await import(pathToFileURL(poolMock).href));
  ({ configureModel, modelCalls } = await import(pathToFileURL(modelMock).href));
} finally {
  rmSync(temporaryDirectory, { recursive: true, force: true });
}

/** Configure the pool to serve the given document and chunk rows. */
function configureStore(documents, chunks) {
  configurePool(async (sql) => {
    if (/from public\.documents\b/.test(sql)) return documents;
    if (/from public\.document_chunks\b/.test(sql)) return chunks;
    if (/insert into public\.document_summaries/.test(sql)) return [{ id: "summary-a" }];
    return [];
  });
}

/** Rebuild the persisted summary payload and citation rows from insert params. */
function persistedStore() {
  const statements = poolStatements();
  const summaryInsert = statements.find((entry) => /insert into public\.document_summaries/.test(entry.sql));
  const sourceInsert = statements.find((entry) => /insert into public\.document_summary_sources/.test(entry.sql));
  assert.ok(summaryInsert, "the grounded summary row is persisted");
  const [projectId, summaryText, confidence, qualityWarning, selectedDocumentIds, metadata] = summaryInsert.params;
  return {
    summary: {
      project_id: projectId,
      summary_text: summaryText,
      confidence,
      quality_warning: qualityWarning,
      selected_document_ids: selectedDocumentIds,
      metadata: JSON.parse(metadata),
    },
    sources: sourceInsert ? JSON.parse(sourceInsert.params[3]) : [],
  };
}

function summaryForm(ids) {
  const data = new FormData();
  data.set("projectId", "project-a");
  for (const id of ids) data.append("documentIds", id);
  return data;
}

test("summary covers every selected document chunk and marks incomplete selections", async () => {
  const documents = [
    { id: "doc-a", project_id: "project-a", title: "Synthetic A", processing_status: "completed" },
    { id: "doc-b", project_id: "project-a", title: "Synthetic B", processing_status: "needs_review" },
  ];
  const chunks = Array.from({ length: 8 }, (_, index) => ({
    id: `chunk-${index}`,
    project_id: "project-a",
    document_id: index < 4 ? "doc-a" : "doc-b",
    chunk_index: index % 4,
    section_label: index % 4 < 2 ? "Sheet 1" : "Sheet 2",
    chunk_text: `SYNTHETIC_SOURCE_${index} observed project evidence ${index}.`,
  }));
  configureStore(documents, chunks);
  configureContext({ projectId: "project-a" });
  configureModel(async ({ user }) => {
    const match = user.match(/^BATCH_SOURCES_JSON=(.+)$/m);
    assert.ok(match, "the summary request includes all source chunks");
    const sources = JSON.parse(match[1]);
    return {
      ok: true,
      provider: "ollama_cloud",
      model: "gpt-oss:20b",
      content: JSON.stringify({
        summary_text: "Both selected documents contain source-supported project evidence.",
        confidence: 0.86,
        sources: sources.map((source) => ({ source_index: source.source_index, excerpt: source.text })),
      }),
    };
  });
  await generateDocumentSummary(summaryForm(["doc-a", "doc-b", "doc-missing"]));
  const store = persistedStore();
  assert.equal(modelCalls().length, 1);
  for (const chunk of chunks) assert.ok(modelCalls()[0].user.includes(chunk.chunk_text));
  assert.equal(store.sources.length, chunks.length);
  assert.equal(new Set(store.sources.map((source) => source.chunk_id)).size, chunks.length);
  assert.match(store.summary.quality_warning, /selected document\(s\) were not found/i);
  assert.match(store.summary.quality_warning, /needs_review/i);
  assert.equal(store.summary.confidence, 0.86);
  assert.equal(store.summary.metadata.source_chunk_count, chunks.length);
  assert.equal(store.summary.metadata.selected_document_count, 3);
});
test("hierarchical summary batches every selected document and preserves original chunk citations", async () => {
  const documents = Array.from({ length: 27 }, (_, documentIndex) => ({
    id: `doc-${documentIndex}`,
    project_id: "project-a",
    title: `Synthetic ${documentIndex}`,
    processing_status: "completed",
  }));
  const chunks = documents.flatMap((document, documentIndex) =>
    Array.from({ length: 4 }, (_, chunkIndex) => ({
      id: `chunk-${documentIndex}-${chunkIndex}`,
      project_id: "project-a",
      document_id: document.id,
      chunk_index: chunkIndex,
      section_label: `Workbook sheet ${chunkIndex + 1}`,
      chunk_text: `SYNTHETIC_DOC_${documentIndex}_CHUNK_${chunkIndex} workbook evidence ${"detail ".repeat(10)}`,
    })),
  );
  configureStore(documents, chunks);
  configureContext({ projectId: "project-a" });
  const submittedSources = [];
  const hierarchyCoverage = [];
  configureModel(async ({ user }) => {
    assert.ok(user.length < 30_000, "each model request stays within a fixed character budget");
    const batchMatch = user.match(/^BATCH_SOURCES_JSON=(.+)$/m);
    if (batchMatch) {
      const sources = JSON.parse(batchMatch[1]);
      assert.ok(sources.length <= 8, "each leaf request has a bounded source count");
      submittedSources.push(...sources.map((source) => source.evidence_index));
      return {
        ok: true,
        provider: "ollama_cloud",
        model: "gpt-oss:20b",
        content: JSON.stringify({
          summary_text: `Synthetic batch summary for document indexes ${[...new Set(sources.map((source) => source.document_index))].join(",")}.`,
          confidence: 0.81,
          sources: sources.map((source) => ({ source_index: source.source_index, excerpt: source.text })),
        }),
      };
    }
    const hierarchyMatch = user.match(/^HIERARCHY_JSON=(.+)$/m);
    assert.ok(hierarchyMatch, "non-leaf requests receive bounded intermediate summaries");
    const hierarchy = JSON.parse(hierarchyMatch[1]);
    hierarchyCoverage.push([...new Set(hierarchy.flatMap((item) => item.document_indexes))]);
    return {
      ok: true,
      provider: "ollama_cloud",
      model: "gpt-oss:20b",
      content: JSON.stringify({
        summary_text: `Synthetic hierarchy summary for ${hierarchy.length} child summaries.`,
        confidence: 0.83,
      }),
    };
  });
  await generateDocumentSummary(summaryForm(documents.map((document) => document.id)));
  const store = persistedStore();

  assert.ok(modelCalls().length > 1, "the corpus is summarized in bounded leaf and hierarchy requests");
  assert.deepEqual(submittedSources.sort((left, right) => left - right), chunks.map((_chunk, index) => index));
  assert.deepEqual(hierarchyCoverage.at(-1), documents.map((_document, index) => index));
  assert.deepEqual(
    store.summary.metadata.document_coverage.map((coverage) => coverage.document_id),
    documents.map((document) => document.id),
  );
  assert.equal(store.sources.length, chunks.length);
  for (const source of store.sources) {
    const original = chunks.find((chunk) => chunk.id === source.chunk_id);
    assert.ok(original, "each citation maps to an original persisted chunk");
    assert.ok(original.chunk_text.includes(source.excerpt), "each citation is an exact substring of its original chunk");
  }
});

test("unavailable summary provider never fabricates a grounded high-confidence fallback", async () => {
  const chunks = [{ id: "chunk-a", project_id: "project-a", document_id: "doc-a", chunk_index: 0, chunk_text: "SYNTHETIC_SOURCE available." }];
  configureStore(
    [{ id: "doc-a", project_id: "project-a", title: "Synthetic A", processing_status: "completed" }],
    chunks,
  );
  configureContext({ projectId: "project-a" });
  configureModel(async () => ({ ok: false, provider: "ollama_cloud", model: "gpt-oss:20b", warning: "synthetic provider unavailable" }));
  await generateDocumentSummary(summaryForm(["doc-a"]));
  const store = persistedStore();
  assert.equal(store.summary.confidence, 0);
  assert.match(store.summary.summary_text, /no grounded summary/i);
  assert.match(store.summary.quality_warning, /synthetic provider unavailable/i);
  assert.deepEqual(store.sources, []);
});
