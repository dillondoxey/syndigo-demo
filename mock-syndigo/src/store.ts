import type { CatalogReport } from "./catalog-run.js";
import type { EvidenceCard } from "./catalog-evidence.js";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { isDeepStrictEqual } from "node:util";
import {
  ApiError,
  attributes,
  getValue,
  normalizeGtin,
  readSeed,
  type Asset,
  type Diff,
  type Product,
  type Value,
} from "./model.js";

export interface ProposalChange {
  attribute: string;
  locale: string;
  oldValue: Value | null;
  newValue: Value;
  sourceUrls: string[];
  confidence: string;
  rationale: string;
  approved: boolean | null;
  note?: string;
  decidedAt?: string;
  decidedBy?: string;
  appliedAt?: string;
}
export interface Proposal {
  proposalId: string;
  productId: string;
  gtin: string;
  summary: string;
  createdAt: string;
  status: "pending" | "decided";
  changes: ProposalChange[];
  decidedBy?: string;
  decidedAt?: string;
}
export interface CatalogAudit {
  runId: string;
  basis: string;
  sourceUrls: string[];
  confidence: number;
}
interface HistoryEntry {
  CatalogRunId?: string;
  EvidenceBasis?: string;
  Confidence?: number;
  ProductId: string;
  Attribute: string;
  OldValue: Value | null;
  NewValue: Value | null;
  Actor: string;
  Approver: string | null;
  Timestamp: string;
  SourceUrl: string | null;
  Event: string;
  SourceUrls?: string[];
  ProposalId?: string;
  Locale?: string;
}
interface Feedback {
  Id: string;
  ProductId: string;
  RecipientId: string;
  Attribute: string;
  Status: string;
  Message: string;
  CreatedAt: string;
}
interface Publication {
  product: Product;
  recipientId: string;
  markets: string[];
}

function publicationContent({ LastModified, LastModifiedBy, LinkedRecipients, WorkflowStatus, ...content }: Product) {
  return content;
}
const actor = "AI agent via MCP";

export class Store {
  readonly events = new EventEmitter();
  readonly products = new Map<string, Product>();
  readonly assets = new Map<string, Asset>();
  readonly proposals = new Map<string, Proposal>();
  private readonly latestFieldDecision = new Map<string, ProposalChange>();
  readonly catalogRuns = new Map<string, CatalogReport>();
  readonly researchedEvidence = new Map<string, EvidenceCard>();
  readonly submittedEvidence = new Map<string, EvidenceCard>();
  generation = 0;
  readonly publications: Publication[] = []; // newest snapshot first
  history: HistoryEntry[] = [];
  feedback: Feedback[] = [];

