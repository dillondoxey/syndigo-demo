import { z } from "zod";
import type { SyndigoClient } from "./client.js";

export const reportSection = z.enum(["summary", "applied", "needsReview", "worklist", "fieldDiff"]);

const reportRow = z.object({
  productId: z.string().uuid(),
  evidence: z.array(z.string()),
  productName: z.string().optional(),
  gtin: z.string().optional(),
  attribute: z.string().optional(),
  severity: z.string().optional(),
  recipients: z.array(z.string()).optional(),
  gates: z.array(z.string()).optional(),
  nextAction: z.string().optional(),
  reason: z.string().optional(),
  supplier: z.string().nullish(),
}).passthrough();
export const catalogRun = z.object({
  runId: z.string().uuid(),
  completedAt: z.string(),
  summary: z.object({
    productsScanned: z.number().int().nonnegative(),
    productsChanged: z.number().int().nonnegative(),
    appliedCount: z.number().int().nonnegative(),
    verifiedCount: z.number().int().nonnegative(),
    needsReviewCount: z.number().int().nonnegative(),
    publishedCount: z.number().int().nonnegative(),
  }).passthrough(),
  coverage: z.object({}).passthrough(),
  applied: z.array(reportRow),
  needsReview: z.array(reportRow),
});
type CatalogRun = z.infer<typeof catalogRun>;
// Runs are immutable. Keep two recent snapshots per connection policy for comparison
// and validate retained IDs upstream so a reset or retention expiry stays visible.
const snapshots = new WeakMap<SyndigoClient, Map<string, { report: CatalogRun; expires: number }>>();
const loads = new WeakMap<SyndigoClient, Map<string, Promise<CatalogRun>>>();

export function rememberReport(api: SyndigoClient, data: unknown, expectedId?: string) {
  const report = catalogRun.parse(data);
  if (expectedId && report.runId !== expectedId) throw new Error("The returned run ID does not match the requested report");
  const cache = snapshots.get(api) ?? new Map();
  cache.delete(report.runId);
  if (cache.size >= 2) cache.delete(cache.keys().next().value);
  cache.set(report.runId, { report, expires: Date.now() + 120_000 });
  snapshots.set(api, cache);
  return report;
}

export function readReport(api: SyndigoClient, id = "latest"): Promise<CatalogRun> {
  const pending = loads.get(api) ?? new Map<string, Promise<CatalogRun>>();
  const current = pending.get(id);
  if (current) return current;
  if (pending.size >= 4) throw new Error("Catalog report capacity reached. Retry the pinned page shortly.");
  const cache = snapshots.get(api);
  const cached = cache?.get(id);
  const path = `/mock/catalog-run/${id}`;
  async function loadSnapshot() {
    if (cached && cached.expires > Date.now()) {
      try {
        const status = await api.get<{ runId: string }>(path + "/status");
        if (status?.runId !== id) throw new Error("The returned run ID does not match the requested report");
        return cached.report;
      } catch (error) {
        if (cache?.get(id) === cached) cache.delete(id);
        throw error;
      }
    }
    return rememberReport(api, await api.get(path), id === "latest" ? undefined : id);
  }
  const load = loadSnapshot().finally(() => pending.delete(id));
  pending.set(id, load);
  loads.set(api, pending);
  return load;
}
type Row = z.infer<typeof reportRow>;
type Status = "decision" | "evidenceRequest" | "pendingAcceptance";
type Route = { kind: string; status: Status; owner: string; ask: string; priority: number; scope?: string };

