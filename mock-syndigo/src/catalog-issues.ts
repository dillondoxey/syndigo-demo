import { isDeepStrictEqual } from "node:util";
import { recipients, scoreProduct } from "./dq.js";
import { attributes, canonicalLocale, getValue, isValidGtin14, isObject, safeUrl, taxonomy, validateValue, type Product, type Value } from "./model.js";
import type { Store } from "./store.js";

// The demo uses a fixed catalog business date for reproducible freshness checks.
export const businessDate = "2026-12-03";

export const byName = new Map(attributes.map(a => [a.Name, a]));
export const localeFor = (attribute: string) => byName.get(attribute)?.Localized ? "en-US" : "";
export const fieldKey = (attribute: string, locale: string) => JSON.stringify([attribute, locale]);
export const localValue = (p: Product, attribute: string, locale: string) =>
  p.Values.find(f => f.Name === attribute)?.ValuesByLocale[locale] ?? null;

const byCategory: Record<string, string[]> = {
  "Model kits, paints & RC": ["Model Kit", "RC", "Hobby Paint Set", "Toy"],
  "Collector's / special editions": ["Video Game"],
  "Console video games": ["Video Game"],
  "Consoles & hardware": ["Console", "Controller", "Headset", "Electronics"],
  "Board & tabletop games": ["Board Game"],
  "Trading card games": ["Trading Card Game"],
};
const unitGrams: Record<string, number> = { g: 1, kg: 1000, oz: 28.349523125, lb: 453.59237 };
const unitMillimeters: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
function amountIn(value: unknown, scale: Record<string, number>) {
  return isObject(value) && typeof value.Value === "number" && typeof value.UOM === "string" && Object.hasOwn(scale, value.UOM)
    ? value.Value * scale[value.UOM] : NaN;
}
export function equivalentValue(a: unknown, b: unknown) {
  if (isDeepStrictEqual(a, b)) return true;
  return [unitGrams, unitMillimeters].some(scale => {
    const left = amountIn(a, scale), right = amountIn(b, scale);
    return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= 4 * Number.EPSILON * Math.max(Math.abs(left), Math.abs(right));
  });
}
export function validIdentity(store: Store, p: Product) {
  const gtin = p.Identifiers.GTIN;
  return isValidGtin14(gtin) &&
    localValue(p, "GTIN", "") === gtin &&
    [...store.products.values()].filter(other => other.Identifiers.GTIN === gtin).length === 1;
}
export function linkedNames(p: Product) {
  return p.LinkedRecipients.map(id => recipients.find(r => r.Id === id)?.Name ?? id);
}
export const placeholder = (value: string) => /^(tbd|tba|n\/a|todo|placeholder|unknown|lorem ipsum[\s\S]*)$/i.test(value.trim());
export interface Observation {
  attribute: string;
  locale: string;
  reason: string;
  recipients: string[];
  evidence: string;
  severity: "Critical" | "Warning";
  feedbackId?: string;
  schemaBlock?: boolean;
}
export function inspectProduct(store: Store, p: Product, asOf: string) {
  const result: Observation[] = [];
  const parties = linkedNames(p);
  function issue(attribute: string, reason: string, evidence: string, options: Partial<Observation> = {}) {
    result.push({ attribute, locale: localeFor(attribute), reason, evidence, severity: "Warning", recipients: parties, ...options });
  }
  for (const id of new Set(p.LinkedRecipients)) {
    const r = recipients.find(r => r.Id === id);
    if (!r) {
      issue("LinkedRecipients", "The linked recipient has no known requirement set.", id, { recipients: [id] });
      continue;
    }
    for (const item of scoreProduct(p, r).Issues) {
      issue(item.Attribute, item.Message, "Requirement set " + r.RequirementSetId,
        { recipients: [r.Name], severity: item.Severity });
    }
  }
  if (!p.LinkedRecipients.length) issue("LinkedRecipients", "The record has no linked recipient to evaluate.", "Product metadata");
  if (!validIdentity(store, p))
    issue("GTIN", "The selling unit needs a unique, valid GTIN that agrees with the vocabulary field.", "Catalog identifiers", { severity: "Critical" });
  for (const f of store.feedback.filter(f => f.ProductId === p.Id && !/^(resolved|closed|accepted)$/i.test(f.Status))) {
    issue(f.Attribute, f.Message, "Recipient feedback " + f.Id, {
      recipients: [recipients.find(r => r.Id === f.RecipientId)?.Name ?? f.RecipientId], feedbackId: f.Id,
    });
  }
  const seen = new Set<string>();
  for (const field of p.Values) {
    const attr = byName.get(field.Name);
    if (!attr || field.AttributeId !== attr.Id || seen.has(field.Name))
      issue(field.Name, "Attribute ID, name or uniqueness disagrees with the vocabulary.", "Vocabulary and product fields", { schemaBlock: true });
    seen.add(field.Name);
    if (!attr) continue;
    if (!Object.keys(field.ValuesByLocale).length)
      issue(attr.Name, "Attribute has no locale or value.", "Vocabulary", { schemaBlock: true });
    for (const [locale, value] of Object.entries(field.ValuesByLocale)) {
      let problem = validateValue(attr, value);
      try {
        if (canonicalLocale(attr, locale) !== locale) problem = "Noncanonical locale for this attribute.";
      } catch { problem = "Unsupported locale for this attribute."; }
      if (problem) issue(attr.Name, problem, "Vocabulary", { locale, schemaBlock: true });
      if (value === null || typeof value === "string" && placeholder(value))
        issue(attr.Name, "The current field contains a placeholder.", "Stored content", { locale });
      if (attr.Group === "Marketing" && typeof value === "string" && value !== value.trim() && value.trim() && !placeholder(value))
        issue(attr.Name, "Retailer copy has extraneous surrounding whitespace.", "Stored field and retailer whitespace rule", { locale });
      if (/^Feature Bullet /.test(attr.Name) && typeof value === "string" && Array.from(value).length > 250)
        issue(attr.Name, "Feature bullet exceeds the demo retailer limit of 250 characters.", "Retailer editorial policy", { locale });
      if (attr.DataType === "asset" && !p.Assets.some(a => a.AssetId === value && a.Role === attr.Name))
        issue(attr.Name, "Asset reference is missing its corresponding product link and view.", "Asset registry", { locale });
    }
  }

  if (!p.TaxonomyNodes.length) issue("TaxonomyNodes", "The product has no catalog category.", "Catalog taxonomy");
  const type = String(getValue(p, "Product Type") ?? "");
  if (!type) issue("Product Type", "A product type is needed to choose the applicable category checks.", "Catalog vocabulary");
  for (const id of p.TaxonomyNodes) {
    const node = taxonomy.find(n => n.Id === id);
    if (!node?.ParentId) issue("TaxonomyNodes", "Select a recognized leaf category for this selling unit.", "Catalog taxonomy");
    else if (type && byCategory[node.Name] && !byCategory[node.Name].includes(type))
      issue("Product Type", type + " does not match category " + node.Name + ".", "Product type and taxonomy");
  }
  const present = (name: string) => {
    const value = getValue(p, name);
    return value != null && !(typeof value === "string" && !value.trim()) && !(Array.isArray(value) && !value.length);
  };
  if (type === "Video Game" && !present("Platform"))
    issue("Platform", "A video game needs a selling-unit platform.", "Category profile");
  if (type === "Hobby Paint Set" && !present("Paint Type"))
    issue("Paint Type", "A hobby paint set needs the paint medium.", "Category profile");
  if (getValue(p, "Prop 65 Warning") === true && !present("Prop 65 Warning Text"))
    issue("Prop 65 Warning Text", "The warning flag is set but the warning text is absent.", "Compliance fields", { severity: "Critical" });
  if (getValue(p, "Batteries Required") === true)
    for (const name of ["Battery Type", "Battery Quantity"]) if (!present(name))
      issue(name, "Battery requirement is set but the battery specification is missing.", "Compliance fields");
  const sourceUrls = new Set<string>();
  for (const a of p.Assets) {
    if (byName.get(a.Role)?.DataType !== "asset" || localValue(p, a.Role, "") !== a.AssetId || !store.assets.has(a.AssetId))
      issue(a.Role, "Asset role, registry ID and linked field do not agree.", "Product asset links");
    if (!safeUrl(a.SourceUrl)) issue(a.Role, "Asset source is missing or invalid.", "Asset metadata");
    if (sourceUrls.has(a.SourceUrl)) issue(a.Role, "Two product views reference the same image source.", "Product asset links");
    sourceUrls.add(a.SourceUrl);
  }
  if (amountIn(getValue(p, "Product Weight"), unitGrams) > amountIn(getValue(p, "Package Weight"), unitGrams))
    issue("Product Weight", "The unpackaged item weighs more than its packaged selling unit after unit conversion.", "Product and package weights");
  const release = getValue(p, "Release Date") ?? getValue(p, "Street Date");
  const end = getValue(p, "Discontinue Date");
  const status = getValue(p, "Product Status");
  if (status === "Pre-Order" && typeof release === "string" && release < asOf)
    issue("Product Status", "Release date " + release + " has passed while status is Pre-Order.", "Product lifecycle and demo business date");
  if (typeof end === "string" && end <= asOf && status !== "Discontinued")
    issue("Product Status", "Discontinue date " + end + " has passed while the item remains listed.", "Product lifecycle and demo business date");
  const verified = getValue(p, "Last Verified Date");
  if (typeof verified !== "string" || Date.parse(asOf) - Date.parse(verified) > 365 * 86400000 || verified > asOf)
    issue("Last Verified Date", "The verification date is missing, in the future or more than a year before the demo business date.", "Record verification history");
  return result;
}
