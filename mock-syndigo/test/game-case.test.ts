import assert from "node:assert/strict";
import test from "node:test";
import { authorizedClaims } from "../src/catalog-evidence.js";
import { caseFields, checkedGameCase, gameCaseReviews } from "../src/catalog-game-case.js";
import { researchCatalog } from "../src/catalog-research.js";
import { runCatalog } from "../src/catalog-run.js";
import { submitSource } from "../src/catalog-source-intake.js";
import { Store } from "../src/store.js";

const [study] = gameCaseReviews;
const day = study.package.observedOn;
const title = study.title + " - " + study.platform;
function page() {
  const schema = { "@type": ["Product", "VideoGame"], "@id": study.gameStopUrl, url: study.gameStopUrl, name: title,
    publisher: { name: study.publisher }, gamePlatform: study.platform, offers: [{ url: study.gameStopUrl, name: "New",
      sku: study.gameStopUrl.match(/\/(\d+)\.html$/)![1], itemCondition: "https://schema.org/NewCondition", priceCurrency: "USD",
      seller: { name: "GameStop" }, shippingDetails: { shippingDestination: { addressCountry: "US" } },
      additionalProperty: { name: "DeliveryType", value: "Physical Copy" } }] };
  const rows = Object.entries({ UPC: "045496590475", "Vendor Part Number": study.model, "Compatible Platforms": study.platform,
    "Publisher Name": study.publisher, "Product Unit of Measure": "in", "Product Length": "6.68",
    "Product Width": "4.15", "Product Height": "0.42" }).map(([k, v]) => '<tr><th>' + k + '</th><td>' + v + '</td></tr>');
  return '<h1>' + title + '</h1><script type="application/ld+json">' + JSON.stringify(schema) +
    '</script><table class="product-attribute-table-redesign">' + rows.join("") + '</table>';
}

test("retail case geometry requires the exact new US physical offer, three matching axes and the publisher's default front", () => {
  const store = new Store(), product = store.findIdentifier("GTIN", study.gtin)!;
  const html = page();
  const verified = checkedGameCase(product, study, html, day);
  assert.equal(verified.length, 3);
  const matched = verified.map(card => ({ card, claim: card.claims[0] }));
  assert.ok(authorizedClaims(matched));
  for (const m of matched) {
    assert.equal(authorizedClaims(matched.filter(item => item !== m)), false);
    assert.deepEqual(m.card.claims.map(c => c.value), [{ Value: 10.5, UOM: "cm" }, { Value: 17, UOM: "cm" }, { Value: 1.1, UOM: "cm" }]);
  }
  for (const [current, changed] of [["045496590475", "045496590512"], ["NewCondition", "UsedCondition"], ["Physical Copy", "Digital"],
    ["HACPAABPA", "HACPAAXXX"], ["6.68", "6.40"], ["4.15", "4.25"], ["0.42", "0.50"], ["<td>in</td>", "<td>cm</td>"],
    ['"addressCountry":"US"', '"addressCountry":"CA"'], ["<h1>" + title, "<h1>" + title + " Console Bundle"]]) {
    assert.deepEqual(checkedGameCase(product, study, html.replace(current, changed), day), [], changed);
  }
  for (const invalid of [
    { ...study, front: { ...study.front, orientation: "unverified" } },
    { ...study, front: { ...study.front, observedOn: "2025-01-01" } },
    { ...study, package: { ...study.package, version: "MDE" } },
    { ...study, package: { ...study.package, catalogNumber: "HAC-P-AABPA-MDE" } },
    { ...study, package: { ...study.package, packageCm: [17, 10.5, 10.5] } },
    { ...study, retailUnit: { ...study.retailUnit, itemInches: [0.50, 4.25, 6.75] } },
  ]) assert.deepEqual(checkedGameCase(product, invalid, html, day), []);
});

test("the automatic lookup and source intake use the same three originals; intake stages one requested field", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(day + "T12:00:00Z") });
  const store = new Store();
  for (const [id, p] of store.products) if (p.Identifiers.GTIN !== study.gtin) store.products.delete(id);
  const read = async (url: string) => url === study.gameStopUrl ? page() : "";
  const research = await researchCatalog(store, [], read);
  const report = runCatalog(store, research.cards, research);
  assert.equal(report.applied.length, 3);
  assert.deepEqual(report.applied.map(r => r.attribute).sort(), [...caseFields].sort());
  assert.ok(report.applied.every(r => r.verified && [study.gameStopUrl, study.front.imageUrl, study.retailUnit.url, study.package.url]
    .every(url => r.evidence.includes(url))));
  assert.ok(report.needsReview.some(r => r.attribute === "Package Weight"));
  assert.equal(report.summary.publishedCount, 0);
  const replay = await researchCatalog(store, [], async url => { assert.notEqual(url, study.gameStopUrl); return ""; });
  assert.equal(runCatalog(store, replay.cards, replay).applied.length, 0);
  const manual = new Store();
  const body = { gtin: study.gtin, attribute: "Package Depth", sourceUrl: study.gameStopUrl };
  const first = await submitSource(manual, body, async () => ({ body: page(), mediaType: "text/html" }));
  assert.equal(first.status, "accepted");
  const ids = [...manual.submittedEvidence.keys()];
  assert.equal(ids.length, 3);
  const second = await submitSource(manual, body, async () => ({ body: page(), mediaType: "text/html" }));
  assert.equal(second.evidenceId, first.evidenceId);
  assert.deepEqual([...manual.submittedEvidence.keys()], ids);
  const result = runCatalog(manual, []);
  assert.deepEqual(result.applied.map(r => r.attribute), [body.attribute]);
  assert.ok(result.applied[0].verified);
});

test("a changed live or manually submitted case withdraws the whole previous source group and preserves historical cards", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(day + "T12:00:00Z") });
  for (const manualRefresh of [true, false]) {
    const store = new Store();
    for (const [id, p] of store.products) if (p.Identifiers.GTIN !== study.gtin) store.products.delete(id);
    const target = { gtin: study.gtin, attribute: "Package Height", sourceUrl: study.gameStopUrl };
    const original = await submitSource(store, target, async () => ({ body: page(), mediaType: "text/html" }));
    assert.equal(original.status, "accepted");
    const staged = [...store.submittedEvidence.entries()];
    const changed = page().replace("Physical Copy", "Digital");
    if (manualRefresh) {
      const receipt = await submitSource(store, target, async () => ({ body: changed, mediaType: "text/html" }));
      assert.equal(receipt.status, "held");
    } else {
      const research = await researchCatalog(store, [], async url => url === study.gameStopUrl ? changed : "");
      const report = runCatalog(store, research.cards, research);
      assert.equal(report.applied.length, 0);
    }
    assert.equal(store.submittedEvidence.size, 0);
    for (const [id, card] of staged) assert.deepEqual(store.researchedEvidence.get(id), card);
    assert.equal(runCatalog(store, []).applied.length, 0);
  }
});
