import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const projectDir = fileURLToPath(new URL("../../", import.meta.url));
export const COMPANY_ID = "f0864386-7b4e-5853-9f5f-cb5966edbeb4";
export const VOCABULARY_ID = "ad75eb4d-b458-5e66-85cd-857d48099eb0";

export type Value =
  | string
  | number
  | boolean
  | string[]
  | { Value: number; UOM: string };
export interface Field {
  AttributeId: string;
  Name: string;
  ValuesByLocale: Record<string, Value>;
}
export interface Asset {
  AssetId: string;
  Role: string;
  SourceUrl: string;
  LicenseNote: string;
  DateAdded: string;
  FileName?: string;
}
export interface Product {
  Id: string;
  DataOwner: string;
  Archived: boolean;
  PackageType: string;
  Identifiers: Record<string, string>;
  Values: Field[];
  TaxonomyNodes: string[];
  LinkedRecipients: string[];
  Assets: Asset[];
  WorkflowStatus: string;
  LastModified: string;
  LastModifiedBy: string;
}
export interface Attribute {
  Id: string;
  Name: string;
  Group: string;
  DataType:
    | "text"
    | "longtext"
    | "enum"
    | "multienum"
    | "number"
    | "measure"
    | "boolean"
    | "asset"
    | "url"
    | "date";
  Localized: boolean;
  Options: string[];
  HelpText: string;
}
export interface TaxonomyNode {
  Id: string;
  Name: string;
  ParentId: string | null;
  TaxonomyId: string;
}
export interface Diff {
  Attribute: string;
  Locale: string;
  OldValue: Value | null;
  NewValue: Value | null;
}
export interface ErrorItem {
  Attribute: string;
  Message: string;
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errors: ErrorItem[] = [],
  ) {
    super(message);
  }
}

// Only callers with a literal fixture filename use this loader. No HTTP path is passed here.
export function readSeed<T>(filename: string): T {
  return JSON.parse(
    readFileSync(new URL("../../seed/" + filename, import.meta.url), "utf8"),
  ) as T;
}
export const attributes = readSeed<Attribute[]>("attributes.json");
export const taxonomy = readSeed<TaxonomyNode[]>("taxonomy.json");

export function isObject(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}
export function nonEmpty(input: unknown): input is string {
  return typeof input === "string" && input.trim().length > 0;
}
export function safeUrl(input: unknown): input is string {
  if (!nonEmpty(input) || !/^https?:\/\//i.test(input)) return false;
  try {
    const url = new URL(input);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}
export function getValue(product: Product, name: string): Value | undefined {
  const locales = product.Values.find((v) => v.Name === name)?.ValuesByLocale;
  return locales?.["en-US"] ?? locales?.[""] ?? Object.values(locales ?? {})[0];
}
export function normalizeGtin(gtin: string): string {
  return /^\d{8,14}$/.test(gtin) ? gtin.padStart(14, "0") : gtin;
}
export function isValidGtin14(value: string | undefined): boolean {
  if (!value || !/^\d{14}$/.test(value) || value === "00000000000000") return false;
  return [...value].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 1 : 3), 0) % 10 === 0;
}
export function isProductIdentifier(product: Product, name: string) {
  return ["GTIN", "SKU", "Manufacturer Part Number"].includes(name) || Object.hasOwn(product.Identifiers, name);
}
export function canonicalLocale(attr: Attribute, locale: string): string {
  if (!attr.Localized && locale !== "")
    throw new ApiError(
      422,
      "Language-invariant field requires the empty locale",
      [{ Attribute: attr.Name, Message: "Expected empty locale" }],
    );
  if (locale !== "" && !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale))
    throw new ApiError(422, "Invalid locale");
  return attr.Localized && !locale ? "en-US" : locale;
}
export function validateValue(
  attr: Attribute,
  value: unknown,
): string | undefined {
  let valid: boolean;
  switch (attr.DataType) {
    case "text":
    case "longtext":
      valid = nonEmpty(value);
      break;
    case "asset":
      valid =
        typeof value === "string" &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
      break;
    case "boolean":
      valid = typeof value === "boolean";
      break;
    case "number":
      valid = typeof value === "number" && Number.isFinite(value) && value >= 0;
      break;
    case "date": {
      const date =
        typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value)
          ? new Date(value + "T00:00:00Z")
          : null;
      valid =
        !!date &&
        Number.isFinite(date.getTime()) &&
        date.toISOString().slice(0, 10) === value;
      break;
    }
    case "enum":
      valid = typeof value === "string" && attr.Options.includes(value);
      break;
    case "multienum":
      valid =
        Array.isArray(value) &&
        value.every((v) => typeof v === "string" && attr.Options.includes(v));
      break;
    case "url":
      valid =
        attr.Name === "Data Source URL(s)"
          ? Array.isArray(value) && value.length > 0 && value.every(safeUrl)
          : safeUrl(value);
      break;
    case "measure": {
      const units = attr.Name.endsWith("Weight")
        ? ["g", "kg", "lb", "oz"]
        : ["mm", "cm", "m", "in", "ft"];
      valid =
        isObject(value) &&
        typeof value.Value === "number" &&
        Number.isFinite(value.Value) &&
        value.Value > 0 &&
        typeof value.UOM === "string" &&
        units.includes(value.UOM);
      break;
    }
  }
  if (!valid)
    return (
      "Expected " +
      attr.DataType +
      (attr.Options.length
        ? " from " + attr.Options.join(", ")
        : ". " + attr.HelpText)
    );
}
