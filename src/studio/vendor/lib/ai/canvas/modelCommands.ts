// What a language model may say to the canvas, and how it is checked. The model never touches the graph: it writes a short JSON list of edits in the CANVAS'S OWN NAMES
// ("Dense 1", "Dropout", the kind "Conv2D"), this file turns each one into the same `CanvasCommand` the typed-command grammar makes, refusing anything the canvas would not
// accept (a name that is not on the canvas, a value out of range, a setting the layer does not have), and the Builder then makes a proposal of them like any other (module plan
// M12 §4.3 and §4.5). A model that is wrong is therefore wrong in a way that is shown to the person and checked on a copy, never applied.
//
// Pure: no network, no React. The request to the server is lib/ai/local/client.ts, the loop around it components/studio/builder/localCopilot.ts.

import { z } from "zod";
import type { CanvasCommand, CanvasLayer, FieldInfo, Fields, KindInfo, LayerRef, Position, Vocabulary } from "./commands";

/** The kinds a model is told about even when the canvas has none of them. */
const COMMON_KINDS: ReadonlySet<string> = new Set(["dense", "conv2d", "dropout", "max_pool2d", "avg_pool2d", "batch_norm", "flatten", "relu", "global_avg_pool2d", "lstm", "gru", "embedding", "layer_norm"]);

// ---- the schema ---------------------------------------------------------------------------------------------------------------------------

/**
 * One flat object per edit, with optional keys: smaller models follow this far better than a union of shapes. JSON Schema, for servers that constrain the answer to it.
 * The ORDER of the keys matters: such a server lets the model write them in this order only, so it must be the order the examples below use. With the place listed before
 * "fields", a model that wrote the settings first (as the examples do) could no longer say where the layer goes, and it went to the end of the model.
 */
export const MODEL_COMMAND_SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string", description: "A short answer for a question, or why no edit was made. Leave empty when edits are given." },
    commands: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["add", "block", "remove", "set", "connect", "disconnect", "rename", "training"] },
          layer: { type: "string", description: "add: the kind of layer (Dropout, Dense, Conv2D). remove, set, rename: the layer's canvas name (Dense 1)." },
          block: { type: "string", enum: ["conv", "residual", "head"] },
          fields: { type: "object", additionalProperties: { type: ["number", "string", "boolean"] }, description: "Settings by name: units, filters, kernel_size, p, activation …" },
          after: { type: "string", description: "A canvas name: put it right after this layer." },
          before: { type: "string", description: "A canvas name: put it right before this layer." },
          between: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2, description: "Two canvas names joined by a connection." },
          at: { type: "string", enum: ["start", "end"] },
          from: { type: "string" },
          to: { type: "string" },
          name: { type: "string", description: "rename: the new name." },
          epochs: { type: "number" },
          batchSize: { type: "number" },
          learningRate: { type: "number" },
          seed: { type: "number" },
        },
        required: ["op"],
        additionalProperties: false,
      },
    },
  },
  required: ["commands"],
  additionalProperties: false,
} as const;

/**
 * The same answer for a small model in the browser: one shape per operation, and the names it may use written into the shape for this request. Asked with every field
 * optional, a model of a billion or two parameters fills in the last field it sees and stops (measured: 1 right edit of 8 against 4 of 8, module plan M12 §15); left to
 * write names freely it names layers that are not there and puts a layer's name where its kind goes (§17). readModelAnswer checks every shape the same way.
 *
 * The in-browser grammar (xgrammar, in WebLLM 0.2.79) reads less of JSON Schema than a server does, and fails by never answering: no list of types (`type: [..]`, written
 * as anyOf here) and no maxItems.
 */
