import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { matchesBoxFront, readBoxFront } from "../src/catalog-box-front.js";
import { supplierEvidence, type EvidenceCard } from "../src/catalog-evidence.js";
import { submitSource, type SourceReader } from "../src/catalog-source-intake.js";
import { runCatalog } from "../src/catalog-run.js";
import { Store } from "../src/store.js";
import { maziplyTrove, readTroveFixture, troveItem, troveMerchantImage } from "./fixtures/trove-source.js";

const publisher = supplierEvidence.find(c => c.boxSpecification?.defaultFront?.sourceUrl === maziplyTrove)!;
const atReview = () => new Date(publisher.observedOn + "T12:00:00Z");
const height = "Package Height", depth = "Package Depth";
const request = { gtin: publisher.gtin, attribute: height, sourceUrl: maziplyTrove };

test("a dated manufacturer box specification is usable through day 90", async () => {
  const afterDays = (n: number) => new Date(atReview().valueOf() + n * 86_400_000).toISOString().slice(0, 10);
  const read = (n: number) => readBoxFront(publisher.gtin, height, maziplyTrove, readTroveFixture, [publisher], afterDays(n));
  assert.equal((await read(90)).gtin, publisher.gtin);
  await assert.rejects(read(91), /fresh observation/);
});

test("submitted front plus independently reviewed manufacturer dimensions fills exactly the two held package axes", async () => {
  const store = new Store(atReview);
  runCatalog(store);
  for (const attribute of [height, depth]) assert.equal((await submitSource(store, { ...request, attribute }, readTroveFixture)).status, "accepted");
  const report = runCatalog(store);
  assert.deepEqual(report.applied.map(r => [r.attribute, r.newValue, r.verified]), [
    [height, { Value: 15.7, UOM: "cm" }, true], [depth, { Value: 10.2, UOM: "cm" }, true]]);
  assert.ok(report.applied.every(r => r.evidence.includes(maziplyTrove) && r.evidence.includes(publisher.sourceUrl!) &&
    r.evidence.includes(publisher.boxSpecification!.frontImageUrl) && r.evidence.includes(troveMerchantImage)));
  assert.equal(runCatalog(store).applied.length, 0);
});

test("substituted pictures, inconsistent variants, duplicate views or changed dimensions cannot authorize an axis", async () => {
  const changed = (data: unknown): SourceReader => async url => url === maziplyTrove
    ? { body: JSON.stringify(data), mediaType: "application/json" } : readTroveFixture(url);
  const badHash: SourceReader = async url => ({ ...await readTroveFixture(url), sha256: "0".repeat(64) });
  for (const read of [badHash, changed({ ...troveItem, media: [troveItem.media[0], troveItem.media[0]] }),
      changed({ ...troveItem, media: [{ ...troveItem.media[0], alt: "Rear of the box" }] }),
      changed({ ...troveItem, variants: [{ ...troveItem.variants[0], barcode: "4050368981776" }] }),
      changed({ ...troveItem, description: troveItem.description.replace("6.25", "4.25") }),
      changed({ ...troveItem, media: [{ ...troveItem.media[0], src: "https://unrelated.example/front.jpg" }] })])
    await assert.rejects(readBoxFront(publisher.gtin, height, maziplyTrove, read, [publisher], publisher.observedOn));
  const box = structuredClone(publisher);
  box.boxSpecification!.dimensions[2] = 100;
  await assert.rejects(readBoxFront(publisher.gtin, depth, maziplyTrove, readTroveFixture, [box], publisher.observedOn));
  const holder = await readBoxFront(publisher.gtin, height, maziplyTrove, readTroveFixture, [publisher], publisher.observedOn);
  assert.equal(matchesBoxFront(holder, holder.claims[0], []), false);
  assert.equal(matchesBoxFront(holder, holder.claims[0], [box]), false);
  assert.equal(matchesBoxFront(holder, { ...holder.claims[0], value: { Value: 10.2, UOM: "cm" } }, [publisher]), false);
  const store = new Store(atReview);
  await submitSource(store, request, readTroveFixture);
  const held = await submitSource(store, request, badHash);
  assert.equal(held.status, "held");
  assert.equal(store.submittedEvidence.size, 0);
  assert.equal(runCatalog(store).applied.filter(r => r.gtin === publisher.gtin && r.attribute === height).length, 0);
});

