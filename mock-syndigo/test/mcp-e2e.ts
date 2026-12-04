import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { COMPANY_ID, VOCABULARY_ID, attributes, getValue, readSeed,
  type Product, type Value, type Diff, type Asset, type TaxonomyNode } from "../src/model.js";
import { recipientBy, type QualityResult, type Recipient } from "../src/dq.js";
import type { Proposal } from "../src/store.js";
import { checkpoint, fixtureSource, review, reviewFetch, run, step, subscribe, type Mode } from "./e2e-transport.js";

const names = [
  "test_connection", "search_products", "get_product", "get_product_metadata", "get_verified_product",
  "get_packaging_hierarchy", "get_attribute", "search_taxonomy", "get_taxonomy_path", "get_requirement_sets",
  "check_data_quality", "validate_pre_publish", "get_product_feedback", "find_products_using_asset",
  "get_asset_url", "upload_asset_from_url", "update_product", "publish_to_recipient", "submit_proposal",
  "get_proposal_status", "get_product_evidence", "run_catalog_steward", "get_catalog_run", "submit_catalog_source",
] as const;
type Name = (typeof names)[number] | "record_skill_feedback" | "preview_feedback_email";
type ToolArgs = Record<string, unknown>;
export type ModeResult = { result: { WhatIf: boolean; Valid: boolean; Products: { ProductId: string; Changes: Diff[] }[] }; dryRun: boolean; environment: string };
type SearchResult = { Products: Product[]; TotalCount: number };
type Summary = { Id: string; GTIN: string; Name: string; Status: string; ReleaseDate: string; Quality: Record<string, QualityResult> };
type SummaryPage = { Products: Summary[]; TotalCount: number };
type Feedback = { Id: string; ProductId: string; Attribute: string; Status: string };
type History = Diff & { ProductId: string; Timestamp: string; Actor: string; Approver: string | null;
  ProposalId?: string; SourceUrls?: string[]; SourceUrl: string | null; Event: string };
type Status = Proposal & { decisions: { attribute: string; approved: boolean; note?: string }[] };

const products = readSeed<Product[]>("products.json");
const gtin = "00814743016934";
const unsupportedSource = { gtin: "00045496590475", attribute: "Package Weight", sourceUrl: "https://example.org/unapproved-export.csv" };
const hero = products.find(p => p.Identifiers.GTIN === gtin)!;
const productId = hero.Id;
const historyPath = "/mock/history/" + productId;
const seedHistory = readSeed<History[]>("history.json").filter(h => h.ProductId === productId).reverse();
const feedback = readSeed<Feedback[]>("feedback.json")[0];
const truth = readSeed<{ gtin: string; fields: Record<string, Value>; fieldSources: Record<string, string[]> }[]>(
  "ground_truth.json",
).find(p => p.gtin === gtin)!;
const fieldNames = [
  "Choking Hazard Warning", "Long Description", "Feature Bullet 1", "Feature Bullet 2", "Feature Bullet 3",
  "Back Image", "Assembled Model Image", "Package Depth",
];
const reviewerName = "Morgan Lee (E2E)";
const rejected = "Package Depth";
const market = recipientBy("Marketplace Partner");
const online = recipientBy("Level Up Online Store");
const publishArgs = { identifierValue: gtin, sourcePartyAlias: COMPANY_ID, targetPartyAlias: market.Id };
const dqArgs = { productId, recipientPartyId: market.Id, requirementSetId: market.RequirementSetId };
const changes = fieldNames.map(attribute => ({
  attribute, locale: attributes.find(a => a.Name === attribute)!.Localized ? "en-US" : "",
  oldValue: getValue(hero, attribute) ?? null, newValue: truth.fields[attribute],
  sourceUrls: truth.fieldSources[attribute], confidence: "High",
  rationale: "Restore the field from its recorded WindBots source.",
}));
const proposal = { productId, gtin, summary: "Restore eight WindBots marketplace fields", changes };
const unknownId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const inputValue = (c: Pick<Proposal["changes"][number], "attribute" | "locale" | "newValue">) => ({ name: c.attribute, locale: c.locale, value: c.newValue });

export function tools(client: Client) {
  const successes = new Set<Name>();
  const calls: Name[] = [];
  async function request(name: Name, args: ToolArgs) {
    calls.push(name);
    step("MCP " + name);
    const reply = await client.callTool({ name: "syndigo_" + name, arguments: args }, undefined, { timeout: 20000 });
    assert.ok(Array.isArray(reply.content) && reply.content.length === 1 && reply.content[0].type === "text");
    return { error: reply.isError === true, text: String(reply.content[0].text) };
  }
  return {
    successes, calls,
    async ok<T>(name: Name, args: ToolArgs = {}): Promise<T> {
      const r = await request(name, args);
      assert.ok(!r.error, "unexpected tool error");
      const data = JSON.parse(r.text);
      successes.add(name);
      return data as T;
    },
    async denied(name: Name, args: ToolArgs, expected: RegExp) {
      const r = await request(name, args);
      assert.ok(r.error && expected.test(r.text), "expected a specific tool error");
      return r.text;
    },
    async missingConfirm() {
      try {
        const r = await request("publish_to_recipient", publishArgs);
        assert.ok(r.error && /invalid arguments|input validation/i.test(r.text) && /confirm/.test(r.text));
      } catch (error) {
        if (!(error instanceof McpError) || error.code !== -32602 || !/confirm/.test(error.message)) throw error;
      }
    },
  };
}
export type Calls = ReturnType<typeof tools>;

