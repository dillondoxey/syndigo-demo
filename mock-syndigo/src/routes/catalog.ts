import type { Express, Request } from "express";
import {
  ApiError,
  attributes,
  COMPANY_ID,
  getValue,
  isObject,
  nonEmpty,
  normalizeGtin,
  taxonomy,
  VOCABULARY_ID,
  type Product,
} from "../model.js";
import { recipients, recipientBy, scoreProduct } from "../dq.js";
import type { Store } from "../store.js";

export function page<T>(rows: T[], query: Request["query"]) {
  function integer(key: string, fallback: number) {
    const v = query[key];
    if (v === undefined) return fallback;
    if (typeof v !== "string" || !/^\d+$/.test(v))
      throw new ApiError(400, key + " must be an integer");
    return Number(v);
  }
  const skip = integer("skip", 0),
    take = integer("take", 25);
  if (take < 1 || take > 100 || skip + take >= 10_000)
    throw new ApiError(
      400,
      "Require take between 1 and 100 and skip + take below 10000",
    );
  return { TotalCount: rows.length, Products: rows.slice(skip, skip + take) };
}

export function packaging(product: Product) {
  // No outer-pack GTIN is present in the researched catalog.
  const base = product.Identifiers.GTIN;
  const quantity = getValue(product, "Case Pack Quantity") ?? null;
  return {
    ProductId: product.Id,
    Nodes: [
      {
        Id: product.Id,
        PackageType: product.PackageType,
        GTIN: base ?? null,
        Quantity: 1,
      },
      {
        Id: product.Id + "/case",
        PackageType: "Case",
        GTIN: null,
        GTINNote: "Outer-pack GTIN unverified",
        Quantity: quantity,
      },
    ],
    Edges: [{ From: product.Id + "/case", To: product.Id, Quantity: quantity }],
  };
}
export function productSummary(p: Product) {
  return {
    Id: p.Id,
    GTIN: p.Identifiers.GTIN,
    Name: getValue(p, "Product Name"),
    Category:
      taxonomy.find((n) => p.TaxonomyNodes.includes(n.Id))?.Name ??
      "Unclassified",
    ProductType: getValue(p, "Product Type"),
    Status: getValue(p, "Product Status"),
    ReleaseDate: getValue(p, "Release Date") ?? null,
    PrimaryAssetId: getValue(p, "Primary Image") ?? null,
    LastModified: p.LastModified,
    Archived: p.Archived,
  };
}
export function catalogRow(p: Product) {
  return {
    ...productSummary(p),
    Quality: Object.fromEntries(
      recipients.map((r) => {
        const { Score, CriticalCount, WarningCount } = scoreProduct(p, r);
        return [r.Id, { Score, CriticalCount, WarningCount }];
      }),
    ),
  };
}
function searchable(v: unknown) {
  return String(v ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}
export function filterCatalog(store: Store, query: Request["query"]) {
  const party = query.recipient !== undefined ? recipientBy(String(query.recipient)) : undefined;
  let rows = [...store.products.values()]
    .filter(p => (!p.Archived || query.includeArchived === "true") && (!party || p.LinkedRecipients.includes(party.Id)))
    .map(productSummary);
  if (query.q !== undefined) {
    const q = searchable(query.q).trim();
    rows = rows.filter(
      (p) => searchable(p.Name).includes(q) || p.GTIN?.includes(q),
    );
  }
  if (query.category)
    rows = rows.filter(
      (p) => searchable(p.Category) === searchable(query.category),
    );
  if (query.status) rows = rows.filter((p) => p.Status === query.status);
  if (query.candidate === "stale-preorder") {
    const today = new Date().toISOString().slice(0, 10);
    rows = rows.filter(
      (p) =>
        p.ProductType === "Video Game" &&
        p.Status === "Pre-Order" &&
        typeof p.ReleaseDate === "string" &&
        p.ReleaseDate < today,
    );
  } else if (query.candidate)
    throw new ApiError(400, "Unknown candidate filter");
  if (query.sort === "score" || query.sort === "-score") {
    const r = party ?? recipientBy("Marketplace Partner");
    const scores = new Map(rows.map(row => [row.Id, scoreProduct(store.product(row.Id), r).Score]));
    rows.sort(
      (a, b) =>
        (scores.get(a.Id)! - scores.get(b.Id)!) *
          (query.sort === "score" ? 1 : -1) ||
        (a.GTIN ?? a.Id).localeCompare(b.GTIN ?? b.Id),
    );
  } else if (query.sort === "name")
    rows.sort((a, b) => String(a.Name).localeCompare(String(b.Name)));
  else if (query.sort) throw new ApiError(400, "Unknown sort order");
  const result = page(rows, query);
  return { ...result, Products: result.Products.map(row => catalogRow(store.product(row.Id))) };
}

export function catalogRoutes(app: Express, store: Store) {
  app.post(["/ui/product/", "/api/search/productsearch/"], (req, res) => {
    const body: unknown = req.body;
    if (!isObject(body)) throw new ApiError(400, "Expected a search object");
    const keys = body.IdentifierAttributes ?? ["GTIN"],
      ids = body.Identifiers ?? [];
    if (
      !Array.isArray(keys) ||
      !keys.length ||
      !keys.every(nonEmpty) ||
      !Array.isArray(ids) ||
      !ids.every(nonEmpty)
    )
      throw new ApiError(400, "Invalid identifier filter");
    if (!ids.length && !nonEmpty(body.Keyword))
      throw new ApiError(400, "Identifiers or Keyword required");
    if (body.DataOwner !== undefined && body.DataOwner !== COMPANY_ID)
      throw new ApiError(404, "Unknown data owner");
    const party = body.TargetPartyAlias
      ? recipientBy(String(body.TargetPartyAlias))
      : undefined;
    const matching = [...store.products.values()].filter((p) => {
      if (p.Archived && body.Archived !== true) return false;
      if (party && !p.LinkedRecipients.includes(party.Id)) return false;
      if (
        body.Keyword &&
        !searchable(getValue(p, "Product Name")).includes(
          searchable(body.Keyword),
        )
      )
        return false;
      return (
        !ids.length ||
        keys.some((k) =>
          ids.some((v) => {
            if (k === "GTIN" || k.toUpperCase() === "UPC")
              return normalizeGtin(v) === p.Identifiers.GTIN;
            return (
              v ===
              (k === "Id"
                ? p.Id
                : Object.hasOwn(p.Identifiers, k)
                  ? p.Identifiers[k]
                  : getValue(p, k))
            );
          }),
        )
      );
    });
    const result = page(matching, req.query);
    res.json(
      req.path.startsWith("/api")
        ? {
            TotalCount: result.TotalCount,
            Ids: result.Products.map((p) => p.Id),
          }
        : result,
    );
  });
  app.get("/api/product/metadata/:id", (req, res) => {
    const p = store.product(req.params.id);
    const parties = recipients
      .filter((r) => p.LinkedRecipients.includes(r.Id))
      .map((r) => ({
        Id: r.Id,
        Name: r.Name,
        RequirementSetId: r.RequirementSetId,
      }));
    res.json({
      ProductId: p.Id,
      CompanyId: COMPANY_ID,
      VocabularyId: VOCABULARY_ID,
      PackageType: p.PackageType,
      Packaging: packaging(p),
      LinkedRecipients: parties,
      Subscriptions: parties.map((r) => r.Id),
      RequirementSets: parties.map((r) => ({
        Id: r.RequirementSetId,
        RecipientId: r.Id,
        Name: r.Name,
      })),
      WorkflowStatus: p.WorkflowStatus,
      LastModified: p.LastModified,
      LastModifiedBy: p.LastModifiedBy,
    });
  });
  app.get("/api/product/PackagingHierarchy/fullPackagingGraph", (req, res) =>
    res.json(packaging(store.product(String(req.query.productId)))),
  );
  app.get("/api/product/:id/verified", (req, res) => {
    store.product(req.params.id);
    const publication = store.latestPublication(req.params.id);
    if (!publication) throw new ApiError(404, "Product has no published snapshot");
    res.json(publication.product);
  });
  app.get("/api/product/:id", (req, res) =>
    res.json(store.product(req.params.id)),
  );
  app.get("/api/attribute/:id", (req, res) => {
    const a = attributes.find((x) => x.Id === req.params.id);
    if (!a) throw new ApiError(404, "Attribute not found");
    res.json(a);
  });
  app.get("/api/taxonomy/search", (req, res) => {
    const term = req.query.nameContains;
    if (!nonEmpty(term)) throw new ApiError(400, "nameContains is required");
    res.json(
      taxonomy.filter(
        (n) =>
          (!req.query.taxonomyId || n.TaxonomyId === req.query.taxonomyId) &&
          searchable(n.Name).includes(searchable(term)),
      ),
    );
  });
  app.get("/api/taxonomy/taxonomynode/:id/PathToRoot", (req, res) => {
    let n = taxonomy.find((n) => n.Id === req.params.id);
    if (!n) throw new ApiError(404, "Taxonomy node not found");
    const path = [];
    while (n) {
      path.push(n);
      const parent: string | null = n.ParentId;
      n = taxonomy.find((row) => row.Id === parent);
    }
    res.json(path);
  });
  app.get("/api/feedback/:id", (req, res) => {
    const p = store.product(req.params.id);
    res.json(store.feedback.filter((f) => f.ProductId === p.Id));
  });
  app.get("/api/search/assetsearch/productInfo", (req, res) => {
    const asset = store.asset(String(req.query.assetId));
    res.json(
      [...store.products.values()]
        .filter((p) => p.Assets.some((a) => a.AssetId === asset.AssetId))
        .map((p) => ({
          Id: p.Id,
          Identifiers: p.Identifiers,
          Name: getValue(p, "Product Name"),
        })),
    );
  });
  app.get("/mock/products", (req, res) =>
    res.json(filterCatalog(store, req.query)),
  );
  app.get("/mock/config", (_req, res) =>
    res.json({
      CompanyId: COMPANY_ID,
      VocabularyId: VOCABULARY_ID,
      Recipients: recipients,
      Attributes: attributes,
      Taxonomy: taxonomy,
    }),
  );
  app.get("/mock/products/:id", (req, res) => {
    const p = store.product(req.params.id);
    res.json({
      Product: p,
      Summary: productSummary(p),
      HistoryCount: store.history.filter(h => h.ProductId === p.Id).length,
      PendingProposalIds: [...store.proposals.values()].filter(proposal =>
        proposal.productId === p.Id && proposal.status === "pending").reverse().map(proposal => proposal.proposalId),
      PublicationStatuses: Object.fromEntries(
        recipients.map((r) => [r.Id, store.publicationStatus(p, r.Id)]),
      ),
      Quality: Object.fromEntries(
        recipients.map((r) => [r.Id, scoreProduct(p, r)]),
      ),
      Feedback: store.feedback.filter((f) => f.ProductId === p.Id),
    });
  });
}
