# Syndigo Platform API: reference notes

This is a working reference compiled from Syndigo's public developer docs. It covers only the calls the MCP server uses. It's a summary written in our own words, not a copy of Syndigo's docs, so go to the original pages for anything authoritative.

## Sources

| Tag | Source | Used for |
|---|---|---|
| [IDX] | https://docx.syndigo.com/llms.txt | Full index of the current developer docs |
| [REF] | https://docx.syndigo.com/developers/docs/api-reference | API overview |
| [FAQ] | https://docx.syndigo.com/developers/docs/faq-cxh-api (also https://docx.syndigo.com/cxh/docs/faq-cxh-api) | Hosts, credentials, vocabulary FAQ |
| [CXH] | https://pages.syndigo.com/rs/539-CDH-942/images/CXH_API_Guide_and_Quick_Start_Guide_1_3_Mar_3_2022.pdf | CXH API Guide & Quick Start v1.3 (Mar 2022). **Source of the endpoint paths** |
| [GTIN] | https://docx.syndigo.com/developers/docs/product-search-by-gtins.md | Search request body |
| [UPD] | https://docx.syndigo.com/developers/docs/product-update-simple.md | Import/update body |
| [PUB] | https://docx.syndigo.com/developers/docs/publish-product.md | Publish body |
| [DQ] | https://docx.syndigo.com/developers/docs/product-data-quality.md | Data quality |
| [ASSET] | https://docx.syndigo.com/developers/docs/asset-upload-by-url.md | Asset upload by URL |
| [ATTR] | https://docx.syndigo.com/developers/docs/get-attribute-details.md | Attribute details |
| Others in the index | product-supplier-feedback, advance-workflow, custom-vocab-get, archiving-a-product, asset-get-details, product-search-by-ids, product-search-by-date | Not used yet |

> **Two generations of docs.** [CXH] (2022) gives exact paths. The newer docx.syndigo.com pages give request bodies but often leave out the path, and some describe newer vocabulary-based routes. Where the MCP server combines the two, the item is marked **VERIFY** below. Any agent building a mock should copy exactly what the MCP server sends (see `syndigo-mcp/src/tools.ts`) and keep these flags visible.

## Hosts [FAQ]

| Environment | Base URL |
|---|---|
| Production | `https://api.syndigo.com/` |
| UAT | `https://api.uat.syndigo.com/` |
| Asset storage | `https://assets.syndigo.com` |

## Authentication [CXH][FAQ]

- `GET /api/auth?username={username}&secret={secret}` returns JSON whose **`Value`** property is the session token. The secret must be URL-encoded.
- Every later request sends the header `Authorization: EN {token}`.
- `GET /api/auth/test` checks that a token works.
- **Getting credentials:** only account **Administrators** can see API credentials, in the UI under User Profile → My Account → (account) → API Credentials. Syndigo won't send them by email.
- **Token lifetime:** not documented. The MCP client refreshes every 30 minutes and on any 401.

## Key concepts

- **Product:** Syndigo's term for an item record. Each has an internal GUID and identifiers such as GTIN. A UPC is a GTIN-12, usually stored zero-padded to 14 digits.
- **DataOwner / companyId:** the GUID of your company account.
- **Customer vocabulary:** maps Syndigo attribute GUIDs to friendly names (e.g. `GTIN`, `Short Description`). Imports need one [FAQ]. Aliases can be the attribute name as it appears in the UI, or a value you choose.
- **Recipient (target party):** a retailer or channel you publish to. Each has **requirement sets** that drive data quality (DQ) scoring.
- **Packaging hierarchy:** the levels each → inner pack → case → pallet, which can each have their own GTIN.
- **Enhanced Content** (A+ / rich media) **can't** be created through this API. It goes through a separate Batch XML process. **Analytics** use a separate Report Builder API. Ask the account rep for both.

## Endpoints used by the MCP server

