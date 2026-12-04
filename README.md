# Syndigo marketplace enrichment demo

This independent demo shows how a retailer can automate product updates with an AI skill and a Model Context Protocol (MCP) server. The mock recreates the parts of Syndigo’s documented Platform API that the workflow uses, including product lookup by GTIN, recipient readiness checks, asset transfer, import previews and publication. The browser UI, 24-product catalog and recipient rules are demo fixtures. Validation was performed against this local implementation. The API notes identify the contracts that still need confirmation in a live Syndigo tenant. [API sources and fidelity notes](mock-syndigo/docs/SYNDIGO_API_REFERENCE.md)

The skill matches supplier evidence to the product, proposes field-level changes, and asks the retailer which edits to save. The MCP server previews the import, commits the approved fields and reads back the result. The browser shows the updated record, its field history and the selected recipient’s Readiness Score. Publishing is a separate action.

## Run locally

Use Node.js 22.12 or later, npm and Python 3.10 or later with SQLite and the America/Detroit time-zone database. Run these commands from the root of the checkout.

```sh
npm run setup
npm run demo:offline
```

The offline command replays the reviewed supplier evidence as of December 3, 2026. Freshly submitted measurements still use the current date. To assess stored evidence against today instead, run `npm start`.

Open the [mock catalog](http://127.0.0.1:4010/#catalog). In a local Work conversation, select this checkout and the Syndigo enrichment skill. The MCP client launches the stdio connector. The [setup guide](skill/README.md) covers client configuration and skill installation.

## Verify the checkout

```sh
npm test
```

The test runner builds both packages and starts its own local mock services. It exercises both MCP transports, provider errors, approval conflicts, per-recipient scoring and feedback delivery using captured mail. Rebuild the installable skill with `npm run skill:pack`.

## How the pieces fit

| Component | Responsibility |
| --- | --- |
| [Enrichment skill](skill/syndigo-product-enrichment/SKILL.md) | Collect source evidence, present proposed edits, persist approved changes and ask about denials. |
| [MCP connector](syndigo-mcp/README.md) | Translate tool calls to the API. Mock inline commits carry the old value the person reviewed. A conflicting value aborts the import. |
| [Mock PIM and UI](mock-syndigo/README.md) | Serve records, vocabularies and recipient rules. The API stages changes before updating the store, recording field history and notifying open screens. Publishing is a separate action. |
| [Feedback worker](skill/docs/EMPLOYEE_FEEDBACK.md) | Record a structured correction locally or forward it to an owner-operated collector. A scheduled Python worker can deliver daily batches using SQLite and SMTP. |

The default PIM listens on loopback. Optional LAN viewers can observe changes. Presenter actions require loopback access, including via SSH port forwarding. The optional HTTP connector is mock-only. Treat its private connection URL as a credential. Each process caps MCP sessions at 32 and active requests per session at eight. The mock keeps ten catalog reports. Field history, assets and publications live in memory until reset or restart. Each open UI tab holds an event stream on that process. Persistence and multi-user tenant authorization would require a different deployment. [Deployment guide](mock-syndigo/deploy/README.md)

The single-product demo uses checked-in, dated evidence for packaging with links to the underlying supplier material. A live model may also consult public sources for copy, availability and imagery. The broader catalog steward is optional. No external Dot checkout is needed.

## License

Original contributions are licensed under the [MIT License](LICENSE).
