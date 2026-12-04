import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { createApp } from "../src/server.js";
import {
  COMPANY_ID,
  VOCABULARY_ID,
  getValue,
  readSeed,
  type Product,
  type Value,
} from "../src/model.js";
import { recipientBy } from "../src/dq.js";
import { Store } from "../src/store.js";

const heroId = "1d3cdcdb-db7b-51f9-93ed-0346a0ff120a";
const gtin = "00814743016934";
const market = recipientBy("Marketplace Partner");
const online = recipientBy("Level Up Online Store");
const unknown = "ffffffff-ffff-4fff-8fff-ffffffffffff";
async function service(t: TestContext) {
  const store = new Store();
  const server = createApp(store, "tester", "only/local", "offline").listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const { Value: token } = await (
    await fetch(origin + "/api/auth?username=tester&secret=only%2Flocal")
  ).json();
  assert.ok(token);
  async function request(path: string, body?: unknown, expected = 200) {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: "EN " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, expected, JSON.stringify(payload));
    if (expected >= 400) {
      assert.ok(payload.Message);
      assert.ok(Array.isArray(payload.Errors));
    }
    return payload;
  }
  return { store, origin, token, request };
}

test("auth, private fixtures, case sensitivity and namespace access", async (t) => {
  const { origin, request } = await service(t);
  assert.deepEqual(await request("/api/auth/test"), {
    ok: true,
    user: "tester",
  });
  for (const path of ["/ui", "/ui/", "/ui/index.html"]) {
    const entry = await fetch(origin + path, { redirect: "manual" });
    assert.equal(entry.status, 302);
    assert.equal(entry.headers.get("location"), "/");
  }
  for (const path of [
    "/api/auth?username=tester&secret=wrong",
    "/api/auth/test",
    "/ui/product/",
    "/gc/party/requirementset/GetLatestForParty",
    "/mock/product-evidence/" + heroId,
  ]) {
    assert.equal((await fetch(origin + path)).status, 401);
  }
  assert.equal(
    (
      await fetch(origin + "/api/auth/test", {
        headers: { Authorization: "Bearer wrong" },
      })
    ).status,
    401,
  );
  for (const path of [
    "/seed/ground_truth.json",
    "/ground_truth.json",
    "/mock/ground_truth.json",
    "/assets/%2e%2e%2fseed%2fground_truth.json",
    "/API/PRODUCT/" + heroId,
  ])
    await request(path, undefined, 404);
  assert.equal(
    (
      await fetch(origin + "/mock/reset", {
        method: "POST",
        headers: { Origin: "https://another.example" },
      })
    ).status,
    403,
  );
});

test("a scoped evidence read returns only requested fields in offline replay", async t => {
  const { request, store } = await service(t);
  const path = "/mock/product-evidence/" + heroId;
  const result = await request(path + "?fields=Package%20Depth");
  assert.deepEqual([result.productId, result.gtin, result.mode, result.asOf], [heroId, gtin, "offline", "2026-12-03"]);
  assert.deepEqual(result.fields.map((field: { attribute: string }) => field.attribute), ["Package Depth"]);
  assert.equal(result.fields[0].status, "supported");
  await request(path + "?fields=unknown", undefined, 400);
  await request(path + "?asOf=2040-01-01", undefined, 400);
  await request("/mock/product-evidence/" + unknown, undefined, 404);
  assert.equal(store.catalogRuns.size, 0);
});