export function browserCommandSchema(layers: readonly CanvasLayer[], vocabulary: Vocabulary) {
  const names = [...new Set(layers.map((l) => l.name))];
  const NAME = names.length ? { type: "string", enum: names } : { type: "string" };
  const onCanvas = new Set(layers.map((l) => l.type));
  const KIND = { type: "string", enum: [...new Set(vocabulary.kinds.filter((k) => COMMON_KINDS.has(k.type) || onCanvas.has(k.type)).map((k) => k.label))] };
  const FIELDS = { type: "object", additionalProperties: { anyOf: [{ type: "number" }, { type: "string" }, { type: "boolean" }] } };
  const NUMBER = { type: "number" };
  const BLOCK_FIELDS = { type: "object", properties: { filters: NUMBER, kernel: NUMBER, pool: NUMBER, classes: NUMBER, units: NUMBER }, additionalProperties: false };
  const PLACE = { after: NAME, before: NAME };
  const item = (op: string, properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties: { op: { const: op }, ...properties }, required: ["op", ...required], additionalProperties: false });
  return {
    type: "object",
    properties: {
      commands: {
        type: "array",
        items: {
          anyOf: [
            item("add", { layer: KIND, fields: FIELDS, ...PLACE }, ["layer"]),
            item("block", { block: { type: "string", enum: ["conv", "residual", "head"] }, fields: BLOCK_FIELDS, ...PLACE }, ["block"]),
            item("remove", { layer: NAME }, ["layer"]),
            item("set", { layer: NAME, fields: FIELDS }, ["layer", "fields"]),
            item("connect", { from: NAME, to: NAME }, ["from", "to"]),
            item("disconnect", { from: NAME, to: NAME }, ["from", "to"]),
            item("rename", { layer: NAME, name: { type: "string" } }, ["layer", "name"]),
            item("training", { epochs: NUMBER, batchSize: NUMBER, learningRate: NUMBER, seed: NUMBER }, []),
          ],
        },
      },
      reply: { type: "string" },
    },
    required: ["commands"],
    additionalProperties: false,
  };
}