// Each row has one immediate handoff. The raw row retains every concurrent gate.
function route(row: Row, index: number): Route {
  const gates = row.gates ?? [];
  const field = row.attribute ?? "field";
  const recordedSupplier = row.supplier?.trim();
  // The manufacturer's US product pages identify Ravensburger Verlag GmbH under the Ravensburger name.
  const supplier = recordedSupplier === "Ravensburger Verlag GmbH" ? "Ravensburger" : recordedSupplier;
  const recipientNames = [...new Set(row.recipients ?? [])].sort();
  const recipients = recipientNames.join(", ");
  const onProduct = { scope: row.productId };
  const evidenceOwner = supplier || "Supplier contact to identify";
  const supplierScope = { scope: JSON.stringify([supplier ? null : row.productId, recipientNames]) };
  function decision(kind: string, owner: string, ask: string, priority = 2): Route {
    return { kind, owner, ask, priority, status: "decision" };
  }
  function request(kind: string, owner: string, ask: string, priority = 3): Route {
    return { kind, owner, ask, priority, status: "evidenceRequest" };
  }
  if (gates.length && gates.every(g => g === "awaiting-recipient-acceptance"))
    return { kind: "Feedback acceptance", owner: recipients || "Recipient to identify", status: "pendingAcceptance", priority: 9,
      ask: "Accept the saved corrections or reply with the outstanding requirement for each feedback item.", ...(recipients ? {} : onProduct) };
  if (gates.includes("import-verification"))
    return { ...decision("Import verification", "Catalog operations", "Compare the saved value with import history before authorizing a retry.", 0), ...onProduct };
  if (gates.includes("reviewer-decision"))
    return { ...decision("Existing proposal", "Assigned proposal reviewer", "Check the recorded field decision and note before considering any change.", 0),
      scope: JSON.stringify([row.productId, field, row.locale]) };
  if (gates.includes("identity-mismatch"))
    return { ...decision("Item identity", "Item master owner", "Resolve the exact item, variant and GTIN against the cited source before using its field claims.", 0), ...onProduct };
  if (gates.includes("record-permission") || gates.includes("recipient-scope") || field === "LinkedRecipients")
    return { ...decision("Record permissions and scope", "Catalog owner", "Confirm the editable record, its owner and its applicable recipients.", 1), ...onProduct };
  if (gates.some(g => ["source-conflict", "source-authority", "stale-evidence"].includes(g)))
    return { ...request("Supplier evidence reconciliation", evidenceOwner, row.nextAction || "Obtain a current, authoritative statement for the disputed field.", 1),
      scope: String(index) };
  if (gates.some(g => ["changed-value", "candidate-quality", "validation", "changed-feedback", "unresolved-issue"].includes(g)))
    return { ...decision("Field reconciliation", "Catalog reviewer", row.nextAction || "Resolve the field's outstanding evidence and validation checks.", 1),
      scope: String(index) };
  const hasCandidate = row.proposedValue !== null && row.proposedValue !== undefined;
  if (/^(?:Package|Product) (?:Height|Width|Depth|Weight)$/.test(field) || field === "Case Pack Quantity") {
    if (hasCandidate)
      return decision("Packaging specification approval", "Packaging data owner",
        "Check the cited specification for the exact selling unit, package level and units before authorizing the proposed measurement or count.");
    return { ...request("Supplier item documentation", evidenceOwner,
      "Provide a dated specification by GTIN for each requested dimension, weight or case count. Label the units and package level."), ...supplierScope };
  }
  if (field === "Country of Origin") {
    if (hasCandidate)
      return decision("Country of origin approval", "Trade compliance owner",
        "Verify the origin declaration for the exact selling unit and authorize or correct the proposed country.");
    return { ...request("Supplier item documentation", evidenceOwner,
      "Provide the supplier’s country-of-origin declaration for each GTIN with an open origin field so trade compliance can approve the value."), ...supplierScope };
  }
  if (/^(Choking Hazard Warning|Prop 65 Warning(?: Text)?|Minimum Age \(years\)|Material|Batter(?:y|ies)\b|ESRB\b)/.test(field)) {
    const [kind, source] = field.startsWith("Batter") ? ["Battery disclosure", "battery requirements, inclusion, type and count on the exact unit"]
      : field.startsWith("ESRB") ? ["Game rating", "the official rating and descriptors for this platform and edition"]
      : ["Package compliance", "the exact on-pack warning, age statement or material declaration for the listed fields"];
    if (hasCandidate)
      return decision(kind, "Compliance owner", "Review the cited source against " + source + " and authorize or correct the proposed field value.", 0);
    return request(kind, "Compliance owner", "Obtain and verify " + source + " for each listed GTIN.", 0);
  }
  if (field === "Images" || /Image$|^Screenshot|^Product Video URL$|^Manual\/Instructions PDF$/.test(field))
    return request("Listing assets", "Digital asset owner", "Supply the missing distinct product views or corrected files. Confirm rights and the affected recipient’s asset requirements.", 1);
  if (field === "MSRP (USD)")
    return decision("US list price", "Pricing owner", "Confirm the official US list price and effective date for each exact selling unit.");
  if (["Product Status", "Release Date", "Street Date", "Discontinue Date"].includes(field))
    return decision("Lifecycle status and dates", "Merchandising owner", "Confirm the current lifecycle status and effective dates against each selling unit’s release or discontinuation record.");
  if (field === "Last Verified Date")
    return request("Record verification", "Catalog item owner", "Verify the exact records against current supplier evidence and record the actual verification date.");
  if (["GTIN", "Product Name", "Brand", "Manufacturer", "Manufacturer Part Number", "Product Type", "Target Audience", "TaxonomyNodes"].includes(field))
    return decision("Item master and classification", "Item master owner", "Check the selling-unit master and approve the exact identity or classification fields.", 1);
  if (gates.includes("recipient-feedback"))
    return { ...request("Recipient feedback", "Catalog content owner", "Check the recipient’s open feedback and provide a field value and exact-item evidence that satisfy it."), ...onProduct };
  if (gates.includes("missing-evidence")) {
    if (/^(?:Short Description|Long Description|Feature Bullet [1-5]|Search Keywords)$/.test(field))
      return request("Listing copy", "Catalog content owner", "Source the missing product facts and supply listing copy for each affected GTIN, field, locale and recipient.");
    return { ...request("Field evidence", "Catalog item owner", row.nextAction || "Supply a field-specific exact-item source."), scope: String(index) };
  }
  return { ...decision("Field review", "Catalog reviewer", row.nextAction || "Inspect the field and confirm its next action."), scope: String(index) };
}

