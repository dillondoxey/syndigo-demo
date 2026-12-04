import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { recipientBy } from "./dq.js";
import {
  ApiError, attributes, canonicalLocale, COMPANY_ID, isObject, isProductIdentifier, isValidGtin14, nonEmpty, normalizeGtin, taxonomy, validateValue,
  type Attribute, type Diff, type ErrorItem, type Product, type Value,
} from "./model.js";
import type { CatalogAudit, Proposal, Store } from "./store.js";

const byName = new Map(attributes.map(attribute => [attribute.Name, attribute]));
const nodeIds = new Set(taxonomy.map(node => node.Id));
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function invalid(attribute: string, message: string): never {
  throw new ApiError(422, "Import validation failed", [{ Attribute: attribute, Message: message }]);
}

function errorItems(error: unknown, attribute: string): ErrorItem[] {
  if (!(error instanceof ApiError) || error.status === 409) throw error;
  return error.errors.length ? error.errors : [{ Attribute: attribute, Message: error.message }];
}

function normalizeIdentifier(name: string, value: string): string {
  if (name === "Id" && !guid.test(value)) invalid(name, "Expected a product GUID");
  if (name !== "GTIN") return value;
  if (!/^(?:\d{8}|\d{12,14})$/.test(value)) invalid(name, "Expected a GTIN with 8, 12, 13 or 14 digits");
  const padded = normalizeGtin(value);
  if (!isValidGtin14(padded)) invalid(name, "Expected a nonzero GTIN with a valid check digit");
  return padded;
}

export function putValue(product: Product, attr: Attribute, locale: string, value: Value) {
  let field = product.Values.find(entry => entry.AttributeId === attr.Id);
  if (!field) {
    field = { AttributeId: attr.Id, Name: attr.Name, ValuesByLocale: {} };
    product.Values.push(field);
  }
  field.ValuesByLocale[locale] = value;
  if (typeof value === "string" && (attr.Name === "GTIN" || Object.hasOwn(product.Identifiers, attr.Name))) {
    product.Identifiers[attr.Name] = value;
  }
}

function newProduct(name: string, value: string): Product {
  const product: Product = {
    Id: name === "Id" ? value : randomUUID(),
    DataOwner: COMPANY_ID,
    Archived: false,
    PackageType: "BaseUnit",
    Identifiers: name === "Id" ? {} : { [name]: value },
    Values: [], TaxonomyNodes: [], LinkedRecipients: [], Assets: [],
    WorkflowStatus: "In Progress", LastModified: "", LastModifiedBy: "",
  };
  const attr = byName.get(name);
  if (attr) putValue(product, attr, canonicalLocale(attr, ""), value);
  return product;
}

type UpdateContext = { original?: Product; reviewed?: Proposal | null; requireExpected: boolean };

function applyField(store: Store, product: Product, attr: Attribute, key: string, raw: unknown,
    expected: unknown, { original, reviewed }: UpdateContext) {
  const problem = validateValue(attr, raw);
  if (problem) invalid(attr.Name, problem);
  let value = structuredClone(raw) as Value;
  if (attr.Name === "GTIN") value = normalizeIdentifier("GTIN", value as string);
  const previous = product.Values.find(field => field.AttributeId === attr.Id)?.ValuesByLocale[key] ?? null;
  if (original && isProductIdentifier(original, attr.Name) &&
      !isDeepStrictEqual(original.Identifiers[attr.Name] ?? previous, value)) invalid(attr.Name, "An existing product identifier is immutable");
  if (expected !== undefined && !isDeepStrictEqual(expected, previous))
    throw new ApiError(409, "The reviewed field value has changed", [
      { Attribute: attr.Name, Message: "Old value changed for locale " + (key || "(invariant)") + ". Re-read and review this row." },
    ]);
  if (reviewed) {
    store.validateReviewedField(reviewed, { Attribute: attr.Name, Locale: key, OldValue: previous, NewValue: value });
  }
  if (attr.DataType === "asset") {
    const asset = store.assets.get(value as string);
    if (!asset) invalid(attr.Name, "Unknown asset ID");
    const index = product.Assets.findIndex(existing => existing.Role === attr.Name);
    const link = { ...asset, Role: attr.Name };
    if (index < 0) product.Assets.push(link);
    else product.Assets[index] = link;
  }
  putValue(product, attr, key, value);
}

