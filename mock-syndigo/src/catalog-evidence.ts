import { matchesBoxFront } from "./catalog-box-front.js";
import { completeGameCaseGroup, gameCaseReviews, matchesGameCase } from "./catalog-game-case.js";
import { getValue, isObject, nonEmpty, readSeed, safeUrl, type Product, type Value } from "./model.js";

import { localValue, validIdentity } from "./catalog-issues.js";
import type { Store } from "./store.js";

// Structured observations made while reviewing the issuing authority's source.
// A plain offer price, or a marketing claim mentioning a rating, lacks this evidence.
type ReferenceEvidence =
  | { kind: "manufacturer-brand"; brand: string }
  | { kind: "esrb-rating"; title: string; platform: string; publisher: string; rating: string }
  | { kind: "msrp-notice"; amount: number; currency: string; effectiveOn: string }
  | { kind: "suggested-price-catalog"; sku: string; currency: string; regularPrice: number;
      itemPageRegularPrice: number; discounted: boolean; priceLegend: string; pricingNoticeUrl: string };

export interface FieldClaim {
  attribute: string;
  expectedOldValue: Value | null;
  value: Value | null;
  reviewOnly?: string;
  fillOnly?: boolean;
  sourceFact?: string;
  specification?: string;
  reference?: ReferenceEvidence;
  measurement?: { scope: string; axis: string; unit: string; weightBasis?: string; packageDimensions?: number[] };
  feedbackId?: string;
  feedbackMessage?: string;
  recipientId?: string;
}
export interface EvidenceCard {
  id: string;
  simulated: boolean;
  kind: string;
  observedOn: string;
  issuer: string;
  gtin: string;
  productName: string;
  productType: string;
  packageType: string;
  mpn?: string;
  market?: string;
  sourceMarket?: string;
  marketEvidence?: string;
  sourceUrl?: string;
  exportDigest?: string;
  boxFront?: { manufacturerCardId: string; manufacturerPhotoSha256: string; merchantPhotoSha256: string };
  identityUrl?: string;
  supportingUrls?: string[];
  boxSpecification?: {
    dimensions: number[]; unit: "cm"; orientation: "unlabeled"; frontImageUrl: string;
    defaultFront?: {
      geometry: "square-upright-branded-front"; retailer: string; sourceUrl: string; retailSku: string;
      retailFrontAlt: string; retailFrontUrl: string; retailFrontSha256: string; manufacturerFrontSha256: string;
      retailPackagingSize: string; dimensionsSha256: string;
    };
  };
  identityEvidence?: string;
  facts: string;
  claims: FieldClaim[];
  openQuestions?: { attribute: string; detail: string }[];
}

export function matchesIdentity(store: Store, p: Product, card: EvidenceCard) {
  if (card.claims.some(claim => claim.specification === "retail-game-case") &&
      !gameCaseReviews.some(study => matchesGameCase(p, study))) return false;
  return validIdentity(store, p) && p.Identifiers.GTIN === card.gtin && localValue(p, "Product Name", "en-US") === card.productName &&
    getValue(p, "Product Type") === card.productType && p.PackageType === card.packageType &&
    (!card.mpn || getValue(p, "Manufacturer Part Number") === card.mpn);
}

// These reviewed snapshots are server-owned. The catalog job accepts no caller-supplied evidence.
export const supplierEvidence = [
  ...readSeed<EvidenceCard[]>("manufacturer-evidence.json"),
  ...readSeed<EvidenceCard[]>("editorial-sources.json"),
  ...readSeed<EvidenceCard[]>("packaging-research.json"),
  ...readSeed<EvidenceCard[]>("additional-sources.json"),
];
/** A malformed or future observation cannot establish current evidence. */
export function freshObservation(observedOn: string, asOf: string) {
  const ms = Date.parse(observedOn);
  const days = (Date.parse(asOf) - ms) / 86400000;
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === observedOn && days >= 0 && days <= 90;
}

/** Retain the newest observation of each field from each source. Same-day
 * disagreements remain visible. Stored cards stay intact for historical reports. */
