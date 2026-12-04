import assert from "node:assert/strict";
import test from "node:test";
import { supplierEvidence, type EvidenceCard } from "../src/catalog-evidence.js";
import { productEvidence } from "../src/product-evidence.js";
import { Store } from "../src/store.js";

const datedStore = () => new Store(() => new Date("2026-12-03T12:00:00Z"));
const master = supplierEvidence.find(card => card.gtin === "00814743016934" && card.sourceUrl?.endsWith(".xlsx"))!;
const depth = "Package Depth";

test("single-record evidence cites labeled supplier axes for two distinct SKUs and leaves the store untouched", () => {
  const store = datedStore();
  const second = supplierEvidence.find(c => c.gtin !== master.gtin && c.sourceUrl === master.sourceUrl)!;
  for (const [card, expected] of [[master, true], [second, false]] as const) {
    const product = store.findIdentifier("GTIN", card.gtin)!;
    const before = structuredClone(product);
    const { fields, gtin, productId } = productEvidence(store, product.Id, [depth]);
    assert.deepEqual([gtin, productId, fields.length], [card.gtin, product.Id, 1]);
    const original = card.claims.find(c => c.attribute === depth)!;
    assert.equal(fields[0].status, "supported");
    assert.deepEqual(fields[0].supportedValue, original.value);
    const observation = fields[0].observations.find(o => o.sourceUrl === master.sourceUrl)!;
    assert.match(observation.sourceFact!, /IMD_ALL!U\d+/);
    assert.equal(observation.sourceFact!.includes("IMD_ALL!U53"), expected);
    assert.deepEqual(product, before);
  }
  assert.equal(store.catalogRuns.size + store.submittedEvidence.size + store.researchedEvidence.size, 0);
  assert.throws(() => productEvidence(store, "unknown"), /not found/i);
});

test("missing, stale, mismatched and contradictory measurements stay on hold", () => {
  const store = datedStore(), id = store.findIdentifier("GTIN", master.gtin)!.Id;
  const axis = master.claims.find(c => c.attribute === depth)!;
  const conflicts: EvidenceCard = { ...master, id: "second-publisher-page", sourceUrl: master.identityUrl,
    claims: [{ ...axis, value: { Value: 9, UOM: "in" } }] };
  for (const cards of [[], [{ ...master, claims: master.claims.filter(c => c.attribute !== depth) }],
      [{ ...master, observedOn: "2020-01-01" }], [{ ...master, mpn: "DIFFERENT" }], [master, conflicts]]) {
    const [row] = productEvidence(store, id, [depth], cards).fields;
    assert.equal(row.status, "held");
    assert.equal(row.supportedValue, undefined);
    assert.ok(row.reason);
  }
  assert.throws(() => productEvidence(store, id, ["Images"]), /measurement/i);
  assert.throws(() => productEvidence(store, id, [depth, depth]), /distinct/i);
});

test("an unresearched SKU cannot inherit a measurement from another selling unit", () => {
  const store = datedStore();
  const other = [...store.products.values()].find(p => !supplierEvidence.some(c => c.gtin === p.Identifiers.GTIN))!;
  const fields = productEvidence(store, other.Id).fields;
  assert.equal(fields.length, 3);
  assert.ok(fields.every(f => f.status === "held" && !f.observations.length && f.supportedValue === undefined));
});

test("a newer observation of depth leaves width and height tied to their own source date", () => {
  const store = datedStore();
  const id = store.findIdentifier("GTIN", master.gtin)!.Id;
  const prior = { ...master, observedOn: "2026-12-01" };
  const depthOnly = { ...master, id: "later-depth-only", claims: master.claims.filter(c => c.attribute === depth) };
  const rows = productEvidence(store, id, undefined, [prior, depthOnly]).fields;
  for (const row of rows) {
    assert.equal(row.status, "supported");
    assert.deepEqual(row.observations.map(o => o.evidenceId), [row.attribute === depth ? depthOnly.id : prior.id]);
  }
});

test("offline replay dates saved fixtures at the catalog date and newly submitted claims at the current date", () => {
  const store = new Store(() => new Date("2027-04-15T12:00:00Z"));
  const id = store.findIdentifier("GTIN", master.gtin)!.Id;
  assert.equal(productEvidence(store, id, [depth], [master], "live").fields[0].status, "held");
  const offline = () => productEvidence(store, id, [depth], [master], "offline");
  assert.equal(offline().asOf, "2026-12-03");
  assert.equal(offline().fields[0].status, "supported");
  const submission = { ...master, id: "refreshed-supplier-row", observedOn: "2027-04-14" };
  store.submittedEvidence.set(submission.id, submission);
  const confirmed = offline().fields[0];
  assert.equal(confirmed.status, "supported");
  assert.deepEqual(confirmed.observations.map(o => [o.observedOn, o.freshnessAsOf]), [["2027-04-14", "2027-04-15"]]);
  store.submittedEvidence.set(submission.id, { ...submission, observedOn: "2026-12-04" });
  assert.equal(offline().fields[0].status, "held");
});