async function mockIdentity(client: Client, api: Calls, reviewer: URL, writes: boolean) {
  step("MCP tools/list and mock-only discovery schema");
  const { tools: inventory, nextCursor } = await client.listTools();
  assert.ok(!nextCursor);
  assert.deepEqual(inventory.map(t => t.name).sort(), names.map(n => "syndigo_" + n).sort());
  const scoped = await api.ok<{ gtin: string; fields: { status: string; observations: { sourceFact: string }[] }[] }>(
    "get_product_evidence", { productId, attributes: ["Package Depth"] });
  assert.equal(scoped.gtin, gtin);
  assert.equal(scoped.fields.length, 1);
  assert.ok(scoped.fields[0].observations.some(o => o.sourceFact.includes("IMD_ALL!U53")));
  const search = inventory.find(t => t.name === "syndigo_search_products")!;
  assert.ok(search.inputSchema.properties?.candidate && search.inputSchema.properties?.productName);
  const update = inventory.find(t => t.name === "syndigo_update_product")!;
  assert.ok(update.inputSchema.properties?.reviewedProposalId);
  assert.ok(!update.inputSchema.required?.includes("reviewedProposalId"));
  const steward = inventory.find(t => t.name === "syndigo_run_catalog_steward")!;
  assert.equal(steward.annotations?.readOnlyHint, false);
  assert.equal(steward.annotations?.destructiveHint, true);
  assert.match(steward.description!, /^\[WRITE\]/);
  const intake = inventory.find(t => t.name === "syndigo_submit_catalog_source")!;
  assert.equal(intake.annotations?.readOnlyHint, false);
  assert.deepEqual(intake.inputSchema.required?.slice().sort(), ["attribute", "gtin", "sourceUrl"]);
  assert.equal(inventory.find(t => t.name === "syndigo_get_catalog_run")?.annotations?.readOnlyHint, true);
  const info = await api.ok<{ environment: string; writesEnabled: boolean; result: { ok: boolean } }>("test_connection");
  assert.equal(info.environment, "mock");
  assert.equal(info.writesEnabled, writes);
  assert.equal(info.result.ok, true);
  const metadata = await api.ok<{ CompanyId: string; VocabularyId: string; LinkedRecipients: { Id: string }[] }>(
    "get_product_metadata", { productId });
  assert.equal(metadata.CompanyId, COMPANY_ID);
  assert.equal(metadata.VocabularyId, VOCABULARY_ID);
  assert.deepEqual(metadata.LinkedRecipients.map(r => r.Id).sort(), [...hero.LinkedRecipients].sort());
  const config = await review<{ CompanyId: string; VocabularyId: string }>(reviewer, "/mock/config");
  assert.equal(config.CompanyId, COMPANY_ID);
  assert.equal(config.VocabularyId, VOCABULARY_ID);
  const seen = await api.ok<Product>("get_product", { productId });
  assert.equal(seen.Identifiers.GTIN, gtin);
  const lan = await review<{ Product: Product }>(reviewer, "/mock/products/" + productId);
  assert.deepEqual(lan.Product, seen);
}

async function reset(reviewer: URL) {
  assert.deepEqual(await review(reviewer, "/mock/reset", {}), { ok: true, productCount: 24 });
}
async function assertPublicationStatuses(reviewer: URL, onlineStatus: string) {
  const detail = await review<{ PublicationStatuses: Record<string, string> }>(reviewer, "/mock/products/" + productId);
  assert.deepEqual(detail.PublicationStatuses, { [market.Id]: "Not Published", [online.Id]: onlineStatus });
}
async function confirmReset(api: Calls, reviewer: URL, createdAssets: string[]) {
  // Compare complete wire records against the private seed. Small batches keep
  // each tools/call comfortably under the server's 60,000-character response cap.
  const catalog = await api.ok<SummaryPage>("search_products", { sort: "name", take: 100, includeArchived: true });
  assert.deepEqual(catalog.Products.map(p => p.Id).sort(), products.map(p => p.Id).sort());
  assert.equal(catalog.TotalCount, products.length);
  for (let i = 0; i < products.length; i += 2) {
    const expected = products.slice(i, i + 2);
    const result = await api.ok<SearchResult>("search_products", { identifiers: expected.map(p => p.Identifiers.GTIN), includeArchived: true });
    assert.deepEqual(result.Products, expected);
  }
  assert.deepEqual(await review(reviewer, historyPath), seedHistory);
  assert.deepEqual(await review(reviewer, "/mock/proposals"), []);
  await assertPublicationStatuses(reviewer, "Not Published");
  await api.denied("get_verified_product", { productId }, /404[\s\S]*no published snapshot/i);
  for (const assetId of createdAssets) await api.denied("find_products_using_asset", { assetId }, /404[\s\S]*Asset not found/);
}

async function submit(api: Calls, reviewer: URL, payload: ToolArgs) {
  const { proposalId, approvalUrl } = await api.ok<{ proposalId: string; approvalUrl: string }>("submit_proposal", payload);
  assert.match(proposalId, /^[0-9a-f-]{36}$/);
  assert.ok(approvalUrl === new URL("/#proposals/" + proposalId, reviewer).href, "approval link must open the configured LAN UI");
  const queued = await review<{ proposalId: string }[]>(reviewer, "/mock/proposals?status=pending");
  assert.ok(queued.some(p => p.proposalId === proposalId));
  return proposalId;
}