test("search identifiers, keyword, pagination, archives, batches and read contracts", async (t) => {
  const { request, store } = await service(t);
  const params = "?skip=0&take=25&vocabularyId=" + VOCABULARY_ID;
  const search = {
    Identifiers: [gtin.slice(2)],
    IdentifierAttributes: ["GTIN"],
    DataOwner: COMPANY_ID,
    Language: "en-US",
  };
  const result = await request("/ui/product/" + params, search);
  assert.equal(result.TotalCount, 1);
  assert.equal(result.Products[0].Id, heroId);
  const byId = await request("/api/search/productsearch/" + params, search);
  assert.deepEqual(byId, { Ids: [heroId], TotalCount: 1 });
  const names = await request("/ui/product/?take=1&skip=1", {
    Keyword: "Mario Kart",
  });
  assert.ok(names.TotalCount >= 2);
  assert.equal(names.Products.length, 1);
  await request("/ui/product/?skip=9999&take=1", search, 400);
  assert.equal(
    (await request("/mock/products?candidate=stale-preorder")).TotalCount,
    2,
  );
  assert.equal(
    (await request("/mock/products?q=windbots")).Products[0].Id,
    heroId,
  );
  const ranked = await request("/mock/products?sort=score&take=5");
  assert.equal(ranked.TotalCount, 24);
  assert.equal(ranked.Products.length, 5);
  assert.equal(ranked.Products[0].Id, heroId);
  const p = await request("/api/product/" + heroId);
  const attribute = await request("/api/attribute/" + p.Values[0].AttributeId);
  assert.equal(attribute.Name, p.Values[0].Name);
  const metadata = await request("/api/product/metadata/" + heroId);
  assert.equal(metadata.LinkedRecipients.length, 2);
  assert.equal(metadata.VocabularyId, VOCABULARY_ID);
  const graph = await request(
    "/api/product/PackagingHierarchy/fullPackagingGraph?productId=" + heroId,
  );
  assert.equal(graph.Nodes[0].GTIN, gtin);
  assert.equal(graph.Edges[0].Quantity, 6);
  assert.equal(graph.Nodes[1].GTIN, null);
  const [node] = await request("/api/taxonomy/search?nameContains=model");
  assert.equal(node.Id, p.TaxonomyNodes[0]);
  const path = await request(
    "/api/taxonomy/taxonomynode/" + node.Id + "/PathToRoot",
  );
  assert.equal(path[1].ParentId, null);
  const [requirements] = await request(
    "/gc/party/requirementset/GetLatestForParty?partyid=" +
      market.Id +
      "&companyid=" +
      COMPANY_ID,
  );
  assert.equal(requirements.Id, market.RequirementSetId);
  assert.ok(requirements.Rules.length);
  const seedFeedback = store.feedback[0];
  assert.equal(
    (await request("/api/feedback/" + seedFeedback.ProductId))[0].Id,
    seedFeedback.Id,
  );
  assert.ok(
    (
      await request(
        "/api/search/assetsearch/productInfo?assetId=" + p.Assets[0].AssetId,
      )
    ).some((row: { Id: string }) => row.Id === p.Id),
  );
  for (const endpoint of [
    "/api/attribute/",
    "/api/feedback/",
    "/api/product/",
    "/mock/products/",
    "/mock/history/",
    "/mock/proposals/",
    "/assets/",
  ])
    await request(endpoint + unknown, undefined, 404);
  store.product(heroId).Archived = true;
  assert.equal((await request("/ui/product/", search)).TotalCount, 0);
  assert.equal(
    (await request("/ui/product/", { ...search, Archived: true })).TotalCount,
    1,
  );
});

function imports(
  values: { Name: string; ValuesByLocale: Record<string, Value> }[],
  identifierValue = gtin,
) {
  return {
    ProductImportData: {
      ProductsToImport: [
        {
          ProductIdentifierProperty: "GTIN",
          ProductIdentifierValue: identifierValue,
          ImportMode: "Update",
          Values: values,
        },
      ],
    },
    ErrorMode: "Fail",
  };
}
test("recipient statuses compare content against each recipient's latest publication", async (t) => {
  const { request } = await service(t);
  const productGtin = "00045496905453";
  const { Products: [p] } = await request("/ui/product/", { Identifiers: [productGtin] });
  const detail = "/mock/products/" + p.Id;
  const statuses = async () => (await request(detail)).PublicationStatuses;
  const publish = (recipientId: string) => request(detail + "/publish", { recipientId, confirm: true });
  const rename = (name: Value) => request("/api/importexport/import",
    imports([{ Name: "Product Name", ValuesByLocale: { "en-US": name } }], productGtin));
  await publish(online.Id);
  await rename("Updated product name");
  await publish(market.Id);
  assert.deepEqual(await statuses(), { [market.Id]: "Synchronized", [online.Id]: "Changes Pending" });
  await rename(getValue(p, "Product Name")!);
  assert.deepEqual(await statuses(), { [market.Id]: "Changes Pending", [online.Id]: "Synchronized" });
  assert.equal((await publish(online.Id)).Published, false);
  assert.equal((await publish(market.Id)).Published, true);
  assert.deepEqual(await statuses(), { [market.Id]: "Synchronized", [online.Id]: "Synchronized" });
  assert.deepEqual((await request("/mock/products/" + heroId)).PublicationStatuses,
    { [market.Id]: "Not Published", [online.Id]: "Not Published" });
});

