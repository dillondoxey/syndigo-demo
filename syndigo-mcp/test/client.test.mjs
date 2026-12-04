import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { SyndigoClient } from "../dist/client.js";

const base = { env: "mock", baseUrl: "http://fixture.invalid", username: "fixture-user", secret: "test-private-value" };
const config = new URL("../dist/config.js", import.meta.url).href;

test("tenant endpoints require clean HTTPS URLs and auth failures keep credentials private", async t => {
  for (const value of ["http://fixture.invalid", "https://user@fixture.invalid", "https://fixture.invalid/?tenant=x", "https://fixture.invalid/#fragment", "https://third-party.example", "https://api.syndigo.com"]) {
    const args = ["--input-type=module", "-e", `import {loadConfig} from ${JSON.stringify(config)}; loadConfig();`];
    assert.throws(() => execFileSync(process.execPath, args, {
      env: { SYNDIGO_ENV: "uat", SYNDIGO_USERNAME: "user", SYNDIGO_SECRET: base.secret, SYNDIGO_COMPANY_ID: randomUUID(), SYNDIGO_BASE_URL: value },
      stdio: "pipe",
    }), /SYNDIGO_BASE_URL (requires HTTPS|must use the configured uat Syndigo origin)/);
  }
  t.mock.method(globalThis, "fetch", async () => new Response("Auth rejected " + base.secret, { status: 401 }));
  await assert.rejects(new SyndigoClient(base).get("/api/read"), error => {
    assert.match(error.message, /Authentication failed/);
    assert.ok(!error.message.includes(base.secret));
    assert.ok(!error.body.includes(base.secret));
    return true;
  });
});

test("simultaneous reads share the initial authentication and a single 401 refresh", async t => {
  let auths = 0, discarded = 0, reads = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "error");
    if (url.pathname === "/api/auth") return Response.json({ Value: "token-" + ++auths });
    reads++;
    if (init.headers.Authorization === "EN token-1")
      return new Response(new ReadableStream({ cancel() { discarded++; } }), { status: 401 });
    return Response.json({ ok: true });
  });
  const client = new SyndigoClient(base);
  const result = await Promise.all([client.get("/api/read"), client.get("/api/read")]);
  assert.deepEqual(result, [{ ok: true }, { ok: true }]);
  assert.deepEqual({ auths, discarded, reads }, { auths: 2, discarded: 2, reads: 4 });
});

test("a malformed receipt, server error, or timeout leaves a mutation unconfirmed without resending", async t => {
  const cases = [
    ["/api/importexport/import", () => new Response("<html>sign in</html>")],
    ["/api/importexport/import", () => Response.json({ Valid: true, WhatIf: true, Products: [{ ProductId: randomUUID() }] })],
    ["/api/publication/publishtotargetmarket", () => Response.json({ accepted: true })],
    ["/api/publication/publishtotargetmarket", () => new Response("No reply", { status: 502 })],
    ["/api/importexport/import", signal => new Promise((resolve, reject) => {
      const cleanup = setTimeout(() => reject(new Error("Missed request deadline")), 1000);
      signal.addEventListener("abort", () => { clearTimeout(cleanup); reject(signal.reason); }, { once: true });
    })],
  ];
  let respond, writes = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.pathname === "/api/auth") return Response.json({ Value: "fixture-token" });
    writes++;
    return respond(init.signal);
  });
  const client = new SyndigoClient({ ...base, requestTimeoutMs: 20 });
  for (const [path, response] of cases) {
    respond = response;
    await assert.rejects(client.post(path, {}, { whatIf: false }), /result is unconfirmed/);
  }
  assert.equal(writes, cases.length);
  const productId = randomUUID();
  respond = () => Response.json({ Valid: true, WhatIf: false, Products: [{ ProductId: productId }], More: "original" });
  assert.equal((await client.post("/api/importexport/import", {}, { whatIf: false })).More, "original");
});
