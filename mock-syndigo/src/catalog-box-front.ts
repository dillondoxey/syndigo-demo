import { createHash } from "node:crypto";
import { load } from "cheerio";
import { isObject, normalizeGtin } from "./model.js";
import { freshObservation, trustedCard, trustedClaim, type EvidenceCard, type FieldClaim } from "./catalog-evidence.js";
import type { Store } from "./store.js";
import type { SourceReader } from "./catalog-source-reader.js";

const gs1 = "https://ref.gs1.org/standards/ppm/";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sha256 = (value: string) => /^[a-f0-9]{64}$/.test(value);

function approvedPhoto(url: string, issuer: string) {
  try {
    const photo = new URL(url);
    if (photo.href !== url || photo.protocol !== "https:" || photo.port || photo.username || photo.password || photo.hash) return false;
    if (issuer === "Ravensburger") return photo.hostname === "ravensburger.cloud" &&
      /^\/images\/produktseiten\/\d+x\d+\/[\w.-]+\.(webp|jpg|png)$/i.test(photo.pathname) && !photo.search;
    // Scope Shopify CDN access to the approved retailer's own media directory.
    return issuer === "Maziply Toys" && photo.hostname === "cdn.shopify.com" &&
      /^\/s\/files\/1\/0863\/0758\/files\/[\w.-]+\.(webp|jpg|png)$/i.test(photo.pathname) && /^\?v=\d+$/.test(photo.search);
  } catch { return false; }
}

function boxMeasure(cards: EvidenceCard[], gtin: string, sourceUrl: string, attribute: string) {
  if (attribute !== "Package Height" && attribute !== "Package Depth") return;
  const candidates = cards.filter(c => c.gtin === gtin && c.boxSpecification?.defaultFront?.sourceUrl === sourceUrl);
  if (candidates.length !== 1) return;
  const manufacturer = candidates[0], box = manufacturer.boxSpecification!, front = box.defaultFront!;
  if (!trustedCard(manufacturer) || manufacturer.kind !== "manufacturer-snapshot" || !manufacturer.mpn ||
      manufacturer.market !== "US" || manufacturer.packageType !== "BaseUnit" || manufacturer.identityUrl !== box.frontImageUrl ||
      box.orientation !== "unlabeled" || box.unit !== "cm" || front.geometry !== "square-upright-branded-front" ||
      front.retailer !== "Maziply Toys" || !/^https:\/\/www\.maziply\.com\/products\/[\w-]+\.js$/.test(sourceUrl) ||
      !manufacturer.supportingUrls?.includes(sourceUrl.slice(0, -3)) || !approvedPhoto(box.frontImageUrl, manufacturer.issuer) ||
      !approvedPhoto(front.retailFrontUrl, front.retailer) || !sha256(front.manufacturerFrontSha256) || !sha256(front.retailFrontSha256) ||
      !manufacturer.identityEvidence?.match(/\b\d{12,14}\b/g)?.some(id => normalizeGtin(id) === gtin)) return;
  if (hash(box.dimensions) !== front.dimensionsSha256 || box.dimensions.length !== 3 || !box.dimensions.every(side => Number.isFinite(side) && side > 0)) return;
  const widthClaims = manufacturer.claims.filter(c => c.attribute === "Package Width");
  if (widthClaims.length !== 1 || !trustedClaim(manufacturer, widthClaims[0])) return;
  const width = widthClaims[0].value;
  if (!isObject(width) || width.UOM !== box.unit || typeof width.Value !== "number" ||
      box.dimensions.filter(side => side === width.Value).length !== 2) return;
  const remaining = box.dimensions.find(side => side !== width.Value);
  if (!remaining || remaining >= width.Value) return;
  return { manufacturer, box, front, value: { Value: attribute === "Package Height" ? width.Value : remaining, UOM: box.unit } };
}

export function matchesBoxFront(card: EvidenceCard, claim: FieldClaim, cards: EvidenceCard[]) {
  if (!card.boxFront || !card.sourceUrl) return false;
  const spec = boxMeasure(cards, card.gtin, card.sourceUrl, claim.attribute);
  return !!spec && card.kind === "retailer-snapshot" && card.issuer === spec.front.retailer && card.mpn === spec.manufacturer.mpn &&
    card.market === "US" && card.boxFront.manufacturerPhotoSha256 === spec.front.manufacturerFrontSha256 &&
    card.boxFront.merchantPhotoSha256 === spec.front.retailFrontSha256 && card.boxFront.manufacturerCardId === spec.manufacturer.id &&
    [spec.box.frontImageUrl, spec.front.retailFrontUrl, gs1].every(url => card.supportingUrls?.includes(url)) &&
    card.identityUrl === spec.manufacturer.sourceUrl && card.observedOn <= spec.manufacturer.observedOn &&
    isObject(claim.value) && spec.value.Value === claim.value.Value && spec.value.UOM === claim.value.UOM;
}

