import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isAbsolute, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { COMPANY_ID, VOCABULARY_ID, projectDir } from "../src/model.js";
import { createApp } from "../src/server.js";

export type Mode = "stdio" | "http" | "public";
export const fixtureSource = { gtin: "00045496590475", attribute: "Package Weight",
  sourceUrl: "https://www.nintendo.com/exports/sdk-acceptance.csv" };
type Phase = (client: Client, reviewer: URL, writes: boolean) => Promise<void>;
export let checkpoint = "validating suite configuration";
export function step(label: string) { checkpoint = label; }

const requestTimeout = 15000;
export function reviewFetch(origin: URL, path: string, options: RequestInit = {}) {
  const url = new URL(path, origin);
  assert.equal(url.origin, origin.origin);
  return fetch(url, { signal: AbortSignal.timeout(requestTimeout), ...options, redirect: "error" });
}
export async function review<T>(origin: URL, path: string, body?: unknown): Promise<T> {
  step(path.replace(/[0-9a-f-]{36}/g, "<id>"));
  const response = await reviewFetch(origin, path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, "LAN reviewer request failed");
  return response.json() as Promise<T>;
}

// SSE frames can be split between TCP chunks. Read up to an event marker without
// assuming one chunk per event. Finite waits make missing events a test failure.
export async function subscribe(origin: URL) {
  step("opening LAN event stream");
  const abort = new AbortController();
  const setup = setTimeout(() => abort.abort(), requestTimeout);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await reviewFetch(origin, "/mock/events", { signal: abort.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
    reader = response.body!.getReader();
  } catch (error) {
    abort.abort();
    throw error;
  } finally { clearTimeout(setup); }

  const decoder = new TextDecoder();
  let pending = "";
  const events: { name: string; data: Record<string, unknown> }[] = [];
  return {
    events,
    async until(name: string, matches: (data: Record<string, unknown>) => boolean) {
      step("waiting for SSE " + name);
      const timeout = setTimeout(() => abort.abort(), requestTimeout);
      try {
        while (!events.some(e => e.name === name && matches(e.data))) {
          const { done, value } = await reader.read();
          assert.ok(!done, "event stream ended early");
          pending += decoder.decode(value, { stream: true });
          const frames = pending.replace(/\r\n/g, "\n").split("\n\n");
          pending = frames.pop()!;
          for (const frame of frames) {
            const lines = frame.split("\n");
            const type = lines.find(l => l.startsWith("event: "))?.slice(7);
            const data = lines.filter(l => l.startsWith("data: ")).map(l => l.slice(6)).join("\n");
            if (type && data) events.push({ name: type, data: JSON.parse(data) });
          }
        }
        return events.find(e => e.name === name && matches(e.data))!.data;
      } finally { clearTimeout(timeout); }
    },
    close() { abort.abort(); },
  };
}

export async function closeServer(server: Server) {
  await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); });
}
async function portForChild() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as AddressInfo).port;
  await closeServer(socket);
  return port;
}
function publicConfig() {
  const endpoint = new URL(process.env.E2E_MCP_URL ?? "");
  const reviewer = new URL(process.env.E2E_REVIEW_URL ?? "");
  assert.ok(endpoint.protocol === "https:" && /^\/mcp\/[A-Za-z0-9._~-]{32,}$/.test(endpoint.pathname));
  assert.ok(["http:", "https:"].includes(reviewer.protocol) && reviewer.pathname === "/");
  for (const url of [endpoint, reviewer]) assert.ok(!url.search && !url.hash && !url.username && !url.password);
  assert.notEqual(reviewer.origin, endpoint.origin);
  return { endpoint, reviewer };
}

async function checkPublicSurface(endpoint: URL) {
  for (const path of ["/healthz", "/mcp/incorrect", "/mock/products", "/api/auth", "/", "/assets/unknown"]) {
    step("MCP origin path isolation " + path);
    const response = await reviewFetch(endpoint, path);
    if (path === "/healthz") {
      assert.ok(response.ok);
      assert.deepEqual(await response.json(), { ok: true });
    } else {
      assert.equal(response.status, 404);
      await response.body?.cancel();
    }
  }
}

export async function connect<T>(endpoint: URL | undefined, env: Record<string, string>, fn: (client: Client) => Promise<T>) {
  step("SDK transport initialize");
  const transport = endpoint
    ? new StreamableHTTPClientTransport(endpoint, { requestInit: { redirect: "error" } })
    : new StdioClientTransport({
      command: process.execPath, args: [resolve(projectDir, "../syndigo-mcp/dist/index.js")],
      env, stderr: "ignore",
    });
  const client = new Client({ name: "syndigo-mock-acceptance", version: "1.0.0" });
  try {
    await client.connect(transport, { timeout: requestTimeout });
    return await fn(client);
  } finally {
    try {
      if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
        await transport.terminateSession();
      }
    } finally { await client.close(); }
  }
}

