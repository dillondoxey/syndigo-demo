# Level Up Games & Hobby demo PIM

The service loads 24 researched selling units into memory and exposes the REST calls used by the Syndigo MCP server. The product shape, requirement sets and publication behavior approximate a tenant for demonstration. Restarting the service or resetting the demo restores the seed. Source and defect ledgers are in the seed directory.

## Run locally

Use Node 22.12 or newer. From this directory, install the locked dependencies, run the unit and HTTP tests, then start the compiled service.

```sh
npm ci
npm run test:unit
npm start
```

For a build without tests, run `npm run build`. The default address is `http://127.0.0.1:4010`. For LAN access, configure a private `MOCK_SECRET` on the server and matching connector, then set `MOCK_HOST=0.0.0.0`. Use `MOCK_PORT` to change the port. `GET /healthz` reports readiness.

The mock accepts `MOCK_USERNAME` and `MOCK_SECRET`. Their demo defaults are `demo` and `demo-secret`. `GET /api/auth?username=…&secret=…` issues a token valid for 30 minutes. All other routes under `/api`, `/gc` and `/ui` require `Authorization: EN <token>`. The same-origin PIM uses the LAN-local `/mock` endpoints. Only the MCP service belongs behind the public connector.

| Fixture | ID |
| --- | --- |
| Company and source party | `f0864386-7b4e-5853-9f5f-cb5966edbeb4` |
| Import vocabulary | `ad75eb4d-b458-5e66-85cd-857d48099eb0` |
| Level Up Online Store party | `45a4bb46-b7e7-585e-b582-a68c9d15f4fb` |
| Level Up Online Store requirement set | `6951aae6-3258-5472-8981-c654fb1aabe8` |
| Marketplace Partner party | `6ec2f769-4647-5910-8f90-d0bd297526a4` |
| Marketplace Partner requirement set | `56f7ee6a-e40b-5062-b3a9-15746ad99973` |
| WindBots product | `1d3cdcdb-db7b-51f9-93ed-0346a0ff120a` |
| WindBots GTIN / UPC | `00814743016934` / `814743016934` |

## Discovery and presenter endpoints

The complete record and import paths follow the repository’s [API reference](docs/SYNDIGO_API_REFERENCE.md). Identifier searches accept UPC or zero-padded GTIN. The full-record route returns `{ Products, TotalCount }`. The IDs-only route returns `{ Ids, TotalCount }`. A mock-only `Keyword` search body field performs a case- and accent-insensitive name search. The catalog provides smaller responses for broad requests.

| Method and path | Request and response |
| --- | --- |
| GET /mock/products | Returns `{Products, TotalCount}`. Each summary has Id, GTIN, Name, Category, ProductType, Status, ReleaseDate, LastModified, Archived, PrimaryAssetId and Quality keyed by recipient ID. |
| GET /mock/products/:id | Returns `{Product, Quality, Feedback, PublicationStatuses}`. Quality contains readiness and issue details keyed by recipient ID. PublicationStatuses reports the synchronization state for each linked recipient. |
| GET /mock/config | Returns CompanyId, VocabularyId, Recipients, Attributes and Taxonomy for the UI. |
| POST /mock/catalog-run | Uses EN authentication. Scans the full catalog and applies the server’s eligible corrections. Accepts no parameters. Returns the run ID, summary, coverage, verified changes and review items. |
| GET /mock/catalog-run/:runId | Uses EN authentication. Reads one of the ten retained reports. Use `latest` for the most recent. Reset and restart clear the reports. |
| GET /mock/catalog-evidence/:id | Reads the dated public-source observation cited in a run or product history, including its original URL, selling-unit match and field evidence. |
| GET /mock/history/:id | Returns field and publication events newest first. Fields include Attribute, Locale (for imported fields), OldValue, NewValue, Actor, Approver, Timestamp, SourceUrl, and SourceUrls and ProposalId when available. |
| POST /mock/proposals | Submit productId, gtin, summary and changes with attribute, locale, oldValue (null when absent), newValue, sourceUrls, confidence and rationale. Returns `{proposalId}`. Image proposals can name the source URL before transfer. |
| GET /mock/proposals?status=pending | Lists proposals, newest first. Omit the filter for completed proposals. |
| GET /mock/proposals/:id | Returns changes with approved (null, true, false), note, reviewer, review timestamp and appliedAt when matched to a committed import. The decisions array contains reviewed fields only. |
| POST /mock/proposals/:id/decision | Submit decidedBy and decisions containing attribute, approved and an optional note. Specify locale when an attribute appears in multiple locales. Responses show partial decisions as pending until all fields have decisions. An exact retry is idempotent. |
| POST /mock/products/:id/publish | Submit recipientId and confirm=true. Requires a 100% Readiness Score for the selected recipient, using the same publication checks as MCP. |
| GET /mock/events | Server-sent events named product.updated, product.published, proposal.created, proposal.decided, asset.created and demo.reset. Updated products include productId and changes with Attribute, Locale, OldValue and NewValue. |
| POST /mock/reset | Reloads mutable state from seed, discarding proposals, transfers, publications and imported edits. Connected clients receive demo.reset. |