/** One edit, as the schema above says it and as a model or the Studio Agent may give it. */
export const canvasEditItemSchema = z.object({
  op: z.enum(["add", "block", "remove", "set", "connect", "disconnect", "rename", "training"]),
  layer: z.string().optional(),
  block: z.enum(["conv", "residual", "head"]).optional(),
  fields: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
  after: z.string().optional(),
  before: z.string().optional(),
  between: z.array(z.string()).length(2).optional(),
  at: z.enum(["start", "end"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  name: z.string().optional(),
  epochs: z.number().optional(),
  batchSize: z.number().optional(),
  learningRate: z.number().optional(),
  seed: z.number().optional(),
});
const itemSchema = canvasEditItemSchema;
const answerSchema = z.object({ reply: z.string().optional(), commands: z.array(itemSchema).max(8) });

// ---- the prompt ---------------------------------------------------------------------------------------------------------------------------

const EXAMPLES = [
  ['add dropout 0.3 after Dense 1', { commands: [{ op: "add", layer: "Dropout", fields: { p: 0.3 }, after: "Dense 1" }] }],
  ["make Dense 2 wider, 256 units", { commands: [{ op: "set", layer: "Dense 2", fields: { units: 256 } }] }],
  ["put a conv block with 64 filters after MaxPool2D 1", { commands: [{ op: "block", block: "conv", fields: { filters: 64 }, after: "MaxPool2D 1" }] }],
  ["take out Flatten and the dropout", { commands: [{ op: "remove", layer: "Flatten" }, { op: "remove", layer: "Dropout" }] }],
  ["train longer, 40 epochs", { commands: [{ op: "training", epochs: 40 }] }],
  ["why is my model slow?", { reply: "I can only edit the model here. Check the Resources tab for where the time and memory go.", commands: [] }],
] as const;

/** One line per kind of layer the canvas can add, with the settings it takes, limited to what is useful: the kinds on the canvas and the common ones. */
function kindHelp(vocabulary: Vocabulary, onCanvas: ReadonlySet<string>): string {
  const lines: string[] = [];
  for (const kind of vocabulary.kinds) {
    if (!COMMON_KINDS.has(kind.type) && !onCanvas.has(kind.type)) continue;
    // A BatchNorm's size follows its input unless someone sets it, and a model asked about it only guesses.
    const fields = kind.fields.filter((f) => !(kind.type === "batch_norm" && f.key === "num_features")).map((f) =>(f.kind === "number" ? `${f.key} (${f.min ?? "…"}–${f.max ?? "…"})` : f.kind === "choice" ? `${f.key} (${f.options?.map((o) => o.value).join("|")})` : f.key));
    lines.push(`- ${kind.label}${fields.length ? `: ${fields.join(", ")}` : ""}`);
  }
  return lines.join("\n");
}

export interface ModelPrompt {
  system: string;
  user: string;
}

export function modelPrompt(canvasText: string, request: string, layers: readonly CanvasLayer[], vocabulary: Vocabulary): ModelPrompt {
  const onCanvas = new Set(layers.map((l) => l.type));
  const system = [
    "You edit a neural network drawn on a canvas. You are given the model as text, then a request. Answer with ONE JSON object: {\"commands\": [...], \"reply\": \"...\"}.",
    "",
    "Rules:",
    "- Name layers exactly as the canvas does (\"Dense 1\", \"MaxPool2D 2\", \"Dropout\"). Never invent a layer that is not listed, and never rename a layer you are not asked to.",
    "- One command per change. \"add\" takes a kind of layer and where (after, before, between two layers, or at: start/end). \"set\" changes settings of an existing layer. \"remove\" takes a layer out.",
    "- \"block\" adds a ready group of layers at such a place: conv or residual (fields: filters, kernel, pool) or head (fields: classes, units). A block takes no other fields.",
    "- \"connect\" and \"disconnect\" take from and to. \"training\" changes how the model is trained, not a layer: epochs, batchSize, learningRate, seed.",
    "- Use only the settings listed for each kind. Numbers are plain numbers.",
    "- If the request is a question, or cannot be done with these commands, give no commands and put a short answer in \"reply\".",
    "- When two layers of a kind exist and the request does not say which, do not guess: give no commands and ask in \"reply\".",
    "",
    "Kinds of layer and their settings:",
    kindHelp(vocabulary, onCanvas),
    "",
    "Examples (request → answer):",
    ...EXAMPLES.map(([ask, answer]) => `${ask} → ${JSON.stringify(answer)}`),
  ].join("\n");
  const user = `The model on the canvas:\n${canvasText}\n\nRequest: ${request}`;
  return { system, user };
}

// ---- checking an answer -------------------------------------------------------------------------------------------------------------------

export type ModelAnswer =
  /** Edits, every one of them checked against the canvas. */
  | { status: "commands"; commands: CanvasCommand[]; reply?: string }
  /** No edit: the model's own words (an answer, or why not). Shown as the model's, not as fact. */
  | { status: "reply"; text: string }
  /** Something in the answer cannot be used. `problems` is what to tell the model for its one repair attempt. */
  | { status: "invalid"; problems: string[] };

const flat = (text: string): string => text.toLowerCase().replace(/[\s_-]+/g, "");

function findKind(name: string, vocabulary: Vocabulary): KindInfo | null {
  const want = flat(name);
  return vocabulary.kinds.find((k) => flat(k.label) === want || flat(k.type) === want) ?? vocabulary.kinds.find((k) => k.names.some((n) => flat(n) === want)) ?? null;
}

function findField(kind: KindInfo, key: string): FieldInfo | null {
  const want = flat(key);
  return kind.fields.find((f) => flat(f.key) === want) ?? kind.fields.find((f) => f.names.some((n) => flat(n) === want)) ?? null;
}

class Problems extends Error {
  constructor(public list: string[]) {
    super(list.join(" "));
  }
}

function resolveFields(kind: KindInfo, given: Record<string, number | string | boolean> | undefined, where: string): Fields {
  const out: Fields = {};
  for (const [key, raw] of Object.entries(given ?? {})) {
    const field = findField(kind, key);
    if (!field) throw new Problems([`${where}: ${kind.label} has no setting called “${key}”. Its settings are ${kind.fields.map((f) => f.key).join(", ") || "none"}.`]);
    if (field.kind === "number") {
      const value = typeof raw === "number" ? raw : typeof raw === "boolean" ? Number.NaN : Number(raw);
      if (!Number.isFinite(value))throw new Problems([`${where}: ${field.key} needs a number, not “${raw}”.`]);
      if ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) throw new Problems([`${where}: ${field.key} must be between ${field.min ?? "any"} and ${field.max ?? "any"}, not ${value}.`]);
      out[field.key] = value;
    } else if (field.kind === "choice") {
      const want = flat(String(raw));
      const option = field.options?.find((o) => flat(o.value) === want || o.names.some((n) => flat(n) === want));
      if (!option) throw new Problems([`${where}: ${field.key} must be one of ${field.options?.map((o) => o.value).join(", ")}, not “${raw}”.`]);
      out[field.key] = option.value;
    } else {
      out[field.key] = String(raw);
    }
  }
  return out;
}

function resolveLayer(name: string | undefined, layers: readonly CanvasLayer[], where: string, role: string): LayerRef {
  if (!name?.trim()) throw new Problems([`${where}: ${role} is missing.`]);
  const exact = layers.find((l) => flat(l.name) === flat(name));
  if (exact) return { id: exact.id, name: exact.name };
  // A bare kind ("Dense") is fine when exactly one layer of it is on the canvas.
  const byKind = layers.filter((l) => flat(l.name.replace(/\s\d+$/, "")) === flat(name));
  if (byKind.length === 1) return { id: byKind[0].id, name: byKind[0].name };
  // "LSTM 1" for the only LSTM, which the canvas names "LSTM": it is the one meant.
  const first = /^(.*\S)\s+1$/.exec(name.trim());
  if (first) {
    const only = layers.filter((l) => flat(l.name.replace(/\s\d+$/, "")) === flat(first[1]));
    if (only.length === 1 && flat(only[0].name) === flat(first[1])) return { id: only[0].id, name: only[0].name };
  }
  if (byKind.length > 1) throw new Problems([`${where}: “${name}” fits ${byKind.map((l) => l.name).join(" and ")}. Use one of those names, or ask which one in "reply".`]);
  throw new Problems([`${where}: there is no layer called “${name}”. The layers are ${layers.map((l) => l.name).join(", ")}.`]);
}

function positionOf(item: z.infer<typeof itemSchema>, layers: readonly CanvasLayer[], where: string): Position {
  const given = [item.after, item.before, item.between, item.at].filter((v) => v !== undefined);
  if (given.length > 1) throw new Problems([`${where}: give one place (after, before, between or at), not several.`]);
  if (item.after) return { at: "after", ref: resolveLayer(item.after, layers, where, "after") };
  if (item.before) return { at: "before", ref: resolveLayer(item.before, layers, where, "before") };
  if (item.between) return { at: "between", from: resolveLayer(item.between[0], layers, where, "between"), to: resolveLayer(item.between[1], layers, where, "between") };
  return { at: item.at ?? "end" };
}

function toCommand(item: z.infer<typeof itemSchema>, index: number, layers: readonly CanvasLayer[], vocabulary: Vocabulary): CanvasCommand {
  const where = `Command ${index + 1} (${item.op})`;
  switch (item.op) {
    case "add": {
      const kind = findKind(item.layer ?? "", vocabulary);
      if (!kind) throw new Problems([`${where}: “${item.layer ?? ""}” is not a kind of layer. Use one of ${vocabulary.kinds.slice(0, 40).map((k) => k.label).join(", ")}.`]);
      return { op: "add", type: kind.type, fields: resolveFields(kind, item.fields, where), position: positionOf(item, layers, where) };
    }
    case "block": {
      if (!item.block) throw new Problems([`${where}: say which block: conv, residual or head.`]);
      const fields: Fields = {};
      for (const [given, raw] of Object.entries(item.fields ?? {})) {
        // A convolution's own names for the same two things are taken too.
        const key = given === "out_channels" ? "filters" : given === "kernel_size" ? "kernel" : given;
        if (!["filters", "kernel", "classes", "units", "pool"].includes(key)) throw new Problems([`${where}: a block takes filters, kernel, classes, units or pool, not “${key}”.`]);
        const value = Number(raw);
        if (!Number.isInteger(value) || value < 1 || value > 100000) throw new Problems([`${where}: ${key} must be a whole number from 1 to 100,000.`]);
        fields[key] = value;
      }
      return { op: "block", block: item.block, fields, position: positionOf(item, layers, where) };
    }
    case "remove": {
      return { op: "remove", refs: [resolveLayer(item.layer, layers, where, "layer")] };
    }
    case "set": {
      const ref = resolveLayer(item.layer, layers, where, "layer");
      const kind = vocabulary.kinds.find((k) => k.type === layers.find((l) => l.id === ref.id)?.type);
      if (!kind) throw new Problems([`${where}: ${ref.name} has no settings this canvas edits.`]);
      const fields = resolveFields(kind, item.fields, where);
      if (Object.keys(fields).length === 0) throw new Problems([`${where}: no settings given for ${ref.name}.`]);
      return { op: "set", ref, fields };
    }
    case "connect":
    case "disconnect": {
      const from = resolveLayer(item.from, layers, where, "from");
      const to = resolveLayer(item.to, layers, where, "to");
      if (from.id === to.id) throw new Problems([`${where}: a layer cannot be connected to itself.`]);
      return { op: item.op, from, to };
    }
    case "rename": {
      if (!item.name?.trim()) throw new Problems([`${where}: the new name is missing.`]);
      return { op: "rename", ref: resolveLayer(item.layer, layers, where, "layer"), name: item.name.trim().slice(0, 60) };
    }
    case "training": {
      const settings: Extract<CanvasCommand, { op: "training" }>["settings"] = {};
      if (item.epochs !== undefined) {
        if (!Number.isInteger(item.epochs) || item.epochs < 1 || item.epochs > 10000) throw new Problems([`${where}: epochs must be a whole number from 1 to 10,000.`]);
        settings.epochs = item.epochs;
      }
      if (item.batchSize !== undefined) {
        if (!Number.isInteger(item.batchSize) || item.batchSize < 1 || item.batchSize > 65536) throw new Problems([`${where}: batchSize must be a whole number from 1 to 65,536.`]);
        settings.batchSize = item.batchSize;
      }
      if (item.learningRate !== undefined) {
        if (!(item.learningRate > 0 && item.learningRate <= 10)) throw new Problems([`${where}: learningRate must be above 0 and at most 10.`]);
        settings.learningRate = item.learningRate;
      }
      if (item.seed !== undefined) {
        if (!Number.isInteger(item.seed) || item.seed < 0) throw new Problems([`${where}: seed must be a whole number, 0 or more.`]);
        settings.seed = item.seed;
      }
      if (Object.keys(settings).length === 0) throw new Problems([`${where}: no training setting given.`]);
      return { op: "training", settings };
    }
  }
}

/** Reads what a model sent and says what can be done with it. Never throws. */
export function readModelAnswer(json: unknown, layers: readonly CanvasLayer[], vocabulary: Vocabulary): ModelAnswer {
  const parsed = answerSchema.safeParse(json);
  if (!parsed.success) {
    return { status: "invalid", problems: [`The answer is not in the shape asked for: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "answer"} ${i.message}`).join("; ")}.`] };
  }
  const { commands, reply } = parsed.data;
  if (commands.length === 0) {
    const text = reply?.trim();
    return text ? { status: "reply", text } : { status: "invalid", problems: ["The answer has no commands and no reply."] };
  }
  const problems: string[] = [];
  const out: CanvasCommand[] = [];
  commands.forEach((item, index) => {
    try {
      out.push(toCommand(item, index, layers, vocabulary));
    } catch (error) {
      if (error instanceof Problems) problems.push(...error.list);
      else throw error;
    }
  });
  if (problems.length > 0) return { status: "invalid", problems };
  return { status: "commands", commands: out, ...(reply?.trim() ? { reply: reply.trim() } : {}) };
}