export function currentEvidenceVersions(cards: EvidenceCard[]) {
  const latest = new Map<string, string>();
  function key(card: EvidenceCard, claim: FieldClaim) {
    // Source cards presently carry only the vocabulary's canonical field locale.
    // Synthetic observations never supersede a real source.
    return JSON.stringify([card.gtin, card.issuer, card.sourceUrl, card.simulated, claim.attribute]);
  }
  for (const card of cards) {
    if (!card.sourceUrl || !freshObservation(card.observedOn, card.observedOn)) continue;
    for (const claim of card.claims) {
      const id = key(card, claim);
      if ((latest.get(id) ?? "") < card.observedOn) latest.set(id, card.observedOn);
    }
  }
  return cards.flatMap(card => {
    if (!card.sourceUrl || !freshObservation(card.observedOn, card.observedOn)) return [card];
    const claims = card.claims.filter(claim => latest.get(key(card, claim)) === card.observedOn);
    if (claims.length === card.claims.length) return [card];
    return claims.length || card.openQuestions?.length ? [{ ...card, claims }] : [];
  });
}

export const sourcePath = (card: EvidenceCard) => "/mock/catalog-evidence/" + encodeURIComponent(card.id);

const issuerHosts: Record<string, string[]> = {
  "Thames & Kosmos": ["thamesandkosmos.com"],
  "The Army Painter": ["thearmypainter.com", "us.thearmypainter.com"],
  Ravensburger: ["ravensburger.us", "ravensburger.org", "disneylorcana.com"],
  Nintendo: ["nintendo.com"],
  Fangamer: ["fangamer.com"],
  "Turtle Beach": ["turtlebeach.com"],
  ESRB: ["esrb.org"],
};

export function publicSource(url: unknown): url is string {
  return safeUrl(url) && url.startsWith("https://");
}

// The manufacturer's dated item master is hosted by its sales representative.
// Only this reviewed file is accepted, corroborated by the manufacturer's item.
export const kosmosItemMaster = "https://www.sonassociates.com/_files/ugd/e69021_92117343acba4033a7196b1ccf171de0.xlsx";

const merchantHosts: Record<string, string[]> = {
  GameStop: ["gamestop.com"],
  Vast: ["vastvideogames.com"], Playasia: ["play-asia.com", "kr.play-asia.com"],
  MediaMarkt: ["mediamarkt.hu"], EC3D: ["ec3d.nl"],
  "BJ's Wholesale Club": ["bjs.com"],
  "Maziply Toys": ["maziply.com"],
};

function identifiesSellingUnit(card: EvidenceCard) {
  const numbers = card.identityEvidence?.match(/\b\d{12,14}\b/g) ?? [];
  return card.market === "US" && (!card.sourceMarket || card.sourceMarket === "US" ||
    publicSource(card.identityUrl) && nonEmpty(card.marketEvidence)) && card.packageType === "BaseUnit" &&
    (numbers.some(n => n.padStart(14, "0") === card.gtin) || !!card.mpn && card.identityEvidence?.includes(card.mpn));
}

export const warehouseIssuer = "Level Up Games & Hobby";
export function configuredCatalogExport() {
  const sourceUrl = process.env.SYNDIGO_CATALOG_EXPORT_URL;
  const issuer = process.env.SYNDIGO_CATALOG_EXPORT_ISSUER ?? warehouseIssuer;
  if (!publicSource(sourceUrl) || !process.env.SYNDIGO_CATALOG_EXPORT_FILE ||
      !/^[a-f0-9]{64}$/.test(process.env.SYNDIGO_CATALOG_EXPORT_SHA256 ?? "")) return;
  const url = new URL(sourceUrl);
  if (url.port || url.search || url.hash || sourceUrl !== url.href || !/\.csv$/i.test(url.pathname) ||
      issuer !== warehouseIssuer && (issuer === "ESRB" || !issuerOwnsUrl(issuer, sourceUrl))) return;
  return { sourceUrl, issuer, kind: issuer === warehouseIssuer ? "warehouse-measurement" : "manufacturer-snapshot" };
}

export function trustedCard(card: EvidenceCard) {
  if (card.simulated !== false || !publicSource(card.sourceUrl) ||
      !nonEmpty(card.identityEvidence) || !nonEmpty(card.facts) ||
      (card.identityUrl !== undefined && !publicSource(card.identityUrl)) ||
      (card.supportingUrls !== undefined && (!Array.isArray(card.supportingUrls) || !card.supportingUrls.every(publicSource)))) return false;
  if (card.kind === "warehouse-measurement" || card.exportDigest !== undefined) {
    const registered = configuredCatalogExport();
    return !!registered && card.kind === registered.kind && card.issuer === registered.issuer &&
      card.sourceUrl === registered.sourceUrl && identifiesSellingUnit(card) && card.exportDigest === process.env.SYNDIGO_CATALOG_EXPORT_SHA256;
  }
  if (card.sourceUrl === kosmosItemMaster) {
    if (card.issuer !== "Thames & Kosmos" || card.kind !== "manufacturer-snapshot" || !card.identityUrl || !card.mpn) return false;
    const identity = new URL(card.identityUrl);
    return !identity.port && identity.hostname.replace(/^www\./, "") === "thamesandkosmos.com" && identity.pathname.startsWith("/products/") &&
      card.identityEvidence.includes(card.mpn) && card.identityEvidence.includes(card.gtin.replace(/^0+/, ""));
  }
  const url = new URL(card.sourceUrl);
  const host = url.hostname.replace(/^www\./, "");
  if (card.kind === "retailer-snapshot") return !url.port && url.pathname !== "/" &&
    Object.hasOwn(merchantHosts, card.issuer) && merchantHosts[card.issuer].includes(host) && identifiesSellingUnit(card);
  return !url.port && url.pathname !== "/" && Object.hasOwn(issuerHosts, card.issuer) &&
    issuerHosts[card.issuer].includes(host) &&
    card.kind === (card.issuer === "ESRB" ? "rating-authority-snapshot" : "manufacturer-snapshot");
}

