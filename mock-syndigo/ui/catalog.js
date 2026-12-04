import {
  badge,
  emptyState,
  escapeHtml as h,
  icon,
  pageTop,
  pathId,
  percent,
  scoreBadge,
  thumbnail,
} from "./shared.js";

const perPage = 8;
const normalize = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
export const filters = { search: "", category: "", sort: "score", page: 1 };
function stat(symbol, label, value, caption, color) {
  return (
    '<article class="stat stat-' +
    color +
    '"><div class="stat-top"><span class="stat-label">' +
    label +
    '</span><span class="stat-icon">' +
    icon(symbol) +
    '</span></div><strong class="stat-value">' +
    value +
    '</strong><span class="stat-caption">' +
    caption +
    "</span></article>"
  );
}
const selected = (a, b) => (a === b ? " selected" : "");
export function catalog(state) {
  const { products, proposalCounts, marketplace } = state;
  const categories = [...new Set(products.map((p) => p.Category))].sort();
  const critical = products.reduce(
    (n, p) => n + p.Quality[marketplace.Id].CriticalCount,
    0,
  );
  const affected = products.filter(
    (p) => p.Quality[marketplace.Id].CriticalCount,
  ).length;
  const average =
    products.reduce((n, p) => n + p.Quality[marketplace.Id].Score, 0) /
    (products.length || 1);
  const fields = proposalCounts.pendingFields;
  return (
    pageTop("Product catalog") +
    '<div class="stats">' +
    stat(
      "box",
      "Catalog products",
      products.length,
      "Across " + categories.length + " categories",
      "products",
    ) +
    stat(
      "alert",
      "Critical issues",
      critical,
      "Marketplace · " + affected + " affected products",
      "critical",
    ) +
    stat(
      "chart",
      "Readiness Score",
      percent(average),
      "Marketplace Partner average",
      "quality",
    ) +
    (proposalCounts.total ? stat(
      "inbox",
      "Pending reviews",
      proposalCounts.pending,
      fields + (fields === 1 ? " field" : " fields") + " awaiting a decision",
      "reviews",
    ) : "") +
    "</div>" +
    '<section class="panel catalog-panel" aria-labelledby="inventory-title"><div class="panel-heading"><h2 id="inventory-title">Product inventory</h2><span class="count-pill">' +
    products.length +
    " products</span></div>" +
    '<div class="toolbar"><label class="search-control">' +
    icon("search") +
    '<span class="sr-only">Search products by name or GTIN</span><input id="search" type="search" autocomplete="off" placeholder="Search product name or GTIN…" value="' +
    h(filters.search) +
    '"></label>' +
    '<label class="select-control">' +
    icon("filter") +
    '<span class="sr-only">Category</span><select id="category"><option value="">All categories</option>' +
    categories
      .map(
        (c) =>
          "<option" + selected(c, filters.category) + ">" + h(c) + "</option>",
      )
      .join("") +
    "</select></label>" +
    '<label class="select-control sort-control">' +
    icon("sort") +
    '<span class="sr-only">Sort products</span><select id="sort">' +
    [
      ["score", "Marketplace · lowest first"],
      ["-score", "Marketplace · highest first"],
      ["store", "Online store · lowest first"],
      ["name", "Product name · A to Z"],
    ]
      .map(
        ([k, v]) =>
          '<option value="' +
          k +
          '"' +
          selected(k, filters.sort) +
          ">" +
          v +
          "</option>",
      )
      .join("") +
    "</select></label></div>" +
    '<div id="inventory-results">' +
    inventory(state) +
    "</div></section>"
  );
}
export function inventory({ products, marketplace, storeRecipient }) {
  const query = normalize(filters.search.trim());
  const rows = products
    .filter(
      (p) =>
        (!filters.category || p.Category === filters.category) &&
        (!query ||
          normalize(p.Name || "").includes(query) ||
          (p.GTIN || "").includes(query)),
    )
    .sort((a, b) => {
      if (filters.sort === "name")
        return String(a.Name || "").localeCompare(String(b.Name || ""));
      const id = filters.sort === "store" ? storeRecipient.Id : marketplace.Id;
      return (
        (a.Quality[id].Score - b.Quality[id].Score) *
          (filters.sort === "-score" ? -1 : 1) ||
        String(a.GTIN || a.Id).localeCompare(String(b.GTIN || b.Id))
      );
    });
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  filters.page = Math.min(pages, Math.max(1, filters.page));
  const offset = (filters.page - 1) * perPage;
  if (!rows.length)
    return (
      emptyState(
        "search",
        "No matching products",
        "Try another name, GTIN or category.",
      ) +
      '<div class="empty-actions"><button class="button" data-action="clear-filters">Clear filters</button></div>'
    );
  const body = rows
    .slice(offset, offset + perPage)
    .map((p) => {
      const market = p.Quality[marketplace.Id];
      return (
        '<tr data-record="' +
        h(p.Id) +
        '" class="' +
        (market.CriticalCount ? "has-critical" : "") +
        '"><td><a class="product-cell" href="#products/' +
        pathId(p.Id) +
        '">' +
        thumbnail(p) +
        '<span class="product-text"><strong class="product-name">' +
        h(p.Name || "Unnamed product") +
        '</strong><span class="gtin">' +
        h(p.GTIN || "GTIN missing") +
        '</span></span></a></td><td class="category-cell">' +
        h(p.Category) +
        "</td><td>" +
        badge(
          p.Status,
          p.Status === "Active"
            ? "active"
            : p.Status === "Pre-Order"
              ? "preorder"
              : "neutral",
        ) +
        "</td><td>" +
        scoreBadge(p.Quality[storeRecipient.Id]) +
        "</td><td>" +
        scoreBadge(market) +
        "</td><td>" +
        (market.CriticalCount
          ? '<span class="critical-count">' +
            icon("alert") +
            market.CriticalCount +
            "</span>"
          : '<span class="no-issues">0</span>') +
        '</td><td class="row-arrow">' +
        icon("right") +
        "</td></tr>"
      );
    })
    .join("");
  return (
    '<div class="table-scroll"><table class="catalog-table"><caption class="sr-only">Readiness Score by recipient. Critical counts are for Marketplace Partner.</caption><thead><tr><th scope="col">Product / GTIN</th><th scope="col">Category</th><th scope="col">Status</th><th scope="col">Online store<small>Readiness Score</small></th><th scope="col">Marketplace<small>Readiness Score</small></th><th scope="col">Critical</th><th scope="col"><span class="sr-only">Open record</span></th></tr></thead><tbody>' +
    body +
    "</tbody></table></div>" +
    '<div class="panel-footer"><span role="status">Showing ' +
    (offset + 1) +
    "–" +
    Math.min(rows.length, offset + perPage) +
    " of " +
    rows.length +
    ' products</span><nav class="pagination" aria-label="Inventory pages"><button class="icon-button" data-action="page" data-page="' +
    (filters.page - 1) +
    '" aria-label="Previous page"' +
    (filters.page === 1 ? " disabled" : "") +
    ">" +
    icon("left") +
    "</button>" +
    Array.from(
      { length: pages },
      (_, i) =>
        '<button class="page-button" data-action="page" data-page="' +
        (i + 1) +
        '"' +
        (filters.page === i + 1 ? ' aria-current="page"' : "") +
        ">" +
        (i + 1) +
        "</button>",
    ).join("") +
    '<button class="icon-button" data-action="page" data-page="' +
    (filters.page + 1) +
    '" aria-label="Next page"' +
    (filters.page === pages ? " disabled" : "") +
    ">" +
    icon("right") +
    "</button></nav></div>"
  );
}
