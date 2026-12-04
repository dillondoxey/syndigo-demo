import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { compatibleDimensions, kosmosItemMaster, packageAxes, supplierEvidence, trustedCard, trustedClaim, type EvidenceCard, type FieldClaim } from "./catalog-evidence.js";
import { readBoxFront } from "./catalog-box-front.js";
import { caseFields, checkedGameCase, gameCaseReviews, matchesGameCase } from "./catalog-game-case.js";
import { readPublicSource, type SourceReader } from "./catalog-source-reader.js";
import { businessDate, inspectProduct, localValue, validIdentity } from "./catalog-issues.js";
import { getValue, projectDir, type Product } from "./model.js";
import type { Store } from "./store.js";

const workbookReader = resolve(projectDir, "scripts/read-packaging.py");
const distributor = "https://vastvideogames.com";
const axes = ["width", "height", "depth"];

function frozenObservation(card: EvidenceCard) {
  const digest = createHash("sha256").update(JSON.stringify(card)).digest("hex").slice(0, 16);
  return { ...card, id: card.id + "-live-" + digest };
}

type ResearchNote = { gtin: string; fields: string[]; urls: string[]; detail: string; failedBoxFront?: string; failedGameCase?: string };
export interface ResearchResult {
  cards: EvidenceCard[];
  notes: ResearchNote[];
  summary: { mode: string; attemptedReads: number; completedReads: number; distributorGTINsSearched: number;
    exactDistributorSheets: number; boxFrontSourcesAttempted: number; boxFrontFieldsVerified: number;
    workbook: string; workbookUrl?: string; checkedAt: string };
}

async function publicPage(url: string) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(4500),
    headers: { Accept: "text/html" } });
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html"))
    throw new Error("Distributor page unavailable");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body!) {
    bytes += chunk.length;
    if (bytes > 1_000_000) throw new Error("Distributor response exceeds expected page size");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Only product links from the results of this barcode search may be visited. The details
// page must independently identify that UPC. Restrict the origin, redirects and response size.
export function resultLinks(html: string, upc: string) {
  const paths = new Set<string>();
  for (const match of html.matchAll(/href="(https:\/\/vastvideogames\.com\/[^"<>]+)"/g)) {
    const target = new URL(match[1].replaceAll("&amp;", "&"));
    if (target.searchParams.get("search_query") === upc && target.pathname.endsWith("/") && target.pathname !== "/")
      paths.add(target.origin + target.pathname);
  }
  return [...paths];
}

export function distributorCard(product: Product, sourceUrl: string, html: string, observedOn = new Date().toISOString().slice(0, 10)): EvidenceCard | undefined {
  const gtin = product.Identifiers.GTIN;
  const labels = new Map<string, Set<string>>();
  for (const match of html.matchAll(/<dt\b[^>]*>\s*<b>([^<]+):<\/b>\s*<\/dt>\s*<dd\b[^>]*>([^<>]*)<\/dd>/gi)) {
    const label = match[1].toLowerCase();
    const values = labels.get(label) ?? new Set<string>();
    values.add(match[2].trim().replace(/\s+/g, " "));
    labels.set(label, values);
  }
  const one = (name: string) => labels.get(name)?.size === 1 ? [...labels.get(name)!][0] : "";
  const upc = one("upc"), model = one("mpn");
  if (!/^\d{12,14}$/.test(upc) || upc.padStart(14, "0") !== gtin || one("condition") !== "New" || !model ||
      !/Case Pack:<\/div>\s*<div [^>]*>\s*1\s*\/\s*[1-9]\d*\s*<\/div>/i.test(html)) return;
  const storedModel = getValue(product, "Manufacturer Part Number");
  if (typeof storedModel === "string" && storedModel.replace(/[^a-z0-9]/gi, "").toUpperCase() !== model.replace(/[^a-z0-9]/gi, "").toUpperCase()) return;
  const triple = axes.map(axis => {
    const m = /^(\d+\.\d{2}) \(in\)$/.exec(one(axis));
    return m ? Number(m[1]) : NaN;
  });
  if (!triple.every(v => Number.isFinite(v) && v > 0)) return;
  const claims: FieldClaim[] = axes.map((axis, i) => ({
    attribute: "Package " + axis[0].toUpperCase() + axis.slice(1), expectedOldValue: null, fillOnly: true,
    value: { Value: triple[i], UOM: "in" }, sourceFact: axis + ": " + one(axis) + "; condition New, case pack listed separately. Retail-package scope requires independent corroboration.",
    measurement: { scope: "unspecified-unit", axis, unit: "in", packageDimensions: triple },
  }));
  return { id: "vast", kind: "retailer-snapshot", issuer: "Vast", simulated: false, market: "US",
    observedOn, gtin, productName: String(localValue(product, "Product Name", "en-US")),
    productType: String(getValue(product, "Product Type")), packageType: product.PackageType,
    ...(typeof storedModel === "string" ? { mpn: storedModel } : {}),
    sourceUrl, identityEvidence: "The US distributor's product specification identifies UPC " + upc + ", MPN " + model + " and condition New.",
    facts: "Width, height and depth are labeled in inches. A separate case count is listed. The distributor leaves measurement scope and gross weight unstated.",
    claims };
}

