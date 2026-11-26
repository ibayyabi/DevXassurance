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
  let documentsTouched = false;
  const bytes = objectBytes ?? Buffer.from("Version one of the fixture content.\n");

  const submissionQuery = {
    select() { return this; },
    eq() { return this; },
    maybeSingle() {
      return Promise.resolve({ data: { id: "submission-1", project_id: PROJECT_ID }, error: null });
    },
  };

  const supabase = {
    storage: {
      from() {
        return {
          list() {
            return Promise.resolve(
              objectMissing
                ? { data: [], error: null }
                : { data: [{ name: STORAGE_PATH.split("/")[1], metadata: { size: bytes.length } }], error: null },
            );
          },
          download() {
            return Promise.resolve({ data: new Blob([new Uint8Array(bytes)]), error: null });
          },
          remove(paths) {
            removed.push(...paths);
            return Promise.resolve({ data: [], error: null });
          },
        };
      },
    },
    from(table) {
      if (table === "document_upload_submissions") return submissionQuery;
      documentsTouched = true;
      throw new Error(`the finalize handler must not write ${table} directly`);
    },
    rpc(name, input) {
      assert.equal(name, "finalize_document_upload");
      rpcCalls.push(input);
      return Promise.resolve({
        data: rpcError ? null : [rpcResult ?? {
          document_id: "doc-1",
          job_id: "job-1",
          queued: true,
          processing_status: "queued",
          created: true,
        }],
        error: rpcError ?? null,
      });
    },
  };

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
      "@/features/documents/lib/metadata": load("src/features/documents/lib/metadata.ts", {}),
      "@/features/documents/lib/constants": load("src/features/documents/lib/constants.ts", {}),
      "@/features/documents/lib/file-types": load("src/features/documents/lib/file-types.ts", {}),
      "@/features/projects/lib/queries": {
        requireProjectMembership: async () => ({
          supabase,
          user: { id: "user-1" },
          membership: { role: "project_manager" },
        }),
      },
      "@/features/projects/lib/roles": load("src/features/projects/lib/roles.ts", {}),
      "@/features/documents/lib/submission-scope": load("src/features/documents/lib/submission-scope.ts", {}),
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

  return { route, request, rpcCalls, removed, documentsTouched: () => documentsTouched };
}

test("finalize passes the hash of the stored bytes to one atomic RPC", async () => {
  const f = fixture();
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(f.rpcCalls.length, 1);
  const expected = createHash("sha256").update("Version one of the fixture content.\n").digest("hex");
  assert.equal(f.rpcCalls[0].p_content_hash, expected);
  assert.equal(f.rpcCalls[0].p_storage_path, STORAGE_PATH);
  assert.equal(f.rpcCalls[0].p_attempt_id, "55555555-5555-4555-8555-555555555555");
  assert.equal(response.body.documentId, "doc-1");
  assert.equal(f.documentsTouched(), false, "the handler never writes the document outside the RPC");
});

test("two uploads of the same name and size with different bytes hash differently", async () => {
  const first = fixture({ objectBytes: Buffer.from("AAAA same length\n") });
  const second = fixture({ objectBytes: Buffer.from("BBBB same length\n") });
  await first.route.POST(first.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  await second.route.POST(second.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });

  assert.equal(first.rpcCalls[0].p_file_size, second.rpcCalls[0].p_file_size);
  assert.notEqual(first.rpcCalls[0].p_content_hash, second.rpcCalls[0].p_content_hash);
});

test("an overlapping finalize that observes an active job returns its canonical document", async () => {
  const f = fixture({
    rpcResult: { document_id: "doc-active", job_id: "job-active", queued: true, processing_status: "processing", created: false },
  });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.documentId, "doc-active");
  assert.equal(response.body.processingStatus, "queued");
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
