import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function load(relativePath, dependencies) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(
    readFileSync(path.join(repoRoot, relativePath), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  new Function("require", "module", "exports", code)((id) => {
    if (!(id in dependencies)) throw new Error(`Unexpected import ${id}`);
    return dependencies[id];
  }, loaded, loaded.exports);
  return loaded.exports;
}

function loadDrainRoute(callRpc, parseDocument) {
  return load("src/app/api/internal/workers/drain/route.ts", {
    "node:crypto": {
      timingSafeEqual: (a, b) => a.length === b.length && a.equals(b),
    },
    "next/server": {
      NextResponse: {
        json(body, init) {
          return new Response(JSON.stringify(body), { status: init?.status ?? 200 });
        },
      },
    },
    "@/lib/db/pool": { callRpc },
    "@/app/api/workers/parse-document/route": { POST: parseDocument },
  });
}

async function withWorkerSecret(t, fn) {
  const previous = process.env.XASS_WORKER_SECRET;
  process.env.XASS_WORKER_SECRET = "worker-test-secret";
  t.after(() => {
    if (previous === undefined) delete process.env.XASS_WORKER_SECRET;
    else process.env.XASS_WORKER_SECRET = previous;
  });
  return await fn();
}

test("drain rejects a missing worker secret without touching the queue", async (t) => {
  const rpcCalls = [];
  const route = loadDrainRoute(async (name, args) => {
    rpcCalls.push({ name, args });
    return undefined;
  }, async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

  await withWorkerSecret(t, async () => {
    const response = await route.POST(new Request("http://localhost/api/internal/workers/drain", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limit: 1 }),
    }));
    assert.equal(response.status, 401);
  });
  assert.deepEqual(rpcCalls, []);
});

test("drain rejects an invalid worker secret without touching the queue", async (t) => {
  const rpcCalls = [];
  const route = loadDrainRoute(async (name, args) => {
    rpcCalls.push({ name, args });
    return undefined;
  }, async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

  await withWorkerSecret(t, async () => {
    const response = await route.POST(new Request("http://localhost/api/internal/workers/drain", {
      method: "POST",
      headers: { "content-type": "application/json", "x-xass-worker-secret": "wrong-secret" },
      body: JSON.stringify({ limit: 1 }),
    }));
    assert.equal(response.status, 401);
  });
  assert.deepEqual(rpcCalls, []);
});

test("drain clamps the batch and stops when the queue is empty", async (t) => {
  const rpcCalls = [];
  const route = loadDrainRoute(async (name, args) => {
    rpcCalls.push({ name, args });
    return undefined; // claim_next_available_document_job found no job
  }, async () => {
    throw new Error("the worker must not run for an empty queue");
  });

  await withWorkerSecret(t, async () => {
    const response = await route.POST(new Request("http://localhost/api/internal/workers/drain", {
      method: "POST",
      headers: { "content-type": "application/json", "x-xass-worker-secret": "worker-test-secret" },
      body: JSON.stringify({ limit: 99 }),
    }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.processed, 0);
    assert.deepEqual(body.outcomes, []);
  });
  // A single empty claim ends the loop even though limit was clamped to 5.
  assert.deepEqual(rpcCalls, [{ name: "claim_next_available_document_job", args: [] }]);
});

test("document polling workflow targets the internal drain with the worker secret", () => {
  const raw = readFileSync(path.join(repoRoot, "workflows/n8n/x-assurance-document-polling.json"), "utf8");
  const workflow = JSON.parse(raw);

  assert.doesNotMatch(raw, /supabase/i);
  assert.equal(workflow.nodes.length, 2);

  const schedule = workflow.nodes.find((node) => node.type === "n8n-nodes-base.scheduleTrigger");
  assert.ok(schedule, "schedule trigger is present");
  assert.deepEqual(schedule.parameters.rule.interval, [
    { field: "minutes", minutesInterval: 1 },
  ]);

  const http = workflow.nodes.find((node) => node.type === "n8n-nodes-base.httpRequest");
  assert.ok(http, "http request node is present");
  assert.equal(http.parameters.method, "POST");
  assert.match(http.parameters.url, /\/api\/internal\/workers\/drain'/);
  assert.match(http.parameters.url, /\$env\.XASS_APP_URL/);
  assert.match(http.parameters.jsonBody, /\{\s*limit:\s*1\s*\}/);
  assert.equal(http.parameters.options.timeout, 1800000);

  const headers = http.parameters.headerParameters.parameters;
  const secret = headers.find((header) => header.name.toLowerCase() === "x-xass-worker-secret");
  assert.ok(secret, "worker secret header is sent");
  assert.equal(secret.value, "={{ $env.XASS_WORKER_SECRET }}");
});

test("docker-compose passes XASS_WORKER_SECRET to the app and n8n", () => {
  const compose = readFileSync(path.join(repoRoot, "docker-compose.yml"), "utf8");
  const serviceBlock = (name, next) => {
    const start = compose.indexOf(`\n  ${name}:`);
    assert.notEqual(start, -1, `${name} service is present`);
    const end = next ? compose.indexOf(`\n  ${next}:`, start) : compose.indexOf("\nvolumes:", start);
    assert.notEqual(end, -1, `${name} service block ends`);
    return compose.slice(start, end);
  };

  const app = serviceBlock("app", "n8n");
  assert.match(app, /XASS_WORKER_SECRET:\s*\$\{XASS_WORKER_SECRET/);

  const n8n = serviceBlock("n8n", null);
  assert.match(n8n, /XASS_WORKER_SECRET:\s*\$\{XASS_WORKER_SECRET/);
  assert.match(n8n, /N8N_BLOCK_ENV_ACCESS_IN_NODE:\s*"false"/);
});
