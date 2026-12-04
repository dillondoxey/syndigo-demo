import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runCatalog } from "../src/catalog-run.js";
import { submitSource, type SourceReader } from "../src/catalog-source-intake.js";
import { getValue } from "../src/model.js";
import { Store } from "../src/store.js";

const gtin = "00045496590475", attribute = "Package Weight";
const sourceUrl = "https://www.nintendo.com/exports/us-logistics.csv";
const input = { gtin, attribute, sourceUrl };
const date = new Date().toISOString().slice(0, 10);
const headers = "gtin,market,packageType,attribute,scope,axis,weightBasis,value,unit,observedOn,method";
const row = [gtin, "US", "BaseUnit", attribute, "consumer-package", "weight", "gross", "85", "g", date, "issuer-specification"].join(",");
const csv = (s = row): SourceReader => async () => ({ body: headers + "\n" + s, mediaType: "text/csv" });
const isolated = () => {
  const store = new Store();
  for (const [id, p] of store.products) if (p.Identifiers.GTIN !== gtin) store.products.delete(id);
  return store;
};

test("an independently read issuer row fills the existing gap on the next run, deduplicates retries and clears on reset", async () => {
  const store = isolated();
  assert.ok(runCatalog(store).needsReview.some(r => r.attribute === attribute));
  const receipt = await submitSource(store, input, csv());
  assert.equal(receipt.status, "accepted");
  assert.deepEqual(getValue(store.findIdentifier("GTIN", gtin)!, attribute), undefined);
  assert.deepEqual(await submitSource(store, input, csv()), receipt);
  assert.equal(store.submittedEvidence.size, 1);
  const applied = runCatalog(store);
  const saved = applied.applied.find(r => r.attribute === attribute)!;
  assert.deepEqual(saved.newValue, { Value: 85, UOM: "g" });
  assert.equal(saved.verified, true);
  assert.ok(saved.evidence.includes(sourceUrl));
  assert.ok(saved.evidence.includes("/mock/catalog-evidence/" + receipt.evidenceId));
  assert.equal(store.history.at(-1)?.CatalogRunId, applied.runId);
  assert.equal(runCatalog(store).applied.length, 0);
  store.reset();
  assert.equal(store.submittedEvidence.size, 0);
});

test("intake requires exact authority, one fresh exact row, valid measurement scope and editable record", async () => {
  const store = isolated();
  let reads = 0;
  const noRead: SourceReader = async () => { reads++; throw Error(); };
  for (const url of ["https://unrelated.example/products/item", "https://nintendo.com.unrelated.example/products/item",
      "https://www.nintendo.com/us/whatsnew/test", sourceUrl + "?issuer=other", "https://www.nintendo.com:8443/exports/test.csv"])
    assert.equal((await submitSource(store, { ...input, sourceUrl: url }, noRead)).status, "held");
  assert.equal(reads, 0);
  await assert.rejects(submitSource(store, { ...input, value: 1 }, noRead), /only gtin/i);
  for (const invalid of [row.replace(gtin, "00045496590741"), row.replace(",US,", ",EU,"), row.replace("BaseUnit", "Case"),
      row.replace("consumer-package", "shipping-carton"), row.replace(",weight,", ",width,"), row.replace(",gross,", ",net,"),
      row.replace(",g,", ",in,"), row.replace(",85,", ",0,"), row.replace(date, "2002-01-01"), row + "\n" + row])
    assert.equal((await submitSource(store, input, csv(invalid))).status, "held", invalid);
  assert.equal((await submitSource(store, { ...input, sourceUrl: "https://www.fangamer.com/exports/feed.csv" }, noRead)).status, "held");
  store.findIdentifier("GTIN", gtin)!.Archived = true;
  assert.equal((await submitSource(store, input, noRead)).status, "held");
  assert.equal(reads, 0);
  assert.equal(store.submittedEvidence.size, 0);
});

test("a second conflicting verified source blocks an earlier observation even on replay", async () => {
  const store = isolated();
  assert.equal((await submitSource(store, input, csv())).status, "accepted");
  const alternate = { ...input, sourceUrl: "https://www.nintendo.com/exports/other.csv" };
  const conflict = await submitSource(store, alternate, csv(row.replace(",85,", ",111,")));
  assert.ok(conflict.evidenceId);
  assert.equal(conflict.status, "held");
  const report = runCatalog(store);
  assert.ok(report.needsReview.find(r => r.attribute === attribute)?.gates.includes("source-conflict"));
  assert.equal(getValue(store.findIdentifier("GTIN", gtin)!, attribute), undefined);
});

