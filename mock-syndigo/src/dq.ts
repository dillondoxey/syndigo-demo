import { ApiError, attributes, getValue, readSeed, taxonomy, type Product, type Value } from "./model.js";

type Severity = "Critical" | "Warning";
type Condition = "Video game" | "Hobby or toy" | "RC or electronics" | "RC or electronics with battery details applicable" | "Minimum age under 14";

interface Rule {
  Attribute: string;
  Severity: Severity;
  Condition?: Condition;
  MinimumImages?: number;
}

export interface Recipient {
  Id: string;
  Name: string;
  Aliases: string[];
  Locale?: string;
  RequirementSetId: string;
  Rules: Rule[];
}

export interface QualityResult {
  Score: number;
  CriticalCount: number;
  WarningCount: number;
  Issues: { Attribute: string; Severity: Severity; Message: string }[];
}

export const recipients = readSeed<Recipient[]>("recipients.json");

export function recipientBy(alias: string): Recipient {
  const key = alias.trim().toLowerCase();
  for (const recipient of recipients) {
    const names = [recipient.Id, recipient.Name, recipient.RequirementSetId, ...recipient.Aliases];
    if (names.some(name => name.toLowerCase() === key)) return recipient;
  }
  throw new ApiError(404, "Unknown recipient or requirement set");
}

const hobbyTypes = new Set(["Model Kit", "RC", "Hobby Paint Set", "Board Game", "Trading Card Game", "Toy"]);
const hobbyCategories = new Set(["Model kits, paints & RC", "Board & tabletop games", "Trading card games"]);
const electronicTypes = new Set(["RC", "Electronics", "Console", "Controller", "Headset"]);
const conditionMessages: Record<Condition, string> = {
  "Video game": "Required for video games",
  "Hobby or toy": "Required for hobby products and toys",
  "RC or electronics": "Required for RC and electronic products",
  "RC or electronics with battery details applicable": "Provide battery details unless the product neither requires nor includes batteries",
  "Minimum age under 14": "Required for products with Minimum Age under 14",
};

function present(value: Value | undefined): boolean {
  if (value == null) return false;
  if (typeof value === "string") return !!value.trim() && !/^TBD$/i.test(value.trim());
  if (Array.isArray(value)) return value.some(present);
  if (typeof value === "object") return Number.isFinite(value.Value) && present(value.UOM);
  return typeof value === "boolean" || Number.isFinite(value);
}

const localizedFields = new Set(attributes.filter(a => a.Localized).map(a => a.Name));
const imageRoles = new Set(attributes.filter(a => a.DataType === "asset").map(a => a.Name));

function imageCount(product: Product): number {
  const sourcesById = new Map<string, string>();
  for (const asset of product.Assets ?? []) {
    if (asset.AssetId && imageRoles.has(asset.Role)) {
      sourcesById.set(asset.AssetId, asset.SourceUrl || asset.AssetId);
    }
  }
  return new Set(sourcesById.values()).size;
}

export function scoreProduct(product: Product, recipient: Recipient): QualityResult {
  const categories = taxonomy.filter(node => product.TaxonomyNodes?.includes(node.Id)).map(node => node.Name);
  const productType = String(getValue(product, "Product Type") ?? "");
  const age = getValue(product, "Minimum Age (years)");
  const electronic = electronicTypes.has(productType) || categories.includes("Consoles & hardware");
  const batteryFree = getValue(product, "Batteries Required") === false && getValue(product, "Batteries Included") === false;
  const applies: Record<Condition, boolean> = {
    "Video game": productType === "Video Game" || categories.includes("Console video games"),
    "Hobby or toy": hobbyTypes.has(productType) || categories.some(category => hobbyCategories.has(category)),
    "RC or electronics": electronic,
    "RC or electronics with battery details applicable": electronic && !batteryFree,
    "Minimum age under 14": typeof age === "number" && age < 14,
  };

  const issues: QualityResult["Issues"] = [];
  let totalWeight = 0;
  let passedWeight = 0;
  for (const rule of recipient.Rules) {
    if (rule.Condition && !applies[rule.Condition]) continue;
    const weight = rule.Severity === "Critical" ? 3 : 1;
    totalWeight += weight;
    const locale = localizedFields.has(rule.Attribute) ? recipient.Locale ?? "en-US" : "";
    const field = product.Values.find(value => value.Name === rule.Attribute);
    const passed = rule.MinimumImages !== undefined
      ? imageCount(product) >= rule.MinimumImages
      : present(field?.ValuesByLocale[locale]);
    if (passed) {
      passedWeight += weight;
      continue;
    }
    let message = `Required by ${recipient.Name}`;
    if (rule.MinimumImages !== undefined) message = `Provide at least ${rule.MinimumImages} distinct product images`;
    if (rule.Condition) message = conditionMessages[rule.Condition];
    if (locale && field && !present(field.ValuesByLocale[locale]) && Object.values(field.ValuesByLocale).some(present))
      message = `Required by ${recipient.Name} in ${locale}; content is present only in another locale.`;
    issues.push({ Attribute: rule.Attribute, Severity: rule.Severity, Message: message });
  }

  const criticalCount = issues.filter(issue => issue.Severity === "Critical").length;
  return {
    Score: totalWeight ? Math.round(100 * passedWeight / totalWeight) / 100 : 1,
    CriticalCount: criticalCount,
    WarningCount: issues.length - criticalCount,
    Issues: issues,
  };
}