async function gated(api: Calls, reviewer: URL) {
  const deny = /SYNDIGO_ALLOW_WRITES is not "true"/;
  await api.denied("run_catalog_steward", {}, deny);
  await api.denied("submit_catalog_source", unsupportedSource, deny);
  await api.denied("get_catalog_run", {}, /404/);
  await api.denied("upload_asset_from_url", { sourceUrl: truth.fields["Back Image"], fileName: "WindBots.jpg" }, deny);
  await api.denied("publish_to_recipient", { ...publishArgs, confirm: true }, deny);
  for (const dryRun of [true, false]) {
    await api.denied("update_product", { identifierValue: gtin, values: [inputValue(changes[0])], dryRun }, deny);
  }
  assert.deepEqual(await review(reviewer, "/mock/proposals"), []);
  assert.deepEqual(await api.ok("get_product", { productId }), hero);
  assert.deepEqual(await review(reviewer, historyPath), seedHistory);
  const proposalId = await submit(api, reviewer, proposal);
  const status = await api.ok<Status>("get_proposal_status", { proposalId });
  assert.equal(status.status, "pending");
  assert.equal(status.changes.length, 8);
  assert.deepEqual(status.decisions, []);
  assert.deepEqual(await api.ok("get_product", { productId }), hero);
  assert.deepEqual(await review(reviewer, historyPath), seedHistory);
  await api.denied("get_verified_product", { productId }, /404[\s\S]*no published snapshot/i);
}

async function readCatalog(api: Calls, reviewer: URL) {
  const found = await api.ok<SearchResult>("search_products", { identifiers: [gtin.slice(2)] });
  assert.equal(found.TotalCount, 1);
  assert.deepEqual(found.Products, [hero]);
  assert.deepEqual(await api.ok("search_products", { identifiers: [gtin], idsOnly: true }), { Ids: [productId], TotalCount: 1 });
  assert.deepEqual(await api.ok("get_product", { productId }), hero);
  const byName = await api.ok<SummaryPage>("search_products", { productName: "windbots" });
  assert.equal(byName.Products[0].Id, productId);
  const ambiguous = await api.ok<SummaryPage>("search_products", { productName: "Mario Kart" });
  assert.ok(ambiguous.TotalCount > 1 && ambiguous.Products.every(p => p.Name.includes("Mario Kart")));
  const ranked = await api.ok<SummaryPage>("search_products", { sort: "score", take: 1 });
  assert.equal(ranked.Products[0].Id, productId);
  const stale = await api.ok<SummaryPage>("search_products", { candidate: "stale-preorder" });
  assert.deepEqual(stale.Products.map(p => p.GTIN).sort(), ["00045496905453", "00045496906047"]);
  assert.ok(stale.Products.every(p => p.Status === "Pre-Order" && p.ReleaseDate < new Date().toISOString().slice(0, 10)));

  const graph = await api.ok<{ Nodes: { GTIN: string | null; PackageType: string }[]; Edges: { Quantity: number }[] }>(
    "get_packaging_hierarchy", { productId });
  assert.equal(graph.Nodes[0].GTIN, gtin);
  assert.equal(graph.Nodes[1].GTIN, null);
  assert.equal(graph.Edges[0].Quantity, 6);
  const warning = attributes.find(a => a.Name === "Choking Hazard Warning")!;
  assert.deepEqual(await api.ok("get_attribute", { attributeId: warning.Id }), warning);
  assert.deepEqual(await api.ok("get_attribute", { nameContains: "image" }),
    attributes.filter(a => a.Name.toLowerCase().includes("image")));
  const nodes = await api.ok<TaxonomyNode[]>("search_taxonomy", { nameContains: "model" });
  assert.ok(nodes.some(n => n.Id === hero.TaxonomyNodes[0]));
  const path = await api.ok<TaxonomyNode[]>("get_taxonomy_path", { nodeId: hero.TaxonomyNodes[0] });
  assert.equal(path[0].Id, hero.TaxonomyNodes[0]);
  assert.equal(path.at(-1)?.ParentId, null);
  assert.equal(path[0].ParentId, path[1].Id);
  const comments = await api.ok<Feedback[]>("get_product_feedback", { productId: feedback.ProductId });
  assert.deepEqual(comments[0], feedback);
  const assetId = hero.Assets[0].AssetId;
  const owners = await api.ok<{ Id: string }[]>("find_products_using_asset", { assetId });
  assert.deepEqual(owners.map(p => p.Id), [productId]);
  const { url } = await api.ok<{ url: string }>("get_asset_url", { assetId, fileType: "png", size: 240 });
  const preview = new URL(url);
  assert.ok(preview.origin === reviewer.origin, "asset preview must open from the presenter LAN");
  assert.equal(preview.pathname, "/assets/" + assetId);
  assert.equal(preview.searchParams.get("fileType"), "png");
  assert.equal(preview.searchParams.get("size"), "240");
  const placeholder = await reviewFetch(reviewer, preview.pathname + preview.search);
  assert.equal(placeholder.status, 200);
  assert.match(placeholder.headers.get("content-type") ?? "", /image\/svg\+xml/);
  assert.match(await placeholder.text(), /WindBots/);

  const [set] = await api.ok<Recipient[]>("get_requirement_sets", { recipientPartyId: market.Id });
  assert.equal(set.Id, market.RequirementSetId);
  assert.deepEqual(set.Rules, market.Rules);
  const dq = await api.ok<QualityResult>("check_data_quality", { ...dqArgs, requirementSetId: set.Id });
  assert.deepEqual([dq.Score, dq.CriticalCount, dq.WarningCount], [0.54, 3, 4]);
  const before = await api.ok<QualityResult[]>("validate_pre_publish", { productIds: [productId], recipientPartyId: market.Id });
  assert.equal(before[0].CriticalCount, 3);
  return dq;
}

