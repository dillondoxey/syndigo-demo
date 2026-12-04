import assert from "node:assert/strict";
import test from "node:test";
import { runCatalog } from "../src/catalog-run.js";
import { supplierEvidence, trustedCard, trustedClaim, type EvidenceCard } from "../src/catalog-evidence.js";
import { attributes, getValue, readSeed, type Product, type Value } from "../src/model.js";
import { Store } from "../src/store.js";

function sourceFor(gtin: string, attribute: string, sources = supplierEvidence) {
  const card = sources.find(c => c.gtin === gtin && c.claims.some(claim => claim.attribute === attribute));
  assert.ok(card, "Missing test source for " + gtin + " / " + attribute);
  return card;
}

function setField(p: Product, attribute: string, value: Value, locale?: string) {
  const a = attributes.find(a => a.Name === attribute)!;
  let field = p.Values.find(f => f.Name === attribute);
  if (!field) {
    field = { Name: attribute, AttributeId: a.Id, ValuesByLocale: {} };
    p.Values.push(field);
  }
  field.ValuesByLocale[locale ?? (a.Localized ? "en-US" : "")] = value;
}

test("one pass applies only the reported fields and verifies them, including three retailer requests", () => {
  const store = new Store();
  const initial = structuredClone(store.products);
  const h = store.history.length;
  const result = runCatalog(store);
  assert.deepEqual(result.summary, {
    productsScanned: 24, productsChanged: 15, appliedCount: 45, verifiedCount: 45, needsReviewCount: 57, publishedCount: 0,
  });
  assert.equal(result.summary.productsChanged, new Set(result.applied.map(row => row.productId)).size);
  assert.equal(result.summary.appliedCount, result.applied.length);
  assert.equal(result.summary.verifiedCount, result.applied.length);
  assert.equal(result.summary.needsReviewCount, result.needsReview.length);
  assert.equal(result.summary.publishedCount, 0);
  assert.ok(supplierEvidence.every(c => trustedCard(c) && c.claims.every(claim => trustedClaim(c, claim))));
  assert.equal(result.coverage.publicSourceCards, supplierEvidence.length);
  assert.equal(result.coverage.productsWithExactPublicSource, 21);
  assert.equal(new Set(supplierEvidence.map(c => c.id)).size, supplierEvidence.length);
  assert.equal(result.coverage.productRecipientPairs, 48);
  assert.equal(result.coverage.feedbackRowsRead, 3);
  assert.equal(result.needsReview.filter(r => r.gates.includes("awaiting-recipient-acceptance")).length, 3);
  assert.equal(result.applied.filter(r => r.attribute === "MSRP (USD)" && r.verified).length, 2);
  assert.ok(result.needsReview.some(r => r.attribute === "Choking Hazard Warning" && r.gates.includes("field-authority")));
  assert.ok(result.applied.some(r => r.attribute === "Product Weight"));
  assert.ok(result.applied.some(r => r.attribute === "Platform"));
  assert.ok(result.applied.some(r => r.attribute === "Package Depth"));
  assert.ok(result.needsReview.some(r => r.attribute === "Product Status" && r.proposedValue === null && r.gates.includes("owner-confirmation")));
  assert.deepEqual(store.publications, []);
  assert.equal(store.proposals.size, 0);
  for (const p of store.products.values()) {
    const expected = initial.get(p.Id)!;
    const updates = result.applied.filter(a => a.productId === p.Id);
    for (const row of updates) {
      const prior = expected.Values.find(v => v.Name === row.attribute)?.ValuesByLocale[row.locale] ?? null;
      assert.deepEqual(row.oldValue, prior);
      setField(expected, row.attribute, row.newValue, row.locale);
      assert.equal(row.verified, true);
    }
    if (updates.length) {
      assert.equal(p.LastModifiedBy, "Catalog steward (demo policy)");
      expected.LastModifiedBy = p.LastModifiedBy;
      expected.LastModified = p.LastModified;
    }
    assert.deepEqual(p, expected);
  }
  assert.equal(store.history.length - h, result.applied.length);
  assert.ok(store.history.slice(h).every(row => row.CatalogRunId === result.runId && row.Confidence === 100 && !row.Approver && row.SourceUrl?.startsWith("https://")));
  assert.ok(store.feedback.every(f => f.Status === "Pending"));
  const again = runCatalog(store);
  assert.equal(again.applied.length, 0);
  assert.deepEqual(again.needsReview, result.needsReview);
  assert.equal(store.history.length - h, result.applied.length);
});

