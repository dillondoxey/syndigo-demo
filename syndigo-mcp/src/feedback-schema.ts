import { z } from "zod";

const note = z.string().trim().min(1).max(2500);

export const feedbackFields = {
  feedbackId: z.string().uuid(),
  gtin: z.string().regex(/^\d{8,14}$/),
  product: note,
  recipient: note,
  attribute: note,
  locale: z.string().max(50),
  proposal: note,
  feedbackType: z.enum(["denial", "manualCorrection"]).optional().describe("Omitting the type records a manual correction."),
  problem: note.describe("The employee's reason for denying or correcting the suggestion."),
  correction: note.describe("The employee's stated alternative, next action or completed change, preserving their wording."),
  source: note.optional().describe("Required for a denial. Use the employee's stated source, such as an internal document, a URL or an explicit statement that the source is unknown."),
  category: z.enum(["Product or variant", "Package or units", "Source or freshness", "Image", "Copy or recipient rule", "Other"]),
  suggestedRule: note.describe("A concrete draft instruction grounded in the employee's feedback, for the skill owner to evaluate."),
};

export const feedbackIntakeSchema = z.object(feedbackFields).strict().superRefine((item, ctx) => {
  if (item.feedbackType === "denial" && !item.source) {
    ctx.addIssue({ code: "custom", path: ["source"], message: "Required for a denial." });
  }
});