async function negatives(api: Calls, reviewer: URL, dq: QualityResult) {
  await api.denied("get_product", { productId: unknownId }, /404[\s\S]*Product not found/);
  const invalid = await api.denied("update_product", {
    identifierValue: gtin, dryRun: false,
    values: [inputValue(changes[0]), { name: "Unknown acceptance attribute", value: "invalid" }],
  }, /422[\s\S]*Import validation failed/);
  assert.match(invalid, /"Attribute":"Unknown acceptance attribute"/);
  await api.missingConfirm();
  const blocked = await api.denied("publish_to_recipient", { ...publishArgs, confirm: true }, /422[\s\S]*100% readiness[\s\S]*54%/i);
  for (const issue of dq.Issues) assert.ok(blocked.includes(issue.Attribute));
  assert.deepEqual(await api.ok("get_product", { productId }), hero);
  assert.deepEqual(await review(reviewer, historyPath), seedHistory);
  await api.denied("get_verified_product", { productId }, /404[\s\S]*no published snapshot/i);
}

async function transfer(api: Calls, field: string, ids: string[]) {
  const sourceUrl = truth.fields[field];
  const asset = await api.ok<Asset>("upload_asset_from_url", { sourceUrl, fileName: field + ".jpg" });
  assert.match(asset.AssetId, /^[0-9a-f-]{36}$/);
  ids.push(asset.AssetId);
  assert.equal(asset.SourceUrl, sourceUrl);
  assert.equal(asset.LicenseNote, "external reference, demo only");
  assert.deepEqual(await api.ok("find_products_using_asset", { assetId: asset.AssetId }), []);
  return asset.AssetId;
}

// The inline write matches an outstanding queue approval exactly. It must
// leave that approval unconsumed, including when its linked preview succeeded.
async function shadowReview(api: Calls, reviewer: URL, published: Product) {
  const measurements = ["Package Width", "Package Height"].map(attribute => ({
    attribute, locale: "", oldValue: getValue(published, attribute)!, newValue: { Value: 17, UOM: "in" },
    sourceUrls: ["https://example.invalid/queue-measurement"], confidence: "Low",
    rationale: "Synthetic test of mixed review modes and snapshot isolation.",
  }));
  const [width, height] = measurements;
  const summary = "Synthetic audit test";
  const approvedId = await submit(api, reviewer, { productId, gtin, summary, changes: measurements });
  const approved = await review<Status>(reviewer, "/mock/proposals/" + approvedId + "/decision",
    { decidedBy: "First reviewer", decisions: measurements.map(c => ({ attribute: c.attribute, approved: true })) });
  const rejectedId = await submit(api, reviewer, { productId, gtin, summary, changes: [height] });
  await review(reviewer, "/mock/proposals/" + rejectedId + "/decision",
    { decidedBy: "Later reviewer", decisions: [{ attribute: height.attribute, approved: false }] });
  const args = { identifierValue: gtin, values: [inputValue(width)] };
  const inline = { ...args, values: [{ ...inputValue(width), expectedOldValue: width.oldValue }] };
  for (const dryRun of [true, false]) {
    await api.denied("update_product", { ...args, dryRun, reviewedProposalId: approvedId,
      values: measurements.map(inputValue) }, /422[\s\S]*No current approval/);
  }
  const preview = await api.ok<ModeResult>("update_product", { ...args, reviewedProposalId: approvedId, dryRun: true });
  assert.deepEqual(preview.result.Products[0].Changes[0].NewValue, width.newValue);
  assert.deepEqual(await api.ok("get_product", { productId }), published);
  const directPreview = await api.ok<ModeResult>("update_product", { ...inline, dryRun: true });
  assert.deepEqual(directPreview, preview);
  assert.deepEqual(await api.ok("update_product", { ...args, dryRun: true }), directPreview);
  await api.denied("update_product", { ...args, dryRun: false }, /expectedOldValue/);
  const directCommit = await api.ok<ModeResult>("update_product", { ...inline, dryRun: false });
  assert.deepEqual(directCommit.result.Products, preview.result.Products);
  for (const dryRun of [true, false]) await api.denied("update_product", { ...inline, dryRun }, /409[\s\S]*Old value changed/);
  const live = await api.ok<Product>("get_product", { productId });
  assert.deepEqual(getValue(live, width.attribute), width.newValue);
  assert.deepEqual(getValue(live, height.attribute), height.oldValue);
  const audit = await review<History[]>(reviewer, historyPath);
  const [entry] = audit;
  assert.equal(entry.Attribute, width.attribute);
  assert.equal(entry.Approver, null);
  assert.equal(entry.ProposalId, undefined);
  assert.deepEqual(entry.SourceUrls, []);
  assert.equal(entry.SourceUrl, null);
  for (const dryRun of [true, false]) {
    await api.denied("update_product", { ...args, dryRun, reviewedProposalId: approvedId }, /422[\s\S]*No current approval/);
  }
  assert.deepEqual(await review(reviewer, historyPath), audit);
  assert.deepEqual(await api.ok("get_proposal_status", { proposalId: approvedId }), approved);
  assert.deepEqual(await api.ok("get_verified_product", { productId }), published);
  await assertPublicationStatuses(reviewer, "Changes Pending");
}

