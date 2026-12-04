import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { ApiError, COMPANY_ID, getValue, validateValue, type Product, type Value } from "./model.js";
import { importProducts, putValue } from "./import.js";
import { recipients } from "./dq.js";
import { businessDate as asOf, byName, equivalentValue, fieldKey, inspectProduct, linkedNames, localeFor, localValue, placeholder, validIdentity, type Observation } from "./catalog-issues.js";
import { currentEvidenceVersions, freshObservation, matchesIdentity, configuredCatalogExport, supplierEvidence, publicSource, sourcePath, packageAxes, batteryFields, referenceFields, trustedCard, trustedClaim, authorizedClaims, compatibleDimensions, type EvidenceCard, type Match } from "./catalog-evidence.js";
import { withdrawBoxFront } from "./catalog-box-front.js";
import { withdrawGameCase } from "./catalog-game-case.js";
import type { ResearchResult } from "./catalog-research.js";
import type { Store } from "./store.js";

const minScore = 95;
const writable = new Set([...byName.values()].filter(a => a.Group === "Marketing").map(a => a.Name));
writable.add("Platform");
writable.add("Product Weight");
interface Finding {
  attribute: string;
  locale: string;
  observations: Observation[];
  matches: Match[];
  relatedSources: EvidenceCard[];
  supplier?: string;
  supplierBasis?: string;
}
const distinct = (items: string[]) => [...new Set(items)];

function findings(store: Store, p: Product, evidence: EvidenceCard[]) {
  const cards = evidence.filter(c => c.gtin === p.Identifiers.GTIN);
  const manufacturers = distinct(cards.filter(c => c.kind === "manufacturer-snapshot" && trustedCard(c) && matchesIdentity(store, p, c)).map(c => c.issuer));
  const recorded = getValue(p, "Manufacturer");
  const identified = validIdentity(store, p) && cards.every(c => matchesIdentity(store, p, c));
  const hasRecorded = identified && typeof recorded === "string" && recorded.trim() && !placeholder(recorded);
  const issuer = manufacturers.length === 1 ? manufacturers[0] : undefined;
  const manufacturerDisputed = manufacturers.length > 1 ||
    cards.some(c => c.claims.some(claim => claim.attribute === "Manufacturer" && hasRecorded && claim.value !== recorded));
  const matchedSupplier = identified && issuer && (!hasRecorded || recorded.startsWith(issuer)) ? issuer : undefined;
  const supplier = manufacturerDisputed ? undefined : matchedSupplier ?? (hasRecorded ? recorded : undefined);
  const supplierBasis = supplier ? (matchedSupplier ? "Exact-item manufacturer or publisher snapshot" : "Catalog Manufacturer field") : undefined;
  const rows = new Map<string, Finding>();
  function field(attribute: string, locale = localeFor(attribute)) {
    const key = fieldKey(attribute, locale);
    const row = rows.get(key) ?? { attribute, locale, observations: [], matches: [], relatedSources: cards, supplier, supplierBasis };
    rows.set(key, row);
    return row;
  }
  for (const observation of inspectProduct(store, p, asOf))
    field(observation.attribute, observation.locale).observations.push(observation);
  for (const card of cards) {
    for (const claim of card.claims) {
      const locale = localeFor(claim.attribute);
      if (claim.reviewOnly && !equal(claim.expectedOldValue, currentValue(p, claim.attribute, locale))) continue;
      field(claim.attribute, locale).matches.push({ card, claim });
    }
  }
  return [...rows.values()];
}
function addressedFeedback(store: Store, p: Product, { claim }: Match, observation: Observation) {
  const feedback = store.feedback.find(f => f.ProductId === p.Id && f.Id === observation.feedbackId);
  return feedback && feedback.Id === claim.feedbackId && feedback.Message === claim.feedbackMessage &&
    feedback.RecipientId === claim.recipientId && p.LinkedRecipients.includes(feedback.RecipientId);
}
function currentValue(p: Product, attribute: string, locale: string) {
  if (attribute === "Images") return distinct(p.Assets.map(a => a.SourceUrl)).length;
  if (attribute === "LinkedRecipients") return linkedNames(p);
  if (attribute === "TaxonomyNodes") return p.TaxonomyNodes;
  return localValue(p, attribute, locale);
}
function referenceMatchesRecord(p: Product, supplier: string | undefined, matches: Match[], evidenceDate: string) {
  const recordedManufacturer = localValue(p, "Manufacturer", "");
  if (!supplier || recordedManufacturer !== null && recordedManufacturer !== supplier) return false;
  return matches.every(({ card, claim }) => {
    const ref = claim.reference;
    if (!ref) return false;
    if (ref.kind === "esrb-rating")
      return supplier === ref.publisher && equal(localValue(p, "Platform", ""), [ref.platform]);
    return supplier === card.issuer && (ref.kind !== "msrp-notice" || ref.effectiveOn <= evidenceDate);
  });
}
function decisionFor(attribute: string) {
  const attr = byName.get(attribute);
  if (attribute === "Images" || attr?.DataType === "asset")
    return "Obtain the missing or corrected product views, source files, usage rights and recipient image specifications.";
  if (batteryFields.includes(attribute))
    return "Request the manufacturer specification for " + attribute + " on the exact retail configuration.";
  if (attr?.Group === "Compliance & safety" || attribute.startsWith("ESRB"))
    return "Have the compliance owner confirm the exact selling-unit packaging, official rating or safety statement and authorize the field value.";
  if (attribute === "MSRP (USD)")
    return "Have the pricing owner confirm the current US manufacturer list price and effective date.";
  if (attribute === "Product Status")
    return "Have the merchandising owner confirm this retailer’s lifecycle status and effective date.";
  if (attr?.Group === "Dimensions & logistics")
    return "Request the supplier specification for " + attribute + " on this selling unit" +
      (attr.DataType === "measure" ? ", including units and whether packaging is included." : ".");
  if (attribute === "Last Verified Date") return "Verify the record against current supplier evidence before recording a verification date.";
  if (attr?.Group === "Identity" || attr?.Group === "Classification" || attribute === "TaxonomyNodes")
    return "Have the item owner confirm " + attribute + " against the selling-unit master and catalog classification.";
  if (attribute === "LinkedRecipients") return "Have the catalog owner confirm the recipient and applicable requirement set.";
  return "Supply an authoritative exact-item source and a valid " + attribute + " value for the indicated locale and recipient.";
}

