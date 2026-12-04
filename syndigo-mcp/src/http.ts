import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SyndigoClient } from "./client.js";
import { loadConfig } from "./config.js";
import { createFeedbackIntake } from "./feedback-intake.js";
import { registerTools } from "./tools.js";

function rpcError(res: ServerResponse, status: number, code: number, message: string) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }));
}

function main() {
  const secret = process.env.MCP_PATH_SECRET ?? "";
  if (secret.length < 32 || /[^A-Za-z0-9._~-]/.test(secret)) {
    throw new Error("MCP_PATH_SECRET requires at least 32 URL-safe characters");
  }
  const endpoint = `/mcp/${secret}`;
  const feedbackIntake = createFeedbackIntake(secret);
  const port = Number(process.env.MCP_HTTP_PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("MCP_HTTP_PORT must be an integer between 1 and 65535");
  }
  const config = loadConfig();
  if (config.env !== "mock") {
    throw new Error("The demo HTTP entry point requires SYNDIGO_ENV=mock");
  }
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  if (process.env.MCP_PUBLIC_ORIGIN) origins.add(process.env.MCP_PUBLIC_ORIGIN);

  interface Session {
    transport: StreamableHTTPServerTransport;
    activeRequests: number;
    lastUsed: number;
  }
  const sessions = new Map<string, Session>();
  const connections = new Set<Session>();
  const api = new SyndigoClient(config);
  async function createSession(): Promise<Session> {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        sessions.set(id, session);
      },
    });
    const session = { transport, activeRequests: 0, lastUsed: Date.now() };
    connections.add(session);
    transport.onclose = () => {
      connections.delete(session);
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    const mcp = new McpServer({ name: "syndigo", version: "0.1.0" });
    try {
      registerTools(mcp, api, { ownsFeedbackInbox: Boolean(feedbackIntake), sharedHttp: true });
      await mcp.connect(transport);
    } catch (error) {
      connections.delete(session);
      throw error;
    }
    return session;
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/healthz" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
      return;
    }
    if (req.url === "/feedback" && feedbackIntake) {
      if (req.headers.origin !== undefined && !origins.has(req.headers.origin)) {
        res.writeHead(403).end();
        return;
      }
      return feedbackIntake(req, res);
    }
    if (req.url !== endpoint) {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.origin !== undefined && !origins.has(req.headers.origin)) {
      rpcError(res, 403, -32000, "Origin not allowed");
      return;
    }
    if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
      res.setHeader("Allow", "GET, POST, DELETE");
      rpcError(res, 405, -32000, "Method not allowed");
      return;
    }
    const id = req.headers["mcp-session-id"];
    let session: Session;
    if (id !== undefined) {
      const existing = typeof id === "string" ? sessions.get(id) : undefined;
      if (!existing) {
        rpcError(res, 404, -32001, "Session not found");
        return;
      }
      session = existing;
    } else {
      if (req.method !== "POST") {
        rpcError(res, 400, -32000, "Initialize a session first");
        return;
      }
      if (connections.size >= 32) {
        res.setHeader("Retry-After", "5");
        return rpcError(res, 503, -32000, "Session capacity reached");
      }
      session = await createSession();
      if (res.destroyed) {
        await session.transport.close();
        return;
      }
    }

    if (session.activeRequests >= 8) {
      res.setHeader("Retry-After", "1");
      return rpcError(res, 429, -32000, "Session request capacity reached");
    }
    session.activeRequests++;
    res.once("close", () => {
      session.activeRequests--;
      session.lastUsed = Date.now();
      // An invalid initial POST never enters the session table.
      if (!session.transport.sessionId) void session.transport.close();
    });
    await session.transport.handleRequest(req, res);
  }

  // Clients may disconnect without sending DELETE. Retain live SSE streams.
  setInterval(() => {
    for (const session of sessions.values()) {
      if (session.activeRequests === 0 && Date.now() - session.lastUsed > 30 * 60_000) {
        void session.transport.close();
      }
    }
  }, 60_000).unref();

  const server = createServer((req, res) => {
    void route(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else rpcError(res, 500, -32603, "Internal server error");
    });
  });
  server.maxConnections = 128;
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.listen(port, "127.0.0.1", () => console.error(`syndigo-mcp listening on 127.0.0.1:${port}`));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Failed to start MCP HTTP server");
  process.exitCode = 1;
}
