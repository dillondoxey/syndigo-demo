export function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
}

const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
  inbox:
    '<path d="M3 13 6 4h12l3 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 13h5l2 3h4l2-3h5"/>',
  box: '<path d="m12 2 9 5-9 5-9-5zM3 7v10l9 5 9-5V7M12 12v10M7.5 4.5l9 5"/>',
  alert:
    '<path d="m10.3 4-8 14a1.8 1.8 0 0 0 1.6 2.6H20a1.8 1.8 0 0 0 1.6-2.6l-8-14a1.9 1.9 0 0 0-3.3 0Z"/><path d="M12 9v4.5M12 17h.01"/>',
  chart: '<path d="M3 3v17h18M7 15v-3m5 3V8m5 7V5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  reset: '<path d="M3 5v5h5M3.4 10A8.3 8.3 0 1 1 4 16"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  sort: '<path d="M7 4v16M4 7l3-3 3 3M14 7h7m-7 5h5m-5 5h3"/>',
  filter: '<path d="M3 7h18M6 12h12m-9 5h6"/>',
  external:
    '<path d="M14 3h7v7m0-7L10 14M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  send: '<path d="m3 10 18-7-7 18-3-8zM11 13 21 3"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  sliders:
    '<path d="M3 6h7m4 0h7M3 12h11m4 0h3M3 18h3m4 0h11"/><circle cx="12" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
};
export function icon(name) {
  return (
    '<svg class="icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    (paths[name] || "") +
    "</svg>"
  );
}

// Original category illustrations. Catalog thumbnails use no manufacturer artwork.
const art = {
  turbine:
    '<path d="m15 42 5-13 5 1 4 12z" fill="#556769"/><circle cx="18" cy="41" r="4" fill="#263d42"/><circle cx="30" cy="41" r="4" fill="#263d42"/><path d="m24 30 2-9" stroke="#263d42" stroke-width="3"/><path d="m26 21-3-13q5-5 8 1zM26 21l13 3q3 6-4 7zM26 21 16 30q-7-1-3-7z" fill="#fbfcf1" stroke="#496f69" stroke-width="1.3"/><circle cx="26" cy="21" r="3" fill="#ec945f"/>',
  game: '<path d="m11 10 21-4 5 3-1 33-21 5-5-4z" fill="#483c69"/><path d="m15 13 19-4-1 30-19 5z" fill="#715da0"/><path d="m16 28 6-8 3 3 6-8v18l-15 4z" fill="#c6c9a0"/><path d="m20 29 5-7 5 8-13 4z" fill="#7d9e92"/><circle cx="20" cy="18" r="2" fill="#ffdb9b"/><path d="m13 11 17-3" stroke="#b5a7c9" stroke-width="2"/>',
  cards:
    '<g stroke="#514a80" stroke-width="1.3"><rect x="9" y="11" width="21" height="29" rx="2" transform="rotate(-16 19 25)" fill="#a69ed3"/><rect x="15" y="9" width="22" height="32" rx="2" transform="rotate(11 25 24)" fill="#f1d4ae"/><path d="m26 15 7 10-9 10-6-12z" fill="#b66f70"/><path d="m25 20 3 5-4 5-2-6z" fill="#ffe6c2"/></g>',
  headset:
    '<path d="M9 29v-5a15 15 0 0 1 30 0v6" fill="none" stroke="#303b4c" stroke-width="6"/><path d="M10 24a14 14 0 0 1 28 0" fill="none" stroke="#8299b0" stroke-width="2"/><rect x="8" y="24" width="9" height="14" rx="4" fill="#4f6078"/><rect x="31" y="24" width="9" height="14" rx="4" fill="#4f6078"/><path d="M35 37q-1 6-12 5" fill="none" stroke="#344256" stroke-width="2"/><rect x="21" y="39" width="7" height="4" rx="2" fill="#344256"/>',
  robot:
    '<path d="M12 25h24l5 11H7z" fill="#6483a5"/><rect x="15" y="15" width="17" height="13" rx="3" fill="#ebbc79"/><path d="m24 15 4-7" stroke="#4b5365" stroke-width="2"/><circle cx="29" cy="7" r="2.3" fill="#dd866f"/><rect x="18" y="18" width="11" height="4" rx="1.4" fill="#485769"/><rect x="7" y="33" width="34" height="8" rx="4" fill="#435466"/><g fill="#9babc0"><circle cx="13" cy="37" r="2"/><circle cx="24" cy="37" r="2"/><circle cx="35" cy="37" r="2"/></g>',
  dice: '<path d="m7 17 18-9 16 8v18l-18 9-16-9z" fill="#b9a0d1"/><path d="m7 17 16 8 18-9-16-8z" fill="#e7c8e6"/><path d="M23 25v18l18-9V16z" fill="#8d719e"/><g fill="#513f65"><ellipse cx="24" cy="16" rx="3" ry="1.8"/><circle cx="14" cy="25" r="2"/><circle cx="18" cy="34" r="2"/><circle cx="29" cy="31" r="2"/><circle cx="35" cy="24" r="2"/></g>',
  controller:
    '<path d="M13 15q-6 0-9 16-2 10 5 9l8-8h14l7 7q8 4 6-8-3-17-10-16z" fill="#606f88"/><path d="M11 23h9m-4.5-4.5v9" stroke="#dbe3e6" stroke-width="2.8"/><circle cx="35" cy="21" r="2" fill="#e4b68b"/><circle cx="39" cy="25" r="2" fill="#bf9cbc"/><circle cx="30" cy="25" r="2" fill="#c3d7be"/>',
  paint:
    '<g stroke="#5c666e" stroke-width="1.5"><rect x="7" y="22" width="15" height="19" rx="3" fill="#98b8b4"/><rect x="8" y="18" width="13" height="6" rx="2" fill="#516978"/><rect x="25" y="17" width="15" height="24" rx="3" fill="#e4a090"/><rect x="26" y="13" width="13" height="6" rx="2" fill="#516978"/></g><path d="M9 30h11m7-2h11" stroke="#f6f1df" stroke-width="5"/>',
};
export function thumbnail(p) {
  const type = p.ProductType || "";
  const key =
    type === "Video Game"
      ? "game"
      : type === "Headset"
        ? "headset"
        : type.includes("Card")
          ? "cards"
          : type.includes("Paint")
            ? "paint"
            : type === "RC"
              ? "robot"
              : type === "Model Kit"
                ? "turbine"
                : type === "Board Game"
                  ? "dice"
                  : "controller";
  const bg = {
    turbine: "#e1ece5",
    game: "#e7e4ef",
    cards: "#f0e6d7",
    headset: "#e0e8ef",
    robot: "#e6eaee",
    dice: "#eee3ee",
    controller: "#e1e9e8",
    paint: "#ede5da",
  }[key];
  return (
    '<span class="thumb thumb-' +
    key +
    '"><svg aria-hidden="true" width="46" height="46" viewBox="0 0 48 48"><rect width="48" height="48" rx="7" fill="' +
    bg +
    '"/><ellipse cx="24" cy="42" rx="17" ry="2" fill="#263342" opacity=".09"/>' +
    art[key] +
    "</svg></span>"
  );
}