| MCP tool | Method & path [CXH] | Query params | Body | Notes |
|---|---|---|---|---|
| `syndigo_test_connection` | `GET /api/auth/test` | none | none | |
| `syndigo_search_products` | `POST /ui/product/` (full records) or `POST /api/search/productsearch/` (IDs only) | `skip`, `take`, `vocabularyId` | See *Search body* | **VERIFY** body from [GTIN] sent to the [CXH] path. `skip + take < 10,000` |
| `syndigo_get_product` | `GET /api/product/{productId}` | none | none | |
| `syndigo_get_product_metadata` | `GET /api/product/metadata/{productId}` | none | none | packaging, subscriptions, linked recipients, requirement sets |
| `syndigo_get_verified_product` | `GET /api/product/{productId}/verified` | none | none | last verified/publishable version |
| `syndigo_get_packaging_hierarchy` | `GET /api/product/PackagingHierarchy/fullPackagingGraph` | `productId` | none | |
| `syndigo_get_attribute` | `GET /api/attribute/{attributeId}` | none | none | description, help text, options, format, child attributes [ATTR] |
| `syndigo_search_taxonomy` | `GET /api/taxonomy/search` | `nameContains`, `taxonomyId?` | none | |
| `syndigo_get_taxonomy_path` | `GET /api/taxonomy/taxonomynode/{nodeId}/PathToRoot` | none | none | |
| `syndigo_get_requirement_sets` | `GET /gc/party/requirementset/GetLatestForParty` | `partyid`, `companyid` | none | |
| `syndigo_check_data_quality` | `POST /api/dataquality` | `targetPartyId`, `requirementSetId` | full product record (from GET product) | [CXH] style. [DQ] also describes an identifier-based body |
| `syndigo_validate_pre_publish` | `POST /api/product/validatePrePublish` | `partyId` | array of product GUIDs | **VERIFY** body shape is assumed |
| `syndigo_get_product_feedback` | `GET /api/feedback/{productId}` | none | none | recipient feedback after publication |
| `syndigo_find_products_using_asset` | `GET /api/search/assetsearch/productInfo` | `assetId`, `dataowner` | none | |
| `syndigo_get_asset_url` | (no call) builds `{assetHost}/{assetId}?fileType=&size=` | n/a | n/a | |
| `syndigo_upload_asset_from_url` | `POST /api/asset/transfer` | `dataOwner`, `fileName` | JSON string: the source URL | [ASSET]. fileName can't contain `& % < > ! / \ | , $ @` |
| `syndigo_update_product` | `POST /api/importexport/import` | `companyId`, `vocabularyId`, `whatIf` | See *Import body* | `whatIf=true` validates without committing |
| `syndigo_publish_to_recipient` | `POST /api/publication/publishtotargetmarket` | `companyId`, `vocabularyID`, `useDataQuality` | See *Publish body* | **VERIFY** path from [CXH], body from [PUB] |

### Search body (as sent by the MCP server) [GTIN]
```json
{
  "DataOwner": "<companyId>",
  "TargetPartyAlias": "<optional recipient>",
  "AttributeFilterOperator": "And",
  "Archived": false,
  "Language": "en-US",
  "IdentifierAttributes": ["GTIN"],
  "Identifiers": ["00012345678905"]
}
```

### Import / update body (as sent by the MCP server) [UPD]
```json
{
  "ProductImportData": {
    "ProductsToImport": [{
      "ImportMode": "Update",
      "ProductIdentifierProperty": "GTIN",
      "ProductIdentifierValue": "00012345678905",
      "PackageType": "BaseUnit",
      "TaxonomyNodes": ["<guid>"],
      "RecipientsToLink": ["<guid or alias>"],
      "Values": [
        { "Name": "Short Description", "ValuesByLocale": { "en-US": "…" } }
      ]
    }]
  },
  "ErrorMode": "Fail"
}
```
- Every import must include at least one attribute.
- `ImportMode`: `CreateOrUpdate` | `Create` | `Update`.
- **VERIFY:** the exact key holding the attribute name inside `Values` (`Name` is assumed).

### Publish body (as sent by the MCP server) [PUB]
```json
{
  "dataOwner": "<companyId>",
  "identifierName": "GTIN",
  "identifierValue": "00012345678905",
  "targetMarkets": ["840"],
  "sourcePartyAlias": "<source>",
  "targetPartyAlias": "<recipient>",
  "PublishUnchangedProducts": true
}
```
`targetMarkets` uses ISO numeric country codes (840 = USA). `PublishUnchangedProducts` is only sent when forcing a publish of unchanged products.

## Not yet covered by the MCP server
Advance workflow step (body documented, path unconfirmed), bulk operations (`/api/product/bulkoperation`), binary asset upload (`/api/asset/upload`), scroll export (`/api/search/productsearch/scroll`), archiving, GDSN catalog items, Enhanced Content (Batch XML), Report Builder analytics.
