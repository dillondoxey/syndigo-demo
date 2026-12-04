import type { Express } from "express";
import {
  ApiError,
  COMPANY_ID,
  getValue,
  isObject,
  nonEmpty,
  safeUrl,
  type Product,
} from "../model.js";
import { recipientBy, scoreProduct } from "../dq.js";
import { importProducts } from "../import.js";
import type { Store } from "../store.js";

function booleanOption(input: unknown, fallback: boolean) {
  if (input === undefined) return fallback;
  if (input === "true" || input === "false") return input === "true";
  throw new ApiError(400, "Expected true or false");
}
function publish(
  store: Store,
  p: Product,
  party: string,
  markets: unknown,
  force: boolean,
  actor: string,
) {
  const r = recipientBy(party);
  if (!p.LinkedRecipients.includes(r.Id))
    throw new ApiError(409, "Product is not linked to this recipient");
  if (
    !Array.isArray(markets) ||
    !markets.length ||
    !markets.every((m) => typeof m === "string" && /^\d{3}$/.test(m))
  )
    throw new ApiError(400, "Expected three-digit target markets");
  const quality = scoreProduct(p, r);
  if (quality.Score < 1 || quality.Issues.length > 0)
    throw new ApiError(
      422,
      `Publication to ${r.Name} requires 100% readiness. Current score is ${Math.round(quality.Score * 100)}%. ` +
        `Critical blockers: ${quality.CriticalCount}. Remaining requirements: ${quality.Issues.length}.`,
      quality.Issues,
    );
  return store.snapshot(p, r.Id, markets, force, actor);
}
function xml(text: string) {
  return text.replace(
    /[<>&"']/g,
    (c) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
}
export function writeRoutes(app: Express, store: Store) {
  app.get("/gc/party/requirementset/GetLatestForParty", (req, res) => {
    const r = recipientBy(String(req.query.partyid));
    res.json([
      {
        Id: r.RequirementSetId,
        RecipientId: r.Id,
        Name: r.Name,
        Rules: r.Rules,
      },
    ]);
  });
  app.post("/api/dataquality", (req, res) => {
    const p: unknown = req.body;
    if (
      !isObject(p) ||
      !Array.isArray(p.Values) ||
      !p.Values.every(
        (v) => isObject(v) && nonEmpty(v.Name) && isObject(v.ValuesByLocale),
      ) ||
      !Array.isArray(p.Assets) ||
      !p.Assets.every(
        (a) => isObject(a) && nonEmpty(a.AssetId) && nonEmpty(a.Role),
      ) ||
      !Array.isArray(p.TaxonomyNodes) ||
      !p.TaxonomyNodes.every(nonEmpty)
    )
      throw new ApiError(
        400,
        "Expected a product record with Values, Assets and TaxonomyNodes",
      );
    const r = recipientBy(String(req.query.targetPartyId));
    if (r.RequirementSetId !== req.query.requirementSetId)
      throw new ApiError(
        422,
        "Requirement set does not belong to this recipient",
      );
    res.json(scoreProduct(p as unknown as Product, r));
  });
  app.post("/api/product/validatePrePublish", (req, res) => {
    const r = recipientBy(String(req.query.partyId)),
      ids: unknown = req.body;
    if (!Array.isArray(ids) || !ids.length || !ids.every(nonEmpty))
      throw new ApiError(400, "Expected a nonempty array of product IDs");
    res.json(
      ids.map((id) => {
        const product = store.product(id);
        const q = scoreProduct(product, r);
        if (!product.LinkedRecipients.includes(r.Id)) {
          q.CriticalCount++;
          q.Issues.push({
            Attribute: "LinkedRecipients",
            Severity: "Critical",
            Message: "Product is not linked to recipient",
          });
        }
        return { ProductId: id, RecipientId: r.Id, ...q };
      }),
    );
  });
  app.post("/api/asset/transfer", (req, res) => {
    const source: unknown = req.body,
      name = req.query.fileName;
    if (!safeUrl(source) || !nonEmpty(name) || /[&%<>!/\\|,$@]/.test(name))
      throw new ApiError(
        422,
        "Expected an HTTP(S) source URL and valid fileName",
      );
    res.status(201).json(store.transfer(source, name));
  });
  app.get("/assets/:id", (req, res) => {
    const asset = store.asset(req.params.id);
    if (req.query.original === "1") {
      res.redirect(302, asset.SourceUrl);
      return;
    }
    const owner = [...store.products.values()].find((p) =>
      p.Assets.some((a) => a.AssetId === asset.AssetId),
    );
    const name = String(
      owner
        ? (getValue(owner, "Product Name") ?? "Product")
        : (asset.FileName ?? "External reference"),
    );
    const role = xml(
      owner?.Assets.find((a) => a.AssetId === asset.AssetId)?.Role ??
        asset.Role,
    );
    const domain = xml(new URL(asset.SourceUrl).hostname);
    res
      .type("image/svg+xml")
      .set("Content-Security-Policy", "default-src 'none'")
      .set("Cache-Control", "no-store")
      .send(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" role="img"><title>' +
          xml(name) +
          " — " +
          role +
          "</title>" +
          '<rect width="640" height="400" fill="#e7ede8"/><g fill="none" stroke="#416554" stroke-width="4"><path d="m320 65 84 41v89l-84 41-84-41v-89zm0 82v89m-84-130 84 41 84-41"/></g>' +
          '<g fill="#19352c" text-anchor="middle" font-family="sans-serif"><text x="320" y="276" font-size="24">' +
          role +
          "</text>" +
          '<text x="320" y="311" font-size="17">' +
          xml(name.slice(0, 72)) +
          '</text><text x="320" y="348" font-size="15">' +
          domain +
          "</text></g></svg>",
      );
  });
  app.post("/api/importexport/import", (req, res) =>
    res.json(
      importProducts(store, req.body, booleanOption(req.query.whatIf, false)),
    ),
  );
  app.post("/api/publication/publishtotargetmarket", (req, res) => {
    const b: unknown = req.body;
    if (
      !isObject(b) ||
      !nonEmpty(b.identifierName) ||
      !nonEmpty(b.identifierValue) ||
      !nonEmpty(b.targetPartyAlias) ||
      !nonEmpty(b.sourcePartyAlias)
    )
      throw new ApiError(400, "Expected publication identifiers and parties");
    if (
      b.dataOwner !== COMPANY_ID ||
      ![COMPANY_ID, "Level Up Games & Hobby", "level-up"].includes(
        b.sourcePartyAlias,
      )
    )
      throw new ApiError(404, "Unknown source party");
    const p = store.findIdentifier(b.identifierName, b.identifierValue);
    if (!p) throw new ApiError(404, "Product not found");
    res.json(
      publish(
        store,
        p,
        b.targetPartyAlias,
        b.targetMarkets,
        b.PublishUnchangedProducts === true,
        "AI agent via MCP",
      ),
    );
  });
  app.post("/mock/products/:id/publish", (req, res) => {
    const b: unknown = req.body;
    if (!isObject(b) || b.confirm !== true || !nonEmpty(b.recipientId))
      throw new ApiError(400, "Choose a recipient and confirm publication");
    res.json(
      publish(
        store,
        store.product(req.params.id),
        b.recipientId,
        ["840"],
        false,
        "Presenter via PIM",
      ),
    );
  });
}
