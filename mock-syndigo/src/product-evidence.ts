import { authorizedClaims, compatibleDimensions, currentEvidenceVersions, freshObservation, matchesIdentity, supplierEvidence, trustedClaim, type EvidenceCard } from "./catalog-evidence.js";
import { businessDate, byName, equivalentValue, localValue } from "./catalog-issues.js";
import { ApiError, validateValue } from "./model.js";
import type { Store } from "./store.js";

export const measurementFields = ["Package Width", "Package Height", "Package Depth"] as const;

// Only current, reviewed source observations are candidates. Historical report
// archives can include withdrawn evidence and are intentionally never consulted.
export function productEvidence(store: Store, productId: string, fields: readonly string[] = measurementFields,
  evidence: EvidenceCard[] = supplierEvidence, mode: "live" | "offline" = "live") {
  const product = store.product(productId);
  if (!fields.length || fields.length > measurementFields.length ||
      fields.some(name => !measurementFields.some(field => field === name)) || new Set(fields).size !== fields.length)
    throw new ApiError(400, "Request one or more distinct package measurement fields.");
  const gtin = product.Identifiers.GTIN;
  const today = store.now().toISOString().slice(0, 10);
  const asOf = mode === "offline" ? businessDate : today;
  const freshnessDate = (card: EvidenceCard) => store.submittedEvidence.has(card.id) ? today : asOf;
  const cards = currentEvidenceVersions([...evidence, ...store.submittedEvidence.values()].filter(c => c.gtin === gtin));
  const rows = fields.map(attribute => {
    const matches = cards.flatMap(card => card.claims.filter(claim => claim.attribute === attribute).map(claim => ({ card, claim })));
    const currentValue = localValue(product, attribute, "");
    const observations = matches.map(({ card, claim }) => ({
      evidenceId: card.id, issuer: card.issuer, sourceUrl: card.sourceUrl, identityUrl: card.identityUrl,
      observedOn: card.observedOn, freshnessAsOf: freshnessDate(card), identity: card.identityEvidence,
      measurement: claim.measurement, value: claim.value,
      sourceFact: claim.sourceFact,
    }));
    const preferred = matches.find(m => m.claim.measurement?.axis !== "unspecified" && trustedClaim(m.card, m.claim));
    let reason: string | undefined;
    if (!matches.length) reason = "No reviewed source observation for this selling unit and axis.";
    else if (!matches.every(m => matchesIdentity(store, product, m.card))) reason = "Source identity differs from the catalog selling unit.";
    else if (!matches.every(m => freshObservation(m.card.observedOn, freshnessDate(m.card)))) reason = "A source observation is outside the freshness window.";
    else if (!preferred || !authorizedClaims(matches, cards) || matches.some(m => validateValue(byName.get(attribute)!, m.claim.value)))
      reason = "The available sources do not establish a valid labeled consumer-package measurement.";
    else if (matches.some(m => !equivalentValue(preferred.claim.value, m.claim.value) && !compatibleDimensions(preferred, m)))
      reason = "Source observations disagree on the measurement.";
    else if (currentValue !== null && !equivalentValue(preferred.claim.value, currentValue))
      reason = "Recorded and sourced measurements differ. Reconcile the selling unit and source before changing it.";
    return { attribute, locale: "", currentValue, status: reason ? "held" : "supported",
      reason, supportedValue: reason ? undefined : preferred?.claim.value, observations };
  });
  return { productId, gtin, packageType: product.PackageType, mode, asOf,
    basis: mode === "offline"
      ? "Offline replay of reviewed source snapshots at the fixed catalog business date. Submitted measurements use the current date."
      : "Reviewed source observations assessed against the current date. This lookup does not fetch the sources again.",
    fields: rows };
}
