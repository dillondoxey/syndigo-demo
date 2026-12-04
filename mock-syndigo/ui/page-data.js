import { pathId } from "./shared.js";

async function allProducts(api) {
  let skip = 0;
  const rows = [];
  do {
    const page = await api("/mock/products?take=100&skip=" + skip);
    rows.push(...page.Products);
    skip += page.Products.length;
    if (!page.Products.length || skip >= page.TotalCount) break;
  } while (skip < 9900);
  return rows;
}
export async function loadPage(api, route, cachedConfig) {
  const { view, id, tab } = route;
  const [config, proposalCounts, products, proposals, record, history, proposal] = await Promise.all([
    cachedConfig || api("/mock/config"),
    api("/mock/proposals/summary"),
    view === "catalog" ? allProducts(api) : [],
    view === "queue" ? api("/mock/proposals?view=list&status=" + (route.reviewed ? "decided" : "pending")) : [],
    view === "record" ? api("/mock/products/" + pathId(id)) : null,
    view === "record" && tab === "history" ? api("/mock/history/" + pathId(id)) : [],
    view === "proposal" ? api("/mock/proposals/" + pathId(id) + "?view=detail") : null,
  ]);
  return { config, proposalCounts, products, proposals, record, history, proposal };
}
