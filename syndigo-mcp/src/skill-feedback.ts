import { execFile } from "node:child_process";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const worker = fileURLToPath(new URL("../../skill/syndigo-product-enrichment/scripts/feedback.py", import.meta.url));

const receiptSchema = z.object({
  feedbackId: z.string().uuid(), digestDay: z.string().date(), alreadyRecorded: z.boolean(),
  feedbackType: z.enum(["denial", "manualCorrection"]), problem: z.string(), correction: z.string(),
  source: z.string().optional(),
});

type FeedbackEntry = { feedbackId: string; feedbackType?: string; problem: string; correction: string; source?: string };
const retry = "If you retry this submission, reuse the same feedbackId.";

export function remoteFeedbackRecorder() {
  const address = process.env.SYNDIGO_FEEDBACK_INTAKE_URL;
  const token = process.env.SYNDIGO_FEEDBACK_INTAKE_TOKEN;
  if (address === undefined && token === undefined) return;

  return async (entry: FeedbackEntry) => {
    if (!address || !token || /\s/.test(token))
      throw new Error("Configure SYNDIGO_FEEDBACK_INTAKE_URL and SYNDIGO_FEEDBACK_INTAKE_TOKEN. " + retry);
    const url = URL.canParse(address) ? new URL(address) : undefined;
    const host = url?.hostname ?? "";
    const loopback = host === "localhost" || host === "[::1]" || (isIP(host) === 4 && host.startsWith("127."));
    if (!url || url.username || url.password || url.hash || !(url.protocol === "https:" || (url.protocol === "http:" && loopback)))
      throw new Error("Use an HTTPS feedback intake URL, or HTTP on loopback, without embedded credentials or a fragment. " + retry);

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(entry),
      });
    } catch {
      throw new Error("Could not confirm receipt from the owner's feedback intake. " + retry);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error("The owner's feedback intake returned HTTP " + response.status + ". " + retry);
    }
    const result = receiptSchema.safeParse(await response.json().catch(() => null));
    if (!result.success || result.data.feedbackId.toLowerCase() !== entry.feedbackId.toLowerCase() ||
        result.data.feedbackType !== (entry.feedbackType ?? "manualCorrection") ||
        result.data.problem !== entry.problem || result.data.correction !== entry.correction || result.data.source !== entry.source)
      throw new Error("The owner's feedback intake did not provide a matching receipt. " + retry);
    return result.data;
  };
}

export function feedbackWorker(args: string[], input?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const process = execFile("python3", [worker, ...args], { timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(stderr.trim() || "The feedback journal is unavailable."));
        try { resolve(JSON.parse(stdout)); }
        catch { reject(new Error("The feedback journal returned an unreadable response.")); }
      });
    process.stdin?.on("error", reject);
    process.stdin?.end(input === undefined ? undefined : JSON.stringify(input));
  });
}