type Events = Awaited<ReturnType<typeof subscribe>>;
type ApprovedField = Pick<Proposal["changes"][number], "attribute" | "locale" | "newValue" | "oldValue">;

async function applySelection(api: Calls, reviewer: URL, assetIds: string[], events: Events,
    approved: ApprovedField[], handoff?: Status, back?: string) {
  const held = fieldNames.filter(name => !approved.some(field => field.attribute === name));
  const values: { name: string; locale: string; value: Value; expectedOldValue?: Value | null }[] = [];
  for (const c of approved) {
    let value = c.newValue;
    if (attributes.find(a => a.Name === c.attribute)?.DataType === "asset") {
      value = c.attribute === "Back Image" && back ? back : await transfer(api, c.attribute, assetIds);
      await events.until("asset.created", d => d.assetId === value);
    }
    values.push({ name: c.attribute, locale: c.locale, value, ...(!handoff && { expectedOldValue: c.oldValue }) });
  }
  const expectedDiffs: Diff[] = values.map((v, i) => ({
    Attribute: v.name, Locale: v.locale, OldValue: approved[i].oldValue, NewValue: v.value,
  }));
  const args = { identifierValue: gtin, values, ...(handoff ? { reviewedProposalId: handoff.proposalId } : {}) };
  const preview = await api.ok<ModeResult>("update_product", args); // default dry run
  assert.equal(preview.environment, "mock");
  assert.ok(preview.dryRun && preview.result.WhatIf && preview.result.Valid);
  assert.deepEqual(preview.result.Products[0].Changes, expectedDiffs);
  assert.deepEqual(await api.ok("get_product", { productId }), hero);
  assert.deepEqual(await review(reviewer, historyPath), seedHistory);
  if (handoff) assert.deepEqual(await api.ok("get_proposal_status", { proposalId: handoff.proposalId }), handoff);
  await api.denied("get_verified_product", { productId }, /404[\s\S]*no published snapshot/i);

  const commit = await api.ok<ModeResult>("update_product", { ...args, dryRun: false });
  assert.equal(commit.dryRun, false);
  assert.equal(commit.result.WhatIf, false);
  assert.deepEqual(commit.result.Products, preview.result.Products);
  const updated = await events.until("product.updated", d => d.productId === productId);
  assert.deepEqual(updated.changes, expectedDiffs);
  const current = await api.ok<Product>("get_product", { productId });
  for (const row of values) assert.deepEqual(getValue(current, row.name), row.value);
  for (const name of held) assert.deepEqual(getValue(current, name), getValue(hero, name));
  assert.deepEqual(current.Assets.map(a => a.Role).sort(), ["Primary Image", "Back Image", "Assembled Model Image"].sort());
  for (const asset of current.Assets) {
    const owners = await api.ok<{ Id: string }[]>("find_products_using_asset", { assetId: asset.AssetId });
    assert.deepEqual(owners.map(p => p.Id), [productId]);
  }
  const audit = await review<History[]>(reviewer, historyPath);
  assert.equal(audit.length, seedHistory.length + 7);
  assert.deepEqual(audit.slice(7), seedHistory);
  const applied = handoff && await api.ok<Status>("get_proposal_status", { proposalId: handoff.proposalId });
  for (const diff of expectedDiffs) {
    const row = audit.find(h => h.Attribute === diff.Attribute)!;
    assert.deepEqual([row.ProductId, row.Actor, row.Approver, row.ProposalId],
      [productId, "AI agent via MCP", applied ? reviewerName : null, applied?.proposalId]);
    assert.deepEqual([row.OldValue, row.NewValue, row.Locale], [diff.OldValue, diff.NewValue, diff.Locale]);
    if (applied) {
      const c = applied.changes.find(c => c.attribute === row.Attribute)!;
      assert.deepEqual(row.SourceUrls, truth.fieldSources[diff.Attribute]);
      assert.equal(row.SourceUrl, c.sourceUrls[0]);
      assert.equal(row.Timestamp, c.appliedAt);
    } else {
      const asset = current.Assets.find(a => a.Role === row.Attribute);
      assert.deepEqual(row.SourceUrls, asset ? [asset.SourceUrl] : []);
      assert.equal(row.SourceUrl, asset?.SourceUrl ?? null);
    }
    assert.ok(Number.isFinite(Date.parse(row.Timestamp)));
  }
  assert.equal(applied?.changes.find(c => c.attribute === rejected)?.appliedAt, undefined);
  const after = await api.ok<QualityResult>("check_data_quality", dqArgs);
  assert.deepEqual([after.Score, after.CriticalCount, after.WarningCount], [0.96, 0, 1]);
  assert.deepEqual(after.Issues.map(i => i.Attribute), held);
  const [marketCheck] = await api.ok<(QualityResult & { ProductId: string; RecipientId: string })[]>("validate_pre_publish",
    { productIds: [productId], recipientPartyId: market.Id });
  assert.deepEqual(marketCheck, { ProductId: productId, RecipientId: market.Id, ...after });
  await assertPublicationStatuses(reviewer, "Not Published");
  return current;
}

