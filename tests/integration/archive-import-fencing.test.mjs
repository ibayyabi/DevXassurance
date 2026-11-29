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

async function fixture({ claimError = null, complete = false, invalidZip = false } = {}) {
  const bytes = invalidZip ? Buffer.from("Invalid ZIP fixture") : await archiveBytes();
  const fingerprint = createHash("sha256").update(bytes).digest("hex");
  const uploads = [];
  const removals = [];
  const objectReads = [];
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
          user: { id: "user-1", email: "pm@example.com" },
          membership: { role: "project_manager" },
        }),
      },
      "@/features/projects/lib/roles": load("src/features/projects/lib/roles.ts", {}),
      "@/features/documents/lib/zip-safety": load("src/features/documents/lib/zip-safety.ts", {}),
      "@/features/documents/lib/archive-size": load("src/features/documents/lib/archive-size.ts", {}),
      "@/features/documents/lib/job-state": load("src/features/documents/lib/job-state.ts", {}),
      "@/lib/db/pool": {
        callRpc: async (name, args) => {
          rpcCalls.push({ name, args });
          if (name === "claim_archive_import") {
            if (claimError) throw new Error(claimError);
            return {
              attempt_token: TOKEN,
              manifest: {
                fingerprint: args[3],
                members: [],
                cleanupPaths: [],
                status: "processing",
                attemptToken: TOKEN,
              },
            };
          }
          if (name === "create_document_with_job") {
            return { document_id: canonical.id, job_id: "job-1", queued: true, created: false };
          }
          if (name === "save_archive_manifest") return true;
          if (name === "complete_archive_cleanup") return true;
          if (name === "replace_archive_submission") return "submission-2";
          throw new Error(`unexpected rpc ${name}`);
        },
        callRpcRows: async () => [],
        query: async (sql) => {
          if (/from public\.documents/.test(sql) && /storage_path = any/.test(sql)) return [];
          if (/from public\.ai_jobs/.test(sql)) return [];
          return [];
        },
        queryOne: async (sql) => {
          if (/from public\.document_upload_submissions/.test(sql)) return submission;
          if (/from public\.documents/.test(sql) && /archive_member_identity/.test(sql)) return null;
          if (/select id from public\.documents/.test(sql)) return null;
          if (/select id, storage_path, processing_status, file_size/.test(sql)) return canonical;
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
          removals.push(key);
        },
        getObject: async (key) => {
          objectReads.push(key);
          return {
            body: bytes,
            info: { contentType: "application/zip", contentLength: bytes.length },
          };
        },
        putObject: async (key, body) => {
          uploads.push({ path: key, bytes: body });
          return { contentType: undefined, contentLength: body.byteLength };
        },
        signalStorageObjectChanged: async () => {},
      },
    },
  );

  return {
    route,
    bytes,
    fingerprint,
    uploads,
    removals,
    objectReads,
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
  assert.equal(createCall.args[7], f.uploads[0].path);
  assert.ok(f.rpcCalls.every((call) => call.name !== "save_archive_manifest" || call.args[2] === TOKEN));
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
  assert.deepEqual(f.objectReads, []);
});

test("invalid ZIP cleanup keeps ownership across the manifest write and deletion", async () => {
  const f = await fixture({ invalidZip: true });
  const response = await f.route.POST(f.request(), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  assert.equal(response.status, 200);
  assert.equal(response.body.manifest[0].status, "rejected");
  assert.deepEqual(f.removals, [ARCHIVE_PATH]);
  assert.deepEqual(f.rpcCalls.map((call) => call.name), ["claim_archive_import", "save_archive_manifest", "complete_archive_cleanup"]);
});
