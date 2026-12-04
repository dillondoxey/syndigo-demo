import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import { SyndigoApiError } from "./client.js";
import type { SyndigoConfig } from "./config.js";

const MAX_CHARS = 60_000;

function ok(data: unknown) {
  let text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  if (text === undefined) text = "OK (empty response)";
  if (text.length > MAX_CHARS) {
    text = text.slice(0, MAX_CHARS) + `\n\n…truncated (${text.length} chars total). Narrow the request.`;
  }
  return { content: [{ type: "text" as const, text }] };
}

function fail(err: unknown) {
  const msg =
    err instanceof SyndigoApiError
      ? `Syndigo API error ${err.status} on ${err.path}\n${err.body.slice(0, 2000)}`
      : err instanceof Error
        ? err.message
        : String(err);
  return { content: [{ type: "text" as const, text: msg }], isError: true };
}

// Distribute over alternative tool shapes so mock-only arguments retain their types.
type ToolArgs<S extends z.ZodRawShape> = S extends z.ZodRawShape ? z.output<z.ZodObject<S>> : never;

export function toolRegistrar(server: McpServer, cfg: SyndigoConfig) {
  /** The mock evidence registry and PIM operations share the write setting. */
  return <S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: S,
    handler: (args: ToolArgs<S>) => Promise<unknown>,
    opts: { write?: "pim" | "evidence" | "proposal" | "feedback" } = {},
  ) => {
    server.registerTool(
      name,
      {
        description: (opts.write ? "[WRITE] " : "") + description,
        inputSchema: schema,
        annotations: { readOnlyHint: !opts.write, destructiveHint: opts.write === "pim", openWorldHint: true },
      },
      (async (args: unknown) => {
        if ((opts.write === "pim" || opts.write === "evidence") && !cfg.allowWrites) {
          return fail(
            `${name} is a write operation and SYNDIGO_ALLOW_WRITES is not "true".`,
          );
        }
        try {
          // The SDK validates these arguments against the supplied raw shape before dispatch.
          return ok(await handler(args as ToolArgs<S>));
        } catch (e) {
          return fail(e);
        }
      }) as ToolCallback<S>,
    );
  };
}

export type RegisterTool = ReturnType<typeof toolRegistrar>;
