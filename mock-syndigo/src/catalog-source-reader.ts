import { createHash } from "node:crypto";

const maxBytes = 3_000_000;
export type SourceReader = (url: string) => Promise<{ body: string; mediaType: string; sha256?: string }>;
export async function readPublicSource(url: string) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { Accept: "text/html, text/csv, application/json" } });
  if (!response.ok || !response.body) throw new Error("The issuer did not return a readable source.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("Source exceeds the supported size.");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  return { body: raw.toString("utf8"), sha256: createHash("sha256").update(raw).digest("hex"), mediaType: response.headers.get("content-type")?.split(";")[0].trim() ?? "" };
}