test("review, transfer, approved import, publication, live events and seed reset through HTTP", async (t) => {
  const { request, origin } = await service(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = (
    await fetch(origin + "/mock/events", { signal: controller.signal })
  ).body!.getReader();
  const seed: Product = await request("/api/product/" + heroId);
  const initialHistory = await request("/mock/history/" + heroId);
  const truth = readSeed<
    {
      gtin: string;
      fields: Record<string, Value>;
      fieldSources: Record<string, string[]>;
    }[]
  >("ground_truth.json").find((r) => r.gtin === gtin)!;
  const names = [
    "Choking Hazard Warning",
    "Long Description",
    "Feature Bullet 1",
    "Feature Bullet 2",
    "Feature Bullet 3",
    "Back Image",
    "Assembled Model Image",
    "Package Depth",
  ];
  const changes = names.map((name) => ({
    attribute: name,
    locale:
      name.startsWith("Feature") || name === "Long Description" ? "en-US" : "",
    oldValue: getValue(seed, name) ?? null,
    newValue: truth.fields[name],
    sourceUrls: truth.fieldSources[name],
    confidence: "High",
    rationale: "Correct the missing retailer field.",
  }));
  const dq =
    "/api/dataquality?targetPartyId=" +
    market.Id +
    "&requirementSetId=" +
    market.RequirementSetId;
  const qa = await request(dq, seed);
  assert.equal(qa.Score, 0.54);
  const detail = "/mock/products/" + heroId;
  const initialStatuses = { [market.Id]: "Not Published", [online.Id]: "Not Published" };
  assert.deepEqual((await request(detail)).PublicationStatuses, initialStatuses);
  await request(
    "/api/dataquality?targetPartyId=" +
      online.Id +
      "&requirementSetId=" +
      market.RequirementSetId,
    seed,
    422,
  );
  await request("/api/product/" + heroId + "/verified", undefined, 404);
  const publishBody = {
    dataOwner: COMPANY_ID,
    identifierName: "GTIN",
    identifierValue: gtin,
    sourcePartyAlias: COMPANY_ID,
    targetPartyAlias: market.Id,
    targetMarkets: ["840"],
  };
  const publish =
    "/api/publication/publishtotargetmarket?useDataQuality=true&vocabularyID=" +
    VOCABULARY_ID;
  const fail = await request(publish, publishBody, 422);
  assert.deepEqual(fail.Errors, qa.Issues);
  assert.match(fail.Message, /100% readiness.*54%.*Critical blockers: 3/i);
  const blockedUI = await request(
    detail + "/publish",
    { recipientId: market.Id, confirm: true },
    422,
  );
  assert.deepEqual(blockedUI, fail);
  const proposal = {
    productId: heroId,
    gtin,
    summary: "Complete the WindBots marketplace listing",
    changes,
  };
  const { proposalId } = await request("/mock/proposals", proposal, 201);
  assert.equal(
    (await request("/mock/proposals?status=pending"))[0].proposalId,
    proposalId,
  );
  const decision = "/mock/proposals/" + proposalId + "/decision";
  await request(
    decision,
    {
      decidedBy: "Maya",
      decisions: [
        { attribute: names[0], approved: true },
        { attribute: "Brand", approved: true },
      ],
    },
    422,
  );
  assert.equal(
    (await request("/mock/proposals/" + proposalId)).decisions.length,
    0,
  );
  await request(decision, {
    decidedBy: "Maya",
    decisions: [{ attribute: names[0], approved: true }],
  });
  const decisions = names
    .slice(1)
    .map((attribute) => ({
      attribute,
      approved: attribute !== "Package Depth",
      note:
        attribute === "Package Depth" ? "Measure package in store" : undefined,
    }));
  await request(decision, { decidedBy: "Sam", decisions });
  assert.equal(
    (await request(decision, { decidedBy: "Sam", decisions })).status,
    "decided",
  );
  await request(
    decision,
    {
      decidedBy: "Sam",
      decisions: [{ attribute: "Package Depth", approved: true }],
    },
    409,
  );
  await request("/api/asset/transfer?fileName=x", "file:///etc/passwd", 422);
  const fields = [];
  const assetIds = [];
  for (const c of changes.filter((c) => c.attribute !== "Package Depth")) {
    let value = c.newValue;
    if (c.attribute.endsWith("Image")) {
      const asset = await request(
        "/api/asset/transfer?dataOwner=" +
          COMPANY_ID +
          "&fileName=windbots.jpg",
        value,
        201,
      );
      assert.equal(asset.SourceUrl, value);
      assert.equal(asset.LicenseNote, "external reference, demo only");
      value = asset.AssetId as string;
      assetIds.push(value);
      const redirect = await fetch(
        origin + "/assets/" + value + "?original=1",
        { redirect: "manual" },
      );
      assert.equal(redirect.status, 302);
      assert.equal(redirect.headers.get("location"), c.newValue);
      const image = await fetch(origin + "/assets/" + value, {
        redirect: "manual",
      });
      assert.equal(image.status, 200);
      assert.match(image.headers.get("content-type")!, /svg/);
      assert.ok((await image.text()).startsWith("<svg"));
    }
    fields.push({ Name: c.attribute, ValuesByLocale: { [c.locale]: value } });
  }
  const path =
    "/api/importexport/import?companyId=" +
    COMPANY_ID +
    "&vocabularyId=" +
    VOCABULARY_ID +
    "&whatIf=";
  await request(
    path + "false",
    imports([
      ...fields,
      { Name: "Bad Attribute", ValuesByLocale: { "": "invalid" } },
    ]),
    422,
  );
  const preview = await request(path + "true", imports(fields));
  assert.equal(preview.Products[0].Changes.length, 7);
  assert.deepEqual(await request("/api/product/" + heroId), seed);
  assert.deepEqual(await request("/mock/history/" + heroId), initialHistory);
  const committed = await request(path + "false", imports(fields));
  assert.deepEqual(preview.Products, committed.Products);
  const current: Product = await request("/api/product/" + heroId);
  const after = await request(dq, current);
  assert.equal(after.Score, 0.96);
  assert.equal(after.CriticalCount, 0);
  assert.equal(getValue(current, "Package Depth"), undefined);
  const [ready] = await request(
    "/api/product/validatePrePublish?partyId=" + market.Id,
    [heroId],
  );
  assert.deepEqual(ready, { ProductId: heroId, RecipientId: market.Id, ...after });
  const audit = await request("/mock/history/" + heroId);
  for (const c of changes.filter((c) => c.attribute !== "Package Depth")) {
    const entry = audit.find(
      (v: { Attribute: string }) => v.Attribute === c.attribute,
    );
    assert.equal(entry.Actor, "AI agent via MCP");
    assert.equal(entry.Approver, c.attribute === names[0] ? "Maya" : "Sam");
    assert.equal(entry.ProposalId, proposalId);
    assert.deepEqual(entry.SourceUrls, c.sourceUrls);
  }
  const stillBlocked = await request(publish, publishBody, 422);
  assert.match(stillBlocked.Message, /100% readiness.*96%.*Critical blockers: 0/i);
  assert.deepEqual(stillBlocked.Errors, after.Issues);
  assert.equal(stillBlocked.Errors[0].Attribute, "Package Depth");
  assert.equal(stillBlocked.Errors[0].Severity, "Warning");
  assert.deepEqual(await request(detail + "/publish", { recipientId: market.Id, confirm: true }, 422), stillBlocked);
  assert.deepEqual((await request(detail)).PublicationStatuses, initialStatuses);
  assert.deepEqual(await request("/mock/history/" + heroId), audit);
  await request("/api/product/" + heroId + "/verified", undefined, 404);
  assert.equal((await request(detail)).Quality[online.Id].Score, 1);
  await request(detail + "/publish", { recipientId: online.Id }, 400);
  const first = await request(detail + "/publish", { recipientId: online.Id, confirm: true });
  assert.equal(first.Published, true);
  assert.equal(first.RecipientId, online.Id);
  assert.deepEqual((await request(detail)).PublicationStatuses, { ...initialStatuses, [online.Id]: "Synchronized" });
  assert.equal((await request(publish, { ...publishBody, targetPartyAlias: online.Id })).Published, false);
  await request(
    path + "false",
    imports([{ Name: "Brand", ValuesByLocale: { "": "Preview brand" } }]),
  );
  assert.deepEqual(
    await request("/api/product/" + heroId + "/verified"),
    current,
  );
  assert.deepEqual((await request(detail)).PublicationStatuses, { ...initialStatuses, [online.Id]: "Changes Pending" });
  assert.deepEqual(await request("/mock/reset", {}), {
    ok: true,
    productCount: 24,
  });
  assert.deepEqual(await request("/api/product/" + heroId), seed);
  assert.deepEqual((await request(detail)).PublicationStatuses, initialStatuses);
  assert.deepEqual(await request("/mock/history/" + heroId), initialHistory);
  assert.deepEqual(await request("/mock/proposals"), []);
  await request("/api/product/" + heroId + "/verified", undefined, 404);
  for (const id of assetIds) await request("/assets/" + id, undefined, 404);
  let events = "";
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    while (!events.includes("event: demo.reset")) {
      const { value, done } = await stream.read();
      assert.ok(!done);
      events += new TextDecoder().decode(value);
    }
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
  for (const name of [
    "product.updated",
    "product.published",
    "proposal.created",
    "proposal.decided",
    "asset.created",
    "demo.reset",
  ])
    assert.ok(events.includes("event: " + name));
});

test("authenticated catalog reports can be recovered and do not execute through GET or accept caller policy overrides", async t => {
  const { store, origin, token, request } = await service(t);
  const path = "/mock/catalog-run";
  assert.equal((await fetch(origin + path, { method: "POST" })).status, 401);
  assert.equal((await fetch(origin + path + "/latest")).status, 401);
  await request(path + "/latest", undefined, 404);
  await request(path, { threshold: 0 }, 400);
  await request(path + "?scope=unsafe", {}, 400);
  assert.equal((await fetch(origin + path, {
    method: "POST", headers: { Origin: "https://outside.example", Authorization: "EN " + token },
  })).status, 403);
  assert.equal(store.catalogRuns.size, 0);
  const res = await fetch(origin + path, { method: "POST", headers: { Authorization: "EN " + token } });
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.summary.appliedCount, run.applied.length);
  assert.ok(run.summary.appliedCount > 0);
  assert.equal((await request(path + "/latest")).runId, run.runId);
  assert.deepEqual(await request(path + "/" + run.runId), run);
  const sheet = await request(run.applied[0].evidence.find((s: string) => s.startsWith("/mock/catalog-evidence/")));
  assert.equal(sheet.simulated, false);
  assert.ok(sheet.sourceUrl.startsWith("https://"));
  assert.ok(run.applied[0].evidence.includes(sheet.sourceUrl));
  assert.equal(sheet.gtin, run.applied[0].gtin);
  assert.equal((await request(path, {})).summary.appliedCount, 0);
  await request("/mock/reset", {});
  await request(path + "/" + run.runId, undefined, 404);
  await request(path + "/latest", undefined, 404);
});

