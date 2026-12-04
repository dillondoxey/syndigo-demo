import { randomBytes } from "node:crypto";
import type { Express } from "express";
import { ApiError } from "./model.js";

export function installAuth(app: Express, username: string, secret: string) {
  const tokens = new Map<string, number>();
  app.get("/api/auth", (req, res) => {
    if (req.query.username !== username || req.query.secret !== secret)
      throw new ApiError(401, "Invalid credentials");
    const now = Date.now();
    for (const [key, expiry] of tokens) if (expiry <= now) tokens.delete(key);
    const token = randomBytes(32).toString("base64url");
    tokens.set(token, now + 30 * 60_000);
    res.set("Cache-Control", "no-store").json({ Value: token });
  });
  app.use(["/api", "/ui", "/gc", "/mock/catalog-run", "/mock/catalog-source-intake", "/mock/product-evidence", "/mock/catalog-evidence/private-:id"], (req, _res, next) => {
    const token = req.headers.authorization?.match(
      /^EN ([A-Za-z0-9_-]+)$/,
    )?.[1];
    if (!token || (tokens.get(token) ?? 0) <= Date.now())
      throw new ApiError(401, "A valid EN token is required");
    next();
  });
  app.get("/api/auth/test", (_req, res) =>
    res.json({ ok: true, user: username }),
  );
}

export function localPresenter(peer: string | undefined, host: string | undefined): boolean {
  // Check the socket as well as Host. Forwarding headers do not identify the presenter.
  const loopback = (ip: string) => ip === "::1" || /^127(?:\.\d{1,3}){3}$/.test(ip.replace(/^::ffff:/, ""));
  if (!peer || !loopback(peer) || !host) return false;
  return /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(host);
}