export function mockEnvironment(reviewer: URL, secret: string, writes: boolean) {
  return {
    SYNDIGO_ENV: "mock", SYNDIGO_USERNAME: "e2e", SYNDIGO_SECRET: secret,
    SYNDIGO_COMPANY_ID: COMPANY_ID, SYNDIGO_VOCABULARY_ID: VOCABULARY_ID,
    SYNDIGO_ALLOW_WRITES: String(writes), SYNDIGO_BASE_URL: reviewer.origin,
    MOCK_UI_PUBLIC_URL: reviewer.origin, SYNDIGO_ASSET_BASE_URL: reviewer.origin + "/assets",
  };
}

async function local(mode: Mode, phase: Phase) {
  const secret = randomBytes(32).toString("hex");
  // This synthetic supplier file is served only by the isolated test application.
  const server = createApp(undefined, "e2e", secret, "offline", async url => {
    assert.equal(url, fixtureSource.sourceUrl);
    const observedOn = new Date().toISOString().slice(0, 10);
    return { mediaType: "text/csv", body: [
      "gtin,market,packageType,attribute,scope,axis,weightBasis,value,unit,observedOn,method",
      [fixtureSource.gtin, "US", "BaseUnit", fixtureSource.attribute, "consumer-package", "weight", "gross",
        "0.1", "kg", observedOn, "issuer-specification"].join(","),
    ].join("\n") };
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const reviewer = new URL("http://127.0.0.1:" + (server.address() as AddressInfo).port);
    for (const writes of [false, true]) {
      const env = mockEnvironment(reviewer, secret, writes);
      if (mode === "stdio") {
        await connect(undefined, env, c => phase(c, reviewer, writes));
        continue;
      }
      const port = await portForChild();
      const path = randomBytes(32).toString("hex");
      const endpoint = new URL("http://127.0.0.1:" + port + "/mcp/" + path);
      const child = spawn(process.execPath, [resolve(projectDir, "../syndigo-mcp/dist/http.js")], {
        env: { ...env, MCP_PATH_SECRET: path, MCP_HTTP_PORT: String(port) }, stdio: "ignore",
      });
      const closed = once(child, "exit");
      try {
        step("waiting for local MCP HTTP service");
        const deadline = Date.now() + requestTimeout;
        while (Date.now() < deadline && child.exitCode === null) {
          try {
            const res = await reviewFetch(endpoint, "/healthz");
            if (res.ok) break;
          } catch { /* child may still be starting */ }
          await delay(50);
        }
        await checkPublicSurface(endpoint);
        await connect(endpoint, env, c => phase(c, reviewer, writes));
      } finally {
        child.kill();
        await closed;
      }
    }
  } finally { await closeServer(server); }
}

// A write-mode switch restarts the remote connector. Restore its observed mode
// even when the hook or its subsequent transport check fails partway through.
export async function checkWriteModes(
  original: boolean,
  setWrites: (enabled: boolean) => Promise<void>,
  check: (enabled: boolean) => Promise<void>,
) {
  try {
    for (const enabled of [false, true]) {
      await setWrites(enabled);
      await check(enabled);
    }
  } finally {
    await setWrites(original);
  }
}

export async function run(mode: Mode, selected: string | undefined, phase: Phase) {
  if (mode !== "public") {
    assert.ok(["stdio", "http"].includes(mode) && !selected);
    return local(mode, phase);
  }
  step("public acceptance requires E2E_DISPOSABLE=1 and resets its target");
  assert.equal(process.env.E2E_DISPOSABLE, "1");
  step("validating disposable mock URLs");
  const { endpoint, reviewer } = publicConfig();
  const check = async (writes: boolean) => {
    await checkPublicSurface(endpoint);
    await connect(endpoint, {}, c => phase(c, reviewer, writes));
  };
  if (selected !== undefined) {
    assert.ok(["disabled", "enabled"].includes(selected), "use disabled or enabled");
    return check(selected === "enabled");
  }
  const hook = process.env.E2E_SET_WRITES;
  assert.ok(hook && isAbsolute(hook), "full public run requires an absolute E2E_SET_WRITES executable");
  const setWrites = async (enabled: boolean) => {
    step("switching deployed mock MCP write mode to " + enabled);
    await promisify(execFile)(hook, [String(enabled)], { timeout: 90000 });
  };
  const original = await connect(endpoint, {}, async client => {
    const reply = await client.callTool({ name: "syndigo_test_connection", arguments: {} });
    assert.ok(!reply.isError && Array.isArray(reply.content) && reply.content[0]?.type === "text");
    const info = JSON.parse(reply.content[0].text);
    assert.ok(info.environment === "mock" && info.result?.ok === true && typeof info.writesEnabled === "boolean",
      "Could not establish the disposable mock's original write setting");
    return info.writesEnabled as boolean;
  });
  await checkWriteModes(original, setWrites, check);
}