test("discovery and lossless remediation work on products outside the supplier sheets", () => {
  const store = new Store();
  const p = store.findIdentifier("GTIN", "00814743019430")!; // clean control, no supplied sheet
  const clean = getValue(p, "Short Description");
  setField(p, "Short Description", "  " + clean + " ");
  setField(p, "Feature Bullet 4", "  TBD ");
  setField(p, "Feature Bullet 5", "  <pre>retain this formatting</pre>  ");
  setField(p, "Product Type", "Hobby Paint Set");
  const result = runCatalog(store, []);
  const row = result.applied.find(r => r.productId === p.Id && r.attribute === "Short Description");
  assert.ok(row);
  assert.equal(row.newValue, clean);
  assert.match(row.basis, /live field/);
  assert.equal(result.needsReview.find(r => r.productId === p.Id && r.attribute === "Paint Type")?.gates[0], "missing-evidence");
  assert.ok(result.needsReview.some(r => r.productId === p.Id && r.attribute === "Feature Bullet 4" && r.reason.includes("placeholder")));
  assert.equal(getValue(store.product(p.Id), "Feature Bullet 5"), "  <pre>retain this formatting</pre>  ");
  // A new recipient message cannot be silently treated as an addressed request.
  setField(store.product(p.Id), "Search Keywords", "  verified wording  ");
  store.feedback.push({ ...store.feedback[0], Id: "new-message", ProductId: p.Id, Message: "Confirm suitability for outdoor use." });
  const next = runCatalog(store, []);
  assert.equal(next.applied.length, 0);
  assert.ok(next.needsReview.some(r => r.productId === p.Id && r.attribute === "Search Keywords" && r.gates.includes("recipient-feedback")));
});

test("source conflicts, identity mismatches, freshness and field preconditions override an otherwise eligible edit", () => {
  const store = new Store();
  const docs = structuredClone(supplierEvidence);
  const jafar = sourceFor("04050368985583", "Feature Bullet 1", docs);
  docs.push({ ...jafar, id: "conflicting-sheet", claims: [{ ...jafar.claims.find(c => c.attribute === "Feature Bullet 1")!, value: "10 packs." }] });
  sourceFor("04050368981776", "Feature Bullet 1", docs).observedOn = "2024-01-01";
  const tunic = store.findIdentifier("GTIN", "00850021028527")!;
  setField(tunic, "Manufacturer Part Number", "different-edition");
  const windbots = store.findIdentifier("GTIN", "00814743016934")!;
  setField(windbots, "Feature Bullet 1", "Updated independently.");
  // A reviewer may have restored the captured baseline after observation.
  store.history.push({ ...store.history[0], ProductId: windbots.Id, Attribute: "Feature Bullet 2",
    Locale: "en-US", OldValue: "Review draft", NewValue: null, Timestamp: "2026-12-03T20:00:00Z" });
  const result = runCatalog(store, docs);
  for (const [gtin, attr, gate] of [
    [jafar.gtin, "Feature Bullet 1", "source-conflict"], ["04050368981776", "Feature Bullet 1", "stale-evidence"],
    [tunic.Identifiers.GTIN, "Long Description", "identity-mismatch"], [windbots.Identifiers.GTIN, "Feature Bullet 1", "changed-value"],
    [windbots.Identifiers.GTIN, "Feature Bullet 2", "changed-value"],
  ]) {
    assert.ok(result.needsReview.find(r => r.gtin === gtin && r.attribute === attr)?.gates.includes(gate));
    assert.ok(!result.applied.some(r => r.gtin === gtin && r.attribute === attr));
  }
  assert.ok(result.applied.some(r => r.productId === windbots.Id && r.attribute === "Long Description"));
});

