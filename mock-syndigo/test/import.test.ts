import assert from "node:assert/strict";
import test from "node:test";
import { recipientBy } from "../src/dq.js";
import { importProducts } from "../src/import.js";
import { ApiError, getValue, taxonomy, type Product } from "../src/model.js";
import { Store } from "../src/store.js";

const body = (...rows: unknown[]) => ({ ProductImportData: { ProductsToImport: rows }, ErrorMode: "Fail" });
const field = (Name: string, value: unknown, locale = "") => ({ Name, ValuesByLocale: { [locale]: value } });
const row = (product: Product, ...Values: unknown[]) => ({
  ImportMode: "Update", ProductIdentifierProperty: "GTIN", ProductIdentifierValue: product.Identifiers.GTIN, Values,
});
const state = (store: Store) => structuredClone({
  products: store.products, assets: store.assets, history: store.history, proposals: store.proposals, publications: store.publications,
});
function rejects(run: () => unknown, status: number, ...attributes: string[]) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, status);
    for (const attribute of attributes) assert.ok(error.errors.some(e => e.Attribute === attribute), attribute);
    return true;
  });
}

test("malformed envelopes and incomplete rows produce field-level errors", () => {
  const store = new Store();
  const [p] = store.products.values();
  for (const invalid of [null, {}, body()]) rejects(() => importProducts(store, invalid, true), 400, "ProductsToImport");
  rejects(() => importProducts(store, body(row(p)), true), 422, "Values");
  rejects(() => importProducts(store, body({ ...row(p), ImportMode: "Delete" }), true), 422, "ImportMode");
  rejects(() => importProducts(store, body({ ...row(p), ProductIdentifierProperty: "Product Name" }), true),
    422, "ProductIdentifierProperty");
});

test("dry run and commit agree on each locale, while retries preserve history and timestamps", () => {
  const store = new Store();
  const [p] = store.products.values();
  const previous = getValue(p, "Short Description");
  const request = body({
    ...row(p),
    ProductIdentifierProperty: "UPC", ProductIdentifierValue: p.Identifiers.GTIN.slice(2),
    Values: [{ Name: "Short Description", ValuesByLocale: { "": "English copy", "fr-CA": "Texte français" } }],
  });
  const initial = state(store);
  const events: string[] = [];
  store.events.on("message", name => events.push(name));
  const preview = importProducts(store, request, true);
  assert.deepEqual(state(store), initial);
  assert.deepEqual(events, []);
  assert.deepEqual(preview.Products[0].Changes, [
    { Attribute: "Short Description", Locale: "en-US", OldValue: previous, NewValue: "English copy" },
    { Attribute: "Short Description", Locale: "fr-CA", OldValue: null, NewValue: "Texte français" },
  ]);
  assert.deepEqual(importProducts(store, request, false).Products, preview.Products);
  assert.deepEqual(events, ["product.updated"]);
  assert.equal(getValue(p, "Short Description"), previous);
  assert.equal(getValue(store.product(p.Id), "Short Description"), "English copy");
  const committed = state(store);
  assert.deepEqual(importProducts(store, request, false).Products[0].Changes, []);
  assert.deepEqual(state(store), committed);
  assert.equal(events.length, 1);
});

test("validation failures roll back valid rows and report invalid fields together", () => {
  const store = new Store();
  const [p, q] = store.products.values();
  const initial = state(store);
  let events = 0;
  store.events.on("message", () => events++);
  const request = body(
    row(p, field("Short Description", "A valid change")),
    row(q, field("Unknown alias", "x"), field("Product Status", "Undetermined"), field("Batteries Required", "true"),
      field("Manufacturer", "A manufacturer", "de-DE"), field("Back Image", q.Id), field("Package Width", { Value: 2, UOM: "lb" })),
  );
  for (const whatIf of [true, false]) {
    rejects(() => importProducts(store, request, whatIf), 422,
      "Unknown alias", "Product Status", "Batteries Required", "Manufacturer", "Back Image", "Package Width");
    assert.deepEqual(state(store), initial);
    assert.equal(events, 0);
  }
});

test("staged lookup implements Create, Update and CreateOrUpdate in a shared namespace", () => {
  const store = new Store();
  const [original] = store.products.values();
  store.products.delete(original.Id);
  const create = { ...row(original, field("Product Name", "First name")), ImportMode: "Create" };
  const update = { ...row(original, field("Product Name", "Final name")), ImportMode: "CreateOrUpdate" };
  const initial = state(store);
  rejects(() => importProducts(store, body(row(original, field("Brand", "x"))), false), 422, "GTIN");
  rejects(() => importProducts(store, body(create, { ...create, ProductIdentifierValue: original.Identifiers.GTIN.slice(2) }), false),
    422, "GTIN");
  assert.deepEqual(state(store), initial);
  const result = importProducts(store, body(create, update), false);
  assert.equal(result.Products.length, 1);
  assert.equal(result.Products[0].Created, true);
  const created = store.product(result.Products[0].ProductId);
  assert.equal(getValue(created, "Product Name"), "Final name");
  assert.equal(getValue(created, "GTIN"), original.Identifiers.GTIN);
  const existing = importProducts(store, body(update), false).Products[0];
  assert.equal(existing.Created, false);
  assert.equal(existing.ProductId, created.Id);
  assert.deepEqual(existing.Changes, []);
  store.products.delete(created.Id);
  assert.equal(importProducts(store, body(update), false).Products[0].Created, true);
});

