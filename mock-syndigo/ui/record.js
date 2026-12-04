import {
  badge,
  dateTime,
  emptyState,
  escapeHtml as h,
  icon,
  pageTop,
  pathId,
  percent,
  sourceLink,
  thumbnail,
  tone,
  valueText,
} from "./shared.js";
import { productFieldGroups } from "./field-scope.js";

const tabs = [
  ["fields", "Product fields"],
  ["assets", "Assets"],
  ["feedback", "Retailer feedback"],
  ["history", "Change history"],
];
const fieldKey = (name, locale) => JSON.stringify([name, locale]);
export function recordPage(state, tab) {
  const { record, config, history } = state;
  const { Product: p, Feedback, Quality, PublicationStatuses } = record;
  const linked = config.Recipients.filter((r) => p.LinkedRecipients.includes(r.Id));
  const selected = linked.find((r) => r.Id === state.recipientId);
  const recipients = selected ? [selected, ...linked.filter((r) => r !== selected)] : [];
  const summary = record.Summary;
  const names = p.Values.find((v) => v.Name === "Product Name")?.ValuesByLocale || {};
  const name = summary?.Name || names["en-US"] || Object.values(names)[0] || p.Identifiers.GTIN;
  const ancestors = [["Product catalog", "#catalog"]];
  if (tab !== "fields") ancestors.push([name, "#products/" + pathId(p.Id)]);
  const tabLinks = tabs
    .map(
      ([key, label]) =>
        '<a href="#products/' +
        pathId(p.Id) +
        "/" +
        key +
        '"' +
        (key === tab ? ' aria-current="page"' : "") +
        ">" +
        label +
        (key === "history"
          ? ' <span class="tab-count">' + record.HistoryCount + "</span>"
          : "") +
        "</a>",
    )
    .join("");
  const metadata =
    '<div class="record-meta">' +
    (summary
      ? thumbnail(summary) +
        badge(
          summary.Status,
          summary.Status === "Active" ? "active" : "preorder",
        ) +
        "<span>" +
        h(summary.Category) +
        "</span>"
      : "") +
    '<span class="gtin">GTIN ' +
    h(p.Identifiers.GTIN) +
    "</span></div>";
  const pending = record.PendingProposalIds;
  const proposals = pending.length
    ? '<div class="review-banner">' +
      icon("inbox") +
      "<span>" +
      pending.length +
      " pending " +
      (pending.length === 1 ? "proposal" : "proposals") +
      '</span><a href="#proposals/' +
      pathId(pending[0]) +
      '">Review changes ' +
      icon("right") +
      "</a></div>"
    : "";
  const main =
    tab === "history"
      ? historyPanel(history, config)
      : tab === "assets"
        ? assetsPanel(p)
        : tab === "feedback"
          ? feedbackPanel(Feedback.filter((f) => f.RecipientId === selected?.Id), selected)
          : fieldsPanel(state);
  return (
    pageTop(
      name,
      ancestors,
      tab === "fields" ? name : tabs.find(([key]) => key === tab)[1],
      selected
        ? '<div class="record-actions"><label for="record-recipient">Recipient</label>' +
          '<select id="record-recipient">' +
          linked.map((r) =>
            '<option value="' + h(r.Id) + '"' + (r.Id === selected.Id ? " selected" : "") +
            ">" + h(r.Name) + "</option>"
          ).join("") +
          '</select><button class="button primary" data-action="publish">' +
          icon("send") + " Publish</button></div>"
        : "",
    ) +
    metadata +
    proposals +
    '<div class="record-layout"><section class="record-main"><nav class="record-tabs" aria-label="Product sections">' +
    tabLinks +
    "</nav>" +
    main +
    "</section>" +
    '<aside class="quality-sidebar"><h2>Recipient readiness</h2>' +
    (selected ? recipients.map((r) =>
      readiness(r, Quality[r.Id], PublicationStatuses[r.Id], r === selected, state.openSections)
    ).join("") : "<p>No linked recipients.</p>") +
    "</aside></div>"
  );
}
function readiness(r, q, status, selected, openSections) {
  const statusTone = { Synchronized: "success", "Changes Pending": "warning" };
  return `<article class="panel readiness-card${selected ? " selected" : ""}">
    <div class="recipient-label">${selected ? "Selected recipient" : "Other recipient"}</div>
    <h3>${h(r.Name)}</h3>
    <div class="publication-line"><span>Publication status</span>${badge(status, statusTone[status])}</div>
    <div class="readiness-heading"><span>Readiness Score</span><span class="score ${tone(q.Score)}">${percent(q.Score)}</span></div>
    ${selected ? requirementDetails(r, q, openSections) : ""}
  </article>`;
}
function requirementDetails(r, q, openSections) {
  const issues = [...q.Issues].sort(
    (a, b) =>
      (a.Severity === "Critical" ? 0 : 1) - (b.Severity === "Critical" ? 0 : 1),
  );
  return (
    '<progress class="quality-meter ' +
    tone(q.Score) +
    '" max="100" value="' +
    Math.round(q.Score * 100) +
    '" aria-label="' +
    h(r.Name) +
    ' Readiness Score"></progress>' +
    '<div class="issue-totals">' +
    badge(
      q.CriticalCount + " critical",
      q.CriticalCount ? "danger" : "neutral",
    ) +
    " " +
    badge(
      q.WarningCount + (q.WarningCount === 1 ? " warning" : " warnings"),
      q.WarningCount ? "warning" : "neutral",
    ) +
    "</div>" +
    (issues.length
      ? '<details class="issues" data-section="dq-' +
        h(r.Id) +
        '"' +
        (openSections.has("dq-" + r.Id) ? " open" : "") +
        "><summary>View " +
        issues.length +
        (issues.length === 1 ? " issue" : " issues") +
        '</summary><ul class="issue-list">' +
        issues
          .map(
            (issue) =>
              '<li><span class="issue-dot ' +
              (issue.Severity === "Critical" ? "danger" : "warning") +
              '"></span><div><strong>' +
              h(issue.Attribute) +
              "</strong><small>" +
              h(issue.Severity) +
              " · " +
              h(issue.Message) +
              "</small></div></li>",
          )
          .join("") +
        "</ul></details>"
      : '<p class="all-clear">' + icon("check") + " All requirements met</p>")
  );
}
function displayValue(v) {
  if (Array.isArray(v)) return v.map(displayValue).join("<br>");
  if (typeof v === "string" && /^https?:\/\//i.test(v)) return sourceLink(v);
  return h(valueText(v));
}
function fieldsPanel(state) {
  const {
    record: { Product: p, Quality },
    config,
    openSections,
    changes,
  } = state;
  const values = new Map(p.Values.map((v) => [v.Name, v.ValuesByLocale]));
  const issues = new Set(
    Quality[state.recipientId]?.Issues.map((i) => i.Attribute),
  );
  const groups = productFieldGroups(config, p, values, issues);
  const visibleFields = new Set([...groups.values()].flat().map((a) => a.Name));
  const latest = [...changes.values()].filter(
    (c) => visibleFields.has(c.Attribute) && Date.now() - c.at < 30000,
  );
  const live = latest.length
    ? '<div class="live-changes" role="status">' +
      icon("check") +
      " " +
      latest.length +
      " recently updated " +
      (latest.length === 1 ? "field" : "fields") +
      ' <button data-action="show-update" class="text-button">View change</button></div>'
    : "";
  return (
    '<section class="fields-panel"><div class="section-heading"><h2>Product fields</h2><span>' +
    groups.size +
    " groups</span></div>" +
    live +
    [...groups.entries()]
      .map(([group, attrs]) => {
        const missing = attrs.filter((a) => issues.has(a.Name)).length;
        const items = attrs
          .map((a) => {
            const locales = values.get(a.Name) || {};
            const entries = Object.entries(locales);
            if (!entries.length)
              entries.push([a.Localized ? "en-US" : "", null]);
            return entries
              .map(([locale, v]) => {
                const change = changes.get(fieldKey(a.Name, locale));
                const isNew = change && Date.now() - change.at < 30000;
                const needsValue =
                  issues.has(a.Name) &&
                  (v == null ||
                    v === "" ||
                    String(v).trim().toLowerCase() === "tbd");
                const tip = isNew
                  ? "Before: " +
                    valueText(change.OldValue) +
                    "\nAfter: " +
                    valueText(change.NewValue)
                  : "";
                const asset =
                  a.DataType === "asset" && v
                    ? p.Assets.find((x) => x.AssetId === v)
                    : null;
                return (
                  '<div class="field' +
                  (needsValue ? " missing" : "") +
                  (isNew ? " changed" : "") +
                  '" data-field="' +
                  h(a.Name) +
                  '" data-locale="' +
                  h(locale) +
                  '"' +
                  (isNew ? ' tabindex="0" title="' + h(tip) + '"' : "") +
                  '><div class="field-label">' +
                  h(a.Name) +
                  (locale ? " <small>" + h(locale) + "</small>" : "") +
                  '</div><div class="field-value">' +
                  (asset
                    ? '<a href="#products/' +
                      pathId(p.Id) +
                      '/assets">' +
                      h(asset.Role) +
                      "</a>"
                    : v == null || v === ""
                      ? '<span class="empty-value">' +
                        (needsValue ? "Required · empty" : "Empty") +
                        "</span>"
                      : displayValue(v)) +
                  "</div>" +
                  (isNew
                    ? '<span class="change-tooltip" role="tooltip">' +
                      h(tip) +
                      "</span>"
                    : "") +
                  "</div>"
                );
              })
              .join("");
          })
          .join("");
        return (
          '<details class="panel field-group" data-section="' +
          h(group) +
          '"' +
          (openSections.has(group) ? " open" : "") +
          "><summary><span>" +
          h(group) +
          '</span><span class="group-meta">' +
          (missing ? badge(missing + " to review", "warning") : "") +
          " " +
          attrs.length +
          ' fields</span></summary><div class="field-grid">' +
          items +
          "</div></details>"
        );
      })
      .join("") +
    "</section>"
  );
}
function assetsPanel(p) {
  return (
    '<section class="panel content-panel"><div class="section-heading"><h2>Product assets</h2><span>' +
    p.Assets.length +
    (p.Assets.length === 1 ? " reference" : " references") +
    "</span></div>" +
    (p.Assets.length
      ? '<div class="asset-strip">' +
        p.Assets.map(
          (a) =>
            '<figure class="asset"><img loading="lazy" src="/assets/' +
            pathId(a.AssetId) +
            '" alt="Generated preview for ' +
            h(a.Role) +
            '"><figcaption><strong>' +
            h(a.Role) +
            "</strong>" +
            sourceLink(a.SourceUrl) +
            "</figcaption></figure>",
        ).join("") +
        "</div>"
      : emptyState(
          "box",
          "No linked assets",
          "Image references will appear here when an asset is added.",
        )) +
    "</section>"
  );
}
function feedbackPanel(rows, recipient) {
  return (
    '<section class="panel content-panel"><div class="section-heading"><h2>Retailer feedback</h2><span>' +
    rows.length +
    (rows.length === 1 ? " message" : " messages") +
    "</span></div>" +
    (rows.length
      ? rows
          .map(
            (f) =>
              '<article class="feedback-item"><div class="item-heading"><strong>' +
              h(f.Attribute) +
              "</strong>" +
              badge(f.Status, "warning") +
              "</div><p>" +
              h(f.Message) +
              "</p><small>" +
              h(recipient.Name) +
              " · " +
              h(dateTime(f.CreatedAt)) +
              "</small></article>",
          )
          .join("")
      : emptyState(
          "inbox",
          "No retailer feedback",
          recipient ? "No feedback from " + recipient.Name + "." : "No recipient is linked to this product.",
        )) +
    "</section>"
  );
}
function historyPanel(rows, config) {
  return (
    '<section class="panel content-panel"><div class="section-heading"><h2>Change history</h2><span>' +
    rows.length +
    (rows.length === 1 ? " event" : " events") +
    "</span></div>" +
    (rows.length
      ? '<ol class="timeline">' +
        rows
          .map((e) => {
            const publication = e.Event === "product.published";
            const links = [
              ...new Set(
                [...(e.SourceUrls || []), e.SourceUrl].filter(Boolean),
              ),
            ];
            const value = publication
              ? config.Recipients.find((r) => r.Id === e.NewValue)?.Name ||
                e.NewValue
              : e.NewValue;
            return (
              '<li class="timeline-item"><div class="item-heading"><h3>' +
              h(e.Attribute) +
              (e.Locale ? " <small>" + h(e.Locale) + "</small>" : "") +
              '</h3><time datetime="' +
              h(e.Timestamp) +
              '">' +
              h(dateTime(e.Timestamp)) +
              '</time></div><div class="history-diff">' +
              (publication
                ? "Published to "
                : '<span class="diff-old">' +
                  displayValue(e.OldValue) +
                  "</span> " +
                  icon("right") +
                  " ") +
              '<span class="diff-new">' +
              displayValue(value) +
              '</span></div><div class="audit-meta"><span>Actor <strong>' +
              h(e.Actor) +
              "</strong></span>" +
              (e.Approver ? "<span>Approver <strong>" + h(e.Approver) + "</strong></span>" : "") +
              links.map((link) => sourceLink(link)).join(" ") +
              (e.ProposalId
                ? '<a href="#proposals/' +
                  pathId(e.ProposalId) +
                  '">View proposal</a>'
                : "") +
              "</div></li>"
            );
          })
          .join("") +
        "</ol>"
      : emptyState(
          "clock",
          "No changes recorded",
          "Committed changes and publications will appear here.",
        )) +
    "</section>"
  );
}
