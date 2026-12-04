import { load } from "cheerio";
import type { EvidenceCard, Match } from "./catalog-evidence.js";
import { getValue, isObject, readSeed, type Product } from "./model.js";
import type { Store } from "./store.js";

interface GameCaseReview {
  title: string; platform: string; publisher: string; gtin: string; model: string; gameStopUrl: string;
  front: { observedOn: string; pageUrl: string; imageUrl: string; orientation: string; observation: string };
  package: { observedOn: string; url: string; version: string; edition: string; upc: string; catalogNumber: string; packageCm: number[] };
  retailUnit: { observedOn: string; url: string; upc: string; itemInches: number[] };
}
export const gameCaseReviews = readSeed<GameCaseReview[]>("game-case-sources.json");
export const caseFields = ["Package Width", "Package Height", "Package Depth"];
const normalizeModel = (value: string) => value.replace(/[^A-Z0-9]/g, "");
const numericSort = (a: number, b: number) => a - b;

function publisherUrl(raw: string, publisher: string) {
  const url = new URL(raw);
  return publisher === "Nintendo" && url.protocol === "https:" && !url.port &&
    (url.hostname === "nintendo.com" || url.hostname.endsWith(".nintendo.com"));
}

export function matchesGameCase(product: Product, study: GameCaseReview) {
  const platform = getValue(product, "Platform");
  const model = getValue(product, "Manufacturer Part Number");
  return product.Identifiers.GTIN === study.gtin && product.PackageType === "BaseUnit" &&
    getValue(product, "Product Type") === "Video Game" && getValue(product, "Product Name") === study.title &&
    getValue(product, "Manufacturer") === study.publisher && Array.isArray(platform) && platform.includes(study.platform) &&
    (!model || typeof model === "string" && normalizeModel(model) === study.model);
}

// The retail host puts different condition/SKU offers on adjacent URLs. Both the
// current structured Product and its active offer must describe this US physical copy.
function offerDimensions(html: string, study: GameCaseReview) {
  const $ = load(html), title = study.title + " - " + study.platform;
  const records: unknown[] = [];
  $('script[type="application/ld+json"]').each((_index, element) => {
    try {
      const data = JSON.parse($(element).text());
      records.push(...(Array.isArray(data) ? data : [data]));
    } catch { /* No evidence from invalid structured data. */ }
  });
  const products = records.filter(isObject).filter(record => Array.isArray(record["@type"]) &&
    record["@type"].includes("Product") && record["@type"].includes("VideoGame"));
  if (products.length !== 1 || $("h1").text().trim() !== title) return;
  const record = products[0], offers = record.offers;
  if (record.name !== title || record["@id"] !== study.gameStopUrl || record.url !== study.gameStopUrl ||
      record.gamePlatform !== study.platform || !isObject(record.publisher) || record.publisher.name !== study.publisher ||
      !Array.isArray(offers)) return;
  const selected = offers.filter(offer => isObject(offer) && offer.url === study.gameStopUrl);
  if (selected.length !== 1) return;
  const offer = selected[0];
  if (offer.name !== "New" || offer.itemCondition !== "https://schema.org/NewCondition" ||
      !/^\d+$/.test(offer.sku) || !study.gameStopUrl.endsWith("/" + offer.sku + ".html") ||
      offer.priceCurrency !== "USD" || offer.seller?.name !== "GameStop" ||
      offer.shippingDetails?.shippingDestination?.addressCountry !== "US" ||
      offer.additionalProperty?.name !== "DeliveryType" || offer.additionalProperty.value !== "Physical Copy") return;

  const specs = new Map<string, string[]>();
  $("table.product-attribute-table-redesign tr").each((_index, row) => {
    const key = $(row).children("th").text().trim();
    specs.set(key, [...(specs.get(key) ?? []), $(row).children("td").text().trim()]);
  });
  const one = (key: string) => specs.get(key)?.length === 1 ? specs.get(key)![0] : "";
  if (!/^\d{12,14}$/.test(one("UPC")) || one("UPC").padStart(14, "0") !== study.gtin ||
      normalizeModel(one("Vendor Part Number")) !== study.model || one("Compatible Platforms") !== study.platform ||
      one("Publisher Name") !== study.publisher || one("Product Unit of Measure") !== "in") return;
  const raw = ["Product Length", "Product Width", "Product Height"].map(one);
  if (raw.some(value => !/^\d+\.\d{2}$/.test(value) || Number(value) <= 0)) return;
  return raw.map(Number);
}

