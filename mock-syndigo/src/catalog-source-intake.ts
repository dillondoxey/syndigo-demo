import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { load } from "cheerio";
import { parse } from "csv-parse/sync";
import { freshObservation, configuredCatalogExport, packageAxes, publicSource, supplierEvidence, trustedCard, trustedClaim, type EvidenceCard, type FieldClaim } from "./catalog-evidence.js";
import { byName, localValue, validIdentity } from "./catalog-issues.js";
import { assessSubmittedSource } from "./catalog-run.js";
import { ApiError, COMPANY_ID, getValue, isObject, nonEmpty, normalizeGtin, validateValue, type Product } from "./model.js";
import { readPublicSource, type SourceReader } from "./catalog-source-reader.js";
export type { SourceReader } from "./catalog-source-reader.js";
import { caseFields, checkedGameCase, gameCaseReviews, matchesGameCase, withdrawGameCase } from "./catalog-game-case.js";
import { readBoxFront, withdrawBoxFront } from "./catalog-box-front.js";
import type { Store } from "./store.js";

const maxBytes = 3_000_000;
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
interface Origin { issuer: string; kind: string; paths: RegExp }
const origins: Record<string, Origin> = {
  "thamesandkosmos.com": { issuer: "Thames & Kosmos", kind: "manufacturer-snapshot", paths: /^\/products\// },
  "thearmypainter.com": { issuer: "The Army Painter", kind: "manufacturer-snapshot", paths: /^\/products\// },
  "us.thearmypainter.com": { issuer: "The Army Painter", kind: "manufacturer-snapshot", paths: /^\/products\// },
  "ravensburger.us": { issuer: "Ravensburger", kind: "manufacturer-snapshot", paths: /^\/en-US\/(products|pdp)\// },
  "nintendo.com": { issuer: "Nintendo", kind: "manufacturer-snapshot", paths: /^\/us\/(store\/products|gaming-systems)\// },
  "fangamer.com": { issuer: "Fangamer", kind: "manufacturer-snapshot", paths: /^\/products\// },
  "turtlebeach.com": { issuer: "Turtle Beach", kind: "manufacturer-snapshot", paths: /^\/products\// },
  "maziply.com": { issuer: "Maziply Toys", kind: "retailer-snapshot", paths: /^\/products\/[a-z0-9-]+\.js$/ },
  "bjs.com": { issuer: "BJ's Wholesale Club", kind: "retailer-snapshot", paths: /^\/product\// },
  "vastvideogames.com": { issuer: "Vast", kind: "retailer-snapshot", paths: /^\/(nintendo|sony|microsoft)\// },
};
const supported = (name: string) => Object.hasOwn(packageAxes, name) || name === "Product Weight" || name === "Brand";
const fingerprintKeys = ["gtin", "gtin12", "gtin13", "gtin14"];
const scopeFor = (name: string) => name === "Product Weight" ? "unpackaged-product" : "consumer-package";
const basisFor = (name: string) => name === "Package Weight" ? "gross" : name === "Product Weight" ? "net" : "";
const units: Record<string, string> = { INH: "in", CMT: "cm", MMT: "mm", FOT: "ft", MTR: "m", LBR: "lb", ONZ: "oz", GRM: "g", KGM: "kg" };

class Held extends Error {}
function hold(reason: string): never { throw new Held(reason); }
function amount(raw: unknown) {
  return typeof raw === "number" ? raw : typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN;
}
function measured(attribute: string, raw: unknown, unit: unknown, fact: string): FieldClaim {
  const value = { Value: amount(raw), UOM: typeof unit === "string" ? units[unit] ?? unit : "" };
  const error = validateValue(byName.get(attribute)!, value);
  if (error) hold("Source value or measurement unit does not match the field vocabulary.");
  return { attribute, expectedOldValue: null, fillOnly: true, value, sourceFact: fact,
    measurement: { axis: packageAxes[attribute] ?? "weight", scope: scopeFor(attribute), unit: value.UOM,
      ...(basisFor(attribute) ? { weightBasis: basisFor(attribute) } : {}) } };
}
interface Extract { claim: FieldClaim; observedOn: string; identity: string; digest?: string; supportingUrls?: string[]; identityUrl?: string; evidenceId?: string; boxFront?: EvidenceCard["boxFront"] }
function fromBrandListing(body: string, url: URL, product: Product, issuer: string, day: string): Extract {
  const slug = /^\/products\/([a-z0-9-]+)\.(?:json|js)$/.exec(url.pathname)?.[1];
  if (!slug) hold("Expected a canonical manufacturer product JSON endpoint.");
  const envelope: unknown = JSON.parse(body);
  const item = isObject(envelope) && isObject(envelope.product) ? envelope.product : envelope;
  const mpn = getValue(product, "Manufacturer Part Number");
  if (!isObject(item) || item.handle !== slug || item.title !== localValue(product, "Product Name", "en-US") ||
      item.vendor !== issuer || !nonEmpty(mpn) || !Array.isArray(item.variants)) hold("The manufacturer listing does not verify the exact title, brand and catalog model.");
  const matched = item.variants.filter(v => isObject(v) && nonEmpty(v.barcode) && /^\d{12,14}$/.test(v.barcode) && normalizeGtin(v.barcode) === product.Identifiers.GTIN);
  if (matched.length !== 1 || matched[0].sku !== mpn) hold("Expected one manufacturer variant matching both barcode and model.");
  const identity = "Manufacturer product " + slug + " lists SKU " + mpn + " and barcode " + matched[0].barcode + ".";
  return { observedOn: day, identity, claim: { attribute: "Brand", expectedOldValue: localValue(product, "Brand", ""),
    value: issuer, reference: { kind: "manufacturer-brand", brand: issuer }, sourceFact: "The manufacturer product record identifies the vendor as " + issuer + "." } };
}

const exportColumns = ["gtin", "market", "packageType", "attribute", "scope", "axis", "weightBasis", "value", "unit", "observedOn", "method"];
function fromCsv(body: string, product: Product, attribute: string, requirePhysical: boolean, day: string): Extract {
  let records: string[][];
  try {
    records = parse(body, { bom: true, skip_empty_lines: true, max_record_size: 8000 });
  } catch { return hold("The source CSV is malformed."); }
  const headers = records.shift() ?? [];
  if (new Set(headers).size !== headers.length || !exportColumns.every(h => headers.includes(h))) hold("The export lacks unique required measurement columns.");
  const at = (r: string[], key: string) => r[headers.indexOf(key)];
  const rows = records.filter(r => /^\d{12,14}$/.test(at(r, "gtin")) && normalizeGtin(at(r, "gtin")) === product.Identifiers.GTIN &&
    at(r, "attribute") === attribute && at(r, "market") === "US" && at(r, "packageType") === "BaseUnit");
  if (rows.length !== 1) hold("Expected one US base-unit export row for this exact GTIN and attribute.");
  const row = rows[0], value = (key: string) => at(row, key);
  if (value("scope") !== scopeFor(attribute) || value("axis") !== (packageAxes[attribute] ?? "weight") || value("weightBasis") !== basisFor(attribute) ||
      (requirePhysical ? value("method") !== "physical-measurement" : !["physical-measurement", "issuer-specification"].includes(value("method"))))
    hold("The export does not establish the selling-unit scope, measurement method, axis or weight basis.");
  if (!freshObservation(value("observedOn"), day)) hold("The measurement date must be valid and within the last 90 days.");
  return { observedOn: value("observedOn"), identity: "US BaseUnit export row for GTIN " + value("gtin"),
    claim: measured(attribute, value("value"), value("unit"), [value("method"), value("scope"), value("axis"), value("weightBasis"), value("value"), value("unit")].filter(Boolean).join(" ")) };
}

function fromProductPage(body: string, product: Product, attribute: string, requirePhysical: boolean, day: string): Extract {
  const $ = load(body);
  const products: Record<string, unknown>[] = [];
  function visit(node: unknown) {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!isObject(node)) return;
    if (node["@type"] === "Product" || Array.isArray(node["@type"]) && node["@type"].includes("Product")) products.push(node);
    if (Array.isArray(node["@graph"])) node["@graph"].forEach(visit);
    if (node["@type"] === "ProductGroup" && Array.isArray(node.hasVariant)) node.hasVariant.forEach(visit);
  }
  $('script[type="application/ld+json"]').each((_i, script) => {
    const data = $(script).text();
    try { visit(JSON.parse(data)); } catch { /* Invalid linked data provides no facts. */ }
  });
  const matches = products.filter(p => {
    const ids = fingerprintKeys.filter(k => p[k] !== undefined).map(k => p[k]);
    return ids.length && ids.every(id => typeof id === "string" && /^\d{12,14}$/.test(id) && normalizeGtin(id) === product.Identifiers.GTIN);
  });
  if (matches.length !== 1) hold("The page does not identify a unique structured Product with this exact GTIN.");
  const item = matches[0], catalogMpn = getValue(product, "Manufacturer Part Number");
  if (nonEmpty(catalogMpn) && item.mpn !== undefined &&
      (!nonEmpty(item.mpn) || item.mpn.toUpperCase() !== catalogMpn.toUpperCase())) hold("The source model conflicts with the catalog model.");
  const properties = (Array.isArray(item.additionalProperty) ? item.additionalProperty : [item.additionalProperty]).filter(isObject);
  const label = attribute === "Package Weight" ? "gross retail package weight" : attribute === "Product Weight" ? "net product weight" :
    "retail package " + packageAxes[attribute];
  const props = properties.filter(p => p["@type"] === "PropertyValue" && typeof p.name === "string" && p.name.trim().toLowerCase() === label);
  if (props.length !== 1) hold("The exact product lacks one explicitly labeled " + label + " with units.");
  const field = props[0];
  if (requirePhysical && field.measurementTechnique !== "physical-measurement")
    hold("A merchant source must distinguish its own physical measurement from syndicated supplier data.");
  if (field.unitCode && field.unitText && units[String(field.unitCode)] !== field.unitText) hold("The source unit labels disagree.");
  return { observedOn: day, identity: "Structured Product GTIN " + product.Identifiers.GTIN + " on the issuer’s US product page.",
    claim: measured(attribute, field.value, field.unitCode ?? field.unitText, label + " " + field.value + " " + (field.unitCode ?? field.unitText)) };
}

async function readPinnedExport() {
  const path = process.env.SYNDIGO_CATALOG_EXPORT_FILE, digest = process.env.SYNDIGO_CATALOG_EXPORT_SHA256;
  if (!path || !digest || !/^[a-f0-9]{64}$/.test(digest)) hold("No verified private export is configured.");
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) hold("Expected a regular export file of supported size.");
    const buffer = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await file.read(buffer, total, buffer.length - total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > maxBytes || sha(buffer.subarray(0, total)) !== digest) hold("The registered export digest differs from the operator-verified file.");
    return { body: buffer.toString("utf8", 0, total), digest };
  } finally { await file.close(); }
}

export interface SourceReceipt {
  status: "accepted" | "held";
  gtin: string;
  attribute: string;
  sourceUrl: string;
  reason: string;
  evidenceId?: string;
  observedOn?: string;
  value?: FieldClaim["value"];
}
export async function submitSource(store: Store, input: unknown, read: SourceReader = readPublicSource): Promise<SourceReceipt> {
  if (!isObject(input) || Object.keys(input).length !== 3 || !nonEmpty(input.gtin) || !/^\d{12,14}$/.test(input.gtin) ||
      !nonEmpty(input.attribute) || input.attribute.length > 100 || !publicSource(input.sourceUrl) || input.sourceUrl.length > 2000)
    throw new ApiError(400, "Provide only gtin (12–14 digits), attribute and a public HTTPS sourceUrl.");
  const gtin = normalizeGtin(input.gtin), { attribute, sourceUrl } = input;
  const base = { gtin, attribute, sourceUrl };
  const day = store.now().toISOString().slice(0, 10);
  const generation = store.generation;
  function stage(product: Product, card: EvidenceCard, companions: EvidenceCard[] = []): SourceReceipt {
    if (store.generation !== generation || store.product(product.Id) !== product) throw new ApiError(409, "Catalog changed during source verification. Submit the source again.");
    if (![card, ...companions].every(item => item.claims.length === 1 && trustedClaim(item, item.claims[0]))) hold("The observation failed the field-specific source rules.");
    const assessment = assessSubmittedSource(store, product, card, companions);
    // A verified contradiction must block the original candidate on the next run.
    // Source authority may also require a second, independent retailer.
    const awaitsCorroboration = card.kind === "retailer-snapshot" && assessment?.gates.includes("source-authority");
    const reasons = assessment?.gates.filter(g => !(awaitsCorroboration &&
      (g === "source-authority" || g === "field-authority" && Object.hasOwn(packageAxes, attribute)))) ?? [];
    if (reasons.length && !reasons.includes("source-conflict")) hold("Catalog policy held this observation: " + reasons.join(", ") + ".");
    for (const item of [card, ...companions]) store.submittedEvidence.set(item.id, item);
    return { ...base, status: reasons.length ? "held" : "accepted", evidenceId: card.id, value: card.claims[0].value, observedOn: card.observedOn,
      reason: reasons.length ? "Verified conflicting observations were retained for reconciliation. No change is authorized." :
        assessment?.gates.includes("source-authority") ? "Observation saved. Independent corroboration is required before the field can change." :
        "Verified observation saved for the next catalog run." };
  }
  try {
    const product = store.findIdentifier("GTIN", gtin);
    if (!product || !validIdentity(store, product) || product.PackageType !== "BaseUnit") hold("No unique valid base-unit catalog identity matched.");
    if (!supported(attribute)) hold("This intake supports documented package dimensions, package or product weight and the manufacturer brand.");
    if (product.Archived || product.WorkflowStatus !== "In Progress" || product.DataOwner !== COMPANY_ID || !product.LinkedRecipients.length)
      hold("The item lacks the record permission or recipient scope for an automated change.");
    const url = new URL(sourceUrl), host = url.hostname.replace(/^www\./, "");
    if (sourceUrl !== url.href || url.port || url.search || url.hash || url.username || url.password || !url.pathname.slice(1)) hold("Use a canonical HTTPS source URL without credentials, port, query or fragment.");
    if (host === "gamestop.com") {
      const study = gameCaseReviews.find(source => source.gameStopUrl === sourceUrl && matchesGameCase(product, source));
      if (!study || !caseFields.includes(attribute)) hold("No exact physical-game package and publisher front are registered for this source and field.");
      let checked: EvidenceCard[] = [];
      try {
        const response = await read(sourceUrl);
        if (response.mediaType === "text/html") checked = checkedGameCase(product, study, response.body, day);
      } catch { /* An unavailable verification also withdraws the earlier observation. */ }
      if (!checked.length) {
        if (store.generation === generation) withdrawGameCase(store, gtin, sourceUrl);
        hold("The current physical offer and the reviewed package measurements could not jointly verify this case.");
      }
      const group = checked.map(item => {
        // Intake stages only the requested field; all three sources must survive into the same run.
        const fieldCard = { ...item, claims: item.claims.filter(claim => claim.attribute === attribute) };
        return { ...fieldCard, id: "intake-" + sha(JSON.stringify(fieldCard)).slice(0, 24) };
      });
      const live = group.find(item => item.issuer === "GameStop");
      if (!live) hold("The current physical offer and the reviewed package measurements could not jointly verify this case.");
      return stage(product, live, group.filter(item => item !== live));
    }
    const privateSource = sourceUrl === process.env.SYNDIGO_CATALOG_EXPORT_URL;
    const registered = privateSource ? configuredCatalogExport() : undefined;
    if (privateSource && !registered) hold("The original private export has no valid operator-verified registration.");
    const origin = registered ?? (Object.hasOwn(origins, host) ? origins[host] : undefined);
    if (!origin || !privateSource && !origins[host].paths.test(url.pathname) && !/^\/exports\/[a-zA-Z0-9._-]+\.csv$/.test(url.pathname))
      hold("This issuer or source path has no verified source adapter.");
    if (origin.kind === "manufacturer-snapshot") {
      const maker = getValue(product, "Manufacturer");
      if (!(nonEmpty(maker) && (maker === origin.issuer || maker.startsWith(origin.issuer + " "))) &&
          !supplierEvidence.some(c => c.gtin === gtin && c.issuer === origin.issuer && c.kind === "manufacturer-snapshot" && trustedCard(c)))
        hold("The issuer could not be matched to the manufacturer or publisher for this item.");
    }
    let observation: Extract;
    if (origin.issuer === "Maziply Toys" && url.pathname.endsWith(".js") && !privateSource) {
      try {
        const proof = await readBoxFront(gtin, attribute, sourceUrl, read, supplierEvidence, day);
        observation = { claim: proof.claims[0], observedOn: proof.observedOn, identity: proof.identityEvidence!,
          evidenceId: proof.id, boxFront: proof.boxFront, supportingUrls: proof.supportingUrls, identityUrl: proof.identityUrl };
      } catch (error) {
        if (store.generation === generation && ["Package Height", "Package Depth"].includes(attribute)) withdrawBoxFront(store, gtin, sourceUrl);
        return hold(error instanceof Error ? error.message : "The package-front evidence could not be verified.");
      }
    } else if (privateSource) {
      if (attribute === "Brand") hold("Brand intake requires the manufacturer’s structured product listing.");
      const file = await readPinnedExport();
      observation = { ...fromCsv(file.body, product, attribute, origin.kind === "warehouse-measurement", day), digest: file.digest };
    } else {
      const source = await read(url.href);
      if (attribute === "Brand") {
        if (source.mediaType !== "application/json" || origin.kind !== "manufacturer-snapshot") hold("Brand intake requires a manufacturer’s structured product listing.");
        observation = fromBrandListing(source.body, url, product, origin.issuer, day);
      } else if (source.mediaType === "text/csv") observation = fromCsv(source.body, product, attribute, origin.kind === "retailer-snapshot", day);
      else if (source.mediaType === "text/html") observation = fromProductPage(source.body, product, attribute, origin.kind === "retailer-snapshot", day);
      else return hold("The source must be a supported product page or CSV export.");
    }
    const mpn = getValue(product, "Manufacturer Part Number");
    const card: EvidenceCard = { id: "", issuer: origin.issuer, kind: origin.kind, simulated: false, gtin, observedOn: observation.observedOn,
      ...(observation.digest ? { exportDigest: observation.digest } : {}), productName: String(localValue(product, "Product Name", "en-US")),
      productType: String(getValue(product, "Product Type")), packageType: product.PackageType, market: "US", ...(nonEmpty(mpn) ? { mpn } : {}),
      ...(observation.boxFront ? { boxFront: observation.boxFront, supportingUrls: observation.supportingUrls, identityUrl: observation.identityUrl } : {}),
      sourceUrl, ...(attribute === "Brand" ? { identityUrl: sourceUrl } : {}), identityEvidence: observation.identity, facts: observation.claim.sourceFact!, claims: [observation.claim] };
    card.id = observation.evidenceId ?? (privateSource ? "private-intake-" : "intake-") + sha(JSON.stringify(card)).slice(0, 24);
    return stage(product, card);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    return { ...base, status: "held", reason: e instanceof Held ? e.message : "The source was unavailable or its verification failed." };
  }
}
