import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFeedbackIntake } from "../dist/feedback-intake.js";

test("collector requires its own token and an explicit journal directory", t => {
  const mcpSecret = randomBytes(32).toString("hex");
  const token = randomBytes(32).toString("hex");
  const { SYNDIGO_FEEDBACK_INTAKE_TOKEN, SYNDIGO_FEEDBACK_DIR } = process.env;
  t.after(() => {
    for (const [key, value] of Object.entries({ SYNDIGO_FEEDBACK_INTAKE_TOKEN, SYNDIGO_FEEDBACK_DIR })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN;
  assert.equal(createFeedbackIntake(mcpSecret), undefined);
  for (const invalid of [mcpSecret, "short"]) {
    process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN = invalid;
    assert.throws(() => createFeedbackIntake(mcpSecret), /separate token/);
  }
  process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN = token;
  delete process.env.SYNDIGO_FEEDBACK_DIR;
  assert.throws(() => createFeedbackIntake(mcpSecret), /persistent journal/);
});

test("the write-only collector validates inputs, journals once, and limits fixed or streaming bodies", async t => {
  const token = randomBytes(32).toString("hex");
  const dir = await mkdtemp(join(tmpdir(), "syndigo-intake-"));
  const previousToken = process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN;
  const previousDir = process.env.SYNDIGO_FEEDBACK_DIR;
  process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN = token;
  process.env.SYNDIGO_FEEDBACK_DIR = dir;
  t.after(async () => {
    if (previousToken === undefined) delete process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN;
    else process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN = previousToken;
    if (previousDir === undefined) delete process.env.SYNDIGO_FEEDBACK_DIR;
    else process.env.SYNDIGO_FEEDBACK_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });
  const server = createServer(createFeedbackIntake(randomBytes(32).toString("hex")));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/feedback`;
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
  const submit = (body, options = {}) => fetch(url, { method: "POST", headers, body, ...options });
  const entry = { feedbackId: randomUUID(), gtin: "00814743016934", product: "WindBots", recipient: "Marketplace Partner",
    attribute: "Feature Bullet 1", locale: "en-US", proposal: "Build six models.", feedbackType: "denial",
    problem: "The bullet is too general.", correction: "I will review the copy brief.", source: "Our kit copy brief",
    category: "Copy or recipient rule", suggestedRule: "Check the kit copy brief." };
  assert.equal((await submit("{}", { headers: {} })).status, 401);
  assert.equal((await fetch(url, { headers })).status, 405);
  assert.equal((await submit("{}", { headers: { ...headers, "Content-Type": "text/plain" } })).status, 415);
  assert.equal((await submit("{")).status, 400);
  assert.equal((await submit(JSON.stringify({ ...entry, source: undefined }))).status, 400);
  assert.equal((await submit(JSON.stringify({ ...entry, action: "preview" }))).status, 400);
  const oversized = "x".repeat(128 * 1024 + 1);
  assert.equal((await submit(oversized)).status, 413);
  async function* chunks() {
    yield oversized.slice(0, 60000);
    yield oversized.slice(60000);
  }
  assert.equal((await submit(chunks(), { duplex: "half" })).status, 413);
  const stored = await submit(JSON.stringify(entry));
  assert.equal(stored.status, 200);
  const receipt = await stored.json();
  assert.equal(receipt.feedbackId, entry.feedbackId);
  assert.equal(receipt.alreadyRecorded, false);
  const retry = await submit(JSON.stringify(entry));
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { ...receipt, alreadyRecorded: true });
  assert.equal((await submit(JSON.stringify({ ...entry, source: "A different source" }))).status, 409);
});