export function checkedGameCase(product: Product, study: GameCaseReview, html: string, today: string): EvidenceCard[] {
  const { front, retailUnit, package: pack } = study;
  const reviewed = [front, retailUnit, pack].every(source => {
    const ageDays = (Date.parse(today) - Date.parse(source.observedOn)) / 86400000;
    return ageDays >= 0 && ageDays <= 90;
  });
  if (!reviewed || !matchesGameCase(product, study) || !publisherUrl(front.pageUrl, study.publisher) ||
      !publisherUrl(front.imageUrl, study.publisher) || front.orientation !== "upright-portrait-thin-case" || !front.observation ||
      pack.version !== "US" || pack.edition !== "Standard" || !pack.catalogNumber.endsWith("-USA") ||
      normalizeModel(pack.catalogNumber.slice(0, -4)) !== study.model ||
      [pack.upc, retailUnit.upc].some(n => !/^\d{12,14}$/.test(n) || n.padStart(14, "0") !== study.gtin)) return [];
  const measured = offerDimensions(html, study);
  if (!measured) return [];
  const dimensions = [...pack.packageCm].sort(numericSort);
  if (dimensions.length !== 3 || dimensions.some(n => !Number.isFinite(n) || n <= 0) || new Set(dimensions).size !== 3) return [];
  // Compare the complete geometry at one decimal centimetre, the resolution of
  // the two fractional package values. Keep the original unrounded units in each citation.
  const agrees = (inches: number[]) => inches.length === 3 && [...inches].sort(numericSort)
    .every((n, i) => Math.round(n * 2.54 * 10) / 10 === dimensions[i]);
  if (!agrees(measured) || !agrees(retailUnit.itemInches)) return [];
  const [depth, width, height] = dimensions; // This item's reviewed publisher front establishes these axes.
  const rows = [
    { issuer: "Playasia", url: pack.url, date: pack.observedOn, raw: "US standard edition, " + pack.catalogNumber + ". Package measures " + pack.packageCm.join(" × ") + " cm." },
    { issuer: "BJ's Wholesale Club", url: retailUnit.url, date: retailUnit.observedOn, raw: "Item dimensions " + retailUnit.itemInches.join(" × ") + " inches." },
    { issuer: "GameStop", url: study.gameStopUrl, date: today, raw: "New US physical copy, model " + study.model + ". Product length × width × height " + measured.join(" × ") + " inches." },
  ];
  const values = [width, height, depth];
  return rows.map(row => ({
    id: "game-case-" + study.gtin + "-" + row.issuer.split(" ")[0].toLowerCase(), kind: "retailer-snapshot", simulated: false,
    issuer: row.issuer, observedOn: row.date, gtin: study.gtin, productName: study.title, productType: "Video Game",
    packageType: "BaseUnit", market: "US", sourceMarket: "US", sourceUrl: row.url, supportingUrls: [front.pageUrl, front.imageUrl],
    identityEvidence: study.title + ", " + study.platform + ", US physical item UPC " + pack.upc + ".",
    facts: row.raw + " Publisher front reviewed " + front.observedOn + ". " + front.observation,
    claims: caseFields.map((attribute, i) => ({ attribute, expectedOldValue: null, fillOnly: true,
      specification: "retail-game-case", value: { Value: values[i], UOM: "cm" },
      measurement: { axis: attribute.slice(8).toLowerCase(), unit: "cm", scope: "consumer-package" },
      sourceFact: row.raw + " All three original triples agree at 0.1 cm. The publisher’s upright case front establishes " +
        attribute.toLowerCase() + " " + values[i] + " cm." })),
  }));
}

// All three issuers must still be present on the same field at assessment time.
// One retained card or a copied citation cannot independently authorize the value.
export function completeGameCaseGroup(matches: Match[]) {
  const first = matches[0], attribute = first.claim.attribute;
  const study = gameCaseReviews.find(source => source.gtin === first.card.gtin);
  if (!study || !caseFields.includes(attribute)) return false;
  const [depth, width, height] = [...study.package.packageCm].sort(numericSort);
  const expected = [width, height, depth][caseFields.indexOf(attribute)];
  return [["Playasia", study.package.url], ["BJ's Wholesale Club", study.retailUnit.url], ["GameStop", study.gameStopUrl]]
    .every(([issuer, url]) => matches.some(({ card, claim }) => card.issuer === issuer && card.sourceUrl === url &&
      card.gtin === study.gtin && card.productName === study.title && card.supportingUrls?.includes(study.front.imageUrl) &&
      claim.attribute === attribute && claim.fillOnly === true && isObject(claim.value) &&
      claim.value.UOM === "cm" && claim.value.Value === expected));
}

export function withdrawGameCase(store: Store, gtin: string, sourceUrl: string) {
  const study = gameCaseReviews.find(item => item.gtin === gtin && item.gameStopUrl === sourceUrl);
  if (!study) return;
  const urls = [sourceUrl, study.package.url, study.retailUnit.url];
  for (const [id, card] of store.submittedEvidence) {
    if (card.gtin === gtin && card.sourceUrl && urls.includes(card.sourceUrl) &&
        card.claims.some(claim => claim.specification === "retail-game-case")) {
      store.researchedEvidence.set(id, card);
      store.submittedEvidence.delete(id);
    }
  }
}
