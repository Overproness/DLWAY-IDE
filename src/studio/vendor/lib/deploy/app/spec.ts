// What a web app shows: `app.json`, at the root of every bundle. The page is drawn by the runtime's shell from this and from the
// signature in `dlway.json`; the builder in the Studio edits it beside a live preview, and a person who wants more edits the exported
// HTML and CSS. A bundle without an `app.json` (every bundle built before the builder) is drawn from the starting page for its
// signature, so nothing built earlier stops working.
//
// Part of the runtime that ships in a bundle: no imports but types, so the Studio, a browser tab and a bundle read it the same way.

export const APP_FORMAT_VERSION = 1 as const;
/** The file at the root of a bundle that holds the app description. */
export const APP_PATH = "app.json";

export type BlockId = "header" | "description" | "inputs" | "results" | "examples" | "batch" | "details" | "disclaimer";
export type ThemeKind = "auto" | "light" | "dark";
export type RadiusKind = "sharp" | "soft" | "round";
/** How one tabular field is asked for. `auto` picks by the field's type. */
export type ControlKind = "auto" | "number" | "slider" | "select" | "switch" | "text";

/** Every block the page can show, in the order a new page shows them. `inputs` and `results` are what the page is for and cannot be switched off. */
export const BLOCK_ORDER: BlockId[] = ["header", "description", "inputs", "results", "examples", "batch", "details", "disclaimer"];
export const REQUIRED_BLOCKS: BlockId[] = ["inputs", "results"];

export const BLOCK_LABEL: Record<BlockId, string> = {
  header: "Header and logo",
  description: "Description",
  inputs: "Inputs",
  results: "Results",
  examples: "Example inputs",
  batch: "Batch scoring from a CSV",
  details: "Model details",
  disclaimer: "Disclaimer",
};

/** Every visible string of the page, with what it says by default. Rewording a string is also how a page is translated. `{name}` marks a
 *  place the page fills in. */
export const DEFAULT_STRINGS = {
  loading: "Loading the model…",
  privacy: "Runs on your device. Nothing you enter is sent anywhere.",
  run: "Run",
  running: "Running…",
  clear: "Clear",
  examples: "Try an example",
  sure: "{percent} sure",
  outsideRange: "Outside what the model was trained on: {fields}. The answer may be less reliable.",
  enterText: "Enter some text",
  choosePicture: "Choose a picture",
  dropPicture: "Drop a picture here, paste one, or",
  useCamera: "Use the camera",
  cameraRefused: "The camera could not be used: {reason}",
  takePhoto: "Take photo",
  cancel: "Cancel",
  batchTitle: "Score a CSV",
  batchHelp: "Choose a CSV file with a column for each of: {columns}. Every row gets an answer, and nothing leaves this page.",
  batchChoose: "Choose a CSV",
  batchProgress: "Scored {done} of {total}…",
  batchDone: "Scored {total} rows ({failed} could not be scored).",
  batchDownload: "Download the results",
  details: "About this model",
  hardware: "Running on {backend}",
  parameters: "{count} parameters",
  speedCheck: "Speed on this device",
  speedRunning: "Timing the model…",
  speedAgain: "Measure again",
  speedResult: "Ran on {backend}: first answer {first} ms, typical answer {median} ms (of {runs} runs). Nothing was sent anywhere.",
  speedCopy: "Copy code",
  speedCopied: "Copied",
  speedFailed: "The model could not be timed: {reason}",
  noAnswer: "Run the model to see its answer here.",
  why: "Why?",
  whyRunning: "Working out why… {done} of {total}",
  whyAbout: "About the chance of {label}.",
  whyAboutNumber: "About the predicted {name}.",
  whyFields: "How far each value moved the answer from what the model says for typical values.",
  whyTypical: "For typical values: {typical}. For yours: {value}.",
  whyWords: "How far the answer moves when each word is left out.",
  whyPicture: "The warmer a square, the more the answer fell when that part of the picture was covered.",
  whyNothing: "No single part moved the answer much.",
  whyCoarse: "Covering one small square did not change the answer, so larger squares were covered.",
  whyCertain: "The model is very sure, so covering a part barely changes the chance. The squares show where covering lowered its confidence (log odds) most.",
  whyLeftOut: "Not compared, as no typical value is known: {fields}.",
  whyReadings: "Worked out on your device from {readings} runs of the model. An estimate of what the model leans on, not a reason.",
  whyFailed: "The answer could not be explained: {reason}",
} as const;
export type StringKey = keyof typeof DEFAULT_STRINGS;