test("record authority and existing human field decisions survive a bulk run", () => {
  const store = new Store();
  const wind = sourceFor("00814743016934", "Feature Bullet 2");
  const fabled = sourceFor("04050368986030", "Search Keywords");
  const jafar = sourceFor("04050368985583", "Feature Bullet 1");
  const elsa = sourceFor("04050368981776", "Feature Bullet 1");
  const p = store.findIdentifier("GTIN", wind.gtin)!;
  const note = "Use retailer-specific copy instead";
  store.proposals.set("review", {
    proposalId: "review", productId: p.Id, gtin: wind.gtin, summary: "Existing review", status: "decided", createdAt: "2026-12-03",
    changes: [{ attribute: "Feature Bullet 2", locale: "en-US", oldValue: null, newValue: "Alternative copy.",
      approved: false, confidence: "high", rationale: "Editorial", sourceUrls: [], note }],
  });
  store.findIdentifier("GTIN", fabled.gtin)!.Archived = true;
  store.findIdentifier("GTIN", jafar.gtin)!.WorkflowStatus = "Locked";
  store.findIdentifier("GTIN", elsa.gtin)!.DataOwner = "supplier-owner";
  const result = runCatalog(store);
  assert.match(result.needsReview.find(r => r.productId === p.Id && r.attribute === "Feature Bullet 2")!.nextAction, /retailer-specific/);
  for (const doc of [fabled, jafar, elsa]) {
    assert.ok(result.needsReview.some(r => r.gtin === doc.gtin && r.gates.includes("record-permission")));
    assert.ok(!result.applied.some(r => r.gtin === doc.gtin));
  }
  assert.ok(result.applied.some(r => r.productId === p.Id && r.attribute === "Feature Bullet 3"));
});

test("supplier replacements must clear the field's prospective catalog checks before any write", () => {
  const store = new Store();
  const docs = structuredClone(supplierEvidence);
  const wind = sourceFor("00814743016934", "Long Description", docs);
  wind.claims.find(c => c.attribute === "Long Description")!.value = "TBD";
  wind.claims.find(c => c.attribute === "Feature Bullet 1")!.value = "Unknown";
  const headset = sourceFor("00840454402179", "Product Weight", docs);
  const headsetWeight = headset.claims.find(c => c.attribute === "Product Weight")!;
  headsetWeight.value = { Value: 8.04, UOM: "kg" };
  headsetWeight.measurement!.unit = "kg"; // valid units, heavier than the packaged item
  const result = runCatalog(store, docs);
  for (const [doc, attribute, expectedProblem] of [
    [wind, "Long Description", /placeholder/],
    [wind, "Feature Bullet 1", /placeholder/],
    [headset, "Product Weight", /weighs more than its packaged/],
  ] as const) {
    const row = result.needsReview.find(r => r.gtin === doc.gtin && r.attribute === attribute);
    assert.ok(row);
    assert.ok(row.gates.includes("candidate-quality"));
    assert.match(row.nextAction, expectedProblem);
    const product = store.findIdentifier("GTIN", doc.gtin)!;
    assert.deepEqual(getValue(product, attribute) ?? null, doc.claims.find(c => c.attribute === attribute)!.expectedOldValue);
    assert.ok(!store.history.some(h => h.CatalogRunId === result.runId && h.ProductId === product.Id && h.Attribute === attribute));
  }
  assert.ok(result.applied.some(r => r.gtin === wind.gtin && r.attribute === "Feature Bullet 2"));
  assert.equal(result.needsReview.filter(r => r.gates.includes("awaiting-recipient-acceptance")).length, 3);
});

