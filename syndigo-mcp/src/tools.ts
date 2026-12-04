import { z } from "zod";
import { registerFeedbackTools, type FeedbackToolOptions } from "./feedback-tools.js";
import { toolRegistrar } from "./tool-registration.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SyndigoClient } from "./client.js";
import { catalogFieldDiff, readReport, rememberReport, catalogRunPage, catalogRunSummary, reportSection } from "./catalog-run.js";

const guid = z.string().uuid();
const intakeGtin = z.string().regex(/^\d{12,14}$/, "Supply the exact UPC or GTIN as a 12–14 digit string");
const fieldName = z.string().trim().min(1).describe("Exact catalog attribute name");
const attributeValue = z.union([
  z.string(), z.number(), z.boolean(), z.array(z.string()),
  z.object({ Value: z.number(), UOM: z.string().min(1) }).strict()
    .describe('Measurement, for example {"Value":2.7,"UOM":"in"}'),
]);
const sourceUrl = z.string().url().refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
}, "Expected an HTTP(S) source URL without credentials");

export function registerTools(server: McpServer, api: SyndigoClient, options: FeedbackToolOptions = {}) {
  const cfg = api.config;

  const tool = toolRegistrar(server, cfg);

  // Connection

  tool(
    "syndigo_test_connection",
    "Check the configured API credentials and report the environment and PIM write setting.",
    {},
    async () => {
      const result = await api.get("/api/auth/test");
      return { environment: cfg.env, baseUrl: cfg.baseUrl, writesEnabled: cfg.allowWrites, result };
    },
  );

  // Products: read

  const mockDiscovery = cfg.env === "mock";
  registerFeedbackTools(tool, mockDiscovery, options);
  if (mockDiscovery) {
    tool(
      "syndigo_get_product_evidence",
      "Read reviewed supplier package measurements for one catalog product. Returns field-specific sources, dates, workbook cells where available, and holds. No discovery, catalog run or writes.",
      { productId: guid, attributes: z.array(z.enum(["Package Width", "Package Height", "Package Depth"])).min(1).max(3).optional() },
      async ({ productId, attributes }) => api.get("/mock/product-evidence/" + productId,
        attributes ? { fields: attributes.join(",") } : undefined),
    );
    tool(
      "syndigo_submit_catalog_source",
      "Verify a discovered HTTPS product page, hosted CSV or registered supplier or warehouse export for one GTIN. " +
        "Supported fields are Package Width, Package Height, Package Depth, Package Weight (gross), Product Weight (net) and Brand from a supported manufacturer listing. " +
        "An evidenceId means the observation was saved, including a conflict retained for review. Rerun the steward after staging sources. " +
        "The run applies its usual authority, identity and field checks and records any verified write.",
      { gtin: intakeGtin, attribute: fieldName, sourceUrl: sourceUrl.refine(value => /^https:\/\//i.test(value),
        "Expected an HTTPS source URL") },
      async (args) => api.post("/mock/catalog-source-intake", args),
      { write: "evidence" },
    );
    tool(
      "syndigo_run_catalog_steward",
      "Run the on-demand Dot steward on the entire mock catalog. Run when the user requests catalog stewardship and after staging new evidence. " +
        "Uses the configured supplier research mode, applies and verifies supported corrections, and records unresolved fields for review. Publication is a separate action. " +
        "Returns runId, totals, coverage and the three highest-priority review groups. Read worklist, needsReview or applied details with syndigo_get_catalog_run.",
      {},
      async () => catalogRunSummary(rememberReport(api, await api.post("/mock/catalog-run")), cfg.reviewUiBaseUrl ?? cfg.baseUrl),
      { write: "pim" },
    );
    tool(
      "syndigo_get_catalog_run",
      "Read a saved Dot catalog stewardship report. Omit runId to find the latest completed run. " +
        "Pin its runId for subsequent pages. Summary includes topThree and reconciled review counts. List groups with section worklist. " +
        "To read the original fields in one group, use section needsReview with its groupId. For every section follow nextSkip until null. If rowFragment appears, join its text parts " +
        "using the same skip with offset=nextOffset until nextOffset is null, then advance to nextSkip. " +
        "For fieldDiff supply compareToRunId (earlier), runId (later), gtin and attribute. " +
        "Compare the two runs' saved edits and review rows for each locale. A missing row means the run recorded no entry in that section.",
      {
        runId: guid.optional(),
        section: reportSection.default("summary"),
        groupId: z.string().min(1).optional().describe("Read original needsReview rows in this group from the same run."),
        compareToRunId: guid.optional().describe("Earlier saved run for fieldDiff"),
        gtin: intakeGtin.optional(),
        attribute: fieldName.optional(),
        skip: z.number().int().nonnegative().default(0),
        take: z.number().int().min(1).max(100).default(10),
        offset: z.number().int().nonnegative().default(0),
      },
      async ({ runId, section, groupId, compareToRunId, gtin, attribute, skip, take, offset }) => {
        const uiBase = cfg.reviewUiBaseUrl ?? cfg.baseUrl;
        if (groupId && section !== "needsReview") throw new Error("Use groupId with section needsReview");
        if (section === "fieldDiff") {
          if (!runId || !compareToRunId || runId === compareToRunId || !gtin || !attribute)
            throw new Error("fieldDiff requires two distinct saved run IDs, gtin and attribute");
          const [before, after] = await Promise.all([compareToRunId, runId].map(id => readReport(api, id)));
          return catalogFieldDiff(before, after, gtin, attribute, skip, take, offset, uiBase);
        }
        if (compareToRunId || gtin || attribute) throw new Error("Use comparison arguments with section fieldDiff");
        const report = await readReport(api, runId);
        if (section === "summary") return catalogRunSummary(report, uiBase);
        return catalogRunPage(report, section, skip, take, offset, uiBase, groupId);
      },
    );
  }
  const identifiers = z.array(z.string()).min(1).describe("Identifier values to look up, e.g. GTINs");
  const identifierSearch = z.object({
    identifiers,
    identifierAttribute: z.string().default("GTIN").describe("Identifier type name from your vocabulary"),
    targetPartyAlias: z.string().optional().describe("Recipient GUID/alias, to view recipient-specific values"),
    language: z.string().default("en-US"),
    includeArchived: z.boolean().default(false),
    idsOnly: z.boolean().default(false),
    skip: z.number().int().min(0).default(0),
    take: z.number().int().min(1).max(100).default(25),
  });
  const mockSearch = identifierSearch.extend({
    identifiers: identifiers.optional(),
    productName: z.string().trim().min(1).optional().describe("Case- and accent-insensitive name substring"),
    candidate: z.enum(["stale-preorder"]).optional().describe("Pre-order video games with a past release date"),
    sort: z.enum(["score", "-score", "name"]).optional().describe(
      "score ranks lowest DQ first, -score highest. Score sorting defaults to Marketplace Partner. " +
        "Select another recipient with targetPartyAlias.",
    ),
  });
  tool(
    "syndigo_search_products",
    "Search your product index by identifier (e.g. GTIN/UPC/SKU, as named in your vocabulary). " +
      "Identifier searches return full records or GUIDs with idsOnly=true. skip+take must stay under 10,000." +
      (mockDiscovery ? " For catalog summaries omit identifiers and use productName, candidate or sort. " +
        "Confirm ambiguous name matches with the user. Use syndigo_get_product for a full catalog match." : ""),
    mockDiscovery ? mockSearch.shape : identifierSearch.shape,
    async (a: z.output<typeof mockSearch>) => {
      if (a.skip + a.take >= 10_000) throw new Error("skip + take must be < 10,000 (Elasticsearch limit)");
      if (a.productName || a.candidate || a.sort) {
        if (a.identifiers) throw new Error("Use either identifiers or catalog discovery filters");
        const page = await api.mockRequest<{ Products: { Id: string }[]; TotalCount: number }>(
          "GET", "/mock/products", { query: {
            q: a.productName, candidate: a.candidate, sort: a.sort, recipient: a.targetPartyAlias,
            includeArchived: a.includeArchived, skip: a.skip, take: a.take,
          } },
        );
        return a.idsOnly ? { Ids: page.Products.map(p => p.Id), TotalCount: page.TotalCount } : page;
      }
      if (!a.identifiers) throw new Error("Provide identifiers, a productName, a candidate filter or a sort order");

      const body = {
        DataOwner: cfg.companyId,
        TargetPartyAlias: a.targetPartyAlias,
        AttributeFilterOperator: "And",
        Archived: a.includeArchived,
        Language: a.language,
        IdentifierAttributes: [a.identifierAttribute],
        Identifiers: a.identifiers,
      };
      const path = a.idsOnly ? "/api/search/productsearch/" : "/ui/product/";
      return api.post(path, body, { skip: a.skip, take: a.take, vocabularyId: cfg.vocabularyId });
    },
  );

  tool(
    "syndigo_get_product",
    "Get the full product record (all attribute values) by Syndigo product GUID.",
    { productId: guid },
    async ({ productId }) => api.get(`/api/product/${productId}`),
  );

  tool(
    "syndigo_get_product_metadata",
    "Get a product's metadata: packaging, subscriptions, linked recipients and requirement sets.",
    { productId: guid },
    async ({ productId }) => api.get(`/api/product/metadata/${productId}`),
  );

  tool(
    "syndigo_get_verified_product",
    "Get the last verified (publishable) version of a product's content.",
    { productId: guid },
    async ({ productId }) => api.get(`/api/product/${productId}/verified`),
  );

  tool(
    "syndigo_get_packaging_hierarchy",
    "Get the full packaging graph (each / inner pack / case / pallet) for a product.",
    { productId: guid },
    async ({ productId }) =>
      api.get("/api/product/PackagingHierarchy/fullPackagingGraph", { productId }),
  );

  // Attributes & taxonomy

  const byAttributeId = z.object({ attributeId: guid });
  const findAttribute = z.object({ attributeId: guid.optional(), nameContains: z.string().trim().min(1).optional() });
  tool(
    "syndigo_get_attribute",
    "Get an attribute definition and its allowed values by ID." +
      (mockDiscovery ? " To discover missing fields, pass nameContains instead, for example Image. Returns matching definitions with their locale settings." : ""),
    mockDiscovery ? findAttribute.shape : byAttributeId.shape,
    async ({ attributeId, nameContains }: z.output<typeof findAttribute>) => {
      if (attributeId && !nameContains) return api.get(`/api/attribute/${attributeId}`);
      if (!mockDiscovery || !nameContains || attributeId) throw new Error("Supply one attribute ID or a mock vocabulary search term.");
      const { Attributes } = await api.get<{ Attributes: { Name: string }[] }>("/mock/config");
      const term = nameContains.toLowerCase();
      return Attributes.filter(a => a.Name.toLowerCase().includes(term));
    },
  );

  tool(
    "syndigo_search_taxonomy",
    "Search taxonomy (category) nodes by name.",
    {
      nameContains: z.string().min(2),
      taxonomyId: guid.optional(),
    },
    async (a) => api.get("/api/taxonomy/search", { nameContains: a.nameContains, taxonomyId: a.taxonomyId }),
  );

  tool(
    "syndigo_get_taxonomy_path",
    "Get the category path from a taxonomy node up to the root (breadcrumb).",
    { nodeId: guid },
    async ({ nodeId }) => api.get(`/api/taxonomy/taxonomynode/${nodeId}/PathToRoot`),
  );

  // Readiness, quality & feedback

  tool(
    "syndigo_get_requirement_sets",
    "List the latest registered requirement sets for a recipient (retailer) party. " +
      "Use the returned id with syndigo_check_data_quality.",
    { recipientPartyId: guid },
    async ({ recipientPartyId }) =>
      api.get("/gc/party/requirementset/GetLatestForParty", {
        partyid: recipientPartyId,
        companyid: cfg.companyId,
      }),
  );

  tool(
    "syndigo_check_data_quality",
    "Score a product against a recipient's requirement set: completeness %, critical issues, missing required attributes.",
    {
      productId: guid,
      recipientPartyId: guid,
      requirementSetId: guid,
    },
    async (a) => {
      const product = await api.get(`/api/product/${a.productId}`);
      return api.post("/api/dataquality", product, {
        targetPartyId: a.recipientPartyId,
        requirementSetId: a.requirementSetId,
      });
    },
  );

  tool(
    "syndigo_validate_pre_publish",
    "Count critical issues that would block publishing products to a recipient.",
    { productIds: z.array(guid).min(1), recipientPartyId: guid },
    async (a) => api.post("/api/product/validatePrePublish", a.productIds, { partyId: a.recipientPartyId }),
  );

  tool(
    "syndigo_get_product_feedback",
    "Get post-publication feedback that recipients (retailers) left on a product: problems, severity, suggested resolution.",
    { productId: guid },
    async ({ productId }) => api.get(`/api/feedback/${productId}`),
  );

  // Assets

  tool(
    "syndigo_find_products_using_asset",
    "List products that reference a given digital asset (image, PDF, video).",
    { assetId: guid },
    async ({ assetId }) =>
      api.get("/api/search/assetsearch/productInfo", { assetId, dataowner: cfg.companyId }),
  );

  tool(
    "syndigo_get_asset_url",
    "Build a download/preview URL for an asset, optionally transformed (format, size).",
    {
      assetId: guid,
      fileType: z.enum(["jpg", "png", "tif", "webp", "gif"]).optional(),
      size: z.number().int().positive().optional().describe("Longest edge in px"),
    },
    async (a) => {
      const url = new URL(`${cfg.assetBaseUrl.replace(/\/$/, "")}/${a.assetId}`);
      if (a.fileType) url.searchParams.set("fileType", a.fileType);
      if (a.size) url.searchParams.set("size", String(a.size));
      return { url: url.toString() };
    },
  );

  tool(
    "syndigo_upload_asset_from_url",
    "Upload an image/document into Syndigo from a public URL. Returns the new asset GUID, " +
      "which can then be set on an asset attribute via syndigo_update_product.",
    {
      sourceUrl,
      fileName: z
        .string()
        .regex(/^[^&%<>!/\\|,$@]+$/, "fileName must not contain & % < > ! / \\ | , $ @"),
    },
    async (a) =>
      api.post("/api/asset/transfer", a.sourceUrl, { dataOwner: cfg.companyId, fileName: a.fileName }),
    { write: "pim" },
  );

  // Products: write

  tool(
    "syndigo_update_product",
    "Create or update a product's attribute values, and optionally link recipients or set taxonomy. " +
      "Attribute names must match your customer vocabulary. dryRun=true (default) validates without saving." +
      (mockDiscovery ? " For inline updates include each reviewed expectedOldValue in the preview and commit. Use null for a missing field." : ""),
    {
      identifierProperty: z.string().default("GTIN").describe("Vocabulary identifier name, e.g. GTIN"),
      identifierValue: z.string(),
      importMode: z.enum(["CreateOrUpdate", "Create", "Update"]).default("Update"),
      packageType: z.string().optional().describe('e.g. "BaseUnit", "Case"'),
      values: z
        .array(
          z.object({
            name: z.string().describe('Attribute name per vocabulary, e.g. "Short Description"'),
            value: attributeValue,
            ...(mockDiscovery ? { expectedOldValue: attributeValue.nullable().optional().describe(
              "The exact stored value approved for replacement at this locale. Use null for an absent value. Required to commit inline updates to existing mock products.",
            ) } : {}),
            locale: z.string().default("").describe('Locale key, e.g. "en-US"; "" for language-invariant'),
          }),
        )
        .min(1)
        .describe("At least one attribute is required by the import API"),
      recipientsToLink: z.array(z.string()).optional().describe("Recipient GUIDs or vocabulary aliases"),
      taxonomyNodes: z.array(guid).optional(),
      dryRun: z.boolean().default(true).describe("Maps to whatIf=true: run validation, commit nothing"),
      ...(cfg.env === "mock" ? {
        reviewedProposalId: guid.optional().describe(
          "For an explicitly requested queue handoff, pass the decided proposal ID on preview and commit. Omit for in-chat review.",
        ),
      } : {}),
    },
    async (a) => {
      if (!cfg.vocabularyId) throw new Error("SYNDIGO_VOCABULARY_ID is required for imports");

      const byName = new Map<string, Record<string, unknown>>();
      const expectedByName = new Map<string, Record<string, unknown>>();
      const conditioned = a.values.some(v => v.expectedOldValue !== undefined);
      for (const v of a.values) {
        if (v.expectedOldValue !== undefined) {
          const expected = expectedByName.get(v.name) ?? {};
          expected[v.locale] = v.expectedOldValue;
          expectedByName.set(v.name, expected);
        }
        const entry = byName.get(v.name) ?? {};
        if ((conditioned || a.reviewedProposalId) && Object.hasOwn(entry, v.locale)) throw new Error("Duplicate reviewed attribute and locale");
        entry[v.locale] = v.value;
        byName.set(v.name, entry);
      }
      const body = {
        ...(cfg.env === "mock" ? { ReviewedProposalId: a.reviewedProposalId ?? null } : {}),
        ProductImportData: {
          ProductsToImport: [
            {
              ImportMode: a.importMode,
              ProductIdentifierProperty: a.identifierProperty,
              ProductIdentifierValue: a.identifierValue,
              PackageType: a.packageType,
              TaxonomyNodes: a.taxonomyNodes,
              RecipientsToLink: a.recipientsToLink,
              ...(mockDiscovery && !a.dryRun && !a.reviewedProposalId ? { RequireExpectedValuesForUpdate: true } : {}),
              Values: [...byName].map(([Name, ValuesByLocale]) => ({
                Name, ValuesByLocale, ...(expectedByName.has(Name) ? { ExpectedValuesByLocale: expectedByName.get(Name) } : {}),
              })),
            },
          ],
        },
        ErrorMode: "Fail",
      };
      const result = await api.post("/api/importexport/import", body, {
        companyId: cfg.companyId,
        vocabularyId: cfg.vocabularyId,
        whatIf: a.dryRun,
      });
      return { dryRun: a.dryRun, environment: cfg.env, result };
    },
    { write: "pim" },
  );

  tool(
    "syndigo_publish_to_recipient",
    "Publish a product's latest content to a recipient (retailer). Irreversible from the recipient's side - " +
      "run syndigo_check_data_quality first. Requires confirm=true.",
    {
      identifierName: z.string().default("GTIN"),
      identifierValue: z.string(),
      sourcePartyAlias: z.string().describe("Your source party GUID or vocabulary alias"),
      targetPartyAlias: z.string().describe("Recipient GUID or vocabulary alias"),
      targetMarkets: z.array(z.string().regex(/^\d{3}$/)).default(["840"]).describe("ISO numeric; 840 = USA"),
      forceUnchanged: z.boolean().default(false).describe("Publish even if nothing changed since last publish"),
      confirm: z.literal(true).describe("Must be true; the model should get explicit user approval first"),
    },
    async (a) => {

      const body = {
        dataOwner: cfg.companyId,
        identifierName: a.identifierName,
        identifierValue: a.identifierValue,
        targetMarkets: a.targetMarkets,
        sourcePartyAlias: a.sourcePartyAlias,
        targetPartyAlias: a.targetPartyAlias,
        ...(a.forceUnchanged ? { PublishUnchangedProducts: true } : {}),
      };
      return api.post("/api/publication/publishtotargetmarket", body, {
        companyId: cfg.companyId,
        vocabularyID: cfg.vocabularyId,
        useDataQuality: true,
      });
    },
    { write: "pim" },
  );

  if (cfg.governanceBaseUrl && cfg.reviewUiBaseUrl) {
    const reviewUiBaseUrl = cfg.reviewUiBaseUrl;
    tool(
      "syndigo_submit_proposal",
      "Use only for an explicitly requested external reviewer handoff. Send sourced changes for one product to the demo approval queue. Normal in-chat review uses the conversation. " +
        "Returns a review link. Product content stays intact until approved changes are imported.",
      {
        productId: guid,
        gtin: z.string().min(1),
        summary: z.string().min(1),
        changes: z.array(z.object({
          attribute: z.string().min(1).describe("Exact vocabulary attribute name"),
          locale: z.string().default("").describe("Locale key, e.g. en-US, or empty for invariant values"),
          oldValue: attributeValue.nullable().describe("Use null for an absent field"),
          newValue: attributeValue.describe("For images, provide the direct source image URL before transfer"),
          sourceUrls: z.array(sourceUrl).min(1),
          confidence: z.enum(["High", "Medium", "Low", "high", "medium", "low"]),
          rationale: z.string().min(1),
        })).min(1),
      },
      async (proposal) => {
        const response = await api.mockRequest<{ proposalId: string }>("POST", "/mock/proposals", { body: proposal });
        const proposalId = guid.parse(response.proposalId);
        return { proposalId, approvalUrl: `${reviewUiBaseUrl}/#proposals/${proposalId}` };
      },
      { write: "proposal" },
    );
    tool(
      "syndigo_get_proposal_status",
      "Read decisions for an existing external reviewer handoff using its proposal ID. " +
        "After review, apply only fields marked approved=true.",
      { proposalId: guid },
      async ({ proposalId }) => api.mockRequest("GET", `/mock/proposals/${proposalId}`),
    );
  }
}
