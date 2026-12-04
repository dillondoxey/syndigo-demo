import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const launcher = fileURLToPath(new URL("../local-demo.sh", import.meta.url));
async function chat(dir, run) {
  const client = new Client({ name: "feedback-demo", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: "/bin/sh", args: [launcher], env: { SYNDIGO_FEEDBACK_DIR: dir }, stderr: "ignore",
    }));
    await run(async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) throw new Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    });
  } finally { await client.close(); }
}

test("interactive feedback survives a new chat and duplicate retries; the digest proposes a skill change", async () => {
  const dir = await mkdtemp(join(tmpdir(), "syndigo-feedback-"));
  const entry = { feedbackId: randomUUID(), gtin: "00814743016934", product: "WindBots", recipient: "Marketplace Partner",
    attribute: "Feature Bullet 1", locale: "en-US", proposal: "Explore mechanical gear ratios.",
    problem: "The wording obscures what the buyer can build.", correction: "I rewrote it to lead with the six models.",
    category: "Copy or recipient rule", suggestedRule: "Lead kit bullets with the verified build outcome." };
  let day;
  try {
    await chat(dir, async call => {
      assert.equal((await call("syndigo_preview_feedback_email", {})).count, 0);
      const receipt = await call("syndigo_record_skill_feedback", entry);
      assert.equal(receipt.alreadyRecorded, false);
      day = receipt.digestDay;
      assert.equal((await call("syndigo_record_skill_feedback", entry)).alreadyRecorded, true);
      await assert.rejects(call("syndigo_record_skill_feedback", { ...entry, correction: "Different." }), /different correction/);
    });
    await chat(dir, async call => {
      const preview = await call("syndigo_preview_feedback_email", { day });
      assert.equal(preview.status, "preview");
      assert.equal(preview.count, 1);
      for (const text of [entry.problem, entry.correction, entry.proposal, entry.suggestedRule, entry.feedbackId])
        assert.ok(preview.body.includes(text));
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a denial records the employee's intended action and stated source in its receipt and daily preview", async () => {
  const dir = await mkdtemp(join(tmpdir(), "syndigo-denial-"));
  const entry = { feedbackId: randomUUID(), feedbackType: "denial", gtin: "00814743016934",
    product: "WindBots", recipient: "Marketplace Partner", attribute: "Package Depth", locale: "",
    proposal: "12 in", problem: "The page measures the assembled model.",
    correction: "I will check the sealed carton before entering its depth.",
    category: "Package or units", suggestedRule: "Check the sealed carton when proposing package depth." };
  let day;
  const sources = ["Warehouse receiving log", "https://supplier.example/carton-spec", "I don't know yet."];
  try {
    await chat(dir, async call => {
      await assert.rejects(call("syndigo_record_skill_feedback", entry), /source/);
      assert.equal((await call("syndigo_preview_feedback_email", {})).count, 0);
      for (const source of sources) {
        const denial = { ...entry, feedbackId: randomUUID(), source };
        const receipt = await call("syndigo_record_skill_feedback", denial);
        assert.equal(receipt.alreadyRecorded, false);
        for (const field of ["feedbackId", "feedbackType", "problem", "correction", "source"])
          assert.equal(receipt[field], denial[field]);
        assert.deepEqual(await call("syndigo_record_skill_feedback", denial), { ...receipt, alreadyRecorded: true });
        await assert.rejects(call("syndigo_record_skill_feedback", { ...denial, source: "A different source" }), /different/);
        day = receipt.digestDay;
      }
    });
    await chat(dir, async call => {
      const preview = await call("syndigo_preview_feedback_email", { day });
      assert.equal(preview.status, "preview");
      assert.equal(preview.count, sources.length);
      assert.match(preview.subject, /3 denials/);
      assert.ok(preview.body.includes("Employee alternative or next action: " + entry.correction));
      for (const source of sources)
        assert.ok(preview.body.includes("Employee source: " + source));
      assert.doesNotMatch(preview.body, /Employee correction:/);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