export async function inlineFlow(api: Calls, reviewer: URL, assetIds: string[], events: Events,
    decision: { exclude: string; sourcedValues?: Record<string, Value> } = { exclude: rejected }) {
  const start = api.calls.length;
  const initial = await api.ok<Product>("get_product", { productId });
  const quality = await api.ok<QualityResult>("check_data_quality", dqArgs);
  assert.deepEqual(initial, hero);
  assert.deepEqual([quality.Score, quality.CriticalCount, quality.WarningCount], [0.54, 3, 4]);
  assert.deepEqual(await review(reviewer, "/mock/proposals"), []);
  assert.deepEqual(await review(reviewer, historyPath), seedHistory);
  await assertPublicationStatuses(reviewer, "Not Published");
  assert.deepEqual(api.calls.slice(start), ["get_product", "check_data_quality"]);

  const approved = changes.filter(c => c.attribute !== decision.exclude)
    .map(c => ({ ...c, newValue: decision.sourcedValues?.[c.attribute] ?? c.newValue }));
  assert.deepEqual(await api.ok("get_product", { productId }), initial);
  const current = await applySelection(api, reviewer, assetIds, events, approved);
  assert.deepEqual(await review(reviewer, "/mock/proposals"), []);
  const writesAndReview = new Set<Name>(["upload_asset_from_url", "update_product", "publish_to_recipient",
    "submit_proposal", "get_proposal_status"]);
  assert.deepEqual(api.calls.slice(start).filter(name => writesAndReview.has(name)),
    ["upload_asset_from_url", "upload_asset_from_url", "update_product", "update_product"]);
  return current;
}

async function invalidHandoffs(api: Calls, reviewer: URL, status: Status, back: string) {
  const base = { identifierValue: gtin, reviewedProposalId: status.proposalId };
  const valid = inputValue(changes[0]);
  const mismatches = [
    inputValue(changes.find(c => c.attribute === rejected)!),
    { ...inputValue(changes[1]), locale: "fr-CA" },
    { ...inputValue(changes[1]), value: "An unreviewed description" },
    { name: "Assembled Model Image", locale: "", value: back },
    { name: "Brand", locale: "", value: getValue(hero, "Brand") },
  ];
  for (const dryRun of [true, false]) {
    for (const mismatch of mismatches) {
      await api.denied("update_product", { ...base, dryRun, values: [valid, mismatch] },
        /422[\s\S]*No current approval/);
    }
    await api.denied("update_product", { ...base, dryRun, values: [valid],
      identifierValue: products.find(p => p.Id !== productId)!.Identifiers.GTIN }, /422[\s\S]*different product/);
    await api.denied("update_product", { ...base, dryRun, values: [valid], reviewedProposalId: unknownId },
      /404[\s\S]*Proposal not found/);
  }
  assert.deepEqual(await api.ok("get_product", { productId }), hero);
  assert.deepEqual(await review(reviewer, historyPath), seedHistory);
  assert.deepEqual(await api.ok("get_proposal_status", { proposalId: status.proposalId }), status);
}