export function valueText(v) {
  if (v == null || v === "") return "Empty";
  if (Array.isArray(v)) return v.map(valueText).join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object")
    return v.UOM ? v.Value + " " + v.UOM : JSON.stringify(v);
  return String(v);
}
export function sourceLink(raw, label) {
  try {
    const snapshot = /^\/mock\/catalog-evidence\/[a-zA-Z0-9_-]+$/.test(raw);
    const u = snapshot ? new URL(raw, window.location.origin) : new URL(raw);
    if (!["https:", "http:"].includes(u.protocol)) return escapeHtml(raw);
    return (
      '<a class="source-link" target="_blank" rel="noopener noreferrer" title="' +
      escapeHtml(u.href) +
      '" href="' +
      escapeHtml(u.href) +
      '">' +
      escapeHtml(label || (snapshot ? "Saved source observation" : u.hostname.replace(/^www\./, ""))) +
      " " +
      icon("external") +
      "</a>"
    );
  } catch {
    return escapeHtml(raw);
  }
}
export const percent = (score) => Math.round(score * 100) + "%";
export const tone = (score) =>
  score < 0.7 ? "danger" : score < 0.9 ? "warning" : "success";
export const badge = (s, color = "neutral") =>
  '<span class="badge ' + color + '">' + escapeHtml(s) + "</span>";
export function scoreBadge(q) {
  return (
    '<span class="score ' +
    tone(q.Score) +
    '" title="' +
    q.CriticalCount +
    " critical issues, " +
    q.WarningCount +
    ' warnings">' +
    percent(q.Score) +
    "</span>"
  );
}
export const dateTime = (iso) =>
  !iso
    ? "—"
    : new Date(iso).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
export const pathId = (id) => encodeURIComponent(id);
export function pageTop(title, ancestors = [], current = title, actions = "") {
  const crumbs = ancestors.map(([label, href]) =>
    '<a href="' + escapeHtml(href) + '">' + escapeHtml(label) + "</a>",
  );
  crumbs.push('<span aria-current="page">' + escapeHtml(current) + "</span>");
  return (
    '<div class="topline"><nav class="breadcrumb" aria-label="Breadcrumb">' +
    crumbs.join(icon("right")) +
    '</nav><span class="workspace-label">Level Up Games &amp; Hobby · Demo PIM (mock)</span></div>' +
    '<div class="page-heading"><h1>' +
    escapeHtml(title) +
    "</h1>" +
    actions +
    "</div>"
  );
}
export function emptyState(symbol, title, description) {
  return (
    '<div class="empty-state"><span class="empty-icon">' +
    icon(symbol) +
    "</span><h3>" +
    escapeHtml(title) +
    "</h3><p>" +
    escapeHtml(description) +
    "</p></div>"
  );
}
