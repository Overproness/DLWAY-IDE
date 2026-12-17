// The only things DLWAY records about use of the site, and exactly which details each one may
// carry. A browser can ask for any event, but the server keeps only the ones listed here, drops any
// property that is not listed for that event, and scrubs every text again. Nothing here ever holds
// a dataset, a file name, code, a prompt, a key or an address.

import { z } from "zod";
import { FEEDBACK_MODULES } from "@/lib/feedback";
import { scrubText } from "./sanitize";

type PropKind = "module" | "label" | "message" | "seconds" | "kind" | "flag" | "host" | "token" | "count" | "model";

/** Event name -> the details it may carry. */
export const EVENT_PROPS = {
  /** A page or Studio module was opened. The first of a visit also says where the visit came from: the referring site's host and the
   *  campaign tags in the address (never the address itself; utm_content names the post a link was in). `page` names a website page
   *  from a fixed list. */
  module_view: { module: "module", from: "module", page: "kind", ref: "host", utm_source: "token", utm_medium: "token", utm_campaign: "token", utm_content: "token" },
  /** How long a module was actually in use before the person left it. */
  module_time: { module: "module", seconds: "seconds" },
  /** A click on a button, link, tab or menu item: what kind of thing, and its short label. */
  ui_click: { module: "module", role: "kind", label: "label" },
  /** Several fast clicks in the same spot: a sign that something did not respond. */
  rage_click: { module: "module", role: "kind", label: "label" },
  /** An error nobody handled. */
  client_error: { module: "module", kind: "kind", message: "message" },
  /** An error message shown to the person. */
  user_error: { module: "module", message: "message" },
  /** A bug report or suggestion was sent. */
  feedback_sent: { module: "module", kind: "kind" },
  // What people get done: counts only, never a name, a file or a value.
  /** A project was created. */
  project_created: { module: "module" },
  /** A dataset was added; `source` says how (upload, kaggle, database…). */
  dataset_added: { module: "module", source: "kind" },
  /** The result of a PrepFlow flow was saved as a dataset or a new version of one. */
  flow_saved: { module: "module" },
  /** A model finished training; `kind` is neural, classical, head or fine-tune. */
  model_trained: { module: "module", kind: "kind" },
  /** A pipeline ran; `trigger` says what started it and `ok` how it ended. */
  pipeline_run: { module: "module", trigger: "kind", ok: "flag" },
  /** A model or app was published somewhere. */
  deployment_published: { module: "module", target: "kind" },
  /** A message was sent to the Copilot (the message itself is never recorded). */
  copilot_message: { module: "module" },
  /** A board, camera or feed was connected. */
  device_connected: { module: "module", transport: "kind" },
  // How AI is used: numbers only. Never a prompt, an answer, a tool's input or result, a key or an address.
  /** One request to an AI model: which feature asked (`surface`), the provider and model, the tokens the provider reported, how long it
   *  took, and whether it worked. */
  ai_call: { module: "module", surface: "kind", provider: "kind", model: "model", input_tokens: "count", output_tokens: "count", seconds: "seconds", ok: "flag" },
  /** One tool an AI agent ran: its name, how long it took, and whether it worked. */
  ai_tool: { module: "module", surface: "kind", tool: "token", seconds: "seconds", ok: "flag" },
} as const satisfies Record<string, Record<string, PropKind>>;

export type AnalyticsEventName = keyof typeof EVENT_PROPS;

/** The events that count something people got done, as opposed to where they were and how long. */
export const ACTIVATION_EVENTS = ["project_created", "dataset_added", "flow_saved", "model_trained", "pipeline_run", "deployment_published", "copilot_message", "device_connected"] as const satisfies readonly AnalyticsEventName[];

/** The events that measure AI use (numbers only), kept as long as the activation counts. */
export const AI_EVENTS = ["ai_call", "ai_tool"] as const satisfies readonly AnalyticsEventName[];

const MODULE_IDS: readonly string[] = FEEDBACK_MODULES.map((m) => m.id);

function normalizeProp(kind: PropKind, value: unknown): string | number | boolean | undefined {
  // A detail that was not given stays out, rather than turning into "other".
  if (value === undefined || value === null) return undefined;
  switch (kind) {
    case "module":
      return typeof value === "string" && MODULE_IDS.includes(value) ? value : "other";
    case "host":
      // A site's host name only: letters, digits, dots and hyphens.
      return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9.-]/g, "").slice(0, 60) || undefined : undefined;
    case "token":
      // A campaign tag: short, plain characters.
      return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40) || undefined : undefined;
    case "kind":
      return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 24) || undefined : undefined;
    case "label":
      return scrubText(value, 48) || undefined;
    case "message":
      return scrubText(value, 160) || undefined;
    case "seconds": {
      const n = Number(value);
      return Number.isFinite(n) ? Math.round(Math.min(Math.max(n, 0), 86_400) * 10) / 10 : undefined;
    }
    case "count": {
      // A whole number such as a token count. Anything else is left out rather than guessed.
      const n = Number(value);
      return typeof value === "number" && Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), 50_000_000) : undefined;
    }
    case "model":
      // A model's name as providers write it ("claude-sonnet-4-5", "qwen2.5:7b", "models/gemini-2.5-pro"): plain characters only.
      return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9._:/-]/g, "").slice(0, 60) || undefined : undefined;
    case "flag":
      return typeof value === "boolean" ? value : undefined;
  }
}

export interface NormalizedEvent {
  name: AnalyticsEventName;
  properties: Record<string, string | number | boolean>;
  /** When it happened, in milliseconds since 1970, if the browser said. */
  at?: number;
}

/** The event with only its allowed details, scrubbed; null when the name is not one we record. */
export function normalizeEvent(raw: { name: string; props?: Record<string, unknown>; at?: number }): NormalizedEvent | null {
  if (!Object.hasOwn(EVENT_PROPS, raw.name)) return null;
  const allowed = EVENT_PROPS[raw.name as AnalyticsEventName] as Record<string, PropKind>;
  const properties: Record<string, string | number | boolean> = {};
  for (const [prop, kind] of Object.entries(allowed)) {
    const value = normalizeProp(kind, raw.props?.[prop]);
    if (value !== undefined) properties[prop] = value;
  }
  return { name: raw.name as AnalyticsEventName, properties, at: typeof raw.at === "number" && Number.isFinite(raw.at) ? raw.at : undefined };
}

const ID = /^[A-Za-z0-9-]{8,64}$/;

/** What the browser posts: a random id for this browser, one for this visit, and a few events. */
export const batchSchema = z.object({
  anonId: z.string().regex(ID),
  sessionId: z.string().regex(ID),
  events: z
    .array(
      z.object({
        name: z.string().max(40),
        props: z.record(z.string().max(40), z.unknown()).optional(),
        at: z.number().optional(),
      }),
    )
    .min(1)
    .max(25),
});
export type AnalyticsBatch = z.infer<typeof batchSchema>;
