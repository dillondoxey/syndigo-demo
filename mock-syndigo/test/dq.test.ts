import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { recipientBy, recipients, scoreProduct } from "../src/dq.js";
import { ApiError, attributes, readSeed, type Product, type Value } from "../src/model.js";

const products = readSeed<Product[]>("products.json");
const internal = recipientBy("Level Up Online Store");
const marketplace = recipientBy("Marketplace Partner");
const heroGtin = "00814743016934";
const hobbyControl = "00814743019430";
const gameControl = "00045496905576";
const consoleGtin = "00045496885816";

function productBy(gtin: string): Product {
  const product = products.find(product => product.Identifiers.GTIN === gtin);
  assert.ok(product, gtin);
  return structuredClone(product);
}

function remove(product: Product, attribute: string) {
  product.Values = product.Values.filter(field => field.Name !== attribute);
}

function set(product: Product, name: string, value: Value) {
  const attribute = attributes.find(attribute => attribute.Name === name);
  assert.ok(attribute, name);
  remove(product, name);
  product.Values.push({
    AttributeId: attribute.Id,
    Name: name,
    ValuesByLocale: { [attribute.Localized ? "en-US" : ""]: value },
  });
}

test("recipient lookups support linked party IDs, requirement set IDs and names", () => {
  assert.equal(recipients.length, 2);
  assert.deepEqual(productBy(heroGtin).LinkedRecipients, [internal.Id, marketplace.Id]);
  for (const recipient of recipients) {
    assert.equal(recipientBy(recipient.RequirementSetId), recipient);
    assert.equal(recipientBy(recipient.Name.toUpperCase()), recipient);
    assert.equal(recipientBy(recipient.Id), recipient);
  }
  assert.equal(recipientBy(" marketplace "), marketplace);
  assert.throws(() => recipientBy("unknown"), (e: unknown) => e instanceof ApiError && e.status === 404);
});

test("all six clean controls satisfy both recipients", () => {
  for (const gtin of [hobbyControl, "00814743018983", "00814743013896", "05060282511316", "00814743018167", gameControl]) {
    for (const recipient of recipients) {
      assert.deepEqual(scoreProduct(productBy(gtin), recipient), {
        Score: 1, CriticalCount: 0, WarningCount: 0, Issues: [],
      }, gtin);
    }
  }
});

const commonFields = [
  "Product Name", "Brand", "Short Description", "Long Description",
  "Feature Bullet 1", "Feature Bullet 2", "Feature Bullet 3", "Primary Image", "MSRP (USD)", "Product Status",
];
const logistics = ["Package Height", "Package Width", "Package Depth", "Package Weight", "Country of Origin"];
const batteryFields = ["Batteries Required", "Batteries Included", "Battery Type", "Battery Quantity"];
for (const field of [...commonFields, "ESRB Rating", "Minimum Age (years)", ...logistics, "Choking Hazard Warning", ...batteryFields]) {
  test(`removing ${field} yields exactly the applicable recipient issues`, () => {
    const gtin = batteryFields.includes(field) ? consoleGtin : field === "ESRB Rating" ? gameControl : hobbyControl;
    const product = productBy(gtin);
    remove(product, field);
    const internalRequired = commonFields.includes(field) || ["ESRB Rating", "Minimum Age (years)"].includes(field);
    const marketplaceIssues = scoreProduct(product, marketplace).Issues;
    assert.deepEqual(marketplaceIssues.map(issue => issue.Attribute), [field]);
    assert.deepEqual(scoreProduct(product, internal).Issues.map(issue => issue.Attribute), internalRequired ? [field] : []);
    if ([...batteryFields, "ESRB Rating", "Minimum Age (years)", "Choking Hazard Warning"].includes(field)) {
      assert.equal(marketplaceIssues[0].Severity, "Critical");
    }
  });
}

test("the gallery counts distinct images and excludes non-image assets", () => {
  const product = productBy(hobbyControl);
  const [first, second, third] = product.Assets;
  product.Assets = [first, second, { ...first, AssetId: randomUUID() }, { ...third, Role: "Manual/Instructions PDF" }];
  assert.deepEqual(scoreProduct(product, marketplace).Issues.map(issue => issue.Attribute), ["Images"]);
  assert.equal(scoreProduct(product, internal).Score, 1);
  product.Assets.push({ ...third, Role: "Screenshot" });
  assert.equal(scoreProduct(product, marketplace).Score, 1);
});