function applyValues(store: Store, product: Product, values: unknown, errors: ErrorItem[], context: UpdateContext) {
  if (!Array.isArray(values) || !values.length) invalid("Values", "Supply at least one attribute");
  const conditioned = context.requireExpected || values.some(v => isObject(v) && Object.hasOwn(v, "ExpectedValuesByLocale"));
  const seen = new Set<string>();
  for (const entry of values) {
    if (!isObject(entry) || !nonEmpty(entry.Name)) {
      errors.push({ Attribute: "Values", Message: "Each attribute requires a Name" });
      continue;
    }
    const attr = byName.get(entry.Name);
    if (!attr) {
      errors.push({ Attribute: entry.Name, Message: "Unknown vocabulary attribute" });
      continue;
    }
    if (!isObject(entry.ValuesByLocale) || !Object.keys(entry.ValuesByLocale).length) {
      errors.push({ Attribute: attr.Name, Message: "Supply at least one value in ValuesByLocale" });
      continue;
    }
    const expected = entry.ExpectedValuesByLocale;
    if (conditioned && (!isObject(expected) || !isDeepStrictEqual(Object.keys(expected).sort(), Object.keys(entry.ValuesByLocale).sort()))) {
      errors.push({ Attribute: attr.Name, Message: "Pass expectedOldValue for each reviewed field and locale (null if absent)." });
      continue;
    }
    for (const [locale, value] of Object.entries(entry.ValuesByLocale)) {
      try {
        const canonical = canonicalLocale(attr, locale);
        const key = JSON.stringify([attr.Id, canonical]);
        if ((conditioned || context.reviewed) && seen.has(key)) invalid(attr.Name, "Duplicate reviewed attribute and locale");
        seen.add(key);
        applyField(store, product, attr, canonical, value, isObject(expected) ? expected[locale] : undefined, context);
      }
      catch (error) { errors.push(...errorItems(error, attr.Name)); }
    }
  }
}

function strings(input: unknown, name: string): string[] {
  if (!Array.isArray(input) || !input.every(nonEmpty)) invalid(name, "Expected an array of nonempty strings");
  return input;
}

function applyMetadata(product: Product, row: Record<string, unknown>) {
  if (row.PackageType !== undefined) {
    if (!nonEmpty(row.PackageType)) invalid("PackageType", "Expected a nonempty package type");
    product.PackageType = row.PackageType;
  }
  if (row.TaxonomyNodes !== undefined) {
    const nodes = strings(row.TaxonomyNodes, "TaxonomyNodes");
    for (const id of nodes) if (!nodeIds.has(id)) invalid("TaxonomyNodes", "Unknown taxonomy node: " + id);
    product.TaxonomyNodes = [...new Set(nodes)];
  }
  if (row.RecipientsToLink !== undefined) {
    const aliases = strings(row.RecipientsToLink, "RecipientsToLink");
    const recipients = aliases.map(alias => recipientBy(alias).Id);
    product.LinkedRecipients = [...new Set([...product.LinkedRecipients, ...recipients])];
  }
}

function stageProduct(store: Store, staged: Map<string, Product>, row: unknown, reviewed?: Proposal | null): Product {
  if (!isObject(row)) invalid("ProductsToImport", "Expected a product object");
  const mode = row.ImportMode;
  if (mode !== "Create" && mode !== "Update" && mode !== "CreateOrUpdate") {
    invalid("ImportMode", "Expected Create, Update or CreateOrUpdate");
  }
  if (!nonEmpty(row.ProductIdentifierProperty)) invalid("ProductIdentifierProperty", "Missing identifier name");
  if (!nonEmpty(row.ProductIdentifierValue)) invalid("ProductIdentifierValue", "Missing identifier value");
  const name = row.ProductIdentifierProperty.toUpperCase() === "UPC" ? "GTIN" : row.ProductIdentifierProperty;
  if (!["Id", "GTIN", "SKU", "Manufacturer Part Number"].includes(name) &&
      ![...staged.values()].some(product => Object.hasOwn(product.Identifiers, name))) {
    invalid("ProductIdentifierProperty", "Unknown identifier: " + name);
  }
  const value = normalizeIdentifier(name, row.ProductIdentifierValue);
  const current = store.findIdentifier(name, value, staged.values());
  if (reviewed) {
    if (current?.Id !== reviewed.productId) invalid("ReviewedProposalId", "Proposal belongs to a different product");
    if (row.PackageType !== undefined || row.TaxonomyNodes !== undefined || row.RecipientsToLink !== undefined)
      invalid("ReviewedProposalId", "A reviewed import may contain only approved vocabulary fields");
  }
  if (mode === "Update" && !current) invalid(name, "Product to update was not found");
  if (mode === "Create" && current) invalid(name, "Product already exists");

  const product = current ? structuredClone(current) : newProduct(name, value);
  const errors: ErrorItem[] = [];
  applyValues(store, product, row.Values, errors, {
    original: current, reviewed, requireExpected: !!current && row.RequireExpectedValuesForUpdate === true,
  });
  try { applyMetadata(product, row); }
  catch (error) { errors.push(...errorItems(error, "RecipientsToLink")); }
  if (errors.length) throw new ApiError(422, "Import validation failed", errors);

  if (!current && product.Identifiers[name] !== undefined && product.Identifiers[name] !== value) {
    invalid(name, "New product identifier conflicts with its attribute value");
  }
  const gtin = product.Identifiers.GTIN;
  if (gtin && [...staged.values()].some(p => p.Id !== product.Id && normalizeGtin(p.Identifiers.GTIN ?? "") === gtin)) {
    invalid("GTIN", "GTIN belongs to another product");
  }
  return product;
}