test("a conflicting catalog width prevents both derived writes", async () => {
  const store = new Store(atReview);
  runCatalog(store);
  for (const attribute of [height, depth]) await submitSource(store, { ...request, attribute }, readTroveFixture);
  const p = store.findIdentifier("GTIN", publisher.gtin)!;
  p.Values.find(field => field.Name === "Package Width")!.ValuesByLocale[""] = { Value: 17, UOM: "cm" };
  const report = runCatalog(store);
  for (const axis of [height, depth]) assert.ok(report.needsReview.find(r => r.gtin === publisher.gtin && r.attribute === axis)?.gates.includes("source-conflict"));
});

test("a second reviewed selling unit can use its own SKU, listing, media and measured edges", async () => {
  const other: EvidenceCard = structuredClone(publisher);
  other.gtin = "04050368981776";
  other.id = "test-only-independent-box";
  other.mpn = "11098177";
  other.identityEvidence = "Exact US base unit 4050368981776, model 11098177.";
  other.productName = "Test-only square-front carton";
  const spec = other.boxSpecification!, front = spec.defaultFront!;
  const previous = front.sourceUrl;
  front.sourceUrl = "https://www.maziply.com/products/test-only-square-front.js";
  other.supportingUrls = [front.sourceUrl.slice(0, -3)];
  other.sourceUrl = "https://www.ravensburger.us/en-US/pdp/11098177";
  other.identityUrl = spec.frontImageUrl = "https://ravensburger.cloud/images/produktseiten/1200x1200/11098177.webp";
  front.retailFrontUrl = troveMerchantImage.replace("disney-lorcana-tcg-fabled-illumineers-trove", "test-only");
  front.retailFrontAlt = "Front of test-only square carton package";
  front.retailSku = "OTHER-MODEL-11098177";
  front.retailPackagingSize = "3 x 7 x 7 (H x W x L) Inches";
  spec.dimensions = [18, 7.5, 18];
  front.dimensionsSha256 = createHash("sha256").update(JSON.stringify(spec.dimensions)).digest("hex");
  front.manufacturerFrontSha256 = "2".repeat(64);
  front.retailFrontSha256 = "3".repeat(64);
  other.claims[0].value = { Value: 18, UOM: "cm" };
  const item = { ...troveItem, handle: "test-only-square-front", description: "<ul><li>UPC: 4050368981776</li><li>Item Number (MPN): 11098177</li><li>Packaging Size: " + front.retailPackagingSize + "</li></ul>",
    variants: [{ sku: front.retailSku, barcode: "4050368981776", requires_shipping: true }],
    media: [{ media_type: "image", src: front.retailFrontUrl, alt: front.retailFrontAlt }] };
  const read: SourceReader = async url => {
    assert.notEqual(url, previous);
    if (url === front.sourceUrl) return { body: JSON.stringify(item), mediaType: "application/json" };
    if (url === front.retailFrontUrl || url === spec.frontImageUrl) return { body: "", mediaType: "image/webp",
      sha256: url === front.retailFrontUrl ? front.retailFrontSha256 : front.manufacturerFrontSha256 };
    throw Error("Unexpected fixture request");
  };
  const card = await readBoxFront(other.gtin, depth, front.sourceUrl, read, [other], publisher.observedOn);
  assert.deepEqual(card.claims[0].value, { Value: 7.5, UOM: "cm" });
  assert.equal(matchesBoxFront(card, card.claims[0], [other]), true);
});
