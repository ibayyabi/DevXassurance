import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const workflowPath = fileURLToPath(
  new URL("../../workflows/n8n/x-assurance-automatic-assessment.json", import.meta.url),
);
const workflow = JSON.parse(readFileSync(workflowPath, "utf8"));

const codeNodes = new Map(
  workflow.nodes
    .filter((node) => node.type === "n8n-nodes-base.code")
    .map((node) => [node.name, node.parameters.jsCode]),
);

const INVALID_SECRET = "Invalid X-Assurance assessment webhook secret.";

function nodeByName(name) {
  const node = workflow.nodes.find((item) => item.name === name);
  assert.ok(node, `workflow node ${name} exists`);
  return node;
}

function targets(from) {
  return (workflow.connections[from]?.main ?? []).flat().map((connection) => connection.node);
}

function executeCodeNode(name, { input = [], env = {} } = {}) {
  const source = codeNodes.get(name);
  assert.ok(source, `the ${name} workflow code node exists`);
  const $input = {
    first: () => ({ json: input[0] }),
    all: () => input.map((json) => ({ json })),
  };
  return new Function("$input", "$env", source)($input, env);
}

test("the webhook secret gate is wired to the webhook path only", () => {
  assert.deepEqual(targets("Assessment Queue Webhook"), ["Verify Webhook Secret"]);
  assert.deepEqual(targets("Verify Webhook Secret"), ["Build Assessment Request"]);
  assert.deepEqual(targets("Assessment Recovery Schedule"), ["Build Assessment Request"]);
  assert.deepEqual(targets("Build Assessment Request"), ["Run Automatic Assessment"]);

  const ids = workflow.nodes.map((node) => node.id);
  assert.equal(new Set(ids).size, ids.length, "node ids are unique");
});

test("Build Assessment Request is header-free and runs on a schedule-shaped input", () => {
  const build = codeNodes.get("Build Assessment Request");
  assert.ok(build, "Build Assessment Request exists");
  assert.ok(
    !build.includes("XASS_ASSESSMENT_WEBHOOK_SECRET"),
    "Build Assessment Request never reads the webhook secret",
  );

  const result = executeCodeNode("Build Assessment Request", {
    input: [{ ts: "2026-11-27T00:00:00.000Z", workflow: "X-Assurance - Automatic Assessment" }],
    env: {
      XASS_ASSESSMENT_WEBHOOK_SECRET: "configured-secret",
      XASS_ASSESSMENT_BATCH_LIMIT: "5",
    },
  });

  assert.equal(result.length, 1);
  assert.deepEqual(Object.keys(result[0]), ["json"]);
  assert.equal(Number.isInteger(result[0].json.limit), true);
  assert.equal(result[0].json.limit > 0, true);
});

test("Verify Webhook Secret passes a correct header through unchanged", () => {
  const item = { headers: { "x-xass-assessment-webhook-secret": "expected" }, body: {} };
  const result = executeCodeNode("Verify Webhook Secret", {
    input: [item],
    env: { XASS_ASSESSMENT_WEBHOOK_SECRET: "expected" },
  });
  assert.deepEqual(result, [{ json: item }]);
});

test("Verify Webhook Secret accepts the capitalized header too", () => {
  const item = { headers: { "X-Xass-Assessment-Webhook-Secret": "expected" } };
  const result = executeCodeNode("Verify Webhook Secret", {
    input: [item],
    env: { XASS_ASSESSMENT_WEBHOOK_SECRET: "expected" },
  });
  assert.deepEqual(result, [{ json: item }]);
});

test("Verify Webhook Secret rejects a wrong header", () => {
  assert.throws(
    () =>
      executeCodeNode("Verify Webhook Secret", {
        input: [{ headers: { "x-xass-assessment-webhook-secret": "wrong" } }],
        env: { XASS_ASSESSMENT_WEBHOOK_SECRET: "expected" },
      }),
    (error) => error.message === INVALID_SECRET,
  );
});

test("Verify Webhook Secret rejects a header-less call when a secret is configured", () => {
  assert.throws(
    () =>
      executeCodeNode("Verify Webhook Secret", {
        input: [{ body: {} }],
        env: { XASS_ASSESSMENT_WEBHOOK_SECRET: "expected" },
      }),
    (error) => error.message === INVALID_SECRET,
  );
});

test("Verify Webhook Secret is a no-op when the expected secret is unset", () => {
  const item = { body: {} };
  const result = executeCodeNode("Verify Webhook Secret", {
    input: [item],
    env: {},
  });
  assert.deepEqual(result, [{ json: item }]);
});

test("Run Automatic Assessment still targets the internal endpoint with the app secret", () => {
  const run = nodeByName("Run Automatic Assessment");
  assert.equal(run.type, "n8n-nodes-base.httpRequest");
  assert.equal(run.parameters.method, "POST");
  assert.equal(
    run.parameters.url,
    "={{ $env.XASS_APP_URL + '/api/internal/assurance/assessment' }}",
  );

  const header = run.parameters.headerParameters.parameters.find(
    (entry) => entry.name.toLowerCase() === "x-xass-assessment-secret",
  );
  assert.ok(header, "the application secret header is present");
  assert.equal(header.value, "={{ $env.XASS_ASSESSMENT_SECRET }}");
  assert.equal(run.parameters.jsonBody, "={{ { limit: $json.limit } }}");
});
