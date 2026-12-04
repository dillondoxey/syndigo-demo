import assert from "node:assert/strict";
import test from "node:test";
import { referenceFields, supplierEvidence, trustedClaim, type EvidenceCard } from "../src/catalog-evidence.js";
import { runCatalog } from "../src/catalog-run.js";
import { localValue } from "../src/catalog-issues.js";
import { Store } from "../src/store.js";

function snapshot(id: string) {
  const original = supplierEvidence.find(card => card.id === id);
  assert.ok(original);
  return structuredClone(original);
}

const brand = "warpaints-set", esrb = "mario-kart-8-us-rating";
const consolePrice = "switch-2-us-msrp", controllerPrice = "switch-pro-controller-us-price";

function held(card: EvidenceCard, gate: string, store = new Store(), other: EvidenceCard[] = []) {
  const claim = card.claims[0];
  const p = store.findIdentifier("GTIN", card.gtin)!;
  const before = localValue(p, claim.attribute, "");
  const report = runCatalog(store, [card, ...other]);
  const row = report.needsReview.find(row => row.productId === p.Id && row.attribute === claim.attribute);
  assert.ok(row?.gates.includes(gate), card.id + " " + claim.attribute + " expected " + gate + ", found " + row?.gates);
  assert.deepEqual(localValue(store.product(p.Id), claim.attribute, ""), before);
  assert.ok(!report.applied.some(row => row.productId === p.Id && row.attribute === claim.attribute));
}

test("reference rules copy the exact four issuing-authority values once and audit their public sources", () => {
  const store = new Store();
  const cards = [brand, esrb, consolePrice, controllerPrice].map(snapshot);
  const result = runCatalog(store, cards);
  const expected = [["The Army Paintre", "The Army Painter"], [null, "E"], [449.99, 499.99], [69.99, 79.99]];
  assert.equal(result.applied.length, cards.length);
  for (const [i, card] of cards.entries()) {
    const row = result.applied.find(row => row.gtin === card.gtin && row.attribute === card.claims[0].attribute);
    assert.ok(row);
    assert.deepEqual([row.oldValue, row.newValue], expected[i]);
    assert.equal(row.locale, "");
    assert.equal(row.confidence, 100);
    assert.equal(row.verified, true);
    assert.deepEqual(localValue(store.product(row.productId), row.attribute, ""), row.newValue);
    assert.equal(store.history.find(h => h.CatalogRunId === result.runId && h.ProductId === row.productId)?.SourceUrl, card.sourceUrl);
  }
  assert.deepEqual(runCatalog(store, cards).applied, []);
  assert.deepEqual(store.publications, []);
});

test("neither merchant prices nor stand-alone manufacturer store prices authorize MSRP", () => {
  const card = snapshot(controllerPrice);
  const claim = card.claims[0];
  const ref = claim.reference;
  assert.ok(ref?.kind === "suggested-price-catalog");
  for (const invalid of [
    { ...card, sourceMarket: "CA" }, { ...card, market: "GB" },
    { ...card, sourceUrl: card.sourceUrl!.replace("/us/", "/en-ca/") },
    { ...card, issuer: "Vast", kind: "retailer-snapshot", sourceUrl: "https://vastvideogames.com/controller/" },
    { ...card, sourceUrl: card.identityUrl }, { ...card, supportingUrls: [] },
    { ...card, identityEvidence: "The catalog has an accessory from this family" },
    { ...card, claims: [{ ...claim, reference: undefined }] },
    { ...card, claims: [{ ...claim, value: 55.99 }] },
    ...[{ currency: "CAD" }, { sku: "10488" }, { discounted: true }, { priceLegend: "Regular Price" },
      { itemPageRegularPrice: 69.99 }, { pricingNoticeUrl: "https://retailer.example/updates" }]
      .map(change => ({ ...card, claims: [{ ...claim, reference: { ...ref, ...change } }] })),
  ]) {
    assert.equal(trustedClaim(invalid, invalid.claims[0]), false);
    held(invalid, "field-authority");
  }
  const notice = snapshot(consolePrice);
  const change = notice.claims[0].reference;
  assert.ok(change?.kind === "msrp-notice");
  held({ ...notice, claims: [{ ...notice.claims[0], reference: { ...change, effectiveOn: "2027-01-01" } }] }, "field-authority");
});

test("brand and rating require the exact manufacturer or ratings authority and matching catalog identity", () => {
  const set = snapshot(brand), game = snapshot(esrb);
  const setClaim = set.claims[0], ratingClaim = game.claims[0];
  held({ ...set, claims: [{ ...setClaim, value: "Different Brand" }] }, "source-authority");
  held({ ...set, identityUrl: "https://retailer.example/brand" }, "source-authority");
  held({ ...game, kind: "manufacturer-snapshot", issuer: "Nintendo", sourceUrl: game.identityUrl }, "source-authority");
  const ref = ratingClaim.reference;
  assert.ok(ref?.kind === "esrb-rating");
  for (const [change, gate] of [
    [{ title: "Mario Kart 8" }, "source-authority"], [{ platform: "Wii U" }, "field-authority"],
    [{ publisher: "Fangamer" }, "source-authority"], [{ rating: "T" }, "source-authority"],
  ] as const) held({ ...game, claims: [{ ...ratingClaim, reference: { ...ref, ...change } }] }, gate);
  const store = new Store();
  const p = store.findIdentifier("GTIN", game.gtin)!;
  p.Values.find(f => f.Name === "Platform")!.ValuesByLocale[""] = ["Nintendo Switch", "Nintendo Switch 2"];
  held(game, "field-authority", store);
  const manufacturer = store.findIdentifier("GTIN", set.gtin)!.Values.find(f => f.Name === "Manufacturer")!;
  manufacturer.ValuesByLocale[""] = "The Army Painter reseller";
  held(set, "field-authority", store);
});

test("conflicting values, edits, workflow, reviewer decisions and ownership still hold reference fields", () => {
  const card = snapshot(consolePrice);
  const ref = card.claims[0].reference;
  assert.ok(ref?.kind === "msrp-notice");
  const conflicting = { ...card, id: "other-notice", claims: [{ ...card.claims[0], value: 519.99, reference: { ...ref, amount: 519.99 } }] };
  held(card, "source-conflict", new Store(), [conflicting]);
  held({ ...card, observedOn: "2026-07-01" }, "stale-evidence");
  const store = new Store();
  const p = store.findIdentifier("GTIN", card.gtin)!;
  p.WorkflowStatus = "Locked";
  held(card, "record-permission", store);
  p.WorkflowStatus = "In Progress";
  p.Values.find(f => f.Name === "MSRP (USD)")!.ValuesByLocale[""] = 399;
  held(card, "changed-value", store);
  const game = snapshot(esrb);
  const gameId = store.findIdentifier("GTIN", game.gtin)!.Id;
  store.proposals.set("prior-decision", { proposalId: "prior-decision", productId: gameId, gtin: game.gtin, summary: "Review rating",
    status: "decided", createdAt: "2026-12-03", changes: [{ attribute: "ESRB Rating", locale: "", oldValue: null,
      newValue: "E", approved: false, confidence: "high", rationale: "Prior review", sourceUrls: [] }] });
  held(game, "reviewer-decision", store);
  const origin = snapshot("fabled-us-deck-origin");
  held(origin, "field-authority");
  assert.deepEqual(referenceFields, ["Brand", "ESRB Rating", "MSRP (USD)"]);
});