export async function readBoxFront(gtin: string, attribute: string, sourceUrl: string, read: SourceReader, cards: EvidenceCard[], current = new Date().toISOString().slice(0, 10)): Promise<EvidenceCard> {
  const spec = boxMeasure(cards, gtin, sourceUrl, attribute);
  if (!spec) throw Error("No reviewed manufacturer box specification and width match this exact item and field.");
  const { manufacturer: publisher, box, front } = spec;
  if (!freshObservation(publisher.observedOn, current)) throw Error("The manufacturer box specification needs a fresh observation.");
  const listing = await read(sourceUrl);
  if (!["text/javascript", "application/javascript", "application/json"].includes(listing.mediaType)) throw Error("Unexpected format for the retailer product listing.");
  const item: unknown = JSON.parse(listing.body);
  if (!isObject(item) || item.vendor !== publisher.issuer || item.handle !== new URL(sourceUrl).pathname.slice(10, -3) ||
      !Array.isArray(item.variants) || item.variants.length !== 1 || !isObject(item.variants[0]) ||
      typeof item.variants[0].barcode !== "string" || !/^\d{12,14}$/.test(item.variants[0].barcode) || normalizeGtin(item.variants[0].barcode) !== gtin ||
      item.variants[0].sku !== front.retailSku || item.variants[0].requires_shipping !== true ||
      !Array.isArray(item.media) || typeof item.description !== "string") throw Error("The retailer listing failed the single physical variant, barcode or model check.");
  const barcode = item.variants[0].barcode;
  const $ = load(item.description);
  const details = $("li").map((_i, el) => $(el).text().trim()).get();
  function unique(prefix: string, value: string) {
    const rows = details.filter(row => row.startsWith(prefix));
    return rows.length === 1 && rows[0] === prefix + value;
  }
  if (!unique("UPC: ", barcode) || !unique("Item Number (MPN): ", publisher.mpn!) ||
      !unique("Packaging Size: ", front.retailPackagingSize)) throw Error("The independent boxed specification changed or no longer matches this variant.");
  const fronts = item.media.filter(m => isObject(m) && typeof m.alt === "string" && /^Front of .*package\b/i.test(m.alt));
  if (fronts.length !== 1 || fronts[0].media_type !== "image" || fronts[0].src !== front.retailFrontUrl || fronts[0].alt !== front.retailFrontAlt)
    throw Error("The exact product lacks the reviewed, explicitly labeled package front.");
  const [brandPhoto, retailPhoto] = await Promise.all([read(box.frontImageUrl), read(front.retailFrontUrl)]);
  if (brandPhoto.sha256 !== front.manufacturerFrontSha256 || retailPhoto.sha256 !== front.retailFrontSha256)
    throw Error("A package front changed. Reconcile the new artwork and manufacturer box before assigning axes.");
  const axis = attribute === "Package Height" ? "height" : "depth";
  const fact = publisher.issuer + " lists Box size " + box.dimensions.join(" × ") + " " + box.unit + ". The US retailer identifies the same square branded face as the front. " +
    "Under GS1 §§4.2–4.3 the two equal edges are width and height, and the shorter edge is depth. " +
    "Retail listing orientation: " + front.retailPackagingSize + ". Manufacturer box " + axis + " is " + spec.value.Value + " " + box.unit + ".";
  const card: EvidenceCard = { id: "", simulated: false, kind: "retailer-snapshot", issuer: front.retailer, observedOn: publisher.observedOn,
    gtin, productType: publisher.productType, productName: publisher.productName, mpn: publisher.mpn, packageType: "BaseUnit", market: "US",
    sourceUrl, identityUrl: publisher.sourceUrl, supportingUrls: [box.frontImageUrl, front.retailFrontUrl, gs1],
    identityEvidence: "US retailer variant barcode " + barcode + ", MPN " + publisher.mpn + ", labeled package front verified " + current + ".",
    boxFront: { manufacturerCardId: publisher.id, manufacturerPhotoSha256: front.manufacturerFrontSha256, merchantPhotoSha256: front.retailFrontSha256 },
    facts: fact, claims: [{ attribute, expectedOldValue: null, fillOnly: true, value: spec.value, sourceFact: fact,
      measurement: { axis, scope: "consumer-package", unit: box.unit } }] };
  card.id = "front-" + hash(card).slice(0, 24);
  return card;
}


// Keep past report links readable while withdrawing a failed verification from future runs.
export function withdrawBoxFront(store: Store, gtin: string, sourceUrl: string) {
  for (const [id, card] of store.submittedEvidence) {
    if (card.boxFront && card.gtin === gtin && card.sourceUrl === sourceUrl) {
      store.researchedEvidence.set(id, card);
      store.submittedEvidence.delete(id);
    }
  }
}