export interface AppExample {
  label: string;
  /** A table row by field name. */
  values?: Record<string, string | number | boolean>;
  /** A text. */
  text?: string;
}

/** What a person says about the model beyond what is derived from it. Shown in "Model details" and written into the model card. */
export interface AppCard {
  summary: string;
  intendedUse: string;
  limits: string;
  license: string;
}

/** How one output is shown, over what its signature says. */
export interface AppResultSetting {
  /** How many classes are listed. */
  topK?: number;
  /** A binary model's decision threshold, 0 to 1. */
  threshold?: number;
  decimals?: number;
  unit?: string;
}

export interface AppSpec {
  formatVersion: typeof APP_FORMAT_VERSION;
  page: {
    title: string;
    tagline: string;
    /** Markdown: paragraphs, bold, italic, code, links, lists. */
    description: string;
    language: string;
    /** An address or a data: image. */
    logo: string;
    /** The picture a link to the page shows when it is shared. */
    socialImage: string;
  };
  look: {
    theme: ThemeKind;
    /** A colour, "#rrggbb". */
    accent: string;
    radius: RadiusKind;
    customCss: string;
  };
  /** The blocks, in the order they are drawn, and whether each is shown. */
  blocks: { id: BlockId; enabled: boolean }[];
  /** How each tabular field is asked for, by column name. */
  fields: Record<string, { control: ControlKind }>;
  /** How each output is shown, by output name. */
  results: Record<string, AppResultSetting>;
  /** Under this confidence a classification answer carries the message. 0 means never. */
  lowConfidence: { below: number; message: string };
  examples: AppExample[];
  disclaimer: string;
  footer: string;
  card: AppCard;
  strings: Record<StringKey, string>;
  /** Whether the page keeps working with no network after its first visit, and can be installed. */
  offline: boolean;
  /** Whether the page offers "Speed on this device": a visitor can time the model on their own device and copy a short code. Off unless the author turns it on; it sends nothing. */
  speedCheck: boolean;
  /** Whether the page offers "Why?" under an answer: what in the input it rests on, worked out in the page only when asked. Off unless the author turns it on. */
  explain: boolean;
}

const asString = (value: unknown, fallback: string, limit = 5000): string => (typeof value === "string" ? value.slice(0, limit) : fallback);
const asBool = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);
const asOne = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const asNumber = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** "#rrggbb" as written, or the fallback. Nothing but a six-digit hex colour reaches a style rule. */
export function asColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim().toLowerCase() : fallback;
}

/** An address a page may load a picture from: https, a data: image, or a path in the bundle. Never a `javascript:` address. */
export function safeImageUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const url = value.trim();
  if (url === "") return "";
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(url)) return url;
  if (/^https:\/\//i.test(url)) return url;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("//")) return url;
  return "";
}

/** A web address a link in the description may point to. */
export function safeLinkUrl(value: string): string | null {
  const url = value.trim();
  return /^(https?:\/\/|mailto:)/i.test(url) ? url : null;
}

/**
 * Reads an app description of any age or origin as a complete one: what it says wins, what it leaves out (or gets wrong) comes
 * from `base`, the starting description for the model's signature. Never throws.
 */
