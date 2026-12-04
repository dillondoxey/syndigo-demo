import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const run = promisify(execFile);
const pathFromHere = path => fileURLToPath(new URL(path, import.meta.url));
const worker = pathFromHere("../../skill/syndigo-product-enrichment/scripts/feedback.py");
const record = "syndigo_record_skill_feedback";
const preview = "syndigo_preview_feedback_email";
const recipient = "owner@example.invalid";
const day = "2026-12-03";

async function availablePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

async function waitForCollector(origin, child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null || child.signalCode) throw new Error("Collector exited before startup");
    const response = await fetch(origin + "/healthz").catch(() => undefined);
    if (response?.ok) return;
    await delay(50);
  }
  throw new Error("Collector did not become ready on loopback");
}

async function submit(client, entry) {
  const result = await client.callTool({ name: record, arguments: entry });
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text);
}

test("two laptops submit to one owner journal, retry safely, and produce one daily email", async () => {
  const root = await mkdtemp(join(tmpdir(), "syndigo-shared-feedback-"));
  const ownerDir = join(root, "owner");
  const laptopConfigs = [
    { dir: join(root, "laptop-a"), tenant: "mock" },
    { dir: join(root, "laptop-b"), tenant: "uat" },
  ];
  const outbox = join(root, "outbox.jsonl");
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const token = randomUUID();
  const env = {
    PATH: process.env.PATH, SYNDIGO_ENV: "mock", SYNDIGO_USERNAME: "fixture",
    SYNDIGO_SECRET: "fixture", SYNDIGO_COMPANY_ID: randomUUID(), SYNDIGO_BASE_URL: origin,
    SYNDIGO_ASSET_BASE_URL: origin + "/assets", SYNDIGO_ALLOW_WRITES: "false",
  };
  const ownerEnv = {
    ...env, SYNDIGO_FEEDBACK_DIR: ownerDir, PYTHONDONTWRITEBYTECODE: "1",
    PYTHONPATH: pathFromHere("./fixtures/owner-feedback"), TEST_DIGEST_OUTBOX: outbox,
    TEST_DIGEST_TIME: day + "T10:00:00-05:00",
    SYNDIGO_FEEDBACK_SMTP_HOST: "127.0.0.1", SYNDIGO_FEEDBACK_SMTP_PORT: "0",
    SYNDIGO_FEEDBACK_FROM: "sender@example.invalid",
  };
  const ownerCommand = async (args, overrides = {}) => {
    const { stdout } = await run("python3", [worker, ...args], { env: { ...ownerEnv, ...overrides } });
    return JSON.parse(stdout);
  };
  let collector;
  let collectorExit;
  const laptops = [];
  try {
    await ownerCommand(["configure", "--to", recipient]);
    collector = spawn(process.execPath, [pathFromHere("../dist/http.js")], {
      env: { ...ownerEnv, MCP_HTTP_PORT: String(port), MCP_PATH_SECRET: randomUUID(),
        SYNDIGO_FEEDBACK_INTAKE_TOKEN: token }, stdio: "ignore",
    });
    collectorExit = once(collector, "exit");
    await waitForCollector(origin, collector);
    for (const { dir, tenant } of laptopConfigs) {
      await mkdir(dir);
      const client = new Client({ name: "reviewer-laptop", version: "1" });
      laptops.push(client);
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [pathFromHere("../dist/index.js")], stderr: "ignore",
        env: { ...env, SYNDIGO_ENV: tenant, SYNDIGO_FEEDBACK_DIR: dir,
          ...(tenant === "uat" ? { SYNDIGO_BASE_URL: "https://api.uat.syndigo.com", SYNDIGO_ASSET_BASE_URL: "https://assets.example.invalid" } : {}),
          SYNDIGO_FEEDBACK_INTAKE_URL: origin + "/feedback", SYNDIGO_FEEDBACK_INTAKE_TOKEN: token },
      }));
      const names = (await client.listTools()).tools.map(tool => tool.name);
      assert.ok(names.includes(record));
      assert.ok(!names.includes(preview), "a reviewer cannot preview the owner's shared digest");
    }

    const correction = {
      feedbackId: randomUUID(), gtin: "00814743016934", product: "WindBots", recipient: "Marketplace Partner",
      attribute: "Feature Bullet 1", locale: "en-US", proposal: "Build six models.",
      problem: "The title already gives the count.", correction: "I described the learning outcome.",
      category: "Copy or recipient rule", suggestedRule: "Lead the first STEM kit bullet with the learning outcome.",
    };
    const denial = {
      feedbackId: randomUUID(), feedbackType: "denial", gtin: "00045496906047", product: "Pokémon Pokopia",
      recipient: "Marketplace Partner", attribute: "Product Status", locale: "", proposal: "Active",
      problem: "Release alone does not establish allocation.", correction: "I will keep Pre-Order.",
      source: "US launch allocation tracker", category: "Copy or recipient rule",
      suggestedRule: "Check the exact GTIN in the allocation tracker before suggesting Active.",
    };
    const [first, second] = await Promise.all([submit(laptops[0], correction), submit(laptops[1], denial)]);
    for (const [receipt, entry] of [[first, correction], [second, denial]]) {
      assert.equal(receipt.feedbackId, entry.feedbackId);
      assert.equal(receipt.digestDay, day);
      assert.equal(receipt.alreadyRecorded, false);
    }
    assert.deepEqual(await submit(laptops[1], correction), { ...first, alreadyRecorded: true });

    collector.kill();
    await collectorExit;
    const offline = await laptops[0].callTool({ name: record, arguments: { ...denial, feedbackId: randomUUID() } });
    assert.equal(offline.isError, true, "a failed delivery must not produce a successful tool result");
    assert.match(offline.content[0].text, /same feedbackId/i);
    for (const { dir } of laptopConfigs) assert.deepEqual(await readdir(dir), [], "remote mode must not store laptop feedback");

    const draft = await ownerCommand(["preview", "--day", day]);
    assert.equal(draft.status, "preview");
    assert.equal(draft.count, 2);
    assert.equal(draft.to, recipient);
    assert.match(draft.subject, /1 correction, 1 denial/);
    for (const entry of [correction, denial]) {
      for (const text of [entry.feedbackId, entry.problem, entry.correction, entry.suggestedRule]) {
        assert.ok(draft.body.includes(text), "owner digest should contain " + text);
      }
    }
    assert.ok(draft.body.includes(denial.source));

    const atClose = { TEST_DIGEST_TIME: day + "T17:00:00-05:00" };
    assert.deepEqual((await ownerCommand(["deliver-due"], atClose)).sentDays, [day]);
    assert.deepEqual((await ownerCommand(["deliver-due"], atClose)).sentDays, []);
    const messages = (await readFile(outbox, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(messages.length, 1);
    assert.equal(messages[0].to, recipient);
    assert.equal(messages[0].subject, draft.subject);
    assert.equal(messages[0].body.trimEnd(), draft.body.trimEnd());
  } finally {
    await Promise.all(laptops.map(client => client.close()));
    if (collector && collector.exitCode === null && !collector.signalCode) collector.kill();
    if (collectorExit) await collectorExit;
    await rm(root, { recursive: true, force: true });
  }
});

