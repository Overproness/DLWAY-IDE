// What the bug-report and suggestion form asks for, shared by the form (components/marketing/
// FeedbackForm.tsx) and the route that emails it (app/api/feedback/route.ts), so the two agree on
// what is allowed.

import { z } from "zod";
import type { StudioView } from "@/lib/studio/views";

export const FEEDBACK_KINDS = [
  { id: "bug", label: "Bug report", hint: "Something is broken or behaves unexpectedly" },
  { id: "suggestion", label: "Suggestion", hint: "An idea, a missing feature, something that could be better" },
] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]["id"];

export const FEEDBACK_MODULES = [
  { id: "projects", label: "Projects" },
  { id: "explorer", label: "Explorer (code editor)" },
  { id: "model-builder", label: "Model Builder" },
  { id: "experiments", label: "Experiments" },
  { id: "data-hub", label: "Data Hub" },
  { id: "prepflow", label: "PrepFlow (preprocessing)" },
  { id: "pipelines", label: "Pipelines" },
  { id: "research", label: "Research" },
  { id: "dashboard", label: "Dashboard" },
  { id: "deployment", label: "Deployment" },
  { id: "fine-tune", label: "Fine-Tune" },
  { id: "ai-copilot", label: "AI Copilot" },
  { id: "settings", label: "Settings" },
  { id: "website", label: "Website (home, docs, sign in)" },
  { id: "other", label: "Something else, or not sure" },
] as const;
export type FeedbackModuleId = (typeof FEEDBACK_MODULES)[number]["id"];

const MODULE_IDS = FEEDBACK_MODULES.map((m) => m.id) as [FeedbackModuleId, ...FeedbackModuleId[]];

/** The Studio view a person was in, as the form's module, for the link that opens the form from Studio. */
export function feedbackModuleForView(view: StudioView): FeedbackModuleId {
  switch (view) {
    case "projects":
      return "projects";
    case "code":
    case "search":
    case "git":
      return "explorer";
    case "copilot":
      return "ai-copilot";
    case "model":
      return "model-builder";
    case "experiments":
      return "experiments";
    case "data":
    case "connections":
      return "data-hub";
    case "prepflow":
      return "prepflow";
    case "pipelines":
      return "pipelines";
    case "research":
      return "research";
    case "dashboard":
      return "dashboard";
    case "deploy":
      return "deployment";
    case "finetune":
      return "fine-tune";
    case "settings":
      return "settings";
  }
}

export function isFeedbackModule(value: unknown): value is FeedbackModuleId {
  return typeof value === "string" && (MODULE_IDS as string[]).includes(value);
}

export const FEEDBACK_LIMITS = { summary: 120, details: 5000, name: 100, email: 200 } as const;

/** Browser details that help reproduce a bug. Nothing from a project: no file names, no data. */
const diagnosticsSchema = z
  .object({
    page: z.string().max(300).optional(),
    userAgent: z.string().max(400).optional(),
    viewport: z.string().max(40).optional(),
    language: z.string().max(40).optional(),
    appVersion: z.string().max(60).optional(),
    theme: z.string().max(20).optional(),
  })
  .strict();

export const feedbackSchema = z
  .object({
    kind: z.enum(["bug", "suggestion"]),
    module: z.enum(MODULE_IDS),
    summary: z.string().trim().min(3, "Add a short summary.").max(FEEDBACK_LIMITS.summary),
    details: z.string().trim().min(10, "Tell us a little more, at least a sentence.").max(FEEDBACK_LIMITS.details),
    name: z.string().trim().max(FEEDBACK_LIMITS.name).optional(),
    // Optional: it is only there so we can reply. Empty string means none.
    email: z.union([z.literal(""), z.string().trim().email("That email address doesn't look right.").max(FEEDBACK_LIMITS.email)]).optional(),
    diagnostics: diagnosticsSchema.optional(),
    // A field real people never see. Anything in it means a bot filled the form.
    website: z.string().max(200).optional(),
  })
  .strict();

export type FeedbackInput = z.infer<typeof feedbackSchema>;