export function resolveAppSpec(raw: unknown, base: AppSpec): AppSpec {
  if (!isRecord(raw)) return base;
  const page = isRecord(raw.page) ? raw.page : {};
  const look = isRecord(raw.look) ? raw.look : {};
  const card = isRecord(raw.card) ? raw.card : {};
  const strings = isRecord(raw.strings) ? raw.strings : {};
  const low = isRecord(raw.lowConfidence) ? raw.lowConfidence : {};

  // Blocks: the ones named keep the order they are named in, ones left out are added where the starting page has them.
  const known = new Set<BlockId>(BLOCK_ORDER);
  const named = (Array.isArray(raw.blocks) ? raw.blocks : [])
    .filter((b): b is { id: BlockId; enabled?: unknown } => isRecord(b) && known.has(b.id as BlockId))
    .filter((b, i, all) => all.findIndex((other) => other.id === b.id) === i)
    .map((b) => ({ id: b.id, enabled: REQUIRED_BLOCKS.includes(b.id) ? true : asBool(b.enabled, base.blocks.find((x) => x.id === b.id)?.enabled ?? true) }));
  const blocks = [...named];
  for (const block of base.blocks) if (!blocks.some((b) => b.id === block.id)) blocks.push({ ...block });

  const fields: AppSpec["fields"] = {};
  if (isRecord(raw.fields)) {
    for (const [name, value] of Object.entries(raw.fields)) {
      if (isRecord(value)) fields[name] = { control: asOne(value.control, ["auto", "number", "slider", "select", "switch", "text"] as const, "auto") };
    }
  }

  const results: AppSpec["results"] = {};
  if (isRecord(raw.results)) {
    for (const [name, value] of Object.entries(raw.results)) {
      if (!isRecord(value)) continue;
      const setting: AppResultSetting = {};
      const topK = asNumber(value.topK);
      if (topK !== undefined) setting.topK = Math.max(1, Math.min(50, Math.round(topK)));
      const threshold = asNumber(value.threshold);
      if (threshold !== undefined) setting.threshold = Math.max(0, Math.min(1, threshold));
      const decimals = asNumber(value.decimals);
      if (decimals !== undefined) setting.decimals = Math.max(0, Math.min(8, Math.round(decimals)));
      if (typeof value.unit === "string") setting.unit = value.unit.slice(0, 24);
      results[name] = setting;
    }
  }

  const examples: AppExample[] = [];
  for (const example of Array.isArray(raw.examples) ? raw.examples : []) {
    if (!isRecord(example) || typeof example.label !== "string") continue;
    const item: AppExample = { label: example.label.slice(0, 80) };
    if (isRecord(example.values)) {
      const values: Record<string, string | number | boolean> = {};
      for (const [k, v] of Object.entries(example.values)) if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") values[k] = v;
      item.values = values;
    }
    if (typeof example.text === "string") item.text = example.text.slice(0, 2000);
    if (item.values || item.text !== undefined) examples.push(item);
  }

  const mergedStrings = { ...base.strings };
  for (const key of Object.keys(DEFAULT_STRINGS) as StringKey[]) if (typeof strings[key] === "string" && (strings[key] as string).trim() !== "") mergedStrings[key] = (strings[key] as string).slice(0, 300);

  return {
    formatVersion: APP_FORMAT_VERSION,
    page: {
      title: asString(page.title, base.page.title, 120) || base.page.title,
      tagline: asString(page.tagline, base.page.tagline, 240),
      description: asString(page.description, base.page.description),
      language: /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(String(page.language ?? "")) ? String(page.language) : base.page.language,
      logo: "logo" in page ? safeImageUrl(page.logo) : base.page.logo,
      socialImage: "socialImage" in page ? safeImageUrl(page.socialImage) : base.page.socialImage,
    },
    look: {
      theme: asOne(look.theme, ["auto", "light", "dark"] as const, base.look.theme),
      accent: asColor(look.accent, base.look.accent),
      radius: asOne(look.radius, ["sharp", "soft", "round"] as const, base.look.radius),
      customCss: asString(look.customCss, base.look.customCss, 20000),
    },
    blocks,
    fields,
    results,
    lowConfidence: { below: Math.max(0, Math.min(1, asNumber(low.below) ?? base.lowConfidence.below)), message: asString(low.message, base.lowConfidence.message, 300) },
    examples: Array.isArray(raw.examples) ? examples : base.examples,
    disclaimer: asString(raw.disclaimer, base.disclaimer),
    footer: asString(raw.footer, base.footer, 400),
    card: { summary: asString(card.summary, base.card.summary), intendedUse: asString(card.intendedUse, base.card.intendedUse), limits: asString(card.limits, base.card.limits), license: asString(card.license, base.card.license, 200) },
    strings: mergedStrings,
    offline: asBool(raw.offline, base.offline),
    speedCheck: asBool(raw.speedCheck, base.speedCheck),
    explain: asBool(raw.explain, base.explain),
  };
}

/** Fills the `{name}` places in a string. */
export function fillString(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}

/** Whether a block is shown. */
export function blockShown(spec: AppSpec, id: BlockId): boolean {
  return spec.blocks.find((b) => b.id === id)?.enabled ?? false;
}