test("age boundary and product classification determine which safety rules apply", () => {
  const product = productBy(hobbyControl);
  remove(product, "Choking Hazard Warning");
  for (const age of [0, 13, 14]) {
    set(product, "Minimum Age (years)", age);
    assert.deepEqual(scoreProduct(product, marketplace).Issues.map(issue => issue.Attribute),
      age < 14 ? ["Choking Hazard Warning"] : []);
  }
  remove(product, "Product Type");
  remove(product, "Minimum Age (years)");
  assert.deepEqual(scoreProduct(product, marketplace).Issues.map(issue => issue.Attribute), ["Minimum Age (years)"]);
  product.TaxonomyNodes = [];
  assert.equal(scoreProduct(product, marketplace).Score, 1);
  set(product, "Product Type", "Toy");
  assert.deepEqual(scoreProduct(product, marketplace).Issues.map(issue => issue.Attribute), ["Minimum Age (years)"]);
  set(product, "Product Type", "Electronics");
  assert.deepEqual(scoreProduct(product, marketplace).Issues.map(issue => issue.Attribute), batteryFields.slice(1));
});

test("empty and placeholder values fail while false and zero count as supplied", () => {
  const product = productBy(consoleGtin);
  set(product, "Batteries Included", false);
  set(product, "Battery Quantity", 0);
  assert.equal(scoreProduct(product, marketplace).Score, 1);
  set(product, "Short Description", "  ");
  set(product, "Long Description", "tBd");
  const score = scoreProduct(product, marketplace);
  assert.deepEqual(score.Issues.map(issue => issue.Attribute), ["Short Description", "Long Description"]);
  assert.equal(score.WarningCount, 1);
  assert.equal(score.CriticalCount, 1);
});

test("seeded compliance gaps include the RC battery fields and the game's ESRB rating", () => {
  const robot = scoreProduct(productBy("00810172680975"), marketplace);
  assert.deepEqual(robot.Issues.filter(issue => batteryFields.includes(issue.Attribute)).map(issue => issue.Attribute), batteryFields);
  assert.ok(robot.CriticalCount >= 4);
  assert.ok(scoreProduct(productBy("00045496590475"), marketplace).Issues.some(issue => issue.Attribute === "ESRB Rating" && issue.Severity === "Critical"));
});

test("seven approved hero corrections clear critical issues while rejected package depth stays missing", () => {
  const product = productBy(heroGtin);
  const truth = readSeed<{ gtin: string; fields: Record<string, Value> }[]>("ground_truth.json")
    .find(row => row.gtin === heroGtin);
  assert.ok(truth);
  const before = scoreProduct(product, marketplace);
  // 15 of 28 applicable weight units pass. Both missing image roles map to one gallery rule.
  assert.equal(before.Score, 0.54);
  assert.equal(before.CriticalCount, 3);
  assert.equal(before.WarningCount, 4);
  for (const name of ["Choking Hazard Warning", "Long Description", "Feature Bullet 1", "Feature Bullet 2", "Feature Bullet 3"]) {
    set(product, name, truth.fields[name]);
  }
  for (const role of ["Back Image", "Assembled Model Image"]) {
    const source: Value = truth.fields[role];
    assert.ok(typeof source === "string");
    const assetId = randomUUID();
    product.Assets.push({ ...product.Assets[0], AssetId: assetId, Role: role, SourceUrl: source });
    set(product, role, assetId);
  }
  const after = scoreProduct(product, marketplace);
  assert.equal(after.Score, 0.96); // 27 of 28 weight units pass.
  assert.equal(after.CriticalCount, 0);
  assert.equal(after.WarningCount, 1);
  assert.deepEqual(after.Issues.map(issue => issue.Attribute), ["Package Depth"]);
});

test("Marketplace requests battery type and count until a battery-free selling unit is confirmed", () => {
  const headset = productBy("00840454402179");
  const details = () => scoreProduct(headset, marketplace).Issues
    .filter(({ Attribute }) => Attribute === "Battery Type" || Attribute === "Battery Quantity")
    .map(({ Attribute }) => Attribute);
  assert.deepEqual(details(), ["Battery Type", "Battery Quantity"]);
  set(headset, "Batteries Required", false);
  assert.deepEqual(details(), ["Battery Type", "Battery Quantity"]);
  set(headset, "Batteries Included", false);
  assert.deepEqual(details(), []);
  set(headset, "Batteries Included", true);
  assert.deepEqual(details(), ["Battery Type", "Battery Quantity"]);
});
