import {
  badge,
  dateTime,
  emptyState,
  escapeHtml as h,
  icon,
  pageTop,
  pathId,
  sourceLink,
  thumbnail,
  valueText,
} from "./shared.js";

export function queuePage(state, reviewed) {
  const { proposalCounts, proposals: rows } = state;
  const ancestors = [["Product catalog", "#catalog"]];
  if (reviewed) ancestors.push(["Approval queue", "#proposals"]);
  return (
    pageTop("Approval queue", ancestors, reviewed ? "Reviewed" : "Approval queue") +
    '<section class="panel queue-panel"><nav class="record-tabs" aria-label="Queue status"><a href="#proposals"' +
    (!reviewed ? ' aria-current="page"' : "") +
    '>Pending <span class="tab-count">' +
    proposalCounts.pending +
    '</span></a><a href="#proposals/reviewed"' +
    (reviewed ? ' aria-current="page"' : "") +
    '>Reviewed <span class="tab-count">' +
    (proposalCounts.total - proposalCounts.pending) +
    "</span></a></nav>" +
    (rows.length
      ? '<div class="proposal-list">' +
        rows
          .map((p) => {
            const product = p.product;
            return (
              '<a class="proposal-item" href="#proposals/' +
              pathId(p.proposalId) +
              '">' +
              (product ? thumbnail(product) : "") +
              '<div class="proposal-info"><strong>' +
              h(product?.Name || p.gtin) +
              "</strong><p>" +
              h(p.summary) +
              "</p><small>" +
              h(dateTime(p.createdAt)) +
              " · " +
              p.decidedCount +
              " of " +
              p.fieldCount +
              " fields reviewed</small></div>" +
              badge(
                reviewed ? "Reviewed" : "Pending",
                reviewed ? "success" : "warning",
              ) +
              icon("right") +
              "</a>"
            );
          })
          .join("") +
        "</div>"
      : emptyState(
          "inbox",
          reviewed ? "No reviewed proposals" : "No pending proposals",
          reviewed
            ? "Completed field decisions will appear here."
            : "New proposals from the enrichment agent will appear here for review.",
        )) +
    "</section>"
  );
}
function proposedValue(v) {
  if (typeof v === "string" && /^https?:\/\//i.test(v)) return sourceLink(v, v);
  if (Array.isArray(v)) return v.map(proposedValue).join("<br>");
  return h(valueText(v));
}
export function proposalPage(state) {
  const p = state.proposal;
  const product = p.product;
  const remaining = p.changes.filter((c) => c.approved === null).length;
  return (
    pageTop(
      "Review proposal",
      [
        ["Product catalog", "#catalog"],
        ["Approval queue", "#proposals"],
        ...(remaining ? [] : [["Reviewed", "#proposals/reviewed"]]),
      ],
      "Proposal for " + (product?.Name || p.gtin),
    ) +
    '<section class="panel proposal-summary"><div class="section-heading"><div><a class="proposal-product" href="#products/' +
    pathId(p.productId) +
    '">' +
    h(product?.Name || p.gtin) +
    " " +
    icon("right") +
    '</a><p class="gtin">GTIN ' +
    h(p.gtin) +
    "</p></div>" +
    badge(
      remaining ? "Pending review" : "Reviewed",
      remaining ? "warning" : "success",
    ) +
    "</div><p>" +
    h(p.summary) +
    "</p><small>Submitted " +
    h(dateTime(p.createdAt)) +
    " · " +
    (p.changes.length - remaining) +
    " of " +
    p.changes.length +
    " fields reviewed</small></section>" +
    '<section class="panel diff-panel"><div class="section-heading"><h2>Proposed changes</h2>' +
    (remaining
      ? '<button class="button primary" data-action="approve-all">' +
        icon("check") +
        " Approve " +
        (remaining === p.changes.length ? "all" : "remaining") +
        " (" +
        remaining +
        ")</button>"
      : "") +
    "</div>" +
    (remaining
      ? '<label class="note-control" for="review-note">Demo reviewer note <small>(optional)</small></label><textarea id="review-note" rows="2" placeholder="Add a note to the next decision…" maxlength="3000">' +
        h(state.notes.get(p.proposalId) || "") +
        "</textarea>"
      : "") +
    '<div class="table-scroll"><table class="diff-table"><caption class="sr-only">Field changes with source evidence and approval decisions.</caption><thead><tr><th scope="col">Field</th><th scope="col">Current at submission</th><th scope="col">Proposed value</th><th scope="col">Evidence &amp; rationale</th><th scope="col">Review</th></tr></thead><tbody>' +
    p.changes
      .map(
        (c, i) =>
          '<tr><th scope="row">' +
          h(c.attribute) +
          (c.locale ? "<small>" + h(c.locale) + "</small>" : "") +
          '</th><td class="diff-old">' +
          proposedValue(c.oldValue) +
          '</td><td class="diff-new">' +
          proposedValue(c.newValue) +
          '</td><td><div class="evidence">' +
          badge(
            c.confidence + " confidence",
            c.confidence === "high" ? "success" : "warning",
          ) +
          "<p>" +
          h(c.rationale) +
          "</p>" +
          c.sourceUrls.map((url) => sourceLink(url)).join(" ") +
          '</div></td><td><div class="decision-actions">' +
          (c.approved === null
            ? '<button class="button approve" data-action="approve" data-index="' +
              i +
              '" aria-label="Approve ' +
              h(c.attribute) +
              '">' +
              icon("check") +
              ' Approve</button><button class="button reject" data-action="reject" data-index="' +
              i +
              '" aria-label="Reject ' +
              h(c.attribute) +
              '">' +
              icon("x") +
              " Reject</button>"
            : badge(
                c.approved ? "Approved" : "Rejected",
                c.approved ? "success" : "danger",
              ) +
              "<small>" +
              h(c.decidedBy) +
              " · " +
              h(dateTime(c.decidedAt)) +
              "</small>" +
              (c.note ? "<p>" + h(c.note) + "</p>" : "") +
              (c.appliedAt
                ? "<small>Applied " + h(dateTime(c.appliedAt)) + "</small>"
                : "")) +
          "</div></td></tr>",
      )
      .join("") +
    "</tbody></table></div></section>"
  );
}
