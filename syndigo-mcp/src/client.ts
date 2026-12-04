import { z } from "zod";
import { requireTenantOrigin, type SyndigoConfig } from "./config.js";

type Query = Record<string, string | number | boolean | undefined>;
const RESPONSE_LIMIT = 32 * 1024 * 1024;
const importReceipt = z.object({
  Valid: z.literal(true), WhatIf: z.boolean(), Products: z.array(z.object({ ProductId: z.string().uuid() })).min(1),
});
const publicationReceipt = z.object({ ProductId: z.string().uuid(), RecipientId: z.string().uuid(), Published: z.boolean() });

function requestUrl(baseUrl: string, path: string, query?: Query) {
  const url = new URL(path, baseUrl);
  if (url.origin !== new URL(baseUrl).origin) throw new Error("Unexpected upstream origin");
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url;
}

async function readText(res: Response, limit: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new Error("Upstream response exceeds the size limit");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, bytes).toString("utf8");
}

export class SyndigoApiError extends Error {
  constructor(public status: number, public path: string, public body: string) {
    super(`Syndigo API ${status} on ${path}: ${body.slice(0, 500)}`);
  }
}

export class SyndigoClient {
  private token?: string;
  private tokenFetchedAt = 0;
  private refreshing?: Promise<string>;

  constructor(public readonly config: SyndigoConfig) {}

  private signal() {
    return AbortSignal.timeout(this.config.requestTimeoutMs ?? 120_000);
  }

  private async authenticate(): Promise<string> {
    requireTenantOrigin(this.config.env, this.config.baseUrl);
    const url = new URL("/api/auth", this.config.baseUrl);
    url.searchParams.set("username", this.config.username);
    url.searchParams.set("secret", this.config.secret);
    const res = await fetch(url, { method: "GET", redirect: "error", signal: this.signal(), headers: { Accept: "application/json" } })
      .catch(() => { throw new Error("Could not contact the authentication service"); });
    if (!res.ok) {
      await res.body?.cancel();
      throw new SyndigoApiError(res.status, "/api/auth", "Authentication failed");
    }
    const text = await readText(res, 16_384);
    let token: unknown;
    try {
      const json = JSON.parse(text);
      token = typeof json === "string" ? json : json?.Value ?? json?.value;
    } catch {
      if (res.headers.get("content-type")?.startsWith("text/plain")) token = text.trim();
    }
    if (typeof token !== "string" || !/^[\x21-\x7e]+$/.test(token) || /[<>]/.test(token))
      throw new Error("The authentication response did not contain a valid token");
    this.token = token;
    this.tokenFetchedAt = Date.now();
    return token;
  }

  private getToken(rejected?: string): Promise<string> {
    if (this.token && this.token !== rejected && Date.now() - this.tokenFetchedAt < 30 * 60_000)
      return Promise.resolve(this.token);
    this.refreshing ??= this.authenticate().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async read<T>(res: Response, path: string, query?: Query): Promise<T> {
    if (!res.ok) {
      const detail = await readText(res, 16_384).catch(() => "Upstream error details unavailable");
      const safeDetail = [this.config.secret, this.token].reduce<string>((message, secret) =>
        secret ? message.split(secret).join("[redacted]").split(encodeURIComponent(secret)).join("[redacted]") : message, detail);
      throw new SyndigoApiError(res.status, path, safeDetail);
    }
    const text = await readText(res, RESPONSE_LIMIT);
    const data: unknown = JSON.parse(text);
    if (path === "/api/importexport/import") {
      const receipt = importReceipt.safeParse(data);
      if (!receipt.success || receipt.data.WhatIf !== query?.whatIf)
        throw new Error("Unrecognized import receipt");
    }
    if (path === "/api/publication/publishtotargetmarket" && !publicationReceipt.safeParse(data).success)
      throw new Error("Unrecognized publication receipt");
    return data as T;
  }

  private uncertain(path: string, method: string, err: unknown): never {
    if (err instanceof SyndigoApiError && err.status < 500) throw err;
    const message = err instanceof SyndigoApiError ? err.message : "Upstream response was unavailable or invalid";
    throw new Error(method === "GET" ? `${message} (${path})` :
      `${message} (${path}). The result is unconfirmed. Check current state before retrying.`);
  }

  async request<T = unknown>(method: "GET" | "POST" | "PUT", path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
    const url = requestUrl(this.config.baseUrl, path, opts.query);
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const send = (token: string) => fetch(url, {
      method, redirect: "error", signal: this.signal(),
      headers: { Authorization: `EN ${token}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body,
    });
    const token = await this.getToken();
    try {
      let res = await send(token);
      if (res.status === 401) {
        await res.body?.cancel();
        res = await send(await this.getToken(token));
      }
      return await this.read<T>(res, path, opts.query);
    } catch (err) {
      this.uncertain(path, method, err);
    }
  }

  // The optional governance service receives its own requests without PIM credentials.
  async mockRequest<T = unknown>(method: "GET" | "POST", path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
    if (!this.config.governanceBaseUrl) throw new Error("Governance service is not configured");
    const url = requestUrl(this.config.governanceBaseUrl, path, opts.query);
    try {
      const res = await fetch(url, {
        method, redirect: "error", signal: this.signal(),
        headers: { Accept: "application/json", ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
      return await this.read<T>(res, path, opts.query);
    } catch (err) {
      this.uncertain(path, method, err);
    }
  }

  get = <T = unknown>(path: string, query?: Query) => this.request<T>("GET", path, { query });
  post = <T = unknown>(path: string, body?: unknown, query?: Query) => this.request<T>("POST", path, { body, query });
  put = <T = unknown>(path: string, body?: unknown, query?: Query) => this.request<T>("PUT", path, { body, query });
}
