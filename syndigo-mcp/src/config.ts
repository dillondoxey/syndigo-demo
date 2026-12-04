export interface SyndigoConfig {
  baseUrl: string;
  assetBaseUrl: string;
  governanceBaseUrl?: string;
  reviewUiBaseUrl?: string;
  username: string;
  secret: string;
  companyId: string;
  vocabularyId?: string;
  allowWrites: boolean;
  requestTimeoutMs?: number;
  env: "uat" | "production" | "mock";
}

const HOSTS = {
  uat: "https://api.uat.syndigo.com",
  production: "https://api.syndigo.com",
  mock: "http://localhost:4010",
} as const;

export function requireTenantOrigin(env: SyndigoConfig["env"], baseUrl: string) {
  if (env !== "mock" && new URL(baseUrl).origin !== HOSTS[env])
    throw new Error(`SYNDIGO_BASE_URL must use the configured ${env} Syndigo origin ${HOSTS[env]}`);
}

export function loadConfig(): SyndigoConfig {
  const env = (process.env.SYNDIGO_ENV ?? "uat").toLowerCase();
  if (env !== "uat" && env !== "production" && env !== "mock") {
    throw new Error(`SYNDIGO_ENV must be "uat", "production" or "mock", got "${env}"`);
  }
  const required = (name: string): string => {
    const v = process.env[name];
    if (!v) throw new Error(`Missing required environment variable ${name}`);
    return v;
  };
  function endpoint(name: string, value: string) {
    const url = URL.canParse(value) ? new URL(value) : undefined;
    const protocols = env === "mock" ? ["http:", "https:"] : ["https:"];
    if (!url || !protocols.includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error(`${name} requires ${env === "mock" ? "HTTP(S)" : "HTTPS"} without credentials, query or fragment`);
    }
    return url.href.replace(/\/$/, "");
  }
  const baseUrl = endpoint("SYNDIGO_BASE_URL", process.env.SYNDIGO_BASE_URL || HOSTS[env]);
  requireTenantOrigin(env, baseUrl);
  const governanceBaseUrl = env === "mock" ? baseUrl : process.env.GOVERNANCE_BASE_URL && endpoint("GOVERNANCE_BASE_URL", process.env.GOVERNANCE_BASE_URL);
  const reviewUiBaseUrl = governanceBaseUrl ? endpoint("MOCK_UI_PUBLIC_URL", process.env.MOCK_UI_PUBLIC_URL || governanceBaseUrl) : undefined;
  const requestTimeoutMs = Number(process.env.SYNDIGO_REQUEST_TIMEOUT_MS ?? 120_000);
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 1_800_000)
    throw new Error("SYNDIGO_REQUEST_TIMEOUT_MS must be between 1 and 1800000");
  return {
    env,
    // SYNDIGO_BASE_URL / SYNDIGO_ASSET_BASE_URL override the host (e.g. a mock on another port).
    baseUrl,
    governanceBaseUrl,
    reviewUiBaseUrl,
    assetBaseUrl:
      endpoint("SYNDIGO_ASSET_BASE_URL", process.env.SYNDIGO_ASSET_BASE_URL ||
        (env === "mock" ? new URL("/assets", baseUrl).href : "https://assets.syndigo.com")),
    username: required("SYNDIGO_USERNAME"),
    secret: required("SYNDIGO_SECRET"),
    companyId: required("SYNDIGO_COMPANY_ID"),
    vocabularyId: process.env.SYNDIGO_VOCABULARY_ID || undefined,
    allowWrites: process.env.SYNDIGO_ALLOW_WRITES === "true",
    requestTimeoutMs,
  };
}
