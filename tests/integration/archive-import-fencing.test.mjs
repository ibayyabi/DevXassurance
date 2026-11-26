// Behavior tests for ZIP import fencing at the route seam: a claim is taken
// (and only the claimant may write the manifest), a member that loses the
// unique-conflict race to a different candidate Storage path still reports the
// canonical document, and only an object proven unreferenced is discarded.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import JSZip from "jszip";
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
        esModuleInterop: true,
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
const ARCHIVE_PATH = `${PROJECT_ID}/00000000-0000-4000-8000-00000000000b-bundle.zip`;
const TOKEN = "11111111-1111-4111-8111-111111111111";

async function archiveBytes() {
  const zip = new JSZip();
  zip.file("notes.txt", "Archive member content that is analyzed.\n");
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
}

function query(handler) {
  const state = { select: null, eqs: [] };
  const api = {
    select(columns) { state.select = columns; return api; },
    eq(column, value) { state.eqs.push([column, value]); return api; },
    in() { return api; },
    order() { return api; },
    limit() { return api; },
    maybeSingle() { return Promise.resolve(handler(state)); },
    single() { return Promise.resolve(handler(state)); },
    then(resolve, reject) { return Promise.resolve(handler(state)).then(resolve, reject); },
  };
  return api;
}

async function fixture({ claimError = null, complete = false, invalidZip = false } = {}) {
  const bytes = invalidZip ? Buffer.from("Invalid ZIP fixture") : await archiveBytes();
  const fingerprint = createHash("sha256").update(bytes).digest("hex");
  const uploads = [];
  const removals = [];
  const rpcCalls = [];
  const canonical = {
    id: "doc-canonical",
    storage_path: `${PROJECT_ID}/winner-notes.txt`,
    processing_status: "queued",
    file_size: Buffer.byteLength("Archive member content analyzed.\n"),
  };
  const submission = {
    id: "submission-1",
    batch_id: "batch-1",
    archive_storage_path: complete ? null : ARCHIVE_PATH,
    archive_manifest: complete ? { fingerprint, members: [], status: "complete", completedStoragePath: ARCHIVE_PATH } : null,
  };

  const supabase = {
    storage: {
      from() {
        return {
          list: async () => ({
            data: [{ name: ARCHIVE_PATH.split("/")[1], metadata: { size: bytes.length } }],
            error: null,
          }),
          download: async () => ({ data: new Blob([new Uint8Array(bytes)]), error: null }),
          upload: async (storagePath, content) => {
            uploads.push({ path: storagePath, bytes: content });
            return { data: { path: storagePath }, error: null };
          },
          remove: async (paths) => {
            removals.push(...paths);
            return { data: [], error: null };
          },
        };
      },
    },
    from(table) {
      if (table === "document_upload_submissions") {
        return query((state) => {
          assert.match(state.select, /archive_manifest/);
          return { data: submission, error: null };
        });
      }
      if (table === "documents") {
        return query((state) => {
          if (state.select.startsWith("id, storage_path, processing_status, file_size")) {
            return { data: canonical, error: null };
          }
          if (state.select === "storage_path") return { data: [], error: null };
          return { data: null, error: null };
        });
      }
      if (table === "ai_jobs") return query(() => ({ data: [], error: null }));
      throw new Error(`unexpected table ${table}`);
    },
    rpc(name, input) {
      rpcCalls.push({ name, input });
      if (name === "claim_archive_import") {
        if (claimError) return Promise.resolve({ data: null, error: { message: claimError } });
        return Promise.resolve({
          data: [{
            attempt_token: TOKEN,
            manifest: {
              fingerprint: input.p_fingerprint,
              members: [],
              cleanupPaths: [],
              status: "processing",
              attemptToken: TOKEN,
            },
          }],
          error: null,
        });
      }
      if (name === "create_document_with_job") {
        return Promise.resolve({
          data: [{ document_id: canonical.id, job_id: "job-1", queued: true, created: false }],
          error: null,
        });
      }
      if (name === "save_archive_manifest") return Promise.resolve({ data: true, error: null });
      if (name === "complete_archive_cleanup") return Promise.resolve({ data: true, error: null });
      if (name === "replace_archive_submission") return Promise.resolve({ data: "submission-2", error: null });
      throw new Error(`unexpected rpc ${name}`);
    },
  };

  const route = load(
    "src/app/api/projects/[projectId]/documents/upload/import-archive/route.ts",
    {
      "node:crypto": { createHash },
      jszip: JSZip,
      "next/server": {
        NextResponse: {
          json: (body, init) => ({ body, status: init?.status ?? 200 }),
        },
        NextRequest: class {},
      },
      "@/features/documents/lib/file-types": load("src/features/documents/lib/file-types.ts", {}),
      "@/features/projects/lib/queries": {
        requireProjectMembership: async () => ({
          supabase,
          user: { id: "user-1" },
          membership: { role: "project_manager" },
        }),
      },
      "@/features/projects/lib/roles": load("src/features/projects/lib/roles.ts", {}),
      "@/features/documents/lib/zip-safety": load("src/features/documents/lib/zip-safety.ts", {}),
      "@/features/documents/lib/archive-size": load("src/features/documents/lib/archive-size.ts", {}),
      "@/features/documents/lib/job-state": load("src/features/documents/lib/job-state.ts", {}),
    },
  );

  return {
    route,
    bytes,
    fingerprint,
    uploads,
    removals,
    rpcCalls,
    request: () => ({
      json: async () => ({
        storagePath: ARCHIVE_PATH,
        submissionId: submission.id,
        fileName: "bundle.zip",
        fileSize: bytes.length,
      }),
    }),
  };
}

test("a member that loses the storage-path race reports the canonical document", async () => {
  const f = await fixture();
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(f.uploads.length, 1, "the candidate member object was uploaded once");
  const member = response.body.manifest.members.find((entry) => entry.status === "accepted");
  assert.ok(member, JSON.stringify(response.body.manifest));
  assert.equal(member.documentId, "doc-canonical");
  assert.equal(member.processingStatus, "queued");
  assert.equal(f.removals[0], f.uploads[0].path, "only the losing candidate path is discarded");
  const createCall = f.rpcCalls.find((call) => call.name === "create_document_with_job");
  assert.equal(createCall.input.p_storage_path, f.uploads[0].path);
  assert.ok(f.rpcCalls.every((call) => call.name !== "save_archive_manifest" || call.input.p_attempt_token === TOKEN));
});

test("an overlapping import cannot take the claim or delete Storage", async () => {
  const f = await fixture({ claimError: "Archive import is already in progress for this submission. Refresh and retry." });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });

  assert.equal(response.status, 409);
  assert.deepEqual(f.removals, []);
  assert.deepEqual(f.uploads, []);
  assert.equal(f.rpcCalls[0].name, "claim_archive_import");
  assert.ok(f.rpcCalls.every((call) => call.name !== "save_archive_manifest"));
});

test("a completed import replays its result without reopening Storage or claiming work", async () => {
  const f = await fixture({ complete: true });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(response.status, 200);
  assert.equal(response.body.manifest.status, "complete");
  assert.deepEqual(f.rpcCalls, []);
  assert.deepEqual(f.removals, []);
});

test("invalid ZIP cleanup keeps ownership across the manifest write and deletion", async () => {
  const f = await fixture({ invalidZip: true });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(response.status, 200);
  assert.equal(response.body.manifest[0].status, "rejected");
  assert.deepEqual(f.removals, [ARCHIVE_PATH]);
  assert.deepEqual(f.rpcCalls.map((call) => call.name), ["claim_archive_import", "save_archive_manifest", "complete_archive_cleanup"]);
});
