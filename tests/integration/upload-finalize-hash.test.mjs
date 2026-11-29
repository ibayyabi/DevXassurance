// Behavior tests for the upload finalize seam. The handler must derive the
// content hash from the bytes actually stored in Storage, then delegate the
// identity write, status transition, and job queueing to one atomic RPC: no
// second writer may regress a document that another caller already advanced.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

function load(relativePath, dependencies) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(
    readFileSync(path.join(repoRoot, relativePath), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  new Function("require", "module", "exports", code)((id) => {
    if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
    return dependencies[id];
  }, loaded, loaded.exports);
  return loaded.exports;
}

const PROJECT_ID = "99999999-9999-4999-8999-999999999999";
const STORAGE_PATH = `${PROJECT_ID}/00000000-0000-4000-8000-00000000000a-fixture.txt`;

function fixture({ objectBytes, rpcResult, rpcError, objectMissing } = {}) {
  const rpcCalls = [];
  const removed = [];
  const signals = [];
  let documentsTouched = false;
  const bytes = objectBytes ?? Buffer.from("Version one of the fixture content.\n");

  const route = load(
    "src/app/api/projects/[projectId]/documents/upload/route.ts",
    {
      "node:crypto": { createHash },
      "next/server": {
        NextResponse: {
          json: (body, init) => ({ body, status: init?.status ?? 200 }),
        },
        NextRequest: class {},
      },
      "@/features/documents/lib/metadata": load("src/features/documents/lib/metadata.ts", {
        "@/lib/db/pool": { queryOne: async () => null },
      }),
      "@/features/documents/lib/constants": load("src/features/documents/lib/constants.ts", {}),
      "@/features/documents/lib/file-types": load("src/features/documents/lib/file-types.ts", {}),
      "@/features/projects/lib/queries": {
        requireProjectMembership: async () => ({
          user: { id: "user-1", email: "pm@example.com" },
          membership: { role: "project_manager" },
        }),
      },
      "@/features/projects/lib/roles": load("src/features/projects/lib/roles.ts", {}),
      "@/features/documents/lib/submission-scope": load("src/features/documents/lib/submission-scope.ts", {}),
      "@/lib/db/pool": {
        callRpc: async (name, args) => {
          assert.equal(name, "finalize_document_upload");
          rpcCalls.push(args);
          if (rpcError) throw new Error(rpcError.message);
          return rpcResult ?? {
            document_id: "doc-1",
            job_id: "job-1",
            queued: true,
            processing_status: "queued",
            created: true,
          };
        },
        callRpcRows: async () => [],
        query: async () => [],
        queryOne: async (sql) => {
          if (/public\.documents\b/.test(sql)) documentsTouched = true;
          if (/public\.document_upload_submissions\b/.test(sql)) {
            return { id: "submission-1", project_id: PROJECT_ID };
          }
          return null;
        },
        withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }),
      },
      "@/lib/storage/minio": {
        DEFAULT_BUCKET: "project-evidence",
        REPORTS_BUCKET: "project-reports",
        createPresignedPutUrl: async (key) => `https://minio.test/upload/${key}`,
        createPresignedGetUrl: async (key) => `https://minio.test/download/${key}`,
        deleteObject: async (key) => {
          removed.push(key);
        },
        getObject: async (key) => {
          if (objectMissing) throw new Error(`MinIO object project-evidence/${key} not found`);
          return {
            body: bytes,
            info: { contentType: "text/plain", contentLength: bytes.length },
          };
        },
        putObject: async () => ({ contentType: undefined, contentLength: 0 }),
        registerStorageObject: async () => {},
        signalStorageObjectChanged: async (projectId, documentId) => {
          signals.push({ projectId, documentId });
        },
      },
    },
  );

  function request({ fileName = "fixture.txt", fileSize = bytes.length } = {}) {
    return {
      json: async () => ({
        storagePath: STORAGE_PATH,
        fileName,
        fileSize,
        mimeType: "text/plain",
        submissionId: "submission-1",
        attemptId: "55555555-5555-4555-8555-555555555555",
      }),
    };
  }

  return { route, request, rpcCalls, removed, signals, documentsTouched: () => documentsTouched };
}

test("finalize passes the hash of the stored bytes to one atomic RPC", async () => {
  const f = fixture();
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(f.rpcCalls.length, 1);
  const expected = createHash("sha256").update("Version one of the fixture content.\n").digest("hex");
  assert.equal(f.rpcCalls[0][6], expected);
  assert.equal(f.rpcCalls[0][2], STORAGE_PATH);
  assert.equal(f.rpcCalls[0][16], "55555555-5555-4555-8555-555555555555");
  assert.equal(response.body.documentId, "doc-1");
  assert.equal(f.documentsTouched(), false, "the handler never writes the document outside the RPC");
});

test("two uploads of the same name and size with different bytes hash differently", async () => {
  const first = fixture({ objectBytes: Buffer.from("AAAA same length\n") });
  const second = fixture({ objectBytes: Buffer.from("BBBB same length\n") });
  await first.route.POST(first.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  await second.route.POST(second.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });

  assert.equal(first.rpcCalls[0][4], second.rpcCalls[0][4]);
  assert.notEqual(first.rpcCalls[0][6], second.rpcCalls[0][6]);
});

test("an overlapping finalize that observes an active job returns its canonical document", async () => {
  const f = fixture({
    rpcResult: { document_id: "doc-active", job_id: "job-active", queued: true, processing_status: "processing", created: false },
  });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.documentId, "doc-active");
  assert.equal(response.body.processingStatus, "queued");
  assert.deepEqual(f.signals, [{ projectId: PROJECT_ID, documentId: "doc-active" }],
    "an overwrite invalidates dependent assurance results");
});

test("a replayed finalize of a terminal attempt is idempotent, not stuck", async () => {
  const f = fixture({
    rpcResult: { document_id: "doc-1", job_id: "job-1", queued: false, processing_status: "completed", created: false },
  });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.documentId, "doc-1");
  assert.ok(response.body.processingStatus);
});

test("finalize maps a changed-content attempt to a conflict", async () => {
  const f = fixture({ rpcError: { message: "This upload attempt was already finalized with different content." } });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(response.status, 409);
});

test("finalize does not call the RPC when the stored object cannot be verified", async () => {
  const f = fixture({ objectMissing: true });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(response.status, 409);
  assert.deepEqual(f.rpcCalls, []);
});
