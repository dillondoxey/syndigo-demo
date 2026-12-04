import assert from "node:assert/strict";
import test from "node:test";
import { authorizedClaims, supplierEvidence, trustedClaim, type EvidenceCard } from "../src/catalog-evidence.js";
import { researchCatalog, resultLinks } from "../src/catalog-research.js";
import { runCatalog } from "../src/catalog-run.js";
import { Store } from "../src/store.js";

const gtin = "00045496590741";
const upc = gtin.slice(2);
const retail = supplierEvidence.filter(c => c.gtin === gtin && c.kind === "retailer-snapshot");
const labeled = retail.find(c => c.issuer === "Vast")!;
const unlabelled = retail.find(c => c.issuer === "Playasia")!;
const match = (card: EvidenceCard) => ({ card, claim: card.claims.find(c => c.attribute === "Package Width")! });

test("paired retailer observations require unique axes, independent issuers, US identity and whole-package agreement", () => {
  const a = match(labeled), b = match(unlabelled);
  assert.ok(authorizedClaims([a, b]));
  for (const pair of [[a], [b], [a, a], [b, b], [a, { ...b, card: { ...b.card, market: "JP" } }],
    [a, { ...b, card: { ...b.card, sourceUrl: "https://unreviewed.example/sku" } }],
    [a, { ...b, claim: { ...b.claim, measurement: { ...b.claim.measurement!, packageDimensions: [17, 10.5, 10.5] } } }],
    [a, { ...b, claim: { ...b.claim, measurement: { ...b.claim.measurement!, packageDimensions: [17, 10.5, 1.4] } } }],
    [a, { ...b, claim: { ...b.claim, measurement: { ...b.claim.measurement!, scope: "shipping-carton" } } }],
    [a, { ...b, claim: { ...b.claim, value: { Value: 1.1, UOM: "cm" } } }]]) {
    assert.equal(authorizedClaims(pair), false);
  }
  const kg = supplierEvidence.flatMap(card => card.claims.filter(c => c.attribute === "Package Weight").map(claim => ({ card, claim })))[0];
  assert.ok(trustedClaim(kg.card, kg.claim));
  assert.equal(trustedClaim(kg.card, { ...kg.claim, measurement: { ...kg.claim.measurement!, weightBasis: "net" } }), false);
  const regional = supplierEvidence.find(c => c.sourceMarket === "HU")!;
  assert.equal(trustedClaim({ ...regional, marketEvidence: undefined }, regional.claims[0]), false);
});

const page = "https://vastvideogames.com/nintendo/switch/newly-discovered-product/";
const searchPage = '<a href="' + page + '?search_query=' + upc + '">Result</a>';
function specification(width = "4.13", identifier = upc) {
  return [["UPC", identifier], ["MPN", "HACPAAACA"], ["Condition", "New"], ["Width", width + " (in)"],
    ["Height", "6.69 (in)"], ["Depth", "0.43 (in)"]].map(([label, value]) =>
      '<dt class="productView-info-name"><b>' + label + ':</b></dt><dd class="productView-info-value">' + value + '</dd>').join("") +
    '<div class="productView-table-header">Case Pack:</div><div class="productView-table-data">1 / 24</div>';
}

function onlyGame() {
  const store = new Store();
  for (const [id, p] of store.products) if (p.Identifiers.GTIN !== gtin) store.products.delete(id);
  return store;
}

test("barcode discovery obtains a previously unknown source URL and can independently resolve three fields", async () => {
  const store = onlyGame();
  const requests: string[] = [];
  const read = async (url: string) => {
    requests.push(url);
    return url.includes("/search.php?") ? searchPage : specification();
  };
  assert.deepEqual(resultLinks('<a href="https://unrelated.example/item/?search_query=' + upc + '">External</a>' + searchPage, upc), [page]);
  const contemporarySource = { ...unlabelled, observedOn: new Date().toISOString().slice(0, 10) };
  const research = await researchCatalog(store, [contemporarySource], read);
  assert.deepEqual(requests, ["https://vastvideogames.com/search.php?search_query=" + upc, page]);
  const report = runCatalog(store, research.cards, research);
  assert.equal(report.coverage.research.completedReads, 2);
  assert.equal(report.applied.length, 3);
  assert.ok(report.applied.every(r => r.verified && r.evidence.includes(unlabelled.sourceUrl!) && r.evidence.includes(page)));
  assert.ok(report.needsReview.find(r => r.attribute === "Package Weight")?.evidence.includes(page));
  assert.equal(store.publications.length, 0);
  const again = await researchCatalog(store, [contemporarySource], read);
  const replay = runCatalog(store, again.cards, again);
  assert.equal(replay.applied.length, 0);
  assert.deepEqual(replay.needsReview, report.needsReview);
});

test("discovery failure, changed workbook version, wrong UPC or divergent dimensions hold affected fields", async () => {
  const failing = async (): Promise<string> => { throw new Error("unavailable"); };
  for (const read of [failing, async (url: string) => url === page ? specification("4.23") : searchPage,
    async (url: string) => url === page ? specification("4.13", "045496590475") : searchPage]) {
    const store = onlyGame();
    const research = await researchCatalog(store, retail, read);
    const report = runCatalog(store, research.cards, research);
    assert.equal(report.applied.length, 0);
    assert.ok(report.needsReview.some(r => r.attribute === "Package Width" && r.gates.includes("source-authority")));
    assert.ok(research.summary.attemptedReads > 0);
  }
  const store = new Store();
  const feed = supplierEvidence.filter(c => c.sourceUrl?.endsWith(".xlsx"));
  const unavailable = await researchCatalog(store, feed, failing, async () => { throw new Error("changed digest"); });
  const report = runCatalog(store, unavailable.cards, unavailable);
  assert.equal(report.applied.length, 0);
  const depth = report.needsReview.find(r => r.gtin === "00814743016934" && r.attribute === "Package Depth")!;
  assert.ok(depth.evidence.includes(feed[0].sourceUrl!));
  assert.ok(unavailable.summary.workbook.includes("held"));
});
