import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { catalogRunPage, catalogRunSummary } from "../dist/catalog-run.js";
import { registerTools } from "../dist/tools.js";
import { SyndigoClient } from "../dist/client.js";

test("catalog stewardship tools are restricted to mock, even with governance configured", async () => {
  for (const env of ["uat", "production"]) {
    const server = new McpServer({ name: "test", version: "1" });
    const client = new Client({ name: "test-client", version: "1" });
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    registerTools(server, new SyndigoClient({
      env, governanceBaseUrl: "http://localhost", reviewUiBaseUrl: "http://localhost", allowWrites: true,
    }));
    try {
      await server.connect(serverSide);
      await client.connect(clientSide);
      const { tools } = await client.listTools();
      assert.equal(tools.length, 20);
      assert.ok(tools.every(t => !["syndigo_run_catalog_steward", "syndigo_get_catalog_run", "syndigo_submit_catalog_source"].includes(t.name)));
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test("source intake forwards only the URL and target, and fieldDiff reads two pinned reports by GTIN and locale", async () => {
  const earlier = "0b9c4e61-053a-466c-9727-ebbe8bb7208e";
  const later = "3febc871-eb7c-4c89-a546-50ee1cc80c21";
  const id = "69fdcd72-1be5-443a-8c81-37a3e576eb70";
  const ui = "http://catalog.test";
  const target = { gtin: "045496590475", attribute: "Package Weight", sourceUrl: "https://supplier.test/export.csv" };
  const receipt = { ...target, status: "accepted", evidenceId: "example", reason: "Stored exact-item observation" };
  const row = { productId: id, gtin: target.gtin.padStart(14, "0"), attribute: target.attribute, locale: "", evidence: [] };
  const value = { Value: 2.08, UOM: "oz" };
  const saved = { ...row, oldValue: null, newValue: value, verified: true, evidence: [target.sourceUrl, "/mock/catalog-evidence/example"] };
  const summary = { productsScanned: 2, productsChanged: 0, appliedCount: 0, verifiedCount: 0, needsReviewCount: 1, publishedCount: 0 };
  const base = { runId: earlier, completedAt: "2026-12-03", coverage: {}, summary, applied: [],
    needsReview: [{ ...row, currentValue: null, proposedValue: null, gates: ["missing-evidence"] }] };
  const result = { ...base, runId: later, summary: { ...summary, productsChanged: 1, appliedCount: 1, verifiedCount: 1 },
    applied: [saved], needsReview: [{ ...row, gtin: "00000000000017", gates: ["source-conflict"] }] };
  const requests = [];
  const server = new McpServer({ name: "mock", version: "1" });
  const client = new Client({ name: "test-client", version: "1" });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  registerTools(server, {
    config: { env: "mock", allowWrites: true, baseUrl: ui },
    async post(path, body) { requests.push({ path, body }); return receipt; },
    async get(path) {
      requests.push({ path });
      return path === "/mock/catalog-run/" + earlier ? base : result;
    },
  });
  try {
    await server.connect(serverSide);
    await client.connect(clientSide);
    const accepted = await client.callTool({ name: "syndigo_submit_catalog_source", arguments: target });
    assert.deepEqual(JSON.parse(accepted.content[0].text), receipt);
    assert.deepEqual(requests, [{ path: "/mock/catalog-source-intake", body: target }]);
    const compare = { section: "fieldDiff", compareToRunId: earlier, gtin: target.gtin, attribute: target.attribute };
    async function diff(args) { return client.callTool({ name: "syndigo_get_catalog_run", arguments: args }); }
    const missingId = await diff(compare);
    assert.equal(missingId.isError, true);
    assert.equal(requests.length, 1);
    const page = JSON.parse((await diff({ ...compare, runId: later })).content[0].text);
    assert.deepEqual(requests.slice(1).map(r => r.path), [earlier, later].map(i => "/mock/catalog-run/" + i));
    assert.equal(page.runId, later);
    assert.equal(page.compareToRunId, earlier);
    assert.equal(page.total, 1);
    assert.equal(page.nextSkip, null);
    const [field] = page.rows;
    assert.equal(field.before.applied, null);
    assert.equal(field.after.needsReview, null);
    assert.deepEqual(field.removedGates, ["missing-evidence"]);
    assert.deepEqual(field.addedGates, []);
    assert.equal(field.after.applied.verified, true);
    assert.deepEqual(field.after.applied.newValue, value);
    assert.deepEqual(field.after.applied.evidence, [target.sourceUrl, ui + "/mock/catalog-evidence/example"]);
    assert.equal(field.after.applied.productUrl, ui + "/#products/" + id);
  } finally {
    await client.close();
    await server.close();
  }
});

test("oversized rows remain complete and navigable between neighboring records", () => {
  const ui = "http://localhost";
  const evidence = ["/mock/catalog-evidence/example", "Catalog vocabulary"];
  const field = { productId: "46a7cf2e-2a34-470a-8837-6fba7a79035b", attribute: "Long Description", evidence };
  const large = { ...field, newValue: 'Line "\n"'.repeat(2500) + "🧩".repeat(2500) };
  const report = { runId: "f0ff871c-9b84-4012-89a3-74e220975ddc", applied: [field, large, field] };
  const page = (skip, offset = 0) => catalogRunPage(report, "applied", skip, 100, offset, ui);

  assert.equal(page(0).rows.length, 1);
  assert.equal(page(0).nextSkip, 1);
  let offset = 0;
  let combined = "";
  do {
    const part = page(1, offset);
    assert.ok(JSON.stringify(part, null, 2).length < 12_000);
    assert.equal(part.rowFragment.offset, offset);
    combined += part.rowFragment.text;
    offset = part.rowFragment.nextOffset;
    assert.equal(part.nextSkip, offset === null ? 2 : 1);
  } while (offset !== null);
  assert.deepEqual(JSON.parse(combined), {
    ...large, evidence: [ui + evidence[0], evidence[1]], productUrl: ui + "/#products/" + field.productId,
  });
  assert.equal(page(2).rows.length, 1);
  assert.equal(page(2).nextSkip, null);
});

test("the worklist accounts for each raw field and preserves ownership, mixed holds and exact-item drilldown", () => {
  const a = "46a7cf2e-2a34-470a-8837-6fba7a79035b";
  const b = "5e1ac2f8-b089-422d-bea9-a5a47b10128e";
  const c = "53663275-5816-4f6f-a934-eda13fdbcc65";
  const ui = "http://localhost";
  const base = { productId: a, gtin: "01010101010101", gates: ["missing-evidence", "field-authority"],
    evidence: ["Requirement A"], recipients: ["Recipient A"], severity: "Warning", currentValue: null };
  const needsReview = [
    { ...base, supplier: "Maker A", attribute: "Package Height" },
    { ...base, supplier: "Maker A", attribute: "Package Depth" },
    { ...base, supplier: "Maker A", attribute: "Package Weight", productId: b },
    { ...base, attribute: "Package Height", productId: c },
    { ...base, attribute: "Package Height", productId: a },
    { ...base, attribute: "Choking Hazard Warning", severity: "Critical", proposedValue: true },
    { ...base, attribute: "Choking Hazard Warning", severity: "Critical", productId: b },
    { ...base, attribute: "Search Keywords", gates: ["awaiting-recipient-acceptance"] },
    { ...base, attribute: "Feature Bullet 1", gates: ["awaiting-recipient-acceptance"] },
    { ...base, attribute: "GTIN", gates: ["awaiting-recipient-acceptance", "identity-mismatch"], severity: "Critical" },
    { ...base, attribute: "Unknown field", gates: ["unknown-policy"], nextAction: "Inspect the original rule." },
    { ...base, attribute: "Batteries Required", severity: "Critical" },
  ];
  const report = { runId: a, needsReview, summary: { needsReviewCount: needsReview.length } };
  const summary = catalogRunSummary(report, ui).reviewWorklist;
  const groups = catalogRunPage(report, "worklist", 0, 100, 0, ui).rows;
  assert.equal(summary.rowCount, 12);
  assert.equal(summary.groupCount, 9);
  assert.deepEqual(summary.byStatus, {
    decision: { groups: 3, rows: 3 }, evidenceRequest: { groups: 5, rows: 7 },
    pendingAcceptance: { groups: 1, rows: 2 },
  });
  assert.equal(summary.criticalRows, 4);
  assert.equal(summary.criticalRowsOutsideTopThree, 1);
  assert.equal(summary.topThree.length, 3);
  assert.ok(summary.topThree.every(g => g.criticalRows === 1 && g.example.productUrl.startsWith(ui)));
  assert.deepEqual(groups.flatMap(g => g.rowIndexes).sort((x, y) => x - y), needsReview.map((_, i) => i));
  const batch = groups.find(g => g.owner === "Maker A");
  assert.equal(batch.productCount, 2);
  assert.equal(batch.rowCount, 3);
  assert.deepEqual(batch.rowIndexes, [0, 1, 2]);
  assert.equal(groups.filter(g => g.owner === "Supplier contact to identify").length, 2);
  const acceptance = groups.find(g => g.status === "pendingAcceptance");
  assert.equal(acceptance.owner, "Recipient A");
  assert.deepEqual(acceptance.rowIndexes, [7, 8]);
  const detail = catalogRunPage(report, "needsReview", 1, 1, 0, ui, batch.groupId);
  assert.equal(detail.nextSkip, 2);
  assert.equal(detail.total, 3);
  assert.deepEqual(detail.rows[0], { ...needsReview[1], productUrl: ui + "/#products/" + a });
  assert.throws(() => catalogRunPage(report, "needsReview", 0, 1, 0, ui, "absent"));
  assert.throws(() => catalogRunPage(report, "applied", 0, 1, 0, ui, batch.groupId));
  assert.throws(() => catalogRunSummary({ ...report, summary: { needsReviewCount: 11 } }));
});

test("an empty or acceptance-only queue returns zero direct asks", () => {
  const row = { productId: "46a7cf2e-2a34-470a-8837-6fba7a79035b", attribute: "Feature Bullet 1",
    gates: ["awaiting-recipient-acceptance"], evidence: [], recipients: ["Marketplace"] };
  for (const needsReview of [[], [row]]) {
    const result = catalogRunSummary({ needsReview, summary: { needsReviewCount: needsReview.length } }).reviewWorklist;
    assert.deepEqual(result.topThree, []);
    assert.equal(result.byStatus.pendingAcceptance.rows, needsReview.length);
    assert.equal(result.rowCount, needsReview.length);
  }
});

test("the saved-run MCP tool returns the same pinned group and original detail on read-only drilldown", async () => {
  const id = "46a7cf2e-2a34-470a-8837-6fba7a79035b";
  const productId = "5e1ac2f8-b089-422d-bea9-a5a47b10128e";
  const uiBase = "http://catalog.test";
  const original = {
    productId, gtin: "00000000000017", productName: "Collector box", supplier: "Maker",
    attribute: "Package Width", locale: "", recipients: ["Marketplace"], reason: "Required by Marketplace",
    evidence: ["/mock/catalog-evidence/box"], gates: ["missing-evidence", "field-authority"], severity: "Warning",
  };
  const report = {
    runId: id, completedAt: "2026-12-03", coverage: {}, applied: [], needsReview: [original],
    summary: { productsScanned: 1, productsChanged: 0, appliedCount: 0, verifiedCount: 0, needsReviewCount: 1, publishedCount: 0 },
  };
  const reads = [];
  const server = new McpServer({ name: "mock", version: "1" });
  const client = new Client({ name: "test-client", version: "1" });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  registerTools(server, {
    config: { env: "mock", allowWrites: false, baseUrl: uiBase },
    async get(path) { reads.push(path); return path.endsWith("/status") ? { runId: id } : report; },
  });
  async function read(args) {
    const result = await client.callTool({ name: "syndigo_get_catalog_run", arguments: args });
    assert.ok(!result.isError);
    return JSON.parse(result.content[0].text);
  }
  try {
    await server.connect(serverSide);
    await client.connect(clientSide);
    const header = await read({});
    const ask = header.reviewWorklist.topThree[0];
    assert.equal(ask.owner, "Maker");
    assert.equal(ask.example.productUrl, uiBase + "/#products/" + productId);
    const groupPage = await read({ runId: id, section: "worklist" });
    assert.equal(groupPage.rows[0].groupId, ask.groupId);
    const detailPage = await read({ runId: id, section: "needsReview", groupId: ask.groupId });
    assert.deepEqual(detailPage.rows, [{ ...original, evidence: [uiBase + original.evidence[0]], productUrl: ask.example.productUrl }]);
    assert.deepEqual(reads, ["/mock/catalog-run/latest", `/mock/catalog-run/${id}/status`, `/mock/catalog-run/${id}/status`]);
  } finally {
    await client.close();
    await server.close();
  }
});

test("one supplier request covers the specified logistics and origin documents for the same recipients", () => {
  const a = "46a7cf2e-2a34-470a-8837-6fba7a79035b";
  const b = "5e1ac2f8-b089-422d-bea9-a5a47b10128e";
  const packaging = { productId: a, attribute: "Package Width", gates: ["missing-evidence", "field-authority"],
    supplier: "Ravensburger", recipients: ["Retailer A"], evidence: [] };
  const origin = { ...packaging, productId: b, supplier: "Ravensburger Verlag GmbH", attribute: "Country of Origin" };
  const needsReview = [
    packaging, origin, { ...packaging, recipients: ["Retailer B"] },
    { ...origin, proposedValue: "Germany", gates: ["field-authority"] },
  ];
  const report = { needsReview, summary: { needsReviewCount: needsReview.length } };
  const groups = catalogRunPage(report, "worklist", 0, 100, 0, "").rows;
  const batch = groups.find(g => g.rowCount === 2);
  assert.equal(batch.owner, "Ravensburger");
  assert.equal(batch.productCount, 2);
  assert.deepEqual(batch.fields, ["Package Width", "Country of Origin"]);
  assert.match(batch.ask, /specification/);
  assert.match(batch.ask, /origin declaration/);
  const other = groups.find(g => g.recipients.includes("Retailer B"));
  assert.doesNotMatch(other.ask, /origin/);
  const approval = groups.find(g => g.status === "decision");
  assert.equal(approval.owner, "Trade compliance owner");
  assert.deepEqual(approval.rowIndexes, [3]);
  const detail = catalogRunPage(report, "needsReview", 0, 100, 0, "", batch.groupId);
  assert.equal(detail.rows[1].supplier, origin.supplier);
  assert.deepEqual(detail.rows[1].gates, origin.gates);
});

test("a direct merchant decision remains visible alongside critical evidence requests", () => {
  const row = { productId: "46a7cf2e-2a34-470a-8837-6fba7a79035b", evidence: [], gates: ["missing-evidence", "field-authority"], severity: "Critical" };
  const needsReview = ["Images", "Choking Hazard Warning", "Battery Type", "ESRB Rating"].map(attribute => ({ ...row, attribute }));
  needsReview.push({ ...row, severity: "Warning", attribute: "MSRP (USD)", gates: ["field-authority"], proposedValue: 99.95 });
  const { topThree, criticalRows, criticalRowsOutsideTopThree } =
    catalogRunSummary({ needsReview, summary: { needsReviewCount: needsReview.length } }).reviewWorklist;
  assert.equal(topThree.length, 3);
  assert.equal(topThree[2].owner, "Pricing owner");
  assert.equal(topThree[2].example.proposedValue, 99.95);
  assert.equal(criticalRows, 4);
  assert.equal(criticalRowsOutsideTopThree, 2);
});

test("pinned catalog reads coalesce, bound retained reports, and resolve latest afresh", async () => {
  const { readReport } = await import("../dist/catalog-run.js");
  const { randomUUID } = await import("node:crypto");
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  let latest = ids[0];
  const calls = [];
  const statusChecks = [];
  const retained = new Set(ids);
  const api = { async get(path) {
    const [, , , ref, status] = path.split("/");
    if (status) statusChecks.push(ref);
    if (ref !== "latest" && !retained.has(ref)) throw new Error("404 Catalog run not found");
    if (status === "status") return { runId: ref };
    calls.push(ref);
    return { runId: ref === "latest" ? latest : ref, completedAt: "2026-12-03", coverage: {}, applied: [], needsReview: [],
      summary: { productsScanned: 0, productsChanged: 0, appliedCount: 0, verifiedCount: 0, needsReviewCount: 0, publishedCount: 0 } };
  } };
  await Promise.all([readReport(api, ids[0]), readReport(api, ids[0])]);
  await readReport(api, ids[1]);
  await readReport(api, ids[1]);
  await readReport(api, ids[2]);
  await readReport(api, ids[0]);
  assert.deepEqual(calls, [ids[0], ids[1], ids[2], ids[0]]);
  assert.deepEqual(statusChecks, [ids[1]]);
  assert.equal((await readReport(api)).runId, latest);
  retained.delete(ids[0]);
  await assert.rejects(readReport(api, ids[0]), /404/);
  latest = ids[2];
  assert.equal((await readReport(api)).runId, latest);
});