function buildReviewGroups(report: CatalogRun) {
  if (report.summary.needsReviewCount !== report.needsReview.length)
    throw new Error("Saved review count differs from the full needsReview section");
  const groups = new Map<string, { route: Route; asks: Set<string>; rowIndexes: number[] }>();
  report.needsReview.forEach((row, index) => {
    const handoff = route(row, index);
    const key = JSON.stringify([handoff.status, handoff.kind, handoff.owner, handoff.scope]);
    const group = groups.get(key) ?? { route: handoff, asks: new Set<string>(), rowIndexes: [] };
    group.asks.add(handoff.ask);
    group.rowIndexes.push(index);
    groups.set(key, group);
  });
  return [...groups.values()].map(({ route, asks, rowIndexes }) => {
    const rows = rowIndexes.map(index => report.needsReview[index]);
    const critical = rows.filter(row => row.severity === "Critical");
    const example = critical[0] ?? rows[0];
    return { status: route.status, task: route.kind, owner: route.owner, ask: [...asks].join(" "), priority: route.priority,
      rowCount: rows.length, criticalRows: critical.length, productCount: new Set(rows.map(row => row.productId)).size,
      fields: [...new Set(rows.map(row => row.attribute ?? "Unspecified field"))],
      recipients: [...new Set(rows.flatMap(row => row.recipients ?? []))].sort(),
      example: { productId: example.productId, productName: example.productName, gtin: example.gtin, attribute: example.attribute,
        currentValue: previewValue(example.currentValue), proposedValue: previewValue(example.proposedValue),
        reason: compact(example.reason), source: example.evidence.find(note => note.startsWith("https://") && note.length <= 2048) },
      rowIndexes };
  }).sort((a, b) => Number(b.criticalRows > 0) - Number(a.criticalRows > 0) ||
    Number(b.status === "decision") - Number(a.status === "decision") || a.priority - b.priority || b.criticalRows - a.criticalRows || b.rowCount - a.rowCount || a.rowIndexes[0] - b.rowIndexes[0])
    .map(({ priority, ...group }, index) => ({ groupId: "group-" + (index + 1), ...group }));
}

const groupedReports = new WeakMap<CatalogRun, ReturnType<typeof buildReviewGroups>>();
function reviewGroups(report: CatalogRun) {
  const cached = groupedReports.get(report);
  if (cached) return cached;
  const groups = buildReviewGroups(report);
  groupedReports.set(report, groups);
  return groups;
}

function compact(value: string | undefined) {
  return value && value.length > 150 ? value.slice(0, 149) + "…" : value;
}
function previewValue(value: unknown) {
  if (typeof value === "string") return compact(value);
  const serialized = JSON.stringify(value);
  return serialized && serialized.length > 150 ? compact(serialized) : value;
}

export function catalogRunSummary(report: CatalogRun, uiBase = "") {
  const { runId, completedAt, summary, coverage } = report;
  const groups = reviewGroups(report);
  const byStatus = { decision: { groups: 0, rows: 0 }, evidenceRequest: { groups: 0, rows: 0 }, pendingAcceptance: { groups: 0, rows: 0 } };
  for (const group of groups) {
    byStatus[group.status].groups++;
    byStatus[group.status].rows += group.rowCount;
  }
  const actionable = groups.filter(group => group.status !== "pendingAcceptance");
  const priorityGroups = actionable.slice(0, 3);
  // Keep a decision the reviewer can make visible when critical evidence requests fill the preview.
  const direct = actionable.find(group => group.status === "decision");
  if (direct && !priorityGroups.includes(direct)) priorityGroups[2] = direct;
  const topThree = priorityGroups.map(({ groupId, status, task, owner, ask, rowCount, criticalRows, productCount, example }) => ({
      groupId, status, task, owner: compact(owner), ask: ask.length > 320 ? ask.slice(0, 319) + "…" : ask, rowCount, criticalRows, productCount,
      example: { ...example, productName: compact(example.productName), attribute: compact(example.attribute),
        gtin: compact(example.gtin), productUrl: uiBase + "/#products/" + example.productId },
    }));
  const criticalRows = groups.reduce((sum, group) => sum + group.criticalRows, 0);
  return { runId, completedAt, summary, coverage, reviewWorklist: {
    groupCount: groups.length, rowCount: report.needsReview.length, byStatus, criticalRows,
    criticalRowsOutsideTopThree: criticalRows - topThree.reduce((sum, group) => sum + group.criticalRows, 0), topThree,
  } };
}