export const packageAxes: Record<string, string> = {
  "Package Width": "width", "Package Height": "height", "Package Depth": "depth", "Package Weight": "weight",
};

export const batteryFields = ["Batteries Required", "Batteries Included", "Battery Type", "Battery Quantity"];
export const referenceFields = ["Brand", "ESRB Rating", "MSRP (USD)"];

function issuerOwnsUrl(issuer: string, value: unknown): value is string {
  if (!publicSource(value) || !Object.hasOwn(issuerHosts, issuer)) return false;
  const url = new URL(value);
  return !url.port && url.pathname !== "/" && issuerHosts[issuer].includes(url.hostname.replace(/^www\./, ""));
}

function issuerUsPage(issuer: string, value: unknown) {
  return issuerOwnsUrl(issuer, value) && (issuer !== "Nintendo" || new URL(value).pathname.startsWith("/us/"));
}

function trustedReference(card: EvidenceCard, claim: FieldClaim) {
  const ref = claim.reference;
  const barcodes = card.identityEvidence?.match(/\b\d{12,14}\b/g) ?? [];
  if (!ref || card.packageType !== "BaseUnit" || !barcodes.some(n => n.padStart(14, "0") === card.gtin)) return false;
  if (ref.kind === "esrb-rating") {
    return claim.attribute === "ESRB Rating" && card.kind === "rating-authority-snapshot" && card.issuer === "ESRB" &&
      /^\/ratings\/\d+\/[^/]+\/?$/.test(new URL(card.sourceUrl!).pathname) && card.productType === "Video Game" &&
      issuerOwnsUrl(ref.publisher, card.identityUrl) && ref.title === card.productName && nonEmpty(ref.platform) && ref.rating === claim.value;
  }
  if (card.kind !== "manufacturer-snapshot" || !issuerOwnsUrl(card.issuer, card.sourceUrl) || !issuerOwnsUrl(card.issuer, card.identityUrl)) return false;
  if (ref.kind === "manufacturer-brand")
    return claim.attribute === "Brand" && nonEmpty(ref.brand) && ref.brand === claim.value;

  if (claim.attribute !== "MSRP (USD)" || card.market !== "US" || card.sourceMarket !== "US" || ref.currency !== "USD" ||
      !issuerUsPage(card.issuer, card.sourceUrl) || !issuerUsPage(card.issuer, card.identityUrl) ||
      typeof claim.value !== "number" || !Number.isFinite(claim.value) || claim.value <= 0) return false;
  if (ref.kind === "msrp-notice") {
    const effective = Date.parse(ref.effectiveOn);
    return ref.amount === claim.value && Number.isFinite(effective) && new Date(effective).toISOString().slice(0, 10) === ref.effectiveOn;
  }
  // The authority directs US consumers to its store for its revised prices. The
  // suggested-price catalog and linked exact SKU must independently agree on list price.
  return ref.kind === "suggested-price-catalog" && nonEmpty(ref.sku) && card.identityEvidence?.split(/[^\w-]+/).includes(ref.sku) &&
    ref.regularPrice === claim.value && ref.itemPageRegularPrice === claim.value && ref.discounted === false &&
    /^manufacturer[’']s suggested retail price, actual price may vary\.?$/i.test(ref.priceLegend) && issuerUsPage(card.issuer, ref.pricingNoticeUrl) &&
    card.supportingUrls?.includes(ref.pricingNoticeUrl) && new Set([card.sourceUrl, card.identityUrl, ref.pricingNoticeUrl]).size === 3;
}

export function trustedClaim(card: EvidenceCard, claim: FieldClaim) {
  if (!trustedCard(card) || !nonEmpty(claim.sourceFact)) return false;
  if (card.issuer === "GameStop" && claim.specification !== "retail-game-case") return false;
  if (referenceFields.includes(claim.attribute)) return !!trustedReference(card, claim);
  if (card.kind === "rating-authority-snapshot") return claim.attribute.startsWith("ESRB ");
  if (batteryFields.includes(claim.attribute)) return card.kind === "manufacturer-snapshot" && claim.specification === "battery";
  const packageAxis = Object.hasOwn(packageAxes, claim.attribute) ? packageAxes[claim.attribute] : undefined;
  if (packageAxis || claim.attribute === "Product Weight") {
    const m = claim.measurement;
    if (!m || !identifiesSellingUnit(card) || !isObject(claim.value) || m.unit !== claim.value.UOM) return false;
    if (m.packageDimensions) {
      const triple = m.packageDimensions;
      if (card.kind !== "retailer-snapshot" || !packageAxis || !["width", "height", "depth"].includes(packageAxis) ||
          triple.length !== 3 || !triple.every(v => Number.isFinite(v) && v > 0) ||
          typeof claim.value.Value !== "number" || !triple.includes(claim.value.Value)) return false;
      if (m.axis === packageAxis) return (m.scope === "consumer-package" || ["Vast", "BJ's Wholesale Club"].includes(card.issuer) && m.scope === "unspecified-unit") &&
        ["in", "cm", "mm"].includes(m.unit) &&
        triple[["width", "height", "depth"].indexOf(packageAxis)] === claim.value.Value;
      return m.scope === "consumer-package" && m.axis === "unspecified" && ["in", "cm", "mm"].includes(m.unit);
    }
    return m.scope === (packageAxis ? "consumer-package" : "unpackaged-product") && m.axis === (packageAxis || "weight") &&
      (m.axis !== "weight" || m.weightBasis === (packageAxis ? "gross" : "net"));
  }
  if (card.kind === "retailer-snapshot" || card.kind === "warehouse-measurement") return false;
  return true;
}

export type Match = { card: EvidenceCard; claim: FieldClaim };

// An unlabeled retail-package triple can corroborate labeled distributor axes only
// if the entire triple has a unique permutation at the distributor's 0.01 in precision.
export function compatibleDimensions(a: Match, b: Match) {
  const [axis, pack] = a.claim.measurement?.axis === "unspecified" ? [b, a] : [a, b];
  const labeled = axis.claim.measurement, unlabelled = pack.claim.measurement;
  const x = axis.claim.measurement?.packageDimensions, y = pack.claim.measurement?.packageDimensions;
  if (!x || !y || !labeled || !unlabelled || unlabelled.axis !== "unspecified" || labeled.axis === "unspecified" ||
      axis.card.issuer === pack.card.issuer ||
      !trustedClaim(axis.card, axis.claim) || !trustedClaim(pack.card, pack.claim) ||
      axis.card.gtin !== pack.card.gtin || axis.claim.attribute !== pack.claim.attribute) return false;
  const mm: Record<string, number> = { in: 25.4, cm: 10, mm: 1 };
  const convert = (v: number) => {
    const converted = v * mm[unlabelled.unit] / mm[labeled.unit];
    return ["Vast", "BJ's Wholesale Club"].includes(axis.card.issuer) && labeled.unit === "in" ? Math.round(converted * 100) / 100 : converted;
  };
  const converted = y.map(convert);
  return new Set(converted).size === 3 && new Set(x).size === 3 && x.every(v => converted.includes(v)) &&
    isObject(pack.claim.value) && typeof pack.claim.value.Value === "number" && isObject(axis.claim.value) &&
    convert(pack.claim.value.Value) === axis.claim.value.Value;
}

export function authorizedClaims(matches: Match[], relatedSources: EvidenceCard[] = []) {
  if (!matches.length || !matches.every(m => trustedClaim(m.card, m.claim))) return false;
  const cases = matches.filter(m => m.claim.specification === "retail-game-case");
  if (cases.length && !completeGameCaseGroup(cases)) return false;
  const fronts = matches.filter(m => m.card.boxFront);
  if (fronts.length) return fronts.every(m => matchesBoxFront(m.card, m.claim, relatedSources));
  if (matches.some(m => m.claim.measurement?.packageDimensions))
    return matches.every(m => !m.claim.measurement?.packageDimensions || matches.some(other => compatibleDimensions(m, other)));
  return matches.some(m => m.card.kind !== "retailer-snapshot") ||
    new Set(matches.map(m => m.card.issuer)).size >= 2;
}