test("GTIN collisions and contradictory identifiers cannot change products", () => {
  const store = new Store();
  const [p, q] = store.products.values();
  const initial = state(store);
  rejects(() => importProducts(store, body(row(p, field("GTIN", q.Identifiers.GTIN))), false), 422, "GTIN");
  rejects(() => importProducts(store, body(row(p, field("GTIN", "invalid"))), false), 422, "GTIN");
  assert.deepEqual(state(store), initial);
  store.products.delete(q.Id);
  rejects(() => importProducts(store, body({ ...row(q, field("GTIN", p.Identifiers.GTIN)), ImportMode: "Create" }), false),
    422, "GTIN");
  assert.equal(store.products.has(q.Id), false);
});

test("imports replace taxonomy, add recipient aliases, preserve asset roles and store independent values", () => {
  const store = new Store();
  const [p] = store.products.values();
  p.LinkedRecipients = [recipientBy("internal").Id];
  const oldPrimary = p.Assets.find(a => a.Role === "Primary Image")!;
  const width = { Value: 9, UOM: "in" };
  const request = {
    ...row(p, field("Package Width", width), field("Back Image", oldPrimary.AssetId)),
    TaxonomyNodes: [taxonomy[0].Id], RecipientsToLink: ["marketplace", "Marketplace Partner"], PackageType: "Case",
  };
  const initial = state(store);
  rejects(() => importProducts(store, body({ ...request, TaxonomyNodes: [p.Id] }), false), 422, "TaxonomyNodes");
  rejects(() => importProducts(store, body({ ...request, RecipientsToLink: ["unknown recipient"] }), false), 422, "RecipientsToLink");
  assert.deepEqual(state(store), initial);
  const result = importProducts(store, body(request), false);
  const actual = store.product(p.Id);
  assert.equal(actual.PackageType, "Case");
  assert.deepEqual(actual.TaxonomyNodes, [taxonomy[0].Id]);
  assert.deepEqual(actual.LinkedRecipients, [recipientBy("internal").Id, recipientBy("marketplace").Id]);
  for (const role of ["Primary Image", "Back Image"]) {
    assert.equal(actual.Assets.find(a => a.Role === role)?.SourceUrl, oldPrimary.SourceUrl);
    assert.equal(getValue(actual, role), oldPrimary.AssetId);
  }
  assert.deepEqual(result.Products[0].Changes.find(d => d.Attribute === "LinkedRecipients")?.OldValue, p.LinkedRecipients);
  assert.deepEqual(store.assets.get(oldPrimary.AssetId), initial.assets.get(oldPrimary.AssetId));
  width.Value = 100;
  assert.deepEqual(getValue(actual, "Package Width"), { Value: 9, UOM: "in" });
});

test("an inline review compares each approved locale at preview and commit and never overwrites another editor", () => {
  const store = new Store();
  const [p, other] = store.products.values();
  const name = "Short Description", old = getValue(p, name);
  const reviewed = body(
    row(other, field("Brand", "Independent row")),
    row(p, { Name: name, ValuesByLocale: { "en-US": "Reviewed", "fr-CA": "Révisé" },
      ExpectedValuesByLocale: { "en-US": old, "fr-CA": null } }),
  );
  const preview = importProducts(store, reviewed, true);
  assert.ok(preview.Valid);
  importProducts(store, body(row(p, field(name, "Someone else's edit", "en-US"))), false);
  const current = state(store);
  for (const dryRun of [true, false]) rejects(() => importProducts(store, reviewed, dryRun), 409, name);
  assert.deepEqual(state(store), current);
  const partial = { ...field(name, "English", "en-US"), ExpectedValuesByLocale: { "fr-CA": null } };
  rejects(() => importProducts(store, body(row(p, partial)), false), 422, name);
  const differentLocale = { ...field(name, "Révisé", "fr-CA"), ExpectedValuesByLocale: { "fr-CA": null } };
  assert.equal(importProducts(store, body(row(p, differentLocale)), false).Products[0].Changes.length, 1);
  assert.equal(getValue(store.product(p.Id), name), "Someone else's edit");
});

test("existing identifiers are immutable and the all-zero GTIN is invalid", () => {
  const store = new Store();
  const [p, q] = store.products.values();
  store.products.delete(q.Id);
  for (const dryRun of [true, false]) {
    for (const [name, value] of [["GTIN", q.Identifiers.GTIN], ["Manufacturer Part Number", "Different model"]]) {
      rejects(() => importProducts(store, body(row(p, field(name, value))), dryRun), 422, name);
    }
    for (const identifier of ["00000000", "00000000000000"]) {
      rejects(() => importProducts(store, body({ ...row(p, field("Brand", "Example")), ImportMode: "Create", ProductIdentifierValue: identifier }), dryRun), 422, "GTIN");
    }
    assert.deepEqual(importProducts(store, body(row(p, field("GTIN", p.Identifiers.GTIN.slice(2)))), dryRun).Products[0].Changes, []);
  }
});
