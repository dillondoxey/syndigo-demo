import type { Express } from "express";
import { productSummary } from "./catalog.js";
import { randomUUID } from "node:crypto";
import {
  ApiError,
  attributes,
  canonicalLocale,
  isObject,
  isProductIdentifier,
  nonEmpty,
  normalizeGtin,
  safeUrl,
  validateValue,
  type Value,
} from "../model.js";
import type { Store, ProposalChange, Proposal } from "../store.js";

function present(p: Proposal) {
  const decisions = p.changes
    .filter((c) => c.approved !== null)
    .map((c) => ({
      attribute: c.attribute,
      locale: c.locale,
      approved: c.approved,
      note: c.note,
      decidedBy: c.decidedBy,
      decidedAt: c.decidedAt,
    }));
  return { ...p, decisions };
}
export function proposalRoutes(app: Express, store: Store) {
  app.post("/mock/proposals", (req, res) => {
    const body: unknown = req.body;
    if (
      !isObject(body) ||
      !nonEmpty(body.productId) ||
      !nonEmpty(body.gtin) ||
      !nonEmpty(body.summary) ||
      !Array.isArray(body.changes) ||
      !body.changes.length
    )
      throw new ApiError(
        400,
        "Expected productId, gtin, summary and nonempty changes",
      );
    const product = store.product(body.productId);
    if (normalizeGtin(body.gtin) !== product.Identifiers.GTIN)
      throw new ApiError(409, "GTIN does not match the product");
    const keys = new Set<string>();
    const changes: ProposalChange[] = body.changes.map((c) => {
      if (
        !isObject(c) ||
        !nonEmpty(c.attribute) ||
        !Array.isArray(c.sourceUrls) ||
        !c.sourceUrls.length ||
        !c.sourceUrls.every(safeUrl) ||
        !nonEmpty(c.rationale) ||
        !nonEmpty(c.confidence) ||
        !["high", "medium", "low"].includes(c.confidence.toLowerCase()) ||
        !Object.hasOwn(c, "oldValue")
      )
        throw new ApiError(
          400,
          "Each proposal change needs an attribute, old and new values, HTTP(S) sources, confidence and rationale",
        );
      const a = attributes.find((a) => a.Name === c.attribute);
      if (!a || isProductIdentifier(product, a.Name))
        throw new ApiError(
          422,
          "Unknown or immutable attribute: " + c.attribute,
        );
      if (c.locale !== undefined && typeof c.locale !== "string")
        throw new ApiError(400, "Invalid locale");
      const locale = canonicalLocale(a, c.locale ?? "");
      const key = JSON.stringify([a.Name, locale]);
      if (keys.has(key)) throw new ApiError(400, "Duplicate proposal field");
      keys.add(key);
      const old =
        product.Values.find((v) => v.Name === a.Name)?.ValuesByLocale[locale] ??
        null;
      if (!store.equivalentValue(a.Name, c.oldValue, old))
        throw new ApiError(409, "Current value has changed for " + a.Name);
      const error = validateValue(a, c.newValue);
      if (a.DataType === "asset" && safeUrl(c.newValue)) {
        /* Before transfer, the reviewer sees the proposed image URL. */
      } else if (
        error ||
        (a.DataType === "asset" && !store.assets.has(String(c.newValue)))
      )
        throw new ApiError(422, "Invalid proposed value", [
          { Attribute: a.Name, Message: error ?? "Unknown asset" },
        ]);
      if (store.equivalentValue(a.Name, c.newValue, old))
        throw new ApiError(422, "Proposed value already present for " + a.Name);
      return {
        attribute: a.Name,
        locale,
        oldValue: c.oldValue as Value | null,
        newValue: c.newValue as Value,
        sourceUrls: c.sourceUrls,
        confidence: c.confidence,
        rationale: c.rationale,
        approved: null,
      };
    });
    const proposal: Proposal = {
      proposalId: randomUUID(),
      productId: product.Id,
      gtin: product.Identifiers.GTIN,
      summary: body.summary,
      changes,
      createdAt: new Date().toISOString(),
      status: "pending",
    };
    store.proposals.set(proposal.proposalId, proposal);
    store.emit("proposal.created", {
      proposalId: proposal.proposalId,
      productId: product.Id,
    });
    res.status(201).json({ proposalId: proposal.proposalId });
  });
  app.get("/mock/proposals/summary", (_req, res) => {
    let pending = 0, pendingFields = 0;
    for (const proposal of store.proposals.values()) {
      if (proposal.status !== "pending") continue;
      pending++;
      pendingFields += proposal.changes.filter(change => change.approved === null).length;
    }
    res.json({ total: store.proposals.size, pending, pendingFields });
  });
  app.get("/mock/proposals", (req, res) => {
    const rows = [...store.proposals.values()].filter(p => !req.query.status || req.query.status === p.status).reverse();
    res.json(rows.map(p => req.query.view === "list" ? {
      proposalId: p.proposalId, productId: p.productId, product: productSummary(store.product(p.productId)),
      status: p.status, summary: p.summary, gtin: p.gtin, createdAt: p.createdAt, fieldCount: p.changes.length,
      decidedCount: p.changes.filter(c => c.approved !== null).length,
    } : present(p)));
  });
  app.get("/mock/proposals/:id", (req, res) => {
    const proposal = store.proposal(req.params.id);
    res.json({ ...present(proposal), ...(req.query.view === "detail" && { product: productSummary(store.product(proposal.productId)) }) });
  });
  app.post("/mock/proposals/:id/decision", (req, res) => {
    const p = store.proposal(req.params.id),
      body: unknown = req.body;
    if (
      !isObject(body) ||
      !nonEmpty(body.decidedBy) ||
      !Array.isArray(body.decisions) ||
      !body.decisions.length
    )
      throw new ApiError(400, "Provide decidedBy and decisions");
    const { decidedBy } = body;
    const seen = new Set<ProposalChange>();
    const updates = body.decisions.map((d) => {
      if (
        !isObject(d) ||
        typeof d.approved !== "boolean" ||
        !nonEmpty(d.attribute) ||
        (d.note !== undefined && typeof d.note !== "string")
      )
        throw new ApiError(400, "Invalid field decision");
      const matches = p.changes.filter(
        (c) =>
          c.attribute === d.attribute &&
          (d.locale === undefined || c.locale === d.locale),
      );
      if (matches.length !== 1)
        throw new ApiError(422, "Choose one proposal attribute and locale");
      const change = matches[0];
      if (seen.has(change)) throw new ApiError(400, "Duplicate decision");
      seen.add(change);
      if (
        change.approved !== null &&
        (change.approved !== d.approved ||
          change.decidedBy !== decidedBy ||
          change.note !== d.note)
      )
        throw new ApiError(409, "Field already decided");
      return { change, approved: d.approved, note: d.note };
    });
    const timestamp = new Date().toISOString();
    const fresh = updates.filter((u) => u.change.approved === null);
    for (const u of fresh) {
      Object.assign(u.change, {
        approved: u.approved,
        note: u.note,
        decidedBy,
        decidedAt: timestamp,
      });
      store.recordFieldDecision(p.productId, u.change);
    }
    if (fresh.length) {
      if (p.changes.every((c) => c.approved !== null))
        Object.assign(p, {
          status: "decided",
          decidedAt: timestamp,
          decidedBy,
        });
      store.emit("proposal.decided", {
        proposalId: p.proposalId,
        productId: p.productId,
        status: p.status,
        decisions: present(p).decisions,
      });
    }
    res.json(present(p));
  });
}
