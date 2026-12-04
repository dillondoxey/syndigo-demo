#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { SyndigoClient } from "./client.js";
import { registerTools } from "./tools.js";

async function main() {
  const config = loadConfig();
  const server = new McpServer({ name: "syndigo", version: "0.1.0" });
  registerTools(server, new SyndigoClient(config));
  await server.connect(new StdioServerTransport());
  // stdout is the MCP channel; log to stderr only.
  console.error(
    `syndigo-mcp running (env=${config.env}, writes=${config.allowWrites ? "ENABLED" : "disabled"})`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