async function handoffFlow(api: Calls, reviewer: URL, assetIds: string[], events: Events) {
  const dq = await readCatalog(api, reviewer);
  await negatives(api, reviewer, dq);
  // Section 9.2 also exercises transfer before proposal. This creates an
  // unlinked reference. The presenter skill transfers only after approval.
  const back = await transfer(api, "Back Image", assetIds);
  await events.until("asset.created", d => d.assetId === back);
  const proposalId = await submit(api, reviewer, proposal);
  await events.until("proposal.created", d => d.proposalId === proposalId && d.productId === productId);
  const pending = await api.ok<Status>("get_proposal_status", { proposalId });
  assert.equal(pending.status, "pending");
  assert.ok(pending.changes.every(c => c.approved === null));
  assert.deepEqual(pending.changes.map(({ approved, ...c }) => c), changes);
  for (const dryRun of [true, false]) {
    await api.denied("update_product", { identifierValue: gtin, reviewedProposalId: proposalId, dryRun,
      values: [inputValue(changes[0])] }, /fully decided proposal/);
  }
  const note = "Hold for an in-store package measurement.";
  const decisions = changes.map(c => ({ attribute: c.attribute, locale: c.locale, approved: c.attribute !== rejected,
    ...(c.attribute === rejected ? { note } : {}) }));
  await review(reviewer, "/mock/proposals/" + proposalId + "/decision", { decisions, decidedBy: reviewerName });
  await events.until("proposal.decided", d => d.proposalId === proposalId && d.status === "decided");
  const status = await api.ok<Status>("get_proposal_status", { proposalId });
  assert.equal(status.status, "decided");
  const approved = status.changes.filter(c => c.approved === true);
  assert.deepEqual(approved.map(c => c.attribute), fieldNames.filter(n => n !== rejected));
  assert.deepEqual(status.changes.filter(c => c.approved === false).map(c => c.attribute), [rejected]);
  assert.equal(status.decisions.find(d => d.attribute === rejected)?.note, note);
  assert.ok(status.changes.every(c => c.decidedBy === reviewerName));
  const approvalMs = Date.parse(status.decidedAt!) - Date.parse(status.createdAt);
  assert.ok(Number.isFinite(approvalMs) && approvalMs >= 0);
  await invalidHandoffs(api, reviewer, status, back);
  const current = await applySelection(api, reviewer, assetIds, events, approved, status, back);
  for (const dryRun of [true, false]) {
    await api.denied("update_product", { identifierValue: gtin, reviewedProposalId: proposalId, dryRun,
      values: [inputValue(changes[0])] }, /No current approval/);
  }
  const blocked = await api.denied("publish_to_recipient", { ...publishArgs, confirm: true }, /422[\s\S]*100% readiness[\s\S]*96%/i);
  assert.match(blocked, /Critical blockers: 0/);
  assert.match(blocked, /Package Depth/);
  assert.match(blocked, /"Severity":"Warning"/);
  await assertPublicationStatuses(reviewer, "Not Published");
  await api.denied("get_verified_product", { productId }, /404[\s\S]*no published snapshot/i);
  const metadata = await api.ok<{ LinkedRecipients: { Id: string; RequirementSetId: string }[] }>("get_product_metadata", { productId });
  const link = metadata.LinkedRecipients.find(r => r.Id === online.Id)!;
  assert.equal(link.RequirementSetId, online.RequirementSetId);
  const onlineDQ = await api.ok<QualityResult>("check_data_quality",
    { productId, recipientPartyId: link.Id, requirementSetId: link.RequirementSetId });
  assert.deepEqual(onlineDQ, { Score: 1, CriticalCount: 0, WarningCount: 0, Issues: [] });
  const [onlineCheck] = await api.ok<(QualityResult & { ProductId: string; RecipientId: string })[]>("validate_pre_publish",
    { productIds: [productId], recipientPartyId: link.Id });
  assert.deepEqual(onlineCheck, { ProductId: productId, RecipientId: link.Id, ...onlineDQ });
  const publication = await api.ok<{ Published: boolean; ProductId: string; RecipientId: string; TargetMarkets: string[] }>(
    "publish_to_recipient", { ...publishArgs, targetPartyAlias: link.Id, confirm: true });
  assert.deepEqual([publication.Published, publication.ProductId, publication.RecipientId, publication.TargetMarkets],
    [true, productId, online.Id, ["840"]]);
  const published = await events.until("product.published", d => d.productId === productId && d.recipientId === online.Id);
  assert.deepEqual(published.markets, ["840"]);
  // The later publication event is a barrier: earlier dry runs and rejected
  // publishes cannot silently add mutation events before the real commit.
  assert.deepEqual(events.events.filter(e => e.name === "product.updated" || e.name === "product.published")
    .map(e => e.name), ["product.updated", "product.published"]);
  const [pubEntry] = await review<History[]>(reviewer, historyPath);
  assert.equal(pubEntry.Event, "product.published");
  assert.equal(pubEntry.NewValue, online.Id);
  assert.equal(pubEntry.Actor, "AI agent via MCP");
  assert.deepEqual(await api.ok("get_verified_product", { productId }), current);
  await assertPublicationStatuses(reviewer, "Synchronized");
  await shadowReview(api, reviewer, current);
  return approvalMs;
}