function difference(before: Product | undefined, after: Product): Diff[] {
  const changes: Diff[] = [];
  function compare(attribute: string, locale: string, previous: Value | undefined, next: Value) {
    if (!isDeepStrictEqual(previous, next)) {
      changes.push({ Attribute: attribute, Locale: locale, OldValue: previous ?? null, NewValue: next });
    }
  }
  for (const field of after.Values) {
    const oldField = before?.Values.find(f => f.AttributeId === field.AttributeId);
    for (const [locale, next] of Object.entries(field.ValuesByLocale)) {
      compare(field.Name, locale, oldField?.ValuesByLocale[locale], next);
    }
  }
  compare("PackageType", "", before?.PackageType, after.PackageType);
  for (const name of ["TaxonomyNodes", "LinkedRecipients"] as const) {
    compare(name, "", before?.[name] ?? [], after[name]);
  }
  return changes;
}

export function importProducts(store: Store, body: unknown, whatIf: boolean, audit?: CatalogAudit) {
  if (!isObject(body) || !isObject(body.ProductImportData) ||
      !Array.isArray(body.ProductImportData.ProductsToImport) || !body.ProductImportData.ProductsToImport.length) {
    throw new ApiError(400, "Expected a nonempty ProductImportData.ProductsToImport array",
      [{ Attribute: "ProductsToImport", Message: "Supply a nonempty array" }]);
  }
  if (body.ErrorMode !== undefined && body.ErrorMode !== "Fail") invalid("ErrorMode", "Mock supports Fail");
  const rows = body.ProductImportData.ProductsToImport;
  // Mock MCP sends null for an ordinary import. Omitted by legacy REST callers.
  const reviewId = body.ReviewedProposalId;
  if (reviewId != null && (!nonEmpty(reviewId) || !guid.test(reviewId))) invalid("ReviewedProposalId", "Expected a proposal GUID");
  const reviewed = reviewId == null ? reviewId : store.proposal(reviewId);
  if (reviewed && (rows.length !== 1 || reviewed.status !== "decided"))
    invalid("ReviewedProposalId", "A reviewed import requires one product and a fully decided proposal");
  const staged = new Map(store.products);
  const touched = new Set<string>();
  const errors: ErrorItem[] = [];

  for (const [index, row] of rows.entries()) {
    try {
      const product = stageProduct(store, staged, row, reviewed);
      staged.set(product.Id, product);
      touched.add(product.Id);
    } catch (error) {
      for (const item of errorItems(error, "ProductsToImport")) {
        errors.push({ ...item, Message: rows.length > 1 ? `Product ${index + 1}: ${item.Message}` : item.Message });
      }
    }
  }
  if (errors.length) throw new ApiError(422, "Import validation failed", errors);

  const plans = [...touched].map(id => {
    const product = staged.get(id)!;
    const before = store.products.get(id);
    return { product, result: { ProductId: id, Created: !before, Changes: difference(before, product) } };
  });
  if (!whatIf) for (const { product, result } of plans) store.commitImport(product, result.Changes, reviewed, audit);
  return { WhatIf: whatIf, Valid: true, Products: plans.map(plan => plan.result) };
}
