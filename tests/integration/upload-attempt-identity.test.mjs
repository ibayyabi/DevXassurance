// Behavior tests for upload attempt preparation and failure reporting: the
// file name and byte size never identify a retry, an explicit retry carries the
// attempt it retries, and a stale failure report is a no-op instead of a
// demotion of whatever attempt owns the row now.
import assert from "node:assert/strict";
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
const USER_ID = "77777777-7777-4777-8777-777777777777";

function sharedDependencies() {
  return {
    "@/features/documents/lib/metadata": load("src/features/documents/lib/metadata.ts", {
      "@/lib/db/pool": { queryOne: async () => null },
    }),
    "@/features/documents/lib/constants": load("src/features/documents/lib/constants.ts", {}),
    "@/features/documents/lib/file-types": load("src/features/documents/lib/file-types.ts", {}),
    "@/features/projects/lib/roles": load("src/features/projects/lib/roles.ts", {}),
    "@/features/documents/lib/submission-scope": load("src/features/documents/lib/submission-scope.ts", {}),
    "next/server": {
      NextResponse: {
        json: (body, init) => ({ body, status: init?.status ?? 200 }),
      },
      NextRequest: class {},
    },
    "@/lib/db/pool": {
      callRpc: async () => undefined,
      callRpcRows: async () => [],
      query: async () => [],
      queryOne: async () => null,
      withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }),
    },
    "@/lib/storage/minio": {
      DEFAULT_BUCKET: "project-evidence",
      REPORTS_BUCKET: "project-reports",
      createPresignedPutUrl: async (key) => `https://minio.test/upload/${key}`,
      createPresignedGetUrl: async (key) => `https://minio.test/download/${key}`,
      deleteObject: async () => {},
      getObject: async () => ({ body: Buffer.alloc(0), info: {} }),
      putObject: async () => ({ contentType: undefined, contentLength: 0 }),
      signalStorageObjectChanged: async () => {},
    },
  };
}

function prepareFixture({ rpcResults = {} } = {}) {
  const rpcCalls = [];
  const removed = [];
  const dependencies = {
    ...sharedDependencies(),
    "@/features/projects/lib/queries": {
      requireProjectMembership: async () => ({
        user: { id: USER_ID, email: "pm@example.com" },
        membership: { role: "project_manager" },
      }),
    },
  };
  dependencies["@/lib/db/pool"] = {
    ...dependencies["@/lib/db/pool"],
    callRpc: async (name, args) => {
      rpcCalls.push({ name, args });
      const result = rpcResults[name];
      if (result?.error) throw new Error(result.error.message);
      return result?.data ?? { document_id: "doc-1", attempt_id: "11111111-1111-4111-8111-111111111111", created: true };
    },
  };
  dependencies["@/lib/storage/minio"] = {
    ...dependencies["@/lib/storage/minio"],
    deleteObject: async (key) => {
      removed.push(key);
    },
  };
  const route = load(
    "src/app/api/projects/[projectId]/documents/upload/prepare/route.ts",
    dependencies,
  );
  return { route, rpcCalls, removed };
}

function prepareRequest(body) {
  return {
    json: async () => ({
      submissionId: "submission-1",
      fileName: "report.txt",
      fileSize: 12,
      mimeType: "text/plain",
      ...body,
    }),
  };
}

test("a deliberate re-upload of the same name and size starts a new attempt", async () => {
  const f = prepareFixture({
    rpcResults: {
      prepare_archive_upload: { data: { submission_id: "submission-1", attempt_id: "22222222-2222-4222-8222-222222222222" } },
    },
  });
  const response = await f.route.POST(
    prepareRequest({ fileName: "plan.zip", fileSize: 2048, mimeType: "application/zip" }),
    { params: Promise.resolve({ projectId: PROJECT_ID }) },
  );
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(f.rpcCalls[0].name, "prepare_archive_upload");
  assert.equal(f.rpcCalls[0].args[4], null);
  assert.equal(f.rpcCalls[0].args[1], "submission-1");
  assert.equal(response.body.documentId, undefined);
  assert.equal(response.body.submissionId, "submission-1");
  assert.equal(response.body.attemptId, "22222222-2222-4222-8222-222222222222");
});