Catalog filters are `q` for a name substring or GTIN, `category` for the category name, `status` for product status, and `candidate=stale-preorder` for video games marked Pre-Order with a past release date. Use `sort=score` for lowest scores first, `sort=-score` for highest first, or `sort=name`. Score sorting defaults to Marketplace and accepts a `recipient` ID or alias. Use `skip` and `take` for pagination. The maximum page size is 100, and skip + take must be below 10,000.

```sh
curl -fsS 'http://127.0.0.1:4010/mock/products?sort=score&take=5'
curl -fsS 'http://127.0.0.1:4010/mock/products?candidate=stale-preorder'
curl -fsS -X POST 'http://127.0.0.1:4010/mock/reset'
```

## Readiness, imports and review

Each recipient has a separate rule set. The score is the fraction of passing applicable rules weighted three for critical rules and one for warnings, rounded to two decimals. The [defect map](seed/DEFECTS.md) describes the starting fixtures. Readiness checks and publication always evaluate current content for the selected recipient. Marketplace requests explicit battery declarations for RC and electronic products, including wired accessories. The service leaves missing declarations open for manufacturer verification.

An import validates each attribute against [the vocabulary](seed/attributes.json), including enum options, units, asset IDs and locale. Typed measures take the form `{"Value":2.7,"UOM":"in"}`. An empty locale on a localized attribute selects en-US. An empty locale on a language-invariant attribute addresses the invariant value. The service stages every product before applying any update. Inline MCP writes supply the reviewed old values in a parallel `ExpectedValuesByLocale` map. A stale value returns HTTP 409 and leaves the entire import unapplied. Invalid imports return HTTP 422 with field-specific Errors. A valid whatIf response includes the same planned changes as a commit on the same record state. A commit with no changes adds no history or events.

Unauthenticated presenter mutations require both a loopback socket and a loopback Host. LAN guests can view the catalog. For remote presenter actions, forward a local port over SSH to the guest’s loopback PIM. The name shown on an optional queue decision is a demo persona.

The default review takes place in chat. Direct MCP updates record the change and actor. The external review queue is a demo extension. For that workflow, a mock MCP import carries the reviewed proposal ID and records matching field reviewers and evidence. Image fields are matched to their approved source URLs. Older raw mock REST imports can still match an earlier completed review when they omit the review context.

Asset transfers store a URL and metadata only. Normal `GET /assets/:id` returns a generated SVG with the product, view and source domain. `?original=1` redirects the requesting client to the recorded source URL. The mock makes no requests to image hosts. UI files are served from the dedicated `ui/` directory. Private ground truth is read by acceptance tests and is outside the served tree.

The mock Marketplace profile asks for battery type and quantity on electronics while battery use is unknown or either battery declaration is true. When both battery declarations are explicitly false, those two detail fields are inapplicable.

