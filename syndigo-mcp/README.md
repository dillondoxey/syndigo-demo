# syndigo-mcp

This TypeScript connector exposes product lookup, recipient readiness, staged imports and publication through MCP. The distribution unit is the whole demo checkout. Its local feedback worker lives alongside the skill. [Setup and architecture](../README.md)

## API contract

| Surface | Verification |
| --- | --- |
| Local REST, vocabulary, governance, evidence and both MCP transports | Exercised against the supplied mock |
| Tenant authentication | Adapter uses the configured environment's EN token flow. Verify permissions and response envelopes against your UAT tenant. |
| Tenant search, DQ, pre-publish, import and publication | Based on the project API references. Require a tenant-specific integration test before enabling real writes. |

## Tools

| Tool | Type | Syndigo endpoint |
|---|---|---|
| `syndigo_test_connection` | read | `GET /api/auth/test` |
| `syndigo_search_products` | read | `POST /ui/product/` (full records) or `POST /api/search/productsearch/` (IDs only). Mock name and batch discovery uses `GET /mock/products`. |
| `syndigo_get_product` | read | `GET /api/product/{id}` |
| `syndigo_get_product_evidence` | read, mock only | `GET /mock/product-evidence/{id}` for reviewed package measurements |
| `syndigo_get_product_metadata` | read | `GET /api/product/metadata/{id}` |
| `syndigo_get_verified_product` | read | `GET /api/product/{id}/verified` |
| `syndigo_get_packaging_hierarchy` | read | `GET /api/product/PackagingHierarchy/fullPackagingGraph` |
| `syndigo_get_attribute` | read | `GET /api/attribute/{id}` |
| `syndigo_search_taxonomy` | read | `GET /api/taxonomy/search` |
| `syndigo_get_taxonomy_path` | read | `GET /api/taxonomy/taxonomynode/{id}/PathToRoot` |
| `syndigo_get_requirement_sets` | read | `GET /gc/party/requirementset/GetLatestForParty` |
| `syndigo_check_data_quality` | read | `GET /api/product/{id}` → `POST /api/dataquality` |
| `syndigo_validate_pre_publish` | read | `POST /api/product/validatePrePublish` |
| `syndigo_get_product_feedback` | read | `GET /api/feedback/{productId}` |
| `syndigo_find_products_using_asset` | read | `GET /api/search/assetsearch/productInfo` |
| `syndigo_get_asset_url` | read | builds an `assets.syndigo.com/{id}` URL (no call) |
| `syndigo_upload_asset_from_url` | **write** | `POST /api/asset/transfer` |
| `syndigo_update_product` | **write** | `POST /api/importexport/import` (dry run by default, via `whatIf=true`) |
| `syndigo_publish_to_recipient` | **write** | `POST /api/publication/publishtotargetmarket` (requires `confirm: true`) |
| `syndigo_submit_proposal` | **governance write** | `POST /mock/proposals` on the configured governance service |
| `syndigo_get_proposal_status` | governance read | `GET /mock/proposals/{id}` on the configured governance service |
| `syndigo_submit_catalog_source` | **evidence write**, mock only | `POST /mock/catalog-source-intake` on the authenticated mock |
| `syndigo_run_catalog_steward` | **write**, mock only | `POST /mock/catalog-run` on the authenticated mock |
| `syndigo_get_catalog_run` | read, mock only | `GET /mock/catalog-run/{runId}` or `GET /mock/catalog-run/latest` |

### On-demand catalog stewardship

Call `syndigo_run_catalog_steward` with `{}` when the user requests the full catalog workflow. The mock applies supported corrections, verifies the changes and records unresolved fields for review. The response contains the run ID, completion time, summary and coverage. Publication requires a separate operation.

Read the saved field-level results with `syndigo_get_catalog_run`. Pass the returned `runId`, choose `section` of `applied` or `needsReview`, and use each response's `nextSkip` for the next page until it is null. Each row has a link to the corresponding product record. For an unusually large row, concatenate `rowFragment.text` from consecutive calls using the same `skip` and each `nextOffset` as the new `offset`. At the final fragment, parse the combined JSON and resume at `nextSkip` with offset zero.

Calling the read tool with `{}` returns the latest completed summary. After a disconnect, check its completion time and pin its run ID for subsequent reads. The mock retains the last ten completed reports across MCP sessions. A mock reset or service restart clears the reports.