test("shared HTTP keeps the owner's preview private with or without the collector token", async () => {
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const root = await mkdtemp(join(tmpdir(), "syndigo-preview-visibility-"));
  try {
    for (const collectorEnabled of [true, false]) {
      const port = await availablePort();
      const origin = `http://127.0.0.1:${port}`;
      const mcpPath = randomUUID();
      const child = spawn(process.execPath, [pathFromHere("../dist/http.js")], {
        env: { PATH: process.env.PATH, SYNDIGO_ENV: "mock", SYNDIGO_USERNAME: "fixture",
          SYNDIGO_SECRET: "fixture", SYNDIGO_COMPANY_ID: randomUUID(), SYNDIGO_FEEDBACK_DIR: root,
          MCP_HTTP_PORT: String(port), MCP_PATH_SECRET: mcpPath,
          ...(collectorEnabled ? { SYNDIGO_FEEDBACK_INTAKE_TOKEN: randomUUID() } : {}) },
        stdio: "ignore",
      });
      const stopped = once(child, "exit");
      const client = new Client({ name: "visibility-check", version: "1" });
      try {
        await waitForCollector(origin, child);
        await client.connect(new StreamableHTTPClientTransport(new URL(origin + "/mcp/" + mcpPath)));
        const names = (await client.listTools()).tools.map(t => t.name);
        assert.ok(names.includes(record));
        assert.ok(!names.includes(preview));
        const result = await client.callTool({ name: preview, arguments: {} }).catch(() => ({ isError: true }));
        assert.ok(result.isError);
      } finally {
        await client.close();
        child.kill();
        await stopped;
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
