import { z } from "zod";
import { feedbackFields } from "./feedback-schema.js";
import { feedbackWorker, remoteFeedbackRecorder } from "./skill-feedback.js";
import type { RegisterTool } from "./tool-registration.js";

export interface FeedbackToolOptions {
  ownsFeedbackInbox?: boolean;
  sharedHttp?: boolean;
}

export function registerFeedbackTools(tool: RegisterTool, mock: boolean, options: FeedbackToolOptions) {
  const forwardFeedback = options.ownsFeedbackInbox ? undefined : remoteFeedbackRecorder();
  const localFeedback = mock && !!process.env.SYNDIGO_FEEDBACK_DIR && !forwardFeedback;
  if (forwardFeedback || localFeedback) {
    tool(
      "syndigo_record_skill_feedback",
      (forwardFeedback ? "Submit one reviewed suggestion to the skill owner's feedback intake. " : "Record one reviewed suggestion in the local feedback journal. ") +
        "Use after the employee agrees to share feedback in the skill owner's daily email. " +
        "For an explicit denial, set feedbackType to denial and include the employee's reason, intended alternative and source. " +
        "For a reported manual correction, preserve what the employee says they changed. Reuse the feedbackId on retry.",
      feedbackFields,
      async (args) => forwardFeedback ? forwardFeedback(args) : feedbackWorker(["record"], args), { write: "feedback" },
    );
  }
  if (localFeedback && !options.sharedHttp) {
    tool(
      "syndigo_preview_feedback_email",
      "Show the local interactive enrichment feedback digest as an unsent email preview. " +
        "Use a previous intake receipt's digestDay to review that window.",
      { day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
      async ({ day }) => feedbackWorker(day ? ["preview", "--day", day] : ["preview"]),
    );
  }
}