test("a single merchant never supplies its own corroboration", async () => {
  const store = isolated();
  const measured = csv(row.replace("issuer-specification", "physical-measurement"));
  assert.equal((await submitSource(store, { ...input, sourceUrl: "https://www.bjs.com/exports/spec.csv" }, csv())).status, "held");
  for (const file of ["one", "two"]) {
    const merchant = await submitSource(store, { ...input, sourceUrl: "https://www.bjs.com/exports/" + file + ".csv" }, measured);
    assert.equal(merchant.status, "accepted");
    assert.match(merchant.reason, /independent corroboration/i);
  }
  assert.ok(runCatalog(store).needsReview.find(r => r.attribute === attribute)?.gates.includes("source-authority"));
  await submitSource(store, { ...input, sourceUrl: "https://vastvideogames.com/exports/feed.csv" }, measured);
  assert.ok(runCatalog(store).applied.some(r => r.attribute === attribute));
});

test("HTML binds the measurement to the exact structured Product and explicit package field", async () => {
  const store = isolated();
  const page = { ...input, sourceUrl: "https://www.nintendo.com/us/store/products/physical-edition/" };
  const packaging = { "@type": "PropertyValue", name: "Gross Retail Package Weight", value: 85, unitCode: "GRM" };
  const product = { "@type": "Product", gtin14: gtin, additionalProperty: [packaging] };
  const html = (products: unknown[]): SourceReader => async () => ({
    body: '<script type="application/ld+json">' + JSON.stringify({ "@graph": products }) + '</script>', mediaType: "text/html",
  });
  for (const data of [[{ ...product, gtin13: "0045496590741" }], [product, product],
      [{ ...product, additionalProperty: [{ ...packaging, name: "Shipping Weight" }] }],
      [{ ...product, additionalProperty: [{ ...packaging, unitText: "kg" }] }],
      [{ ...product, additionalProperty: [] }, { ...product, gtin14: "00045496590741" }]])
    assert.equal((await submitSource(store, page, html(data))).status, "held");
  assert.equal((await submitSource(store, page, html([product]))).status, "accepted");
  assert.ok(runCatalog(store).applied.some(r => r.attribute === attribute));
});