function assess(store: Store, p: Product, finding: Finding, evidenceDate: string) {
  const { attribute, locale } = finding;
  const attr = byName.get(attribute);
  const current = currentValue(p, attribute, locale);
  // A simulated card cannot supply a correction. A contradictory injected fixture
  // still creates a conflict for review, even when a genuine candidate is available.
  const genuine = finding.matches.find(m => m.claim.measurement?.packageDimensions && m.claim.measurement.axis !== "unspecified" && trustedClaim(m.card, m.claim)) ??
    finding.matches.find(m => trustedClaim(m.card, m.claim));
  const matches = finding.matches.filter(m => !(genuine && m.card.simulated && equivalentValue(m.claim.value, genuine.claim.value)));
  const source = genuine ?? matches[0];
  // Removing surrounding whitespace is independently verifiable on any retail copy.
  // A supplied field-specific claim takes precedence and follows its own source gates.
  const mechanical = !source && attr?.Group === "Marketing" && typeof current === "string" &&
    current !== current.trim() && current.trim().length > 0 && !placeholder(current) &&
    !/[<>\n\r\t`*_#|\[\]\\]/.test(current) && !/^ {4}/.test(current);
  const ownerNotes = distinct(matches.flatMap(m => m.claim.reviewOnly ? [m.claim.reviewOnly] : []));
  const candidate = (!!source && source.claim.value !== null) || mechanical;
  const value = mechanical ? (current as string).trim() : source?.claim.value;
  const front = matches.find(m => m.card.boxFront);
  const confirmedWidth = front && finding.relatedSources.find(c => c.id === front.card.boxFront!.manufacturerCardId)
    ?.claims.find(c => c.attribute === "Package Width")?.value;
  const currentWidth = localValue(p, "Package Width", "");
  const widthAgrees = !front || !!confirmedWidth && (currentWidth === null || equivalentValue(currentWidth, confirmedWidth)) &&
    finding.relatedSources.every(c => c.claims.every(claim => claim.attribute !== "Package Width" || equivalentValue(claim.value, confirmedWidth)));
  const agreesWithSource = (m: Match) => !!source && (equivalentValue(m.claim.value, source.claim.value) || compatibleDimensions(source, m));
  const same = widthAgrees && !!source && equivalentValue(source.claim.value, current) && matches.every(agreesWithSource);
  const identity = mechanical ? validIdentity(store, p) : !!source && matches.every(m => matchesIdentity(store, p, m.card));
  const authorizedSource = mechanical || authorizedClaims(matches, finding.relatedSources);
  const fresh = mechanical || !!source && matches.every(({ card }) => {
    const referenceDate = store.submittedEvidence.has(card.id) ? store.now().toISOString().slice(0, 10) : evidenceDate;
    return freshObservation(card.observedOn, referenceDate);
  });
  const schemaValid = !!attr && value != null && !validateValue(attr, value);
  let prospectiveIssues: Observation[] = [];
  const requiresSpecification = Object.hasOwn(packageAxes, attribute) || batteryFields.includes(attribute);
  const fieldAuthorized = writable.has(attribute) || requiresSpecification && authorizedSource ||
    referenceFields.includes(attribute) && authorizedSource && referenceMatchesRecord(p, finding.supplier, matches, evidenceDate);
  if (schemaValid && fieldAuthorized) {
    const preview = structuredClone(p);
    putValue(preview, attr, locale, value);
    prospectiveIssues = inspectProduct(store, preview, asOf).filter(o =>
      (o.attribute === attribute || attribute === "Package Weight" && o.evidence === "Product and package weights") && o.locale === locale && !o.feedbackId);
  }
  const valid = schemaValid && prospectiveIssues.length === 0;
  const agreed = mechanical || widthAgrees && !!source && matches.every(agreesWithSource);
  // The snapshot has day precision. A field edited on that day or later needs
  // review even when a subsequent edit restored its original baseline value.
  const editedSinceObservation = !!source && !same && store.history.some(h =>
    h.ProductId === p.Id && h.Attribute === attribute && (h.Locale ?? localeFor(attribute)) === locale &&
    h.Event === "product.updated" && matches.some(m => h.Timestamp.slice(0, 10) >= m.card.observedOn));
  const baseline = mechanical || !!source && !editedSinceObservation && matches.every(m => equal(m.claim.expectedOldValue, current) && (!m.claim.fillOnly || current === null));
  const observations = finding.observations;
  const awaitingAcceptance = observations.filter(o =>
    o.feedbackId && same && identity && agreed && valid && fresh && authorizedSource && matches.some(m => addressedFeedback(store, p, m, o)));
  if ((same || !source) && !observations.length && !ownerNotes.length) return;
  const confidenceComponents = {
    identity: identity ? 30 : 0, evidence: authorizedSource ? 35 : 0, freshness: fresh ? 15 : 0,
    vocabulary: valid ? 10 : 0, consistency: agreed && (baseline || same) ? 10 : 0,
  };
  const confidence = Object.values(confidenceComponents).reduce((a,b) => a + b, 0);
  const gates: string[] = [];
  const actions: string[] = [];
  function hold(gate: string, action: string) { gates.push(gate); actions.push(action); }
  if (p.Archived || p.DataOwner !== COMPANY_ID || p.WorkflowStatus !== "In Progress")
    hold("record-permission", "Confirm record ownership, editable workflow and archive status with the catalog owner.");
  if (!p.LinkedRecipients.length || p.LinkedRecipients.some(id => !recipients.some(r => r.Id === id)))
    hold("recipient-scope", "Confirm the linked recipients and their requirements before applying a shared field.");
  if (!candidate && !ownerNotes.length) hold("missing-evidence", decisionFor(attribute));
  for (const note of ownerNotes) hold("owner-confirmation", note);
  if ((candidate || source) && !identity) hold("identity-mismatch", "Match the GTIN, exact variant, product type, selling unit and available model number to the evidence.");
  if (source && !authorizedSource) hold("source-authority", "Obtain a trusted field-specific supplier or owner statement.");
  if (source && !fresh) hold("stale-evidence", "Obtain a dated, current statement from the supplier.");
  if (source && !agreed) hold("source-conflict", "Reconcile the conflicting source values for this selling unit.");
  if (source && !same && !baseline) hold("changed-value", matches.some(m => m.claim.fillOnly) && current !== null
    ? "Check the populated measurement against the supplier specification. This source can automatically fill only an empty field."
    : "Review the current field value against the proposed correction before replacing it.");
  if ((candidate && !schemaValid) || observations.some(o => o.schemaBlock))
    hold("validation", "Resolve the field ID, locale, format or value against the catalog vocabulary.");
  if (prospectiveIssues.length)
    hold("candidate-quality", "Obtain a corrected value that clears the catalog checks. " +
      distinct(prospectiveIssues.map(o => o.reason)).join(" "));
  if (!fieldAuthorized && (source || !requiresSpecification)) hold("field-authority",
    attribute === "ESRB Rating" ? "Verify the exact game, publisher and catalog platform against the official ESRB rating." :
    attribute === "Brand" ? "Confirm the exact selling unit and its brand on the manufacturer's item record." : decisionFor(attribute));
  if (observations.some(o => o.feedbackId && !matches.some(m => addressedFeedback(store, p, m, o))))
    hold("recipient-feedback", "Confirm a correction that satisfies the recipient’s exact feedback.");
  if (matches.some(m => m.claim.feedbackId && !store.feedback.some(f => f.Id === m.claim.feedbackId && f.ProductId === p.Id &&
      f.Message === m.claim.feedbackMessage && f.RecipientId === m.claim.recipientId && p.LinkedRecipients.includes(f.RecipientId) &&
      !/^(resolved|closed|accepted)$/i.test(f.Status))))
    hold("changed-feedback", "Confirm the current recipient request before changing this field.");
  for (const proposal of store.proposals.values()) {
    const change = proposal.productId === p.Id && proposal.changes.find(c => c.attribute === attribute && c.locale === locale);
    if (change && !change.appliedAt) {
      hold("reviewer-decision", "Honor the existing field review in proposal " + proposal.proposalId +
        (change.approved === false ? " (rejected" + (change.note ? ": " + change.note : "") + ")." : " before any automated change."));
    }
  }
  if (awaitingAcceptance.length)
    hold("awaiting-recipient-acceptance", "The field matches the requested correction. Ask " +
      distinct(awaitingAcceptance.flatMap(o => o.recipients)).join(", ") + " to accept or close the feedback.");
  if (source && same && observations.length > awaitingAcceptance.length) hold("unresolved-issue", decisionFor(attribute));
  const evidence = distinct([
    ...matches.flatMap(({ card, claim }) => [
      ...(publicSource(card.sourceUrl) ? [card.sourceUrl] : []),
      ...(publicSource(card.identityUrl) ? [card.identityUrl] : []),
      ...(card.supportingUrls ?? []).filter(publicSource),
      sourcePath(card),
      ...(claim.sourceFact ? [card.issuer + " (" + card.observedOn + "): " + claim.sourceFact] : []),
    ]),
    ...observations.map(o => o.evidence),
  ]);
  const basis = mechanical ? "Exact live field, surrounding whitespace only"
    : !source ? "Catalog finding without field-specific source"
    : !authorizedSource ? "Evidence requires source or field verification"
    : source.card.kind === "warehouse-measurement" ? "Verified retailer warehouse measurement export"
    : source.card.exportDigest ? "Verified original manufacturer item-master export"
    : source.card.kind === "rating-authority-snapshot" ? "Official rating authority snapshot"
    : source.card.boxFront ? "Manufacturer retail-box specification with verified GS1 default front"
    : source.card.kind === "retailer-snapshot" ? "Independent exact-item public specifications"
    : "Public manufacturer or publisher snapshot";
  const reason = distinct([...observations.map(o => o.reason),
    ...prospectiveIssues.map(o => "Proposed value: " + o.reason),
    ...(ownerNotes.length ? ownerNotes : source && !same ? [current === null ? "The source provides a value for the empty field." : "The stored value differs from the cited source."] : [])]).join(" ");
  return {
    productId: p.Id, gtin: p.Identifiers.GTIN ?? "", productName: String(getValue(p, "Product Name") ?? p.Id),
    attribute, locale, currentValue: current, proposedValue: !authorizedSource && source?.claim.measurement?.packageDimensions ? null : value ?? null, reason, evidence, confidence, confidenceComponents,
    basis, supplier: finding.supplier, supplierBasis: finding.supplierBasis,
    threshold: minScore, gates: distinct(gates), nextAction: distinct(actions).join(" "),
    severity: observations.some(o => o.severity === "Critical") ? "Critical" : "Warning",
    recipients: observations.length ? distinct(observations.flatMap(o => o.recipients)) : linkedNames(p),
  };
}
export function assessSubmittedSource(store: Store, product: Product, card: EvidenceCard, companions: EvidenceCard[] = []) {
  const sources = currentEvidenceVersions([...supplierEvidence, ...store.submittedEvidence.values(), ...companions, card]);
  const finding = findings(store, product, sources).find(row => row.attribute === card.claims[0].attribute);
  return finding && assess(store, product, finding, store.now().toISOString().slice(0, 10));
}
type Review = NonNullable<ReturnType<typeof assess>>;
type Applied = Omit<Review, "currentValue" | "proposedValue" | "gates" | "nextAction"> & {
  oldValue: Value | null; newValue: Value; verified: true;
};
function apply(store: Store, runId: string, row: Review): Applied {
  const { currentValue: oldValue, proposedValue: newValue, gates, nextAction, ...rest } = row;
  if (newValue === null) throw new ApiError(422, "Proposed value is missing");
  const payload = { ReviewedProposalId: null, ProductImportData: { ProductsToImport: [{
    ProductIdentifierProperty: "Id", ProductIdentifierValue: row.productId, ImportMode: "Update",
    Values: [{ Name: row.attribute, ValuesByLocale: { [row.locale]: newValue } }],
  }] } };
  const expected = [{ Attribute: row.attribute, Locale: row.locale, OldValue: oldValue, NewValue: newValue }];
  const preview = importProducts(store, payload, true);
  if (preview.Products.length !== 1 || preview.Products[0].ProductId !== row.productId || !equal(preview.Products[0].Changes, expected))
    throw new ApiError(409, "Import preview differed from the exact field correction");
  const result = importProducts(store, payload, false, {
    runId, basis: row.basis, sourceUrls: row.evidence.filter(e => e.startsWith("/mock/catalog-evidence/") || publicSource(e)), confidence: row.confidence,
  });
  if (!equal(result.Products, preview.Products) || !equal(localValue(store.product(row.productId), row.attribute, row.locale), newValue))
    throw new ApiError(409, "Reconcile the saved value and import history before retrying");
  return { ...rest, oldValue, newValue, verified: true };
}

export function runCatalog(store: Store, evidence = supplierEvidence, research?: ResearchResult) {
  for (const note of research?.notes ?? []) {
    if (note.failedBoxFront) withdrawBoxFront(store, note.gtin, note.failedBoxFront);
    if (note.failedGameCase) withdrawGameCase(store, note.gtin, note.failedGameCase);
  }
  const observedIds = new Set(evidence.map(card => card.id));
  evidence = currentEvidenceVersions([...evidence, ...[...store.submittedEvidence.values()].filter(card => !observedIds.has(card.id))]);
  const runId = randomUUID();
  const evidenceDate = research?.summary.checkedAt.slice(0, 10) ?? asOf;
  const applied: Applied[] = [];
  const needsReview: Review[] = [];
  const notes = evidence.filter(trustedCard).flatMap(card => (card.openQuestions ?? []).map(q => ({
    gtin: card.gtin, fields: [q.attribute], detail: q.detail,
    urls: [card.sourceUrl, card.identityUrl, ...(card.supportingUrls ?? [])].filter(publicSource),
  }))).concat(research?.notes ?? []);
  const failures = new Map<string, Review>();
  for (const p of store.products.values()) {
    // All planning, preview, commit and verification happen synchronously under the same store event loop.
    for (const finding of findings(store, p, evidence)) {
      const live = store.product(p.Id);
      const row = assess(store, live, finding, evidenceDate);
      if (!row || row.gates.length || row.confidence < minScore) continue;
      try { applied.push(apply(store, runId, row)); }
      catch (error) {
        if (!(error instanceof ApiError)) throw error;
        failures.set(JSON.stringify([p.Id, row.attribute, row.locale]), {
          ...row, gates: ["import-verification"], reason: [error.message, ...error.errors.map(e => e.Message)].join(" "),
          nextAction: "Check the current field value and import history before authorizing a retry.",
        });
      }
    }
  }
  for (const p of store.products.values()) {
    for (const finding of findings(store, p, evidence)) {
      const key = JSON.stringify([p.Id, finding.attribute, finding.locale]);
      const row = failures.get(key) ?? assess(store, p, finding, evidenceDate);
      if (row) {
        row.evidence = distinct([...row.evidence, ...notes.filter(n => n.gtin === row.gtin && n.fields.includes(row.attribute))
          .flatMap(n => [...n.urls, n.detail])]);
        needsReview.push(row);
      }
      failures.delete(key);
    }
  }
  needsReview.push(...failures.values());
  const report = {
    runId, completedAt: store.now().toISOString(),
    summary: { productsScanned: store.products.size, productsChanged: new Set(applied.map(r => r.productId)).size,
      appliedCount: applied.length, verifiedCount: applied.length, needsReviewCount: needsReview.length, publishedCount: 0 },
    applied, needsReview,
    coverage: {
      businessDate: asOf, evidenceDate, evidenceMode: research ? "Targeted live manufacturer, distributor and retailer research plus dated public snapshots." : "Offline reviewed public snapshots.",
      research: research?.summary ?? { mode: "offline", attemptedReads: 0, completedReads: 0 },
      configuredExport: configuredCatalogExport(),
      submittedSourceCards: store.submittedEvidence.size, submittedEvidenceDate: store.now().toISOString().slice(0, 10),
      publicSourceCards: evidence.filter(c => c.exportDigest === undefined && trustedCard(c)).length,
      productsWithExactPublicSource: [...store.products.values()].filter(p => evidence.some(c => c.exportDigest === undefined && trustedCard(c) && matchesIdentity(store, p, c))).length,
      evidenceCards: evidence.length, productsWithMatchedGTIN: [...store.products.values()].filter(p => evidence.some(e => e.gtin === p.Identifiers.GTIN)).length,
      productsScanned: store.products.size, productRecipientPairs: [...store.products.values()].reduce((sum,p) => sum + p.LinkedRecipients.length, 0),
      feedbackRowsRead: store.feedback.length, vocabularyFields: byName.size, editableFields: [...writable, ...Object.keys(packageAxes), ...batteryFields, ...referenceFields], minimumConfidence: minScore,
      scoring: "30 exact item identity + 35 authoritative or independently corroborated field evidence + 15 source freshness + 10 vocabulary and prospective quality + 10 agreement and unchanged baseline. Source observations expire 90 days after observation, relative to the report’s evidence date. US retail-package dimensions require package scope, axis and units. A labeled distributor triple may use independent packaged measurements only when all axes match uniquely at the stated precision. Package weight requires gross weight. Product weight requires net weight. Battery fields require a manufacturer specification. Brand requires the manufacturer’s exact item record. ESRB Rating requires the official game, publisher and platform match. MSRP requires a current manufacturer US list price for the exact selling unit. Every hard gate must clear.",
      checks: ["All records and linked recipient requirements, including conditional safety, battery and image rules",
        "All open recipient feedback, all populated fields and locales, identities, category and type consistency",
        "Asset links, source URLs and duplicates, marketing placeholders, surrounding whitespace and bullet lengths",
        "Video game platform, paint type, warning and battery dependencies, product/package weight consistency",
        "Expired preorder and discontinuation dates, record verification age, field-level supplier sheet discrepancies",
        "Record workflow and ownership, protected fields, existing reviewer decisions, prospective field checks, exact import preview and saved-value verification"],
      limitations: ["Only documented fields on matched selling units are compared with external sources. Blank optional fields alone do not establish defects.",
        research ? "Live lookup covers the supported public sources and fields shown in research coverage. Other facts use dated observations. The demo business date is fixed." :
          "This offline run used saved source observations. The demo business date is fixed.",
        "A corrected feedback field is checked against its original request. Open feedback remains in the exception list until the recipient confirms acceptance."],
    },
  };
  store.catalogRuns.set(runId, report);
  if (store.catalogRuns.size > 10) store.catalogRuns.delete(store.catalogRuns.keys().next().value!);
  return report;
}
export type CatalogReport = ReturnType<typeof runCatalog>;