  constructor(readonly now: () => Date = () => new Date()) {
    this.events.setMaxListeners(0);
    this.reset(false);
  }
  reset(announce = true) {
    this.generation++;
    this.researchedEvidence.clear();
    this.submittedEvidence.clear();
    const products = readSeed<Product[]>("products.json");
    this.history = readSeed<HistoryEntry[]>("history.json");
    this.feedback = readSeed<Feedback[]>("feedback.json");
    this.catalogRuns.clear();
    this.products.clear();
    this.assets.clear();
    this.proposals.clear();
    this.latestFieldDecision.clear();
    this.publications.length = 0;
    for (const p of products) {
      this.products.set(p.Id, p);
      for (const a of p.Assets) this.assets.set(a.AssetId, a);
    }
    if (announce) this.emit("demo.reset", { productCount: products.length });
  }
  emit(event: string, data: unknown) {
    this.events.emit("message", event, data);
  }
  product(id: string) {
    const p = this.products.get(id);
    if (!p) throw new ApiError(404, "Product not found");
    return p;
  }
  proposal(id: string) {
    const p = this.proposals.get(id);
    if (!p) throw new ApiError(404, "Proposal not found");
    return p;
  }
  asset(id: string) {
    const a = this.assets.get(id);
    if (!a) throw new ApiError(404, "Asset not found");
    return a;
  }
  findIdentifier(
    name: string,
    value: string,
    products: Iterable<Product> = this.products.values(),
  ) {
    const key = name.toUpperCase() === "UPC" ? "GTIN" : name;
    return [...products].find((p) => {
      if (name === "Id") return p.Id === value;
      const id = Object.hasOwn(p.Identifiers, key)
        ? p.Identifiers[key]
        : getValue(p, key);
      return id === (key === "GTIN" ? normalizeGtin(value) : value);
    });
  }
  transfer(source: string, fileName: string) {
    const asset: Asset = {
      AssetId: randomUUID(),
      Role: "Unassigned",
      SourceUrl: source,
      FileName: fileName,
      LicenseNote: "external reference, demo only",
      DateAdded: new Date().toISOString(),
    };
    this.assets.set(asset.AssetId, asset);
    this.emit("asset.created", { assetId: asset.AssetId, asset });
    return asset;
  }
  equivalentValue(attribute: string, expected: unknown, actual: unknown) {
    if (isDeepStrictEqual(expected, actual)) return true;
    return (
      typeof actual === "string" &&
      typeof expected === "string" &&
      attributes.some(a => a.Name === attribute && a.DataType === "asset") &&
      this.assets.get(actual)?.SourceUrl === expected
    );
  }
  private matchesChange(c: ProposalChange, d: Diff) {
    return c.attribute === d.Attribute && c.locale === d.Locale &&
      this.equivalentValue(c.attribute, c.oldValue, d.OldValue) &&
      this.equivalentValue(c.attribute, c.newValue, d.NewValue);
  }
  recordFieldDecision(productId: string, c: ProposalChange) {
    this.latestFieldDecision.set(JSON.stringify([productId, c.attribute, c.locale]), c);
  }
  private matchDecision(productId: string, d: Diff) {
    // Unmarked legacy REST imports used the latest review matching both values.
    const candidates = [...this.proposals.values()].filter(
      (p) => p.productId === productId && p.decidedAt,
    );
    candidates
      .reverse()
      .sort((a, b) => b.decidedAt!.localeCompare(a.decidedAt!));
    for (const p of candidates) {
      const c = p.changes.find(c => this.matchesChange(c, d));
      if (c) return c.approved && !c.appliedAt ? { p, c } : undefined;
    }
  }
  validateReviewedField(proposal: Proposal, d: Diff) {
    const key = JSON.stringify([proposal.productId, d.Attribute, d.Locale]);
    const c = this.latestFieldDecision.get(key);
    if (!c?.approved || c.appliedAt || !proposal.changes.includes(c) || !this.matchesChange(c, d))
      throw new ApiError(422, "Reviewed field is stale or was not approved",
        [{ Attribute: d.Attribute, Message: "No current approval for this proposal, locale and value change" }]);
    return c;
  }
  commitImport(product: Product, changes: Diff[], reviewed?: Proposal | null, audit?: CatalogAudit) {
    if (changes.length === 0 && this.products.has(product.Id)) return;
    const approvals = changes.map(d => {
      if (reviewed === null) return;
      if (reviewed) return { p: reviewed, c: this.validateReviewedField(reviewed, d) };
      return this.matchDecision(product.Id, d);
    });
    const timestamp = new Date().toISOString();
    product.LastModified = timestamp;
    const changedBy = audit ? "Catalog steward (demo policy)" : actor;
    product.LastModifiedBy = changedBy;
    this.products.set(product.Id, product);
    for (const [index, d] of changes.entries()) {
      const approval = approvals[index];
      const asset = product.Assets.find(a => a.Role === d.Attribute && a.AssetId === d.NewValue);
      const urls = audit?.sourceUrls ?? approval?.c.sourceUrls ?? (asset ? [asset.SourceUrl] : []);
      this.history.push({
        ProductId: product.Id,
        ...d,
        Timestamp: timestamp,
        Actor: changedBy,
        ...(audit && { CatalogRunId: audit.runId, Confidence: audit.confidence, EvidenceBasis: audit.basis }),
        Approver: approval?.c.decidedBy ?? null,
        SourceUrl: urls[0] ?? null,
        SourceUrls: urls,
        Event: "product.updated",
        ProposalId: approval?.p.proposalId,
      });
      if (approval) approval.c.appliedAt = timestamp;
    }
    this.emit("product.updated", { productId: product.Id, changes, timestamp });
  }
  latestPublication(productId: string, recipientId?: string) {
    return this.publications.find((p) => p.product.Id === productId &&
      (recipientId === undefined || p.recipientId === recipientId));
  }
  publicationStatus(product: Product, recipientId: string) {
    const latest = this.latestPublication(product.Id, recipientId);
    if (!latest) return "Not Published";
    return isDeepStrictEqual(publicationContent(latest.product), publicationContent(product))
      ? "Synchronized" : "Changes Pending";
  }
  snapshot(
    product: Product,
    recipientId: string,
    markets: string[],
    force: boolean,
    publishedBy: string,
  ) {
    // Deduplicate by actual published content, recipient, and target markets.
    const targetMarkets = [...new Set(markets)].sort();
    const previous = this.publications.find((p) => p.product.Id === product.Id &&
      p.recipientId === recipientId && isDeepStrictEqual(p.markets, targetMarkets));
    if (!force && previous && isDeepStrictEqual(publicationContent(previous.product), publicationContent(product)))
      return {
        Published: false,
        Reason: "Unchanged",
        ProductId: product.Id,
        RecipientId: recipientId,
      };
    this.publications.unshift({ product: structuredClone(product), recipientId, markets: targetMarkets });
    const timestamp = new Date().toISOString();
    this.history.push({
      ProductId: product.Id,
      Attribute: "Publication",
      OldValue: null,
      NewValue: recipientId,
      Actor: publishedBy,
      Approver: null,
      Timestamp: timestamp,
      SourceUrl: null,
      Event: "product.published",
    });
    this.emit("product.published", {
      productId: product.Id,
      recipientId,
      markets,
      timestamp,
    });
    return {
      Published: true,
      ProductId: product.Id,
      RecipientId: recipientId,
      TargetMarkets: markets,
      PublishedAt: timestamp,
    };
  }
}