test("name, candidate and identifier searches honor the same recipient scope before pagination", async t => {
  const { store, request } = await service(t);
  const p = store.findIdentifier("GTIN", "00045496905453")!;
  p.LinkedRecipients = [online.Id];
  const search = (party: string) => request("/ui/product/", {
    TargetPartyAlias: party, IdentifierAttributes: ["GTIN"], Identifiers: [p.Identifiers.GTIN],
  });
  for (const [party, expected] of [[market.Id, 0], [online.Id, 1]] as const) {
    for (const sort of ["", "&sort=score", "&sort=name"]) {
      assert.equal((await request("/mock/products?q=Mario%20Kart%20World&recipient=" + party + "&take=1" + sort)).TotalCount, expected);
    }
    assert.equal((await search(party)).TotalCount, expected);
    const candidates = await request("/mock/products?candidate=stale-preorder&recipient=" + party);
    assert.equal(candidates.Products.some((item: Product) => item.Id === p.Id), Boolean(expected));
  }
  await request("/mock/products?q=Mario&recipient=unknown-alias", undefined, 404);
});

test("US marketplace scoring, pre-publication and publication all require English localized copy", async t => {
  const { store, request } = await service(t);
  const p = store.findIdentifier("GTIN", "00045496905453")!;
  const name = p.Values.find(f => f.Name === "Product Name")!;
  const english = name.ValuesByLocale["en-US"];
  name.ValuesByLocale = { "fr-CA": "Nom français" };
  const scored = await request("/api/dataquality?targetPartyId=" + market.Id + "&requirementSetId=" + market.RequirementSetId, p);
  assert.ok(scored.Issues.some((i: { Attribute: string; Message: string }) => i.Attribute === "Product Name" && i.Message.includes("en-US")));
  assert.ok(scored.Score < 1);
  const [check] = await request("/api/product/validatePrePublish?partyId=" + market.Id, [p.Id]);
  assert.deepEqual(check.Issues, scored.Issues);
  await request("/mock/products/" + p.Id + "/publish", { recipientId: market.Id, confirm: true }, 422);
  await request("/api/publication/publishtotargetmarket?useDataQuality=false", {
    identifierName: "GTIN", identifierValue: p.Identifiers.GTIN, targetPartyAlias: market.Id,
    sourcePartyAlias: COMPANY_ID, dataOwner: COMPANY_ID, targetMarkets: ["840"],
  }, 422);
  assert.equal(store.publications.length, 0);
  name.ValuesByLocale["en-US"] = english;
  assert.ok((await request("/mock/products/" + p.Id + "/publish", { recipientId: market.Id, confirm: true })).Published);
});