test("prepare never derives a retry from the file name or size", async () => {
  const f = prepareFixture();
  const request = prepareRequest({ fileName: "report.txt", fileSize: 12 });
  const first = await f.route.POST(request, { params: Promise.resolve({ projectId: PROJECT_ID }) });
  const second = await f.route.POST(request, { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  for (const call of f.rpcCalls) {
    assert.equal(call.name, "prepare_document_upload");
    assert.equal(call.args[2], null);
    assert.equal(call.args[4], null);
  }
});

test("replaying a new upload selection uses the same attempt and signed path", async () => {
  const f = prepareFixture();
  const uploadId = "11111111-1111-4111-8111-111111111111";
  const params = Promise.resolve({ projectId: PROJECT_ID });
  const request = prepareRequest({ fileName: "report.txt", uploadId });
  const first = await f.route.POST(request, { params });
  const replay = await f.route.POST(request, { params });
  assert.equal(first.status, 200);
  assert.equal(replay.status, 200);
  assert.equal(first.body.storagePath, `${PROJECT_ID}/${uploadId}-report.txt`);
  assert.equal(replay.body.storagePath, first.body.storagePath);
  assert.ok(f.rpcCalls.every((call) => call.args[4] === uploadId));
});

test("an explicit retry forwards the attempt it retries", async () => {
  const f = prepareFixture({
    rpcResults: {
      prepare_document_upload: {
        data: {
          document_id: "doc-retry",
          attempt_id: "33333333-3333-4333-8333-333333333333",
          created: false,
          previous_storage_path: `${PROJECT_ID}/old-candidate.txt`,
        },
      },
    },
  });
  const response = await f.route.POST(
    prepareRequest({
      documentId: "doc-retry",
      attemptId: "33333333-3333-4333-8333-333333333333",
    }),
    { params: Promise.resolve({ projectId: PROJECT_ID }) },
  );
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(f.rpcCalls[0].args[2], "doc-retry");
  assert.equal(f.rpcCalls[0].args[4], "33333333-3333-4333-8333-333333333333");
  assert.deepEqual(f.removed, [`${PROJECT_ID}/old-candidate.txt`]);
});

test("a stale prepare is a conflict, not a mutation of the current attempt", async () => {
  const f = prepareFixture({
    rpcResults: {
      prepare_document_upload: { error: { message: "This upload attempt is no longer current. Start the file again." } },
    },
  });
  const response = await f.route.POST(
    prepareRequest({ documentId: "doc-old", attemptId: "44444444-4444-4444-8444-444444444444" }),
    { params: Promise.resolve({ projectId: PROJECT_ID }) },
  );
  assert.equal(response.status, 409);
  assert.deepEqual(f.removed, []);
});

function failFixture({ rpcData = true, rpcError = null } = {}) {
  const rpcCalls = [];
  const dependencies = {
    ...sharedDependencies(),
    "@/features/projects/lib/queries": {
      requireProjectMembership: async () => ({
        user: { id: USER_ID, email: "pm@example.com" },
        membership: { role: "project_manager" },
      }),
    },
  };
  dependencies["@/lib/db/pool"] = {
    ...dependencies["@/lib/db/pool"],
    callRpc: async (name, args) => {
      rpcCalls.push({ name, args });
      if (rpcError) throw new Error(rpcError.message);
      return rpcData;
    },
  };
  const route = load(
    "src/app/api/projects/[projectId]/documents/upload/fail/route.ts",
    dependencies,
  );
  return { route, rpcCalls };
}

test("a failure report is fenced by the attempt identity it names", async () => {
  const f = failFixture({ rpcData: false });
  const response = await f.route.POST(
    { json: async () => ({ documentId: "doc-1", storagePath: `${PROJECT_ID}/old.txt` }) },
    { params: Promise.resolve({ projectId: PROJECT_ID }) },
  );
  assert.equal(response.status, 200, "a stale failure is a no-op, not an error");
  assert.deepEqual(f.rpcCalls[0], {
    name: "fail_document_upload",
    args: [PROJECT_ID, "doc-1", `${PROJECT_ID}/old.txt`],
  });
});

test("an archive failure report names the archive path it owns", async () => {
  const f = failFixture();
  const response = await f.route.POST(
    { json: async () => ({ submissionId: "submission-1", storagePath: `${PROJECT_ID}/archive.zip` }) },
    { params: Promise.resolve({ projectId: PROJECT_ID }) },
  );
  assert.equal(response.status, 200);
  assert.equal(f.rpcCalls[0].name, "fail_archive_upload");
  assert.equal(f.rpcCalls[0].args[2], `${PROJECT_ID}/archive.zip`);
});
