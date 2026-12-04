import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { feedbackIntakeSchema } from "./feedback-schema.js";
import { feedbackWorker } from "./skill-feedback.js";

const MAX_BODY_BYTES = 128 * 1024;

function tokenDigest(token: string) {
  return createHash("sha256").update(token).digest();
}

function reply(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
}

export function createFeedbackIntake(mcpSecret: string) {
  const token = process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN;
  if (token === undefined) return;
  if (token.length < 32 || !/^[!-~]+$/.test(token) || token === mcpSecret) {
    throw new Error("SYNDIGO_FEEDBACK_INTAKE_TOKEN requires a separate token of at least 32 printable ASCII characters without spaces");
  }
  if (!process.env.SYNDIGO_FEEDBACK_DIR?.trim()) {
    throw new Error("Set SYNDIGO_FEEDBACK_DIR to the owner's persistent journal directory for feedback intake");
  }

  const expected = tokenDigest(token);
  let activeWriters = 0;
  return async (req: IncomingMessage, res: ServerResponse) => {
    const supplied = /^Bearer ([!-~]+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!supplied || !timingSafeEqual(tokenDigest(supplied), expected)) {
      res.setHeader("WWW-Authenticate", "Bearer");
      return reply(res, 401, { error: "Feedback intake authentication required." });
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return reply(res, 405, { error: "Use POST to submit feedback." });
    }
    if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      return reply(res, 415, { error: "Expected application/json." });
    }

    function tooLarge() {
      res.setHeader("Connection", "close");
      reply(res, 413, { error: "Feedback exceeds the 128 KiB limit." });
    }
    if (Number(req.headers["content-length"]) > MAX_BODY_BYTES) return tooLarge();
    const chunks: Buffer[] = [];
    let size = 0;
    // Keep the socket open for the 413 response when a chunked request exceeds the cap.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_BODY_BYTES) return tooLarge();
      chunks.push(bytes);
    }
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
    } catch {
      return reply(res, 400, { error: "Expected a UTF-8 JSON object." });
    }
    const item = feedbackIntakeSchema.safeParse(body);
    if (!item.success) {
      return reply(res, 400, { error: "Invalid feedback.", fields: item.error.issues.map(issue => issue.path.join(".")) });
    }
    if (activeWriters >= 8) {
      res.setHeader("Retry-After", "1");
      return reply(res, 503, { error: "Feedback journal is busy. Retry with the same feedbackId." });
    }
    activeWriters++;
    try {
      const receipt = await feedbackWorker(["record"], item.data);
      reply(res, 200, receipt);
    } catch (error) {
      if (error instanceof Error && error.message === "This feedback ID already refers to a different correction or denial.") {
        return reply(res, 409, { error: "This feedback ID already refers to a different submission." });
      }
      reply(res, 503, { error: "Feedback journal unavailable. Retry with the same feedbackId." });
    } finally {
      activeWriters--;
    }
  };
}
