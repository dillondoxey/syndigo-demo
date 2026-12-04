import assert from "node:assert/strict";
import test from "node:test";
import { supplierEvidence, type EvidenceCard } from "../src/catalog-evidence.js";
import { researchCatalog } from "../src/catalog-research.js";
import { runCatalog } from "../src/catalog-run.js";
import type { SourceReader } from "../src/catalog-source-reader.js";
import { Store } from "../src/store.js";
import { readTroveFixture } from "./fixtures/trove-source.js";

const trove = supplierEvidence.find(c => c.id === "fabled-trove-us-package-width")!;
const atReview = () => new Date(trove.observedOn + "T12:00:00Z");
const productPage = trove.supportingUrls!.find(url => url.startsWith("https://www.maziply.com/"))!;
const axes = ["Package Depth", "Package Height"];

function onlyTrove() {
  const store = new Store(atReview);
  for (const [id, p] of store.products) if (p.Identifiers.GTIN !== trove.gtin) store.products.delete(id);
  return store;
}

function research(store: Store, read: SourceReader, card: EvidenceCard = trove) {
  return researchCatalog(store, [card], undefined, undefined, read);
}

test("live research derives the trusted retailer endpoint and fetches each item's two package images once", async () => {
  const store = onlyTrove();
  const reads: string[] = [];
  const read: SourceReader = async url => {
    reads.push(url);
    return readTroveFixture(url);
  };
  const result = await research(store, read);
  assert.equal(result.summary.boxFrontSourcesAttempted, 1);
  assert.equal(result.summary.boxFrontFieldsVerified, 2);
  assert.equal(result.summary.attemptedReads, 3);
  assert.equal(result.summary.completedReads, 3);
  assert.equal(new Set(reads).size, reads.length);
  assert.ok(reads.includes(productPage + ".js"));
  assert.ok(reads.includes(trove.boxSpecification!.frontImageUrl));
  const report = runCatalog(store, result.cards, result);
  const applied = report.applied.filter(row => axes.includes(row.attribute));
  assert.deepEqual(applied.map(row => row.attribute).sort(), axes);
  for (const row of applied) {
    assert.deepEqual(row.newValue, { Value: row.attribute === "Package Height" ? 15.7 : 10.2, UOM: "cm" });
    assert.ok(row.verified && row.evidence.includes(productPage + ".js") && row.evidence.includes(trove.sourceUrl!));
  }
  const again = await research(store, read);
  assert.equal(again.summary.attemptedReads, 0);
  assert.equal(runCatalog(store, again.cards, again).summary.appliedCount, 0);
});

test("manufacturer edges alone, failed live reads and unapproved retailer links leave both axes open", async () => {
  const failed: SourceReader = async () => { throw new Error("Source offline"); };
  const offline = runCatalog(onlyTrove(), [trove]);
  assert.deepEqual(offline.needsReview.filter(r => axes.includes(r.attribute)).map(r => r.attribute).sort(), axes);
  for (const foreign of [false, true]) {
    const store = onlyTrove();
    const card = foreign ? { ...trove, supportingUrls: ["https://www.maziply.com.example/products/trove",
      productPage + "?redirect=elsewhere", productPage + ".js", "https://www.maziply.com/collections/other"] } : trove;
    const result = await research(store, failed, card);
    assert.equal(result.summary.boxFrontSourcesAttempted, foreign ? 0 : 1);
    assert.equal(result.summary.attemptedReads, foreign ? 0 : 1);
    assert.equal(result.summary.completedReads, 0);
    assert.equal(result.summary.boxFrontFieldsVerified, 0);
    const report = runCatalog(store, result.cards, result);
    assert.deepEqual(report.needsReview.filter(r => axes.includes(r.attribute)).map(r => r.attribute).sort(), axes);
    assert.ok(report.applied.every(r => !axes.includes(r.attribute)));
    assert.deepEqual(store.publications, []);
  }
});

test("live discovery requires a reviewed package front for the manufacturer's exact linked retailer product", async () => {
  const dimensions = trove.boxSpecification!;
  const source = dimensions.defaultFront!;
  const boxSpecs = [
    { ...dimensions, defaultFront: undefined },
    { ...dimensions, defaultFront: { ...source, sourceUrl: productPage + "-another-edition.js" } },
  ];
  for (const boxSpecification of boxSpecs) {
    const store = onlyTrove();
    const result = await research(store, readTroveFixture, { ...trove, boxSpecification });
    assert.equal(result.summary.boxFrontSourcesAttempted, 0);
    assert.equal(result.summary.attemptedReads, 0);
    const report = runCatalog(store, result.cards, result);
    assert.deepEqual(report.needsReview.filter(r => axes.includes(r.attribute)).map(r => r.attribute).sort(), axes);
  }
});