## Mock conventions to verify in UAT

- Requirement-set lookup returns an array, pre-publish accepts a GUID array, and the verified route serves the most recent successful publication across recipients. It returns 404 until the first publication. Repeat publication of identical content to the same recipient and markets returns Published=false unless forced.
- The packaging graph shows the researched each GTIN and case quantity where known. Case nodes have internal IDs and a null GTIN because the catalog contains no verified outer-pack GTINs. Unknown case quantities are null.
- Recipient aliases, field types, example allowed units, severity choices, image counts and token expiration belong to this mock vocabulary. Real tenant settings and response envelopes need verification against the actual tenant.
- Feedback, history, reviewers and publication state are demo data. Research provenance and unverified facts are recorded in the seed ledgers.

### Verify an additional catalog source

The authenticated `POST /mock/catalog-source-intake` route accepts `gtin`, an exact `attribute` and a canonical HTTPS `sourceUrl`. It reads the source on the server. A receipt gives the verified value, date and evidence ID or the reason for a hold. The next catalog run evaluates saved evidence against its current permissions, candidate quality and existing decisions. A verified conflict stays visible and blocks the field. Source observations and reports share the mock store's reset and restart lifetime.

The intake reads package width, height and depth, gross package weight, and net product weight. It supports US issuer product pages with exact-GTIN Product JSON-LD. Measurements must appear in a PropertyValue named `retail package width`, `retail package height`, `retail package depth`, `gross retail package weight` or `net product weight`, with a numeric value and explicit unit. A supported issuer can also host a CSV at `/exports/<filename>.csv`. Approved US product paths and issuer domains are defined in `src/catalog-source-intake.ts`. Public retailer sources must identify the merchant’s own physical measurement. Two parties republishing the same supplier specification cannot corroborate one another.

For a private warehouse export, the mock server operator sets three environment variables after authenticating the original export through the retailer’s own system.

| Variable | Contents |
| --- | --- |
| `SYNDIGO_CATALOG_EXPORT_FILE` | Path to the original physical measurement CSV on the mock host |
| `SYNDIGO_CATALOG_EXPORT_SHA256` | Lowercase SHA-256 digest of those verified bytes |
| `SYNDIGO_CATALOG_EXPORT_URL` | Canonical HTTPS identifier for that export, without credentials or a query string |

For a private original manufacturer item master, the operator also sets `SYNDIGO_CATALOG_EXPORT_ISSUER` to the actual supported manufacturer, and uses the issuer-owned HTTPS CSV URL. The server checks the issuer against the URL and catalog item. An issuer specification can supply the measurement method for these files. The configured export’s URL and issuer appear in the run’s research coverage so it can be submitted against outstanding rows.

Brand intake reads a supported manufacturer's product endpoint at `/products/<slug>.json` or `.js`. The product handle, title, vendor, unique variant barcode and catalog model must all match. For example, the official Army Painter JSON product record identifies the brand for SKU WP8066P.

The MCP caller submits that URL. The server reads the configured file locally, verifies its digest and selects the unique matching row. Only the evidence for the requested item and field appears in its receipt. Obtain the file and pin its digest before submitting the source.

The CSV requires these unique columns. Column order can vary.

```csv
gtin,market,packageType,attribute,scope,axis,weightBasis,value,unit,observedOn,method
```

Use the exact barcode as text, `US` and `BaseUnit`. For warehouse observations, `method` is `physical-measurement` and `observedOn` is the actual inspection date in YYYY-MM-DD form, within 90 days. For a publisher or supplier specification in a hosted CSV, `issuer-specification` is also supported. Sealed consumer-package measurements use `consumer-package` and the explicit lowercase axis. For weight, use `weight` and `gross` for the sealed retail unit, or `weight`, `unpackaged-product` and `net` for the bare product. Leave `weightBasis` empty for dimensions. Use a positive numeric value and a unit from the field vocabulary.