test("operator-pinned warehouse export independently verifies sealed measurements and detects file replacement", async t => {
  const dir = await mkdtemp(join(tmpdir(), "syndigo-warehouse-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "measurements.csv"), url = "https://warehouse.example/exports/physical.csv";
  const data = headers + "\n" + row.replace("issuer-specification", "physical-measurement");
  const settings = { SYNDIGO_CATALOG_EXPORT_FILE: path, SYNDIGO_CATALOG_EXPORT_URL: url,
    SYNDIGO_CATALOG_EXPORT_SHA256: createHash("sha256").update(data).digest("hex") };
  for (const [name, value] of Object.entries(settings)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  const store = isolated(), source = { ...input, sourceUrl: url };
  await writeFile(path, data);
  const noRead: SourceReader = async () => { throw Error("Private exports do not use HTTP."); };
  assert.equal((await submitSource(store, source, noRead)).status, "accepted");
  const report = runCatalog(store);
  assert.ok(report.applied.some(r => r.attribute === attribute && /warehouse/.test(r.basis)));
  await writeFile(path, data + "\n");
  assert.match((await submitSource(isolated(), source, noRead)).reason, /digest/);
});

test("catalog reset during retrieval aborts intake", async () => {
  const store = isolated();
  await assert.rejects(submitSource(store, input, async url => { store.reset(); return csv()(url); }), /Catalog changed/);
  assert.equal(store.submittedEvidence.size, 0);
});

test("manufacturer brand requires an exact variant GTIN, registered issuer, matching model, title and canonical handle", async () => {
  const sourceUrl = "https://thearmypainter.com/products/warpaints-fanatic-warpaints-fanatic-starter-set-wp8066p.json";
  const handle = new URL(sourceUrl).pathname.slice(10, -5);
  const request = { gtin: "05713799806603", attribute: "Brand", sourceUrl };
  const item = { handle, vendor: "The Army Painter", title: "Warpaints Fanatic: Starter Set",
    variants: [{ sku: "WP8066P", barcode: "5713799806603" }] };
  const listing = (data: unknown): SourceReader => async () => ({ mediaType: "application/json", body: JSON.stringify({ product: data }) });
  const store = new Store();
  for (const changed of [{ ...item, title: "Another kit" }, { ...item, handle: "other-product" },
      { ...item, vendor: "A retailer" }, { ...item, variants: [...item.variants, ...item.variants] },
      { ...item, variants: [{ ...item.variants[0], sku: "WP3006" }] },
      { ...item, variants: [{ ...item.variants[0], barcode: "5713799300606" }] }]) {
    assert.equal((await submitSource(store, request, listing(changed))).status, "held");
  }
  assert.equal((await submitSource(store, request, listing(item))).status, "accepted");
  const report = runCatalog(store, []);
  assert.ok(report.applied.some(r => r.attribute === "Brand" && r.oldValue === "The Army Paintre" &&
    r.newValue === item.vendor && r.evidence.includes(sourceUrl) && r.verified));
});

test("private manufacturer item master is tied to its original issuer, digest and exact product", async t => {
  const dir = await mkdtemp(join(tmpdir(), "syndigo-issued-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "item-master.csv");
  const data = headers + "\n" + row;
  await writeFile(path, data);
  const settings = { SYNDIGO_CATALOG_EXPORT_FILE: path, SYNDIGO_CATALOG_EXPORT_URL: sourceUrl, SYNDIGO_CATALOG_EXPORT_ISSUER: "Nintendo",
    SYNDIGO_CATALOG_EXPORT_SHA256: createHash("sha256").update(data).digest("hex") };
  for (const [name, value] of Object.entries(settings)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  const store = isolated();
  const noRead: SourceReader = async () => { throw Error("Unexpected HTTP request"); };
  assert.equal((await submitSource(store, input, noRead)).status, "accepted");
  const report = runCatalog(store);
  assert.deepEqual(report.coverage.configuredExport, { sourceUrl, issuer: "Nintendo", kind: "manufacturer-snapshot" });
  assert.ok(report.applied.some(r => r.attribute === attribute && /manufacturer item-master/.test(r.basis)));
  process.env.SYNDIGO_CATALOG_EXPORT_ISSUER = "Fangamer";
  const wrong = await submitSource(isolated(), input, noRead);
  assert.equal(wrong.status, "held");
  assert.equal(runCatalog(isolated()).coverage.configuredExport, undefined);
});

test("a day-91 refresh supersedes that source's prior observation while preserving history and independent conflicts", async () => {
  const start = "2026-12-03", later = "2027-03-04";
  for (const conflict of ["none", "same-day", "other-source"]) {
    let day = start;
    const store = new Store(() => new Date(day + "T12:00:00Z"));
    const original = await submitSource(store, input, csv(row.replace(date, start)));
    assert.equal(original.status, "accepted");
    day = later;
    assert.ok(runCatalog(store, []).needsReview.find(r => r.gtin === gtin && r.attribute === attribute)?.gates.includes("stale-evidence"));
    const refreshed = await submitSource(store, input, csv(row.replace(date, later).replace(",85,", ",95,")));
    assert.equal(refreshed.status, "accepted");
    assert.notEqual(refreshed.evidenceId, original.evidenceId);
    assert.ok(store.submittedEvidence.has(original.evidenceId!));
    if (conflict !== "none") {
      const other = conflict === "same-day" ? input : { ...input, sourceUrl: "https://www.nintendo.com/exports/independent.csv" };
      assert.equal((await submitSource(store, other, csv(row.replace(date, later).replace(",85,", ",110,")))).status, "held");
    }
    const report = runCatalog(store, []);
    const value = getValue(store.findIdentifier("GTIN", gtin)!, attribute);
    if (conflict === "none") assert.deepEqual(value, { Value: 95, UOM: "g" });
    else {
      assert.equal(value, undefined);
      assert.ok(report.needsReview.find(r => r.gtin === gtin && r.attribute === attribute)?.gates.includes("source-conflict"));
    }
  }
});