test("the UI loads each record, proposal and queue without requesting unrelated catalog records", async t => {
  const { request, store } = await service(t);
  const moduleUrl = (name: string) => new URL("../../ui/" + name + ".js", import.meta.url).href;
  const { loadPage } = await import(moduleUrl("page-data"));
  const { recordPage } = await import(moduleUrl("record"));
  const { proposalPage, queuePage } = await import(moduleUrl("proposals"));
  const { catalog } = await import(moduleUrl("catalog"));
  const paths: string[] = [];
  const get = (path: string) => { paths.push(path); return request(path); };
  const p = store.product(heroId);
  const proposal = await request("/mock/proposals", {
    productId: p.Id, gtin, summary: "Review copy", changes: [{
      attribute: "Long Description", oldValue: getValue(p, "Long Description") ?? null, newValue: "Reviewed English copy",
      sourceUrls: ["https://example.invalid/catalog"], confidence: "High", rationale: "Demo fixture",
    }],
  }, 201);
  const ui = { openSections: new Set(), changes: new Map(), notes: new Map(), recipientId: market.Id, marketplace: market, storeRecipient: online };
  const record = await loadPage(get, { view: "record", id: heroId, tab: "fields" });
  assert.deepEqual(paths.sort(), ["/mock/config", "/mock/products/" + heroId, "/mock/proposals/summary"].sort());
  assert.deepEqual(record.record.PendingProposalIds, [proposal.proposalId]);
  assert.match(recordPage({ ...ui, ...record }, "fields"), /WindBots/);
  paths.length = 0;
  const history = await loadPage(get, { view: "record", id: heroId, tab: "history" }, record.config);
  assert.ok(paths.includes("/mock/history/" + heroId));
  assert.equal(history.history.length, record.record.HistoryCount);
  paths.length = 0;
  const selected = await loadPage(get, { view: "proposal", id: proposal.proposalId }, record.config);
  assert.deepEqual(paths.sort(), ["/mock/proposals/" + proposal.proposalId + "?view=detail", "/mock/proposals/summary"].sort());
  assert.match(proposalPage({ ...ui, ...selected }), /WindBots/);
  paths.length = 0;
  const queue = await loadPage(get, { view: "queue", reviewed: false }, record.config);
  assert.deepEqual(paths.sort(), ["/mock/proposals/summary", "/mock/proposals?view=list&status=pending"].sort());
  assert.match(queuePage({ ...ui, ...queue }, false), /WindBots/);
  assert.equal(queue.proposals[0].changes, undefined);
  paths.length = 0;
  const listing = await loadPage(get, { view: "catalog" }, record.config);
  assert.deepEqual(paths.sort(), ["/mock/products?take=100&skip=0", "/mock/proposals/summary"].sort());
  assert.match(catalog({ ...ui, ...listing }), /Pending reviews/);
});
