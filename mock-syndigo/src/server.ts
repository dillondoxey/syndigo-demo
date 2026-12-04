import { productEvidence } from "./product-evidence.js";
import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ApiError, COMPANY_ID, VOCABULARY_ID, isObject, projectDir } from "./model.js";
import { installAuth, localPresenter } from "./auth.js";
import { catalogRoutes } from "./routes/catalog.js";
import { proposalRoutes } from "./routes/proposals.js";
import { writeRoutes } from "./routes/writes.js";
import { runCatalog } from "./catalog-run.js";
import { researchCatalog } from "./catalog-research.js";
import { supplierEvidence } from "./catalog-evidence.js";
import { Store } from "./store.js";
import { submitSource, type SourceReader } from "./catalog-source-intake.js";

export function createApp(
  store = new Store(),
  username = process.env.MOCK_USERNAME ?? "demo",
  secret = process.env.MOCK_SECRET ?? "demo-secret",
  researchMode = process.env.SYNDIGO_CATALOG_RESEARCH_MODE ?? "live",
  sourceReader?: SourceReader,
) {
  if (!["live", "offline"].includes(researchMode)) throw new Error("Expected live or offline catalog research mode");
  const app = express();
  app.disable("x-powered-by");
  app.enable("case sensitive routing");
  app.use((_req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    next();
  });
  // The presenter UI lives at the root. Keep the Syndigo /ui/product/ API protected.
  app.get(["/ui", "/ui/index.html"], (_req, res) => res.redirect(302, "/"));
  installAuth(app, username, secret);
  app.use(["/api", "/ui", "/gc"], (req, _res, next) => {
    for (const [k, v] of Object.entries(req.query)) {
      if (
        ["companyid", "dataowner"].includes(k.toLowerCase()) &&
        v !== COMPANY_ID
      )
        throw new ApiError(404, "Unknown company");
      if (k.toLowerCase() === "vocabularyid" && v !== VOCABULARY_ID)
        throw new ApiError(404, "Unknown vocabulary");
    }
    next();
  });
  app.use("/mock", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (
      req.method === "POST" &&
      (req.headers["sec-fetch-site"] === "cross-site" ||
        (req.headers.origin &&
          ![
            "http://" + req.headers.host,
            "https://" + req.headers.host,
          ].includes(req.headers.origin)))
    )
      throw new ApiError(403, "Cross-origin changes are not allowed");
    next();
  });
  // Presenter names are demo labels. Only a local operator may act as one.
  app.post(["/mock/reset", "/mock/proposals", "/mock/proposals/:id/decision", "/mock/products/:id/publish"],
    (req, _res, next) => {
      if (!localPresenter(req.socket.remoteAddress, req.headers.host))
        throw new ApiError(403, "Use the loopback presenter address or a local SSH forward to change the demo.");
      next();
    });
  app.use(express.json({ strict: false, limit: "1mb" }));
  catalogRoutes(app, store);
  writeRoutes(app, store);
  proposalRoutes(app, store);
  app.get("/mock/product-evidence/:id", (req, res) => {
    const filter = req.query.fields;
    if (Object.keys(req.query).some(key => key !== "fields") || (filter !== undefined && typeof filter !== "string"))
      throw new ApiError(400, "Expected an optional comma-separated fields filter.");
    res.json(productEvidence(store, req.params.id, filter?.split(","), undefined, researchMode === "offline" ? "offline" : "live"));
  });
  app.post("/mock/catalog-source-intake", async (req, res) => {
    if (Object.keys(req.query).length) throw new ApiError(400, "Source intake does not accept query parameters");
    res.json(await submitSource(store, req.body, sourceReader));
  });
  let researching = false;
  app.post("/mock/catalog-run", async (req, res) => {
    if (Object.keys(req.query).length || req.body !== undefined && (!isObject(req.body) || Object.keys(req.body).length))
      throw new ApiError(400, "Catalog runs use the server policy and take no parameters");
    if (researching) throw new ApiError(409, "A catalog run is already researching this store");
    researching = true;
    try {
      const generation = store.generation;
      const research = researchMode === "live" ? await researchCatalog(store) : undefined;
      if (generation !== store.generation) throw new ApiError(409, "Catalog reset during research. Start a new run.");
      const report = runCatalog(store, research?.cards, research);
      for (const card of research?.cards ?? []) {
        if (!supplierEvidence.some(saved => saved.id === card.id)) store.researchedEvidence.set(card.id, card);
      }
      res.json(report);
    } finally { researching = false; }
  });
  app.get("/mock/catalog-run/:runId/status", (req, res) => {
    const { runId } = req.params;
    if (!store.catalogRuns.has(runId)) throw new ApiError(404, "Catalog run not found");
    res.json({ runId });
  });
  app.get("/mock/catalog-run/:runId", (req, res) => {
    const report = req.params.runId === "latest" ? [...store.catalogRuns.values()].at(-1) : store.catalogRuns.get(req.params.runId);
    if (!report) throw new ApiError(404, "Catalog run not found");
    res.json(report);
  });
  app.get("/mock/catalog-evidence/:id", (req, res) => {
    const card = store.submittedEvidence.get(req.params.id) ?? store.researchedEvidence.get(req.params.id) ?? supplierEvidence.find(c => c.id === req.params.id);
    if (!card) throw new ApiError(404, "Evidence snapshot not found");
    res.json(card);
  });
  app.get("/mock/history/:id", (req, res) => {
    const p = store.product(req.params.id);
    res.json(store.history.filter((h) => h.ProductId === p.Id).reverse());
  });
  app.post("/mock/reset", (_req, res) => {
    store.reset();
    res.json({ ok: true, productCount: store.products.size });
  });
  app.get("/mock/events", (req, res) => {
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    });
    res.flushHeaders();
    res.write(": connected\n\n");
    const write = (event: string, data: unknown) =>
      res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
    store.events.on("message", write);
    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15_000);
    req.on("close", () => {
      clearInterval(heartbeat);
      store.events.off("message", write);
    });
  });
  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  // Only files in the dedicated UI directory can be served. The seed is outside this root.
  app.use(
    express.static(resolve(projectDir, "ui"), {
      index: "index.html",
      dotfiles: "ignore",
      redirect: false,
    }),
  );
  app.use((_req, _res, next) => next(new ApiError(404, "Route not found")));
  app.use(
    (
      error: Error & { status?: number },
      _req: Request,
      res: Response,
      _next: NextFunction,
    ) => {
      const status = error.status ?? 500;
      res
        .status(status)
        .json({
          Message:
            status >= 500 ? "Internal mock service error" : error.message,
          Errors: error instanceof ApiError ? error.errors : [],
        });
    },
  );
  return app;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const host = process.env.MOCK_HOST ?? "127.0.0.1",
    port = Number(process.env.MOCK_PORT ?? 4010);
  if (!["localhost", "127.0.0.1", "::1"].includes(host) &&
      (!process.env.MOCK_SECRET?.trim() || process.env.MOCK_SECRET === "demo-secret")) {
    throw new Error("Set a private MOCK_SECRET before binding the mock to a network interface.");
  }
  createApp().listen(port, host, () =>
    console.log("Demo PIM listening on " + host + ":" + port),
  );
}