async function readWorkbook(): Promise<EvidenceCard[]> {
  const { stdout } = await promisify(execFile)("python3", [workbookReader], { timeout: 12500, maxBuffer: 1024 * 1024 });
  const feed = JSON.parse(stdout);
  if (feed.url !== kosmosItemMaster || !Array.isArray(feed.cards) ||
      !feed.cards.every((card: EvidenceCard) => card.sourceUrl === kosmosItemMaster && card.claims.every(claim => trustedClaim(card, claim))))
    throw new Error("Unrecognized supplier workbook output");
  return feed.cards;
}

export async function researchCatalog(store: Store, evidence = supplierEvidence, read = publicPage, workbook = readWorkbook,
  readRetailSource: SourceReader = readPublicSource): Promise<ResearchResult> {
  const notes: ResearchNote[] = [];
  const summary: ResearchResult["summary"] = { mode: "live", attemptedReads: 0, completedReads: 0, distributorGTINsSearched: 0,
    exactDistributorSheets: 0, boxFrontSourcesAttempted: 0, boxFrontFieldsVerified: 0,
    workbook: "No targeted workbook fields", checkedAt: store.now().toISOString() };
  let cards = [...evidence];
  const targets = [...store.products.values()].filter(p => p.PackageType === "BaseUnit" && validIdentity(store, p)).map(product => ({
    product, fields: [...new Set(inspectProduct(store, product, businessDate).map(o => o.attribute).filter(name => Object.hasOwn(packageAxes, name)))],
  })).filter(t => t.fields.length);
  const wantedWorkbook = targets.filter(t => evidence.some(c => c.gtin === t.product.Identifiers.GTIN && c.sourceUrl === kosmosItemMaster));
  if (wantedWorkbook.length) {
    cards = cards.filter(c => c.sourceUrl !== kosmosItemMaster || !wantedWorkbook.some(t => t.product.Identifiers.GTIN === c.gtin));
  }
  async function supplierLookup() {
    if (!wantedWorkbook.length) return;
    summary.attemptedReads++;
    summary.workbookUrl = kosmosItemMaster;
    try {
      const fresh = await workbook();
      for (const target of wantedWorkbook) {
        const card = fresh.find(c => c.gtin === target.product.Identifiers.GTIN);
        if (card) {
          const observedOn = summary.checkedAt.slice(0, 10);
          cards.push(frozenObservation({ ...card, observedOn }));
        }
      }
      summary.completedReads++;
      summary.workbook = "Verified pinned workbook, headers, UPCs and retail-unit cells";
    } catch {
      summary.workbook = "Unavailable or changed. Targeted measurements held";
      for (const t of wantedWorkbook) notes.push({ gtin: t.product.Identifiers.GTIN, fields: t.fields, urls: [kosmosItemMaster], detail: summary.workbook });
    }
  }
  const distributors = targets.filter(t => ["Video Game", "Console", "Controller", "Headset"].includes(String(getValue(t.product, "Product Type"))));
  async function search({ product, fields }: typeof distributors[number]) {
    const gtin = product.Identifiers.GTIN, upc = gtin.startsWith("00") ? gtin.slice(2) : gtin;
    const searchUrl = distributor + "/search.php?search_query=" + upc;
    const urls = [searchUrl];
    let detail = "The distributor search provided no unique matching specification.";
    // Live lookup supersedes the stored distributor side. Never silently restore it on a failed search.
    const previous = evidence.filter(c => c.gtin === gtin && c.issuer === "Vast");
    const refreshDimensions = fields.some(field => field !== "Package Weight");
    if (refreshDimensions) cards = cards.filter(c => !previous.includes(c));
    summary.distributorGTINsSearched++;
    async function get(url: string) {
      summary.attemptedReads++;
      const page = await read(url);
      summary.completedReads++;
      return page;
    }
    try {
      const links = resultLinks(await get(searchUrl), upc);
      if (links.length === 1) {
        urls.push(links[0]);
        const card = distributorCard(product, links[0], await get(links[0]), summary.checkedAt.slice(0, 10));
        if (card) {
          summary.exactDistributorSheets++;
          const values = card.claims[0].measurement!.packageDimensions!.join(" × ");
          detail = "Exact-UPC distributor sheet lists width × height × depth as " + values + " in. Retail-package scope and gross weight are unspecified.";
          const paired = card.claims.filter(claim => refreshDimensions && previous.some(old => old.claims.some(c => c.attribute === claim.attribute)) ||
            [...cards, ...store.submittedEvidence.values()].some(other => other.gtin === gtin && other.claims.some(candidate =>
              compatibleDimensions({ card, claim }, { card: other, claim: candidate }))));
          if (paired.length) {
            cards = cards.filter(c => !previous.includes(c));
            cards.push(frozenObservation({ ...card, claims: paired }));
          }
        } else detail = "The distributor page did not verify the UPC, selling unit, model or complete labeled measurements.";
      }
    } catch { detail = "Live distributor lookup unavailable. The missing fields require another verified public source."; }
    notes.push({ gtin, fields, urls, detail });
  }
  // A reviewed manufacturer card supplies the retailer's product link and box specification.
  // Each run rechecks the exact US package photographs. Both axes share the same reads.
  const boxReads = new Map<string, ReturnType<SourceReader>>();
  function readBoxSource(url: string) {
    let pending = boxReads.get(url);
    if (!pending) {
      summary.attemptedReads++;
      pending = readRetailSource(url).then(result => {
        summary.completedReads++;
        return result;
      });
      boxReads.set(url, pending);
    }
    return pending;
  }
  async function verifyBoxFront({ product, fields }: typeof targets[number]) {
    const axes = fields.filter(f => f === "Package Height" || f === "Package Depth");
    if (!axes.length) return;
    const gtin = product.Identifiers.GTIN;
    const manufacturers = evidence.filter(c => c.gtin === gtin && c.market === "US" &&
      c.kind === "manufacturer-snapshot" && c.boxSpecification && trustedCard(c));
    const urls = new Set(manufacturers.flatMap(c => (c.supportingUrls ?? [])
      .filter(url => /^https:\/\/[a-z0-9.-]+\/products\/[a-z0-9-]+$/.test(url))
      .map(url => url + ".js").filter(url => url === c.boxSpecification?.defaultFront?.sourceUrl)));
    if (urls.size !== 1) return;
    const [url] = urls;
    summary.boxFrontSourcesAttempted++;
    for (const attribute of axes) {
      try {
        const card = await readBoxFront(gtin, attribute, url, readBoxSource, manufacturers, summary.checkedAt.slice(0, 10));
        cards.push(card);
        summary.boxFrontFieldsVerified++;
      } catch {
        notes.push({ gtin, fields: [attribute], urls: [url], failedBoxFront: url,
          detail: "The live source could not verify the exact retail package, its default front and the manufacturer’s box specification together." });
      }
    }
  }
  await Promise.all([supplierLookup(), ...distributors.map(search), ...targets.map(verifyBoxFront)]);
  for (const { product, fields } of targets) {
    if (!fields.some(field => caseFields.includes(field))) continue;
    const study = gameCaseReviews.find(source => matchesGameCase(product, source));
    if (!study) continue;
    const urls = [study.gameStopUrl, study.package.url, study.retailUnit.url, study.front.imageUrl];
    summary.attemptedReads++;
    try {
      const html = await read(study.gameStopUrl);
      summary.completedReads++;
      const verified = checkedGameCase(product, study, html, summary.checkedAt.slice(0, 10));
      if (verified.length) {
        cards.push(...verified.map(frozenObservation));
        continue;
      }
    } catch { /* Report a held lookup with its sources alongside the original findings. */ }
    notes.push({ gtin: study.gtin, fields: fields.filter(f => caseFields.includes(f)), urls, failedGameCase: study.gameStopUrl,
      detail: "The current new physical offer and the reviewed US package, item measurements and publisher front could not jointly verify all three axes." });
  }
  return { cards, notes, summary };
}
