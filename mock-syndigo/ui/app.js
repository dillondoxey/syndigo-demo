import { loadPage } from "./page-data.js";
import { catalog, filters, inventory } from "./catalog.js";
import { recordPage } from "./record.js";
import { proposalPage, queuePage } from "./proposals.js";
import { escapeHtml as h, icon, pathId, percent } from "./shared.js";

const el = (id) => document.getElementById(id);
const main = el("workspace");
const dialog = el("confirm-dialog");
const state = {
  products: [],
  proposals: [],
  notes: new Map(),
  changes: new Map(),
  openSections: new Set(),
};
let renderVersion = 0;
let currentProduct = "";
let lastRoute = "";
let mutationPending = false;
let liveTimer, toastTimer, fieldTimer;
document
  .querySelectorAll("[data-icon]")
  .forEach((node) => (node.innerHTML = icon(node.dataset.icon)));

async function api(url, data) {
  const response = await fetch(
    url,
    data === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
  );
  const value = await response.json();
  if (!response.ok) {
    const fields = (value.Errors || [])
      .map((err) => err.Attribute)
      .filter(Boolean);
    throw new Error(
      (value.Message || "Request failed") +
        (fields.length ? " · " + fields.join(", ") : ""),
    );
  }
  return value;
}
function route() {
  const [section, id, tab] = location.hash
    .slice(1)
    .replace(/^\//, "")
    .split("/");
  if (!section || section === "catalog") return { view: "catalog" };
  if (section === "products" && id)
    return {
      view: "record",
      id,
      tab: ["assets", "feedback", "history"].includes(tab) ? tab : "fields",
    };
  if (section === "proposals" && (!id || id === "reviewed"))
    return { view: "queue", reviewed: id === "reviewed" };
  if (section === "proposals" && id) return { view: "proposal", id };
  return { view: "unknown" };
}
function toast(message, error = false) {
  const box = el("notification");
  box.textContent = message;
  box.hidden = false;
  box.classList.toggle("error", error);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 6500);
}
function rememberFocus() {
  const node = document.activeElement;
  if (!node || !main.contains(node)) return null;
  const selector = node.id
    ? "#" + CSS.escape(node.id)
    : ["data-action", "data-index", "href", "data-field", "data-locale"]
        .filter((k) => node.hasAttribute(k))
        .map((k) => "[" + k + '="' + CSS.escape(node.getAttribute(k)) + '"]')
        .join("");
  return selector
    ? { selector, start: node.selectionStart, end: node.selectionEnd }
    : null;
}
function restoreFocus(saved) {
  if (!saved) return;
  const node = main.querySelector(saved.selector);
  if (!node) return;
  node.focus({ preventScroll: true });
  if (typeof saved.start === "number" && node.setSelectionRange)
    node.setSelectionRange(saved.start, saved.end);
}
function setNav(queue) {
  el("nav-queue").hidden = !queue && state.proposalCounts.total === 0;
  for (const [id, active] of [
    ["nav-catalog", !queue],
    ["nav-queue", queue],
  ]) {
    const link = el(id);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  el("pending-count").textContent = state.proposalCounts.pending;
}
function render(r) {
  const hash = location.hash || "#catalog";
  const moved = hash !== lastRoute;
  const focused = moved ? null : rememberFocus();
  if (moved && dialog.open) dialog.close();
  const queue = r.view === "queue" || r.view === "proposal";
  setNav(queue);
  if (r.view === "record") main.innerHTML = recordPage(state, r.tab);
  else if (r.view === "queue") main.innerHTML = queuePage(state, r.reviewed);
  else if (r.view === "proposal") main.innerHTML = proposalPage(state);
  else if (r.view === "catalog") main.innerHTML = catalog(state);
  else throw new Error("This workspace page could not be found.");
  document.title =
    (main.querySelector("h1")?.textContent || "Workspace") +
    " · Level Up Games & Hobby";
  main.setAttribute("aria-busy", "false");
  if (moved && lastRoute) {
    if (r.view !== "record" || !lastRoute.startsWith("#products/" + r.id))
      window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  } else restoreFocus(focused);
  lastRoute = hash;
  if (dialog.open && dialog.dataset.mode === "publish") publishStatus();
}
async function refresh() {
  const version = ++renderVersion;
  const hash = location.hash;
  const r = route();
  if (hash !== lastRoute) main.setAttribute("aria-busy", "true");
  try {
    const data = await loadPage(api, r, state.config);
    if (version !== renderVersion || hash !== location.hash) return;
    Object.assign(state, data);
    const { config, record } = data;
    state.marketplace = config.Recipients.find(
      (x) => x.Name === "Marketplace Partner",
    );
    state.storeRecipient = config.Recipients.find(
      (x) => x.Name === "Level Up Online Store",
    );
    if (record) {
      if (currentProduct !== r.id) {
        currentProduct = r.id;
        state.recipientId = sessionStorage.getItem("recipient:" + r.id);
        state.changes.clear();
        state.openSections = new Set(["Identity", "Marketing"]);
      }
      const linked = record.Product.LinkedRecipients;
      if (!linked.includes(state.recipientId)) {
        state.recipientId = linked.includes(state.marketplace.Id)
          ? state.marketplace.Id
          : linked[0];
      }
      if (!lastRoute.startsWith("#products/" + r.id))
        state.openSections.add("dq-" + state.recipientId);
    }
    render(r);
  } catch (e) {
    if (version !== renderVersion || hash !== location.hash) return;
    main.setAttribute("aria-busy", "false");
    main.innerHTML =
      '<section class="panel error-panel"><h1>Unable to load this page</h1><p>' +
      h(e.message) +
      '</p><button class="button" data-action="retry">Try again</button> <a href="#catalog">Return to catalog</a></section>';
  }
}
function refreshSoon() {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(refresh, 55);
}
function updateInventory() {
  if (!el("inventory-results")) return;
  el("inventory-results").innerHTML = inventory(state);
}
function showDialog(mode, title, body, action, label) {
  dialog.dataset.mode = mode;
  el("dialog-content").innerHTML =
    '<div class="dialog-body"><h2 id="dialog-title">' +
    title +
    "</h2>" +
    body +
    '<div class="dialog-actions"><button class="button" data-action="cancel" autofocus>Cancel</button><button class="button primary" id="dialog-confirm" data-action="' +
    action +
    '">' +
    label +
    "</button></div></div>";
  dialog.showModal();
}
function openPublish() {
  const recipient = state.config.Recipients.find((r) => r.Id === state.recipientId);
  if (!recipient) return;
  dialog.dataset.product = state.record.Product.Id;
  dialog.dataset.recipient = recipient.Id;
  showDialog(
    "publish",
    "Publish to " + h(recipient.Name) + "?",
    '<div id="publish-status" class="publish-status" role="status"></div>',
    "confirm-publish",
    "Confirm publication",
  );
  publishStatus();
}
function publishStatus() {
  if (!state.record || !el("publish-status")) return;
  const recipient = dialog.dataset.recipient;
  const readiness = state.record.Product.LinkedRecipients.includes(recipient)
    ? state.record.Quality[recipient]
    : null;
  const blocked = readiness?.Score !== 1;
  el("dialog-confirm").disabled = blocked || mutationPending;
  if (!readiness) {
    el("publish-status").textContent = "This recipient is no longer linked to the product.";
    return;
  }
  const score = "<p>Readiness Score <strong>" + percent(readiness.Score) + "</strong></p>";
  if (!blocked) {
    el("publish-status").innerHTML = score +
      "<strong>Ready to publish</strong><p>All recipient requirements are met. Confirm to publish this version of the product.</p>";
    return;
  }
  const issueGroups = [
    ["Critical issues", readiness.Issues.filter((i) => i.Severity === "Critical")],
    ["Remaining requirements", readiness.Issues.filter((i) => i.Severity !== "Critical")],
  ];
  el("publish-status").innerHTML = score +
    "<strong>Publication blocked</strong><p>Complete the requirements below to reach 100% before publishing.</p>" +
    issueGroups.map(([label, issues]) =>
      '<h3>' + label + " (" + issues.length + ")</h3>" +
      (issues.length ? "<ul>" + issues.map((i) =>
        "<li><strong>" + h(i.Attribute) + "</strong> · " + h(i.Message) + "</li>"
      ).join("") + "</ul>" : "")
    ).join("");
}
async function mutate(action) {
  if (mutationPending) return;
  mutationPending = true;
  const confirm = el("dialog-confirm");
  if (confirm) confirm.disabled = true;
  try {
    await action();
  } catch (e) {
    toast(e.message, true);
  } finally {
    mutationPending = false;
    if (confirm) confirm.disabled = false;
    if (dialog.open && dialog.dataset.mode === "publish") publishStatus();
  }
}
async function decide(action, index) {
  const p = state.proposal;
  if (!p) return;
  const changes =
    action === "approve-all"
      ? p.changes.filter((c) => c.approved === null)
      : [p.changes[index]];
  const note = (state.notes.get(p.proposalId) || "").trim();
  const approved = action !== "reject";
  await api("/mock/proposals/" + pathId(p.proposalId) + "/decision", {
    decidedBy: "Presenter via PIM",
    decisions: changes.map((c) => ({
      attribute: c.attribute,
      locale: c.locale,
      approved,
      ...(note ? { note } : {}),
    })),
  });
  state.notes.delete(p.proposalId);
  await refresh();
  toast(
    (approved ? "Approved " : "Rejected ") +
      changes.length +
      " " +
      (changes.length === 1 ? "field." : "fields."),
  );
}
function resetLocal() {
  Object.assign(filters, { search: "", category: "", sort: "score", page: 1 });
  state.notes.clear();
  state.changes.clear();
  for (const key of Object.keys(sessionStorage)) if (key.startsWith("recipient:")) sessionStorage.removeItem(key);
  currentProduct = "";
}
el("reset").addEventListener("click", () =>
  showDialog(
    "reset",
    "Reset demo?",
    "<p>Restore all seed products and clear proposals, imported edits and publications for everyone using this mock.</p>",
    "confirm-reset",
    "Reset demo",
  ),
);
document.querySelector(".skip-link").addEventListener("click", (e) => {
  e.preventDefault();
  main.focus();
});
document.addEventListener("input", (e) => {
  if (e.target.id === "search") {
    filters.search = e.target.value;
    filters.page = 1;
    updateInventory();
  }
  if (e.target.id === "review-note" && state.proposal)
    state.notes.set(state.proposal.proposalId, e.target.value);
});
document.addEventListener("change", (e) => {
  if (e.target.id === "category" || e.target.id === "sort") {
    filters[e.target.id] = e.target.value;
    filters.page = 1;
    updateInventory();
  }
  if (e.target.id === "record-recipient") {
    state.recipientId = e.target.value;
    sessionStorage.setItem("recipient:" + currentProduct, state.recipientId);
    state.openSections.add("dq-" + state.recipientId);
    render(route());
  }
});
main.addEventListener(
  "toggle",
  (e) => {
    const key = e.target.dataset.section;
    if (!key || !main.contains(e.target)) return;
    if (e.target.open) state.openSections.add(key);
    else state.openSections.delete(key);
  },
  true,
);
document.addEventListener("click", (e) => {
  const button = e.target.closest("button[data-action]");
  if (!button) {
    const row = e.target.closest("[data-record]");
    if (row && !e.target.closest("a") && !getSelection()?.toString())
      location.hash = "products/" + pathId(row.dataset.record);
    return;
  }
  const action = button.dataset.action;
  if (action === "retry") return refresh();
  if (action === "cancel") return dialog.close();
  if (action === "publish") return openPublish();
  if (action === "page") {
    filters.page = Number(button.dataset.page);
    updateInventory();
    main
      .querySelector(".page-button[aria-current]")
      ?.focus({ preventScroll: true });
    return;
  }
  if (action === "clear-filters") {
    Object.assign(filters, { category: "", search: "", page: 1 });
    render(route());
    el("search")?.focus();
    return;
  }
  if (action === "show-update") {
    const field = main.querySelector(".field.changed");
    if (field) {
      field.closest("details").open = true;
      field.focus();
      field.scrollIntoView({ block: "center" });
    }
    return;
  }
  if (["approve", "reject", "approve-all"].includes(action))
    return mutate(() => decide(action, Number(button.dataset.index)));
  if (action === "confirm-publish")
    return mutate(async () => {
      const id = dialog.dataset.product,
        recipient = dialog.dataset.recipient;
      const result = await api("/mock/products/" + pathId(id) + "/publish", {
        recipientId: recipient,
        confirm: true,
      });
      dialog.close();
      await refresh();
      toast(
        result.Published
          ? "Product published."
          : "This version is already published.",
      );
    });
  if (action === "confirm-reset")
    return mutate(async () => {
      await api("/mock/reset", {});
      dialog.close();
      resetLocal();
      if (location.hash !== "#catalog") location.hash = "catalog";
      else await refresh();
      toast("Demo restored to the seed catalog.");
    });
});
window.addEventListener("hashchange", refresh);
const stream = new EventSource("/mock/events");
let previouslyConnected = false;
stream.onopen = () => {
  const conn = el("connection");
  conn.className = "connection online";
  conn.lastElementChild.textContent = "Live";
  if (previouslyConnected) refreshSoon();
  previouslyConnected = true;
};
stream.onerror = () => {
  const conn = el("connection");
  conn.className = "connection offline";
  conn.lastElementChild.textContent = "Reconnecting";
};
for (const type of [
  "product.updated",
  "product.published",
  "proposal.created",
  "proposal.decided",
  "asset.created",
  "demo.reset",
]) {
  stream.addEventListener(type, (event) => {
    const data = JSON.parse(event.data);
    if (type === "demo.reset") {
      resetLocal();
      if (dialog.open) dialog.close();
      if (route().view === "proposal") location.hash = "proposals";
    }
    if (
      type === "product.updated" &&
      route().view === "record" &&
      route().id === data.productId
    ) {
      for (const c of data.changes) {
        state.changes.set(JSON.stringify([c.Attribute, c.Locale]), {
          ...c,
          at: Date.now(),
        });
        const field = main.querySelector('[data-field="' + CSS.escape(c.Attribute) + '"]');
        const group = field?.closest("[data-section]")?.dataset.section ??
          state.config?.Attributes.find((a) => a.Name === c.Attribute)?.Group;
        if (group) state.openSections.add(group);
      }
      clearTimeout(fieldTimer);
      fieldTimer = setTimeout(() => {
        state.changes.clear();
        if (route().view === "record") refreshSoon();
      }, 30500);
      toast(
        data.changes.length +
          " product " +
          (data.changes.length === 1 ? "field updated." : "fields updated."),
      );
    }
    const visible = route();
    if (visible.view === "record" && ["product.updated", "product.published"].includes(type) && data.productId !== visible.id) return;
    if (type === "asset.created") return; // A later product.updated event links the asset to its record.
    refreshSoon();
  });
}
refresh();