For package width, height, depth, gross package weight, net product weight or manufacturer brand, submit `{gtin, attribute, sourceUrl}` using `syndigo_submit_catalog_source`. Use a supported product page, hosted supplier CSV or the HTTPS identifier of a supplier or warehouse export configured on the mock server. Brand intake reads the manufacturer’s structured product listing. Intake requires `SYNDIGO_ALLOW_WRITES=true`. [Export setup and field definitions](../mock-syndigo/README.md#verify-an-additional-catalog-source)

The mock returns an `accepted` or `held` receipt with its reason. An `evidenceId` means it saved an observation, including a conflict retained for review. After staging sources, rerun the steward and pass `section: "fieldDiff"`, the earlier `compareToRunId`, the later `runId`, `gtin` and `attribute` to `syndigo_get_catalog_run`. Each locale has earlier and later `applied` and `needsReview` entries with links, plus the added and removed gates. An empty section means that run recorded no entry there. A verified edit appears under `after.applied` with the values saved.

### Mock discovery

Use `syndigo_search_products` with the following arguments. Identifier lookups keep the existing tenant request and response formats. Name and batch searches return compact catalog rows with product IDs, GTINs, status, release date and recipient scores. Read the selected full records with `syndigo_get_product`. Ask the reviewer to choose when a name matches several products.

| Find | Tool arguments |
| --- | --- |
| WindBots by UPC | `{"identifiers":["814743016934"]}` |
| WindBots by name | `{"productName":"WindBots"}` |
| All Mario name matches | `{"productName":"Mario"}` |
| The five lowest Marketplace scores | `{"sort":"score","take":5}` |
| Pre-order video games whose release date has passed | `{"candidate":"stale-preorder"}` |

Catalog searches accept `skip`, `take`, `idsOnly` and `includeArchived`. Score sorting defaults to Marketplace Partner. Pass the recipient ID or alias in `targetPartyAlias` for another recipient. Qualities are keyed by recipient ID and scores range from 0 to 1.

In mock mode, `syndigo_get_attribute` also accepts a `nameContains` substring. For example, searching for `Image` returns available image field names and locale settings, including fields missing from the product. ID lookup still returns one definition.

### Governance and typed values

For ordinary enrichment, the assistant presents current values, proposed values and evidence in chat, then previews and commits the edits the user approves. Use the two governance tools only when the user explicitly requests a handoff to a separate reviewer. The demo provides that optional service under `/mock`. Mock mode uses `SYNDIGO_BASE_URL` for both its catalog and proposal API. In other environments, setting `GOVERNANCE_BASE_URL` to a compatible service adds the two governance tools to the tenant tool inventory. Governance calls use their own HTTP requests and omit Syndigo credentials.

`syndigo_submit_proposal` accepts `productId`, `gtin`, `summary` and a `changes` array. Each change carries the exact attribute name, locale, old value (null when absent), new value, source URLs, confidence and rationale. Use a direct source image URL for a proposed asset. The response contains `proposalId` and `approvalUrl`. Set `MOCK_UI_PUBLIC_URL` to the URL the presenter can open on the LAN, for example `http://192.168.1.50:4010`. Its default is the governance base. The queue opens a proposal at `/#proposals/<proposalId>`.

Read `syndigo_get_proposal_status` with `{"proposalId":"<id>"}`. A pending change has `approved: null`. The completed review carries per-field decisions, reviewer names and notes. Transfer approved images and use their asset IDs when importing. For a reviewed mock handoff, pass its UUID as `reviewedProposalId` to both the update preview and commit. Ordinary in-chat updates omit it. The field is specific to the mock.

Proposal values and import values accept text, numbers, booleans, text arrays and typed measurements. For example, an entry in the update tool’s `values` array can be `{"name":"Package Depth","expectedOldValue":null,"value":{"Value":3.9,"UOM":"in"},"locale":""}`.

### Safety rails
- The server defaults to **UAT**. You have to set `SYNDIGO_ENV=production` explicitly.
- PIM write tools require `SYNDIGO_ALLOW_WRITES=true`, including import previews. The proposal write creates a review request and remains available when PIM writes are disabled.
- `syndigo_update_product` defaults to `dryRun: true`, so Syndigo validates the change and commits nothing.
- Publishing requires `confirm: true`. Tools are annotated `readOnlyHint`/`destructiveHint`, so clients can prompt before running them.
- Responses are capped at 60k characters to keep large product records from flooding the context.

## Local stdio

Run `npm run setup` at the repository root. From that directory, configure the client to launch `/bin/sh syndigo-mcp/local-demo.sh`. The client starts the stdio process and the presenter starts the mock separately with `npm start`. For approved mock inline edits, provide each field’s exact `expectedOldValue` in the preview and commit. Use `null` for an absent value. The commit rejects the whole import if another editor changed one of those fields.

### Streamable HTTP for the mock demo

From this directory, copy `.env.example` to a private `.env`. Set `SYNDIGO_ENV=mock`, the mock credentials and IDs, and `MOCK_UI_PUBLIC_URL` to the LAN address the reviewer can open. Generate a path secret once and save it in the private file as `MCP_PATH_SECRET`. The following command generates 32 random bytes encoded as URL-safe characters.

```sh
node -p "require('node:crypto').randomBytes(32).toString('base64url')"
```

Load the file into the shell environment and start the server.

```sh
set -a
. ./.env
set +a
npm run build
npm run start:http
```

The HTTP entry point binds to `127.0.0.1` on `MCP_HTTP_PORT` (default `8080`). Check readiness with `curl -fsS http://127.0.0.1:8080/healthz`. Shared HTTP excludes the owner’s feedback digest preview. HTTP clients initialize with a POST to `/mcp/<MCP_PATH_SECRET>`, use the returned session ID for tool calls or a GET event stream, and can end their session with DELETE.

Point the HTTPS tunnel at the loopback MCP listener. TLS terminates at the tunnel. Configure the demo connector with `https://<tunnel-host>/mcp/<MCP_PATH_SECRET>` using the private URL as the demo credential. Keep the full connector URL private and disable tunnel request-path logging. For browser clients that send an Origin header, set `MCP_PUBLIC_ORIGIN` to the trusted client origin. The review UI and its data stay on the LAN.

The secret path grants access to mock data. A real tenant requires OAuth and per-user authorization before exposing the tools remotely.

## Tenant integration

Confirm the search and publication payloads, recipient vocabulary, localization, pre-publish validation, authentication expiry, and write concurrency contract with the tenant owner. Mock extensions use dedicated routes. The connector sends no mock field preconditions to a tenant. [Endpoint research and original references](../mock-syndigo/docs/SYNDIGO_API_REFERENCE.md)