test("public claims retain their exact source and scope, and synthetic fixtures cannot authorize writes", () => {
  const legacy = readSeed<EvidenceCard[]>("supplier-evidence.json");
  assert.equal(runCatalog(new Store(), legacy).applied.length, 0);
  const wind = sourceFor("00814743016934", "Package Depth");
  const depth = wind.claims.find(c => c.attribute === "Package Depth")!;
  const isolated = { ...wind, claims: [depth] };
  const obsolete = { ...isolated, simulated: true, sourceUrl: undefined, id: "obsolete" };
  const store = new Store();
  const applied = runCatalog(store, [obsolete, isolated]).applied;
  assert.equal(applied.length, 1);
  assert.equal(applied[0].evidence[0], wind.sourceUrl);
  assert.ok(!applied[0].evidence.includes("/mock/catalog-evidence/obsolete"));
  assert.equal(store.history.at(-1)?.SourceUrl, wind.sourceUrl);
  for (const card of [
    { ...isolated, sourceUrl: "https://unrelated.example/product" },
    { ...isolated, sourceUrl: wind.sourceUrl!.replace(".xlsx", "-other.xlsx") },
    { ...isolated, identityUrl: "https://unrelated.example/product" },
    { ...isolated, identityEvidence: "" },
    { ...isolated, claims: [{ ...depth, sourceFact: "" }] },
    { ...isolated, claims: [{ ...depth, measurement: undefined }] },
    ...[{ scope: "shipping-carton" }, { axis: "height" }, { unit: "mm" }].map(override =>
      ({ ...isolated, claims: [{ ...depth, measurement: { ...depth.measurement!, ...override } }] })),
  ]) {
    const result = runCatalog(new Store(), [card]);
    assert.equal(result.applied.length, 0);
    assert.ok(result.needsReview.find(r => r.gtin === wind.gtin && r.attribute === "Package Depth")?.gates.includes("source-authority"));
  }
  // A source checked for gap filling must respect equivalent units and surface
  // genuinely different populated measurements even when given a matching baseline.
  const measure = depth.value as { Value: number; UOM: string };
  assert.equal(measure.UOM, "in");
  for (const multiplier of [1, 2]) {
    const target = new Store();
    const current = { Value: measure.Value * 25.4 * multiplier, UOM: "mm" };
    setField(target.findIdentifier("GTIN", wind.gtin)!, "Package Depth", current);
    const report = runCatalog(target, [{ ...isolated, claims: [{ ...depth, expectedOldValue: current, fillOnly: true }] }]);
    assert.equal(report.applied.length, 0);
    const discrepancy = report.needsReview.find(r => r.gtin === wind.gtin && r.attribute === "Package Depth");
    if (multiplier === 1) assert.equal(discrepancy, undefined);
    else assert.ok(discrepancy?.gates.includes("changed-value"));
  }
  for (const invalid of ["2024-01-01", "not dated", "2026-11-31"]) {
    const result = runCatalog(new Store(), [{ ...isolated, observedOn: invalid }]);
    assert.ok(result.needsReview.find(r => r.gtin === wind.gtin && r.attribute === "Package Depth")?.gates.includes("stale-evidence"));
    assert.equal(result.applied.length, 0);
  }
});

test("only an exact manufacturer battery specification authorizes a battery edit", () => {
  const card = sourceFor("00810172680975", "Battery Quantity");
  const quantity = card.claims.find(c => c.attribute === "Battery Quantity")!;
  assert.equal(runCatalog(new Store(), [{ ...card, claims: [quantity] }]).applied.length, 1);
  const report = runCatalog(new Store(), [{ ...card, claims: [{ ...quantity, specification: undefined }] }]);
  assert.equal(report.applied.length, 0);
  const row = report.needsReview.find(r => r.gtin === card.gtin && r.attribute === "Battery Quantity");
  assert.ok(row);
  assert.ok(row.gates.includes("source-authority"));
  assert.ok(row.gates.includes("field-authority"));
});