function linkedRow(row: Row, uiBase: string) {
  return { ...row, evidence: row.evidence.map(note => note.startsWith("/mock/catalog-evidence/") ? uiBase + note : note),
    productUrl: uiBase + "/#products/" + row.productId };
}

export function catalogFieldDiff(before: CatalogRun, after: CatalogRun, gtin: string, attribute: string,
  skip: number, take: number, offset: number, uiBase: string) {
  const canonicalGtin = gtin.padStart(14, "0");
  type FieldState = { applied: Row | null; needsReview: Row | null };
  const fields = new Map<string, { productId: string; locale: string; before: FieldState; after: FieldState }>();
  for (const [stage, report] of [["before", before], ["after", after]] as const) {
    for (const section of ["applied", "needsReview"] as const) {
      for (const row of report[section]) {
        if (row.gtin?.padStart(14, "0") !== canonicalGtin || row.attribute !== attribute) continue;
        const locale = String(row.locale ?? "");
        const key = JSON.stringify([row.productId, locale]);
        const field = fields.get(key) ?? { productId: row.productId, locale,
          before: { applied: null, needsReview: null }, after: { applied: null, needsReview: null } };
        field[stage][section] = linkedRow(row, uiBase);
        fields.set(key, field);
      }
    }
  }
  const header = { runId: after.runId, compareToRunId: before.runId, section: "fieldDiff", gtin: canonicalGtin,
    attribute, total: fields.size, skip };
  const items = [...fields.values()].slice(skip, skip + take).map(field => {
    const oldGates = field.before.needsReview?.gates ?? [];
    const newGates = field.after.needsReview?.gates ?? [];
    return { ...field, addedGates: newGates.filter(g => !oldGates.includes(g)),
      removedGates: oldGates.filter(g => !newGates.includes(g)) };
  });
  return pageRows(header, items, offset);
}

export function catalogRunPage(
  report: CatalogRun,
  section: "applied" | "needsReview" | "worklist",
  skip: number,
  take: number,
  offset: number,
  uiBase: string,
  groupId?: string,
) {
  if (groupId && section !== "needsReview") throw new Error("Use groupId with section needsReview");
  const groups = section === "worklist" || groupId ? reviewGroups(report) : [];
  const group = groupId ? groups.find(g => g.groupId === groupId) : undefined;
  if (groupId && !group) throw new Error("Unknown review group for this run");
  const source = section === "worklist" ? groups : report[section];
  const total = group ? group.rowIndexes.length : source.length;
  const header = { runId: report.runId, section, ...(groupId ? { groupId } : {}), total, skip };
  const slice = group ? group.rowIndexes.slice(skip, skip + take).map(i => report.needsReview[i]) : source.slice(skip, skip + take);
  const items = slice.map(row => "productId" in row ? linkedRow(row, uiBase) : row);
  return pageRows(header, items, offset);
}

// Keep report pages small enough for a chat client to receive complete JSON.
const PAGE_CHARS = 12_000;
function pageRows(header: { total: number; skip: number }, items: unknown[], offset: number) {
  const { skip, total } = header;
  const rows = [];
  let chars = 0;
  for (const item of items) {
    const size = JSON.stringify(item, null, 2).length;
    if (chars + size > PAGE_CHARS && rows.length) break;
    if (size > PAGE_CHARS) {
      // Even a single long attribute can exceed the tool response budget.
      const serialized = JSON.stringify(item);
      if (offset >= serialized.length) throw new Error("offset exceeds the length of this report row");
      const end = Math.min(offset + 1800, serialized.length);
      const nextOffset = end < serialized.length ? end : null;
      return {
        ...header, rows, rowFragment: { offset, text: serialized.slice(offset, end), nextOffset },
        nextSkip: nextOffset !== null ? skip : skip + 1 < total ? skip + 1 : null,
      };
    }
    chars += size;
    rows.push(item);
  }
  if (offset !== 0) throw new Error("offset is only valid when continuing a fragmented report row");
  const end = skip + rows.length;
  return { ...header, rows, nextSkip: end < total ? end : null };
}