async function catalogSteward(api: Calls, reviewer: URL, local: boolean) {
  type Report = { runId: string; completedAt: string; coverage: object; summary: {
    productsScanned: number; appliedCount: number; needsReviewCount: number; verifiedCount: number; publishedCount: number;
  } };
  const report = await api.ok<Report>("run_catalog_steward");
  assert.equal(report.summary.productsScanned, products.length);
  assert.equal(report.summary.publishedCount, 0);
  assert.ok(report.summary.appliedCount > 0 && report.summary.needsReviewCount > 0);
  assert.equal(report.summary.verifiedCount, report.summary.appliedCount);
  assert.ok(Number.isFinite(Date.parse(report.completedAt)));
  assert.ok(Object.keys(report.coverage).length > 0);
  assert.deepEqual(await api.ok("get_catalog_run"), report);
  const receipt = await api.ok<{ status: string; reason: string }>("submit_catalog_source", unsupportedSource);
  assert.equal(receipt.status, "held");
  assert.ok(receipt.reason);
  for (const section of ["applied", "needsReview"] as const) {
    type Row = { productId: string; productUrl: string; attribute: string; locale: string };
    type Page = { runId: string; section: string; total: number; skip: number; rows: Row[]; nextSkip: number | null };
    const count = section === "applied" ? report.summary.appliedCount : report.summary.needsReviewCount;
    const keys = new Set<string>();
    let skip: number | null = 0;
    do {
      const page: Page = await api.ok("get_catalog_run", { runId: report.runId, section, skip, take: 2 });
      assert.equal(page.runId, report.runId);
      assert.equal(page.section, section);
      assert.equal(page.total, count);
      assert.equal(page.skip, skip);
      assert.ok(page.rows.length > 0 && page.rows.length <= 2);
      for (const row of page.rows) {
        assert.equal(row.productUrl, new URL("/#products/" + row.productId, reviewer).href);
        keys.add(JSON.stringify([row.productId, row.attribute, row.locale]));
      }
      assert.equal(page.nextSkip, skip + page.rows.length < count ? skip + page.rows.length : null);
      skip = page.nextSkip;
    } while (skip !== null);
    assert.equal(keys.size, count);
  }
  if (local) {
    const receipt = await api.ok<{ status: string; evidenceId: string }>("submit_catalog_source", fixtureSource);
    assert.equal(receipt.status, "accepted");
    assert.ok(receipt.evidenceId);
    const after = await api.ok<Report>("run_catalog_steward");
    assert.equal(after.summary.appliedCount, 1);
    assert.equal(after.summary.verifiedCount, 1);
    assert.equal(after.summary.publishedCount, 0);
    const { gtin, attribute, sourceUrl } = fixtureSource;
    type FieldDiff = {
      before: { needsReview: { currentValue: Value | null } };
      after: { applied: { verified: boolean; newValue: Value; evidence: string[] }; needsReview: unknown };
      removedGates: string[];
    };
    const diff = await api.ok<{ total: number; rows: FieldDiff[] }>(
      "get_catalog_run", { section: "fieldDiff", runId: after.runId, compareToRunId: report.runId, gtin, attribute });
    assert.equal(diff.total, 1);
    assert.equal(diff.rows[0].before.needsReview.currentValue, null);
    assert.equal(diff.rows[0].after.needsReview, null);
    assert.deepEqual(diff.rows[0].removedGates, ["missing-evidence"]);
    assert.equal(diff.rows[0].after.applied.verified, true);
    assert.deepEqual(diff.rows[0].after.applied.newValue, { Value: 0.1, UOM: "kg" });
    assert.ok(diff.rows[0].after.applied.evidence.includes(sourceUrl));
    assert.equal((await api.ok<Report>("run_catalog_steward")).summary.appliedCount, 0);
  }
  await assertPublicationStatuses(reviewer, "Not Published");
  return report.runId;
}

// SDK and assertion errors can contain whole requests/responses and private URLs.
// Print only a fixed checkpoint and a source location within this test program.
class SafeFailure extends Error {}
function safeFailure(error: unknown): SafeFailure {
  if (error instanceof SafeFailure) return error;
  const stack = error instanceof Error ? error.stack : "";
  const frame = stack?.match(/(?:mcp-e2e|e2e-transport)\.js:\d+:\d+/)?.[0];
  return new SafeFailure(checkpoint + (frame ? " (" + frame + ")" : ""));
}

async function execute(mode: Mode, selected?: string) {
  await run(mode, selected, async (client, reviewer, writes) => {
    const start = performance.now();
    const api = tools(client);
    await mockIdentity(client, api, reviewer, writes);
    const assetIds: string[] = [];
    const events = await subscribe(reviewer);
    let approvalMs: number | undefined;
    try {
      await reset(reviewer);
      await events.until("demo.reset", d => d.productCount === 24);
      events.events.length = 0; // A later reset marker must come from cleanup.
      assert.deepEqual(await api.ok("get_product", { productId }), hero);
      if (writes) {
        const runId = await catalogSteward(api, reviewer, mode !== "public");
        await reset(reviewer);
        await api.denied("get_catalog_run", { runId }, /404/);
        await events.until("demo.reset", d => d.productCount === 24);
        events.events.length = 0;
        await inlineFlow(api, reviewer, assetIds, events);
        await reset(reviewer);
        await events.until("demo.reset", d => d.productCount === 24);
        assert.deepEqual(events.events.map(e => e.name), ["asset.created", "asset.created", "product.updated", "demo.reset"]);
        await confirmReset(api, reviewer, assetIds);
        events.events.length = 0;
        approvalMs = await handoffFlow(api, reviewer, assetIds, events);
        assert.deepEqual([...api.successes].sort(), [...names].sort());
      } else await gated(api, reviewer);
    } catch (error) {
      throw safeFailure(error);
    } finally {
      try {
        // Restore first, even if the SDK call or event reader just failed.
        await reset(reviewer);
        await events.until("demo.reset", d => d.productCount === 24);
        await confirmReset(api, reviewer, assetIds);
      } finally { events.close(); }
    }
    const elapsed = Math.round(performance.now() - start);
    console.log(`PASS ${mode} writes=${writes} elapsed=${elapsed}ms seed_restored=24`);
    if (writes) {
      console.log("Inline review: 7 applied / Package Depth held, Marketplace 54% -> 96%, queue empty, both recipients Not Published.");
      console.log(`${names.length}/${names.length} tools, full catalog steward with paged report, 7 approved / 1 rejected, Marketplace 54% -> 96% blocked, Online Store 100% published, automated review ${approvalMs}ms, SSE update/publish and frozen snapshot verified.`);
    } else {
      console.log("Gated transfer, dry run, commit and publish. Proposal queued with zero PIM changes.");
    }
  });
}

async function main() {
  const mode = process.argv[2] ?? "stdio";
  if (mode === "acceptance") {
    await execute("stdio");
    await execute("http");
  } else {
    await execute(mode as Mode, process.argv[3]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => {
    console.error("FAIL " + safeFailure(error).message);
    process.exitCode = 1;
  });
}
