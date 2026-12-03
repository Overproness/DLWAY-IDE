// The canvas's command layer: a small grammar over the verbs and nouns of editing a model on the canvas, parsed WITHOUT a language model. "insert dropout 0.3 after
// Dense 1", "add a conv block with 64 filters after MaxPool2D 1", "set Dense 2 to 128 units", "remove Flatten", "connect Conv2D 1 to Dense 1", "train for 20 epochs".
//
// It is the first layer of the offline copilot (module plan M12 §4.5): it works with no model at all, and what it understands becomes the same structured call a model
// would have made, so a small model only has to handle what the grammar cannot. Its rules are the plan's:
//   • it never guesses: a name that fits several layers ("Dense" with two on the canvas) gives a question listing them, an out-of-range number is refused with the limit;
//   • it makes no false parses on questions ("why is Dense 2 dead?", "what does Dropout do?") and says "none" to anything it does not fully understand, so the model sees it;
//   • it only looks at the text and a description of the canvas; it changes nothing (applying a command is the canvas's job, as one undoable proposal).

export interface FieldInfo {
  key: string;
  /** What a person calls it: "units", "neurons", "filters". Longer phrases first is not needed: the longest match wins. */
  names: string[];
  kind: "number" | "choice" | "text";
  min?: number;
  max?: number;
  /** For a choice: each value and what a person calls it. */
  options?: { value: string; names: string[] }[];
}

export interface KindInfo {
  type: string;
  /** The canvas's own label for it ("Dense", "Conv2D"). */
  label: string;
  /** What a person calls it. */
  names: string[];
  fields: FieldInfo[];
  /** The field a bare number after the name means: "dropout 0.3" is its `p`, "dense 64" its `units`. */
  primaryField?: string;
}

export type BlockId = "conv" | "residual" | "head";

export interface Vocabulary {
  kinds: KindInfo[];
}

export interface CanvasLayer {
  id: string;
  /** The canvas name ("Dense 1"), which `layerNames()` makes. */
  name: string;
  type: string;
}

export interface ParseContext {
  layers: readonly CanvasLayer[];
  /** The layer that is selected, for "it", "this" and "the selected layer". */
  selectedId?: string | null;
  vocabulary: Vocabulary;
  /** Answers to earlier questions, by layer kind: "Dense" means this layer (the id), so a name that fits several layers is asked about once. */
  resolved?: Record<string, string>;
}

export interface LayerRef {
  id: string;
  name: string;
}

export type Position = { at: "end" } | { at: "start" } | { at: "after"; ref: LayerRef } | { at: "before"; ref: LayerRef } | { at: "between"; from: LayerRef; to: LayerRef };

export type Fields = Record<string, string | number>;

export type CanvasCommand =
  | { op: "add"; type: string; fields: Fields; position: Position }
  | { op: "block"; block: BlockId; fields: Fields; position: Position }
  | { op: "remove"; refs: LayerRef[] }
  | { op: "set"; ref: LayerRef; fields: Fields }
  | { op: "connect"; from: LayerRef; to: LayerRef }
  | { op: "disconnect"; from: LayerRef; to: LayerRef }
  | { op: "rename"; ref: LayerRef; name: string }
  | { op: "training"; settings: { epochs?: number; batchSize?: number; learningRate?: number; seed?: number } };

export type ParseResult =
  /** Understood completely: the commands to run, and the sentence that says what they do. */
  | { status: "command"; commands: CanvasCommand[]; summary: string }
  /** Understood, but a name fits more than one layer (or none): ask, listing the candidates. */
  | { status: "ask"; question: string; candidates: string[]; /** The kind of layer that was ambiguous, when the question is "which one of these?" (pass the answer back in `resolved`). */ kind?: string }
  /** Understood as an edit that cannot be made as written. */
  | { status: "refuse"; reason: string }
  /** Not a command this layer understands. Whatever comes next (a model, a question) should see the text. */
  | { status: "none" };

// ---- text helpers -------------------------------------------------------------------------------------------------------------------------

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A word-ish phrase as a pattern that tolerates any run of spaces, hyphens or underscores where the phrase has one. */
const phrase = (text: string): string => text.trim().split(/[\s_-]+/).map(escapeRe).join("[\\s_-]*");
const NUMBER = String.raw`-?\d+(?:\.\d+)?(?:e-?\d+)?`;

const FILLER = /^(?:(?:please|pls|hey|ok|okay|so|now|just|can you|could you|would you|will you|i want you to|i want to|i would like to|i'd like to|we should|let's|lets|go ahead and)[\s,]+)+/;
const QUESTION = /^(?:why|what|how|which|who|where|when|is|are|does|do|did|was|were|should|explain|tell|show|describe|summari[sz]e|list|compare|help|suggest|recommend|diagnose|find|check|analy[sz]e|review|fix)\b/;

interface Clause {
  text: string;
}

function clausesOf(raw: string): string[] {
  return raw
    .split(/\s*(?:;|\band then\b|\bthen\b|\band also\b|\bafter that\b)\s*/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

function cleanClause(raw: string): Clause {
  let text = raw.trim().replace(/[.!]+$/, "").replace(/\s+/g, " ");
  const polite = FILLER.exec(text.toLowerCase());
  if (polite) text = text.slice(polite[0].length);
  return { text: text.replace(/\?+$/, "").trim() };
}

// ---- finding layers on the canvas -------------------------------------------------------------------------------------------------------------

interface Hit {
  start: number;
  end: number;
  refs: LayerRef[];
  /** A name that fits several layers or none, to ask about. */
  ask?: { question: string; candidates: string[]; kind?: string };
}

/** Where a phrase naming canvas layers sits in `text` from `from`: an exact canvas name ("Dense 1"), "it"/"this"/"selected", "first"/"last layer", or a kind alone ("Dense"). */
function findLayerAt(text: string, from: number, ctx: ParseContext): Hit | null {
  const rest = text.slice(from);
  const lower = rest.toLowerCase();
  const names = [...ctx.layers].sort((a, b) => b.name.length - a.name.length);
  for (const layer of names) {
    const m = new RegExp(`^(?:the\\s+)?${phrase(layer.name)}(?:\\s+layer)?(?![\\w.])`, "i").exec(rest);
    if (m) return { start: from, end: from + m[0].length, refs: [{ id: layer.id, name: layer.name }] };
  }
  const selected = ctx.layers.find((l) => l.id === ctx.selectedId);
  const pronoun = /^(?:the\s+)?(?:selected(?:\s+layer)?|this(?:\s+layer)?|it|that(?:\s+layer)?)(?![\w])/.exec(lower);
  if (pronoun) {
    if (!selected) return { start: from, end: from + pronoun[0].length, refs: [], ask: { question: "Select a layer on the canvas first, or name it (for example Dense 1).", candidates: [] } };
    return { start: from, end: from + pronoun[0].length, refs: [{ id: selected.id, name: selected.name }] };
  }
  const ordinal = /^(?:the\s+)?(first|last)\s+(?:layer|node)(?![\w])/.exec(lower);
  if (ordinal) {
    const movable = ctx.layers.filter((l) => l.type !== "input" && l.type !== "output");
    const pick = ordinal[1] === "first" ? movable[0] : movable[movable.length - 1];
    return pick ? { start: from, end: from + ordinal[0].length, refs: [{ id: pick.id, name: pick.name }] } : null;
  }
  // A kind with no number: fine when one layer of the kind is on the canvas, a question when several are, a refusal-worthy absence when none.
  for (const kind of [...ctx.vocabulary.kinds].sort((a, b) => Math.max(...b.names.map((n) => n.length)) - Math.max(...a.names.map((n) => n.length)))) {
    for (const name of [...kind.names].sort((a, b) => b.length - a.length)) {
      const m = new RegExp(`^(?:the\\s+)?${phrase(name)}(?:\\s+layers?)?(?![\\w])`, "i").exec(rest);
      if (!m) continue;
      const same = ctx.layers.filter((l) => l.type === kind.type);
      const chosen = ctx.resolved?.[kind.type] ? same.find((l) => l.id === ctx.resolved?.[kind.type]) : undefined;
      if (chosen) return { start: from, end: from + m[0].length, refs: [{ id: chosen.id, name: chosen.name }] };
      if (same.length === 1) return { start: from, end: from + m[0].length, refs: [{ id: same[0].id, name: same[0].name }] };
      if (same.length === 0) return { start: from, end: from + m[0].length, refs: [], ask: { question: `There is no ${kind.label} on the canvas.`, candidates: [] } };
      return { start: from, end: from + m[0].length, refs: [], ask: { question: `Which ${kind.label}? ${same.map((l) => l.name).join(", ")}.`, candidates: same.map((l) => l.name), kind: kind.type } };
    }
  }
  return null;
}

/** Finds a layer reference introduced by one of `words` ("after", "before", "between", "to", …) and where it ends. */
function referenceAfter(text: string, words: string[], ctx: ParseContext): { hit: Hit; wordStart: number } | null {
  const lower = text.toLowerCase();
  for (const word of words) {
    const m = new RegExp(`(?:^|\\s)${word}\\s+`, "i").exec(lower);
    if (!m) continue;
    const from = m.index + m[0].length;
    const hit = findLayerAt(text, from, ctx);
    if (hit) return { hit, wordStart: m.index };
  }
  return null;
}

// ---- positions ----------------------------------------------------------------------------------------------------------------------------

type PositionResult = { status: "found"; position: Position; consumed: [number, number][] } | { status: "none"; consumed: [number, number][] } | { status: "ask"; ask: NonNullable<Hit["ask"]> };

function parsePosition(text: string, ctx: ParseContext): PositionResult {
  const lower = text.toLowerCase();
  const consumed: [number, number][] = [];
  const between = /(?:^|\s)between\s+/.exec(lower);
  if (between) {
    const a = findLayerAt(text, between.index + between[0].length, ctx);
    if (a) {
      if (a.ask) return { status: "ask", ask: a.ask };
      const and = /^\s+and\s+/i.exec(text.slice(a.end));
      const b = and ? findLayerAt(text, a.end + and[0].length, ctx) : null;
      if (b) {
        if (b.ask) return { status: "ask", ask: b.ask };
        consumed.push([between.index, b.end]);
        return { status: "found", position: { at: "between", from: a.refs[0], to: b.refs[0] }, consumed };
      }
    }
    return { status: "ask", ask: { question: "Between which two layers? Name both, for example between Conv2D 1 and MaxPool2D 1.", candidates: [] } };
  }
  for (const word of ["after", "before"] as const) {
    const hit = referenceAfter(text, [word], ctx);
    if (!hit) continue;
    if (hit.hit.ask) return { status: "ask", ask: hit.hit.ask };
    consumed.push([hit.wordStart, hit.hit.end]);
    return { status: "found", position: { at: word, ref: hit.hit.refs[0] }, consumed };
  }
  const end = /(?:^|\s)(?:at the end|at the very end|to the end|on the end|at the bottom|last)(?![\w])/.exec(lower);
  if (end) return { status: "found", position: { at: "end" }, consumed: [[end.index, end.index + end[0].length]] };
  const start = /(?:^|\s)(?:at the (?:start|beginning|top)|first)(?![\w])/.exec(lower);
  if (start) return { status: "found", position: { at: "start" }, consumed: [[start.index, start.index + start[0].length]] };
  return { status: "none", consumed };
}

// ---- fields -------------------------------------------------------------------------------------------------------------------------------

function blank(text: string, spans: [number, number][]): string {
  let out = text;
  for (const [a, b] of spans) out = out.slice(0, a) + " ".repeat(b - a) + out.slice(b);
  return out;
}

function numberOf(raw: string): number {
  return Number(raw);
}

type FieldResult = { status: "ok"; fields: Fields; consumed: [number, number][] } | { status: "refuse"; reason: string };

/** Reads the values the text gives for a kind's fields: "64 units", "units 64", "kernel 5", "3x3 kernel", "activation relu", "relu activation", "30%", and for a kind with a primary field a bare number. */
function parseFields(text: string, kind: KindInfo, bareNumberOk: boolean): FieldResult {
  const fields: Fields = {};
  const consumed: [number, number][] = [];
  const checkRange = (field: FieldInfo, value: number): string | null => {
    if (field.min !== undefined && value < field.min) return `${field.names[0]} cannot be below ${field.min}.`;
    if (field.max !== undefined && value > field.max) return `${field.names[0]} cannot be above ${field.max}.`;
    return null;
  };
  const taken = (a: number, b: number) => consumed.some(([x, y]) => a < y && b > x);
  for (const field of kind.fields) {
    if (field.kind === "number") {
      for (const name of [...field.names].sort((x, y) => y.length - x.length)) {
        const patterns = [
          // "3x3 kernel" and "3 x 3 kernel": a square size.
          new RegExp(`(?:^|\\s)(\\d+)\\s*x\\s*\\d+\\s*${phrase(name)}(?![\\w])`, "i"),
          new RegExp(`(?:^|\\s)(${NUMBER})(%?)\\s*${phrase(name)}(?![\\w])`, "i"),
          new RegExp(`(?:^|\\s)${phrase(name)}(?:\\s*(?:of|to|=|:|is|at|as))?\\s*(${NUMBER})(%?)(?![\\w.])`, "i"),
        ];
        for (const pattern of patterns) {
          const m = pattern.exec(text);
          if (!m || taken(m.index, m.index + m[0].length)) continue;
          let value = numberOf(m[1]);
          if (m[2] === "%") value /= 100;
          const problem = checkRange(field, value);
          if (problem) return { status: "refuse", reason: `${kind.label}: ${problem}` };
          fields[field.key] = value;
          consumed.push([m.index, m.index + m[0].length]);
          break;
        }
        if (field.key in fields) break;
      }
    } else if (field.kind === "choice" && field.options) {
      for (const option of field.options) {
        for (const name of [...option.names].sort((x, y) => y.length - x.length)) {
          const patterns = [new RegExp(`(?:^|\\s)${phrase(name)}\\s+${phrase(field.names[0])}(?![\\w])`, "i"), new RegExp(`(?:^|\\s)(?:${field.names.map(phrase).join("|")})(?:\\s*(?:of|to|=|:|is|as))?\\s+${phrase(name)}(?![\\w])`, "i")];
          const m = patterns.map((p) => p.exec(text)).find((x) => x && !taken(x.index, x.index + x[0].length));
          if (m) {
            fields[field.key] = option.value;
            consumed.push([m.index, m.index + m[0].length]);
          }
        }
        if (field.key in fields) break;
      }
    }
  }
  // "a 3x3 conv": a square size with no word for it is the kernel, for a layer that has one.
  if (kind.fields.some((f) => f.key === "kernel_size") && !("kernel_size" in fields)) {
    const size = /(?:^|\s)(\d+)\s*x\s*\d+(?![\w])/i.exec(blank(text, consumed));
    if (size) {
      fields.kernel_size = Number(size[1]);
      consumed.push([size.index, size.index + size[0].length]);
    }
  }
  if (bareNumberOk && kind.primaryField && !(kind.primaryField in fields)) {
    const primary = kind.fields.find((f) => f.key === kind.primaryField);
    const remaining = blank(text, consumed);
    const bare = new RegExp(`(?:^|\\s)(${NUMBER})(%?)(?![\\w.])`).exec(remaining);
    if (primary && bare) {
      let value = numberOf(bare[1]);
      if (bare[2] === "%") value /= 100;
      const problem = checkRange(primary, value);
      if (problem) return { status: "refuse", reason: `${kind.label}: ${problem}` };
      fields[primary.key] = value;
      consumed.push([bare.index, bare.index + bare[0].length]);
    }
  }
  return { status: "ok", fields, consumed };
}

// ---- the kinds a text names -----------------------------------------------------------------------------------------------------------------

/** The kind a phrase names: the leftmost, and of those the longest, name, so "max pool" is MaxPool and not a "pool". */
function findKind(text: string, ctx: ParseContext): { kind: KindInfo; start: number; end: number } | null {
  let best: { kind: KindInfo; start: number; end: number } | null = null;
  for (const kind of ctx.vocabulary.kinds) {
    for (const name of kind.names) {
      const m = new RegExp(`(?:^|[^\\w])(${phrase(name)})(?![\\w])`, "i").exec(text);
      if (!m) continue;
      const start = m.index + m[0].length - m[1].length;
      const end = start + m[1].length;
      if (!best || start < best.start || (start === best.start && end - start > best.end - best.start)) best = { kind, start, end };
    }
  }
  return best;
}

const BLOCK_WORDS: { block: BlockId; pattern: RegExp }[] = [
  { block: "residual", pattern: /\b(?:residual|res|resnet|skip)(?:[\s-]*(?:block|connection|unit))\b/i },
  { block: "conv", pattern: /\b(?:conv(?:olution(?:al)?)?(?:[\s-]*(?:2d|layer))?)[\s-]*block\b/i },
  { block: "head", pattern: /\b(?:classifier|classification|output|prediction)[\s-]*head\b|\bhead[\s-]*block\b/i },
];

// ---- the clause parser ------------------------------------------------------------------------------------------------------------------

type ClauseResult = { status: "command"; command: CanvasCommand; summary: string } | { status: "ask"; question: string; candidates: string[]; kind?: string } | { status: "refuse"; reason: string } | { status: "none" };

const placement = (p: Position): string =>
  p.at === "after" ? ` after ${p.ref.name}` : p.at === "before" ? ` before ${p.ref.name}` : p.at === "between" ? ` between ${p.from.name} and ${p.to.name}` : p.at === "start" ? " at the start" : " at the end";
const describeFields = (fields: Fields): string => {
  const parts = Object.entries(fields).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`);
  return parts.length ? ` (${parts.join(", ")})` : "";
};

function parseClause(clause: Clause, ctx: ParseContext): ClauseResult {
  const text = clause.text;
  const lower = text.toLowerCase();
  // None of the command verbs below starts a question, so a text that does is left to whatever answers questions.
  if (!text || QUESTION.test(lower)) return { status: "none" };

  // Training settings: "train for 20 epochs", "set epochs to 30", "batch size 64", "learning rate 1e-4", "seed 7".
  const training: { epochs?: number; batchSize?: number; learningRate?: number; seed?: number } = {};
  const epochs = new RegExp(`(?:(\\d+)\\s*epochs?|epochs?\\s*(?:of|to|=|:)?\\s*(\\d+))`, "i").exec(text);
  if (epochs) training.epochs = Number(epochs[1] ?? epochs[2]);
  const batch = new RegExp(`(?:batch[\\s-]*size\\s*(?:of|to|=|:)?\\s*(\\d+)|(\\d+)\\s*(?:per\\s+)?batch(?:es)?\\b)`, "i").exec(text);
  if (batch) training.batchSize = Number(batch[1] ?? batch[2]);
  const rate = new RegExp(`(?:learning[\\s-]*rate|\\blr\\b)\\s*(?:of|to|=|:)?\\s*(${NUMBER})`, "i").exec(text);
  if (rate) training.learningRate = Number(rate[1]);
  const seed = /\bseed\s*(?:of|to|=|:)?\s*(\d+)/i.exec(text);
  if (seed) training.seed = Number(seed[1]);
  const layerWords = findKind(text, ctx);
  const namedLayer = ctx.layers.some((l) => new RegExp(`(?:^|\\s)${phrase(l.name)}(?![\\w.])`, "i").test(text));
  if (Object.keys(training).length > 0 && !namedLayer && !(layerWords && /^(?:add|insert|put|append|create)\b/.test(lower))) {
    if (training.epochs !== undefined && (training.epochs < 1 || training.epochs > 10000)) return { status: "refuse", reason: "Epochs must be between 1 and 10,000." };
    if (training.batchSize !== undefined && (training.batchSize < 1 || training.batchSize > 65536)) return { status: "refuse", reason: "Batch size must be between 1 and 65,536." };
    if (training.learningRate !== undefined && !(training.learningRate > 0 && training.learningRate <= 10)) return { status: "refuse", reason: "The learning rate must be above 0 and at most 10." };
    const bits = Object.entries(training).map(([k, v]) => `${k === "batchSize" ? "batch size" : k === "learningRate" ? "learning rate" : k} ${v}`);
    return { status: "command", command: { op: "training", settings: training }, summary: `Set training: ${bits.join(", ")}` };
  }

  const verb = /^(add|insert|put|append|attach|place|create|include|remove|delete|drop(?!out)|take out|get rid of|set|change|make|update|adjust|use|switch|connect|link|wire|disconnect|unlink|unwire|rename)\b\s*/.exec(lower);
  if (!verb) return { status: "none" };
  const word = verb[1];
  const body = text.slice(verb[0].length);

  // remove
  if (/^(?:remove|delete|drop|take out|get rid of)$/.test(word)) {
    const hit = findLayerAt(body, 0, ctx) ?? (() => {
      const found = referenceAfter(body, ["the"], ctx);
      return found?.hit ?? null;
    })();
    if (!hit) return { status: "none" };
    if (hit.ask) return { status: "ask", ...hit.ask };
    if (body.slice(hit.end).trim() !== "") return { status: "none" };
    return { status: "command", command: { op: "remove", refs: hit.refs }, summary: `Remove ${hit.refs[0].name}` };
  }

  // connect / disconnect
  if (/^(?:connect|link|wire|disconnect|unlink|unwire)$/.test(word)) {
    // "connect from A to B" and "connect A to B" both run from A to B.
    const offset = /^from\s+/i.exec(body)?.[0].length ?? 0;
    const first = findLayerAt(body, offset, ctx);
    if (!first) return { status: "none" };
    if (first.ask) return { status: "ask", ...first.ask };
    const joiner = /^\s*(?:to|with|and|from|->|→)\s+/i.exec(body.slice(first.end));
    const second = joiner ? findLayerAt(body, first.end + joiner[0].length, ctx) : null;
    if (!second) return { status: "ask", question: `${/^dis|^un/.test(word) ? "Disconnect" : "Connect"} ${first.refs[0].name} and which layer?`, candidates: ctx.layers.filter((l) => l.id !== first.refs[0].id).map((l) => l.name) };
    if (second.ask) return { status: "ask", ...second.ask };
    if (first.refs[0].id === second.refs[0].id) return { status: "refuse", reason: "A layer cannot be connected to itself." };
    const undo = /^dis|^un/.test(word);
    const [from, to] = [first.refs[0], second.refs[0]];
    return { status: "command", command: { op: undo ? "disconnect" : "connect", from, to }, summary: `${undo ? "Disconnect" : "Connect"} ${from.name} ${undo ? "from" : "to"} ${to.name}` };
  }

  // rename
  if (word === "rename") {
    const hit = findLayerAt(body, 0, ctx);
    const to = hit ? /^\s*to\s+["“']?(.+?)["”']?\s*$/i.exec(body.slice(hit.end)) : null;
    if (!hit || !to) return { status: "none" };
    if (hit.ask) return { status: "ask", ...hit.ask };
    return { status: "command", command: { op: "rename", ref: hit.refs[0], name: to[1].trim().slice(0, 60) }, summary: `Rename ${hit.refs[0].name} to ${to[1].trim()}` };
  }

  // set / change / make / use: a layer, then its fields.
  if (/^(?:set|change|make|update|adjust|use|switch)$/.test(word)) {
    const hit = findLayerAt(body, 0, ctx);
    if (!hit) return { status: "none" };
    // "make it work better" names no value: with nothing selected that is not a question about the selection, it is not an edit this layer reads.
    if (hit.ask && !/\d|\b(?:relu|leaky|gelu|silu|sigmoid|tanh|softmax|mish|same|valid)\b/i.test(body.slice(hit.end))) return { status: "none" };
    if (hit.ask) return { status: "ask", ...hit.ask };
    const layer = ctx.layers.find((l) => l.id === hit.refs[0].id);
    const kind = ctx.vocabulary.kinds.find((k) => k.type === layer?.type);
    if (!kind) return { status: "none" };
    const rest = body.slice(hit.end).replace(/^\s*(?:'s)?\s*/, "");
    const found = parseFields(` ${rest}`, kind, true);
    if (found.status === "refuse") return { status: "refuse", reason: found.reason };
    if (Object.keys(found.fields).length === 0) return { status: "none" };
    // Anything left over that looks like a request (words we did not use) is not fully understood: leave it to the model.
    const leftover = blank(` ${rest}`, found.consumed).replace(/\b(?:to|of|the|a|an|with|and|is|=|:|as|at|layer|please|set|use|make|change)\b/gi, " ").replace(/[\s,.;]+/g, " ").trim();
    if (leftover) return { status: "none" };
    return { status: "command", command: { op: "set", ref: hit.refs[0], fields: found.fields }, summary: `Set ${hit.refs[0].name}${describeFields(found.fields)}` };
  }

  // add / insert / put / append / create: a kind (or a block), its fields, and where.
  if (/^(?:add|insert|put|append|attach|place|create|include)$/.test(word)) {
    const position = parsePosition(body, ctx);
    if (position.status === "ask") return { status: "ask", ...position.ask };
    const where: Position = position.status === "found" ? position.position : { at: "end" };
    const withoutPosition = blank(body, position.consumed);

    const blockWord = BLOCK_WORDS.map((b) => ({ ...b, m: b.pattern.exec(withoutPosition) })).find((b) => b.m);
    if (blockWord?.m) {
      const fields: Fields = {};
      const filters = new RegExp(`(\\d+)\\s*(?:filters?|channels?)|(?:filters?|channels?)\\s*(?:of|to|=|:)?\\s*(\\d+)`, "i").exec(withoutPosition);
      if (filters) fields.filters = Number(filters[1] ?? filters[2]);
      const kernel = new RegExp(`(?:(\\d+)\\s*x\\s*\\d+|kernel(?:\\s*size)?\\s*(?:of|to|=|:)?\\s*(\\d+))`, "i").exec(withoutPosition);
      if (kernel) fields.kernel = Number(kernel[1] ?? kernel[2]);
      const classes = new RegExp(`(\\d+)\\s*(?:classes|outputs|categories|labels)|(?:classes|outputs)\\s*(?:of|to|=|:)?\\s*(\\d+)`, "i").exec(withoutPosition);
      if (classes) fields.classes = Number(classes[1] ?? classes[2]);
      const units = new RegExp(`(\\d+)\\s*(?:units|neurons|nodes)`, "i").exec(withoutPosition);
      if (units) fields.units = Number(units[1]);
      if (/\b(?:with\s+)?(?:max[\s-]*)?pool(?:ing)?\b/i.test(withoutPosition)) fields.pool = 1;
      for (const [key, value] of Object.entries(fields)) if (typeof value === "number" && (!Number.isInteger(value) || value < 1 || value > 100000)) return { status: "refuse", reason: `${key} must be a whole number from 1 to 100,000.` };
      return { status: "command", command: { op: "block", block: blockWord.block, fields, position: where }, summary: `Add a ${blockWord.block} block${describeFields(fields)}${placement(where)}` };
    }

    const found = findKind(withoutPosition, ctx);
    if (!found) return { status: "none" };
    const fieldsOut = parseFields(withoutPosition, found.kind, true);
    if (fieldsOut.status === "refuse") return { status: "refuse", reason: fieldsOut.reason };
    const leftover = blank(withoutPosition, [...fieldsOut.consumed, [found.start, found.end]]).replace(/\b(?:a|an|another|new|the|layer|layers|node|with|and|of|to|please|some|one|more|in|on|into|my|model|network|canvas)\b/gi, " ").replace(/[\s,.;]+/g, " ").trim();
    if (leftover) return { status: "none" };
    return { status: "command", command: { op: "add", type: found.kind.type, fields: fieldsOut.fields, position: where }, summary: `Add ${found.kind.label}${describeFields(fieldsOut.fields)}${placement(where)}` };
  }
  return { status: "none" };
}

/**
 * Reads a request the way the canvas's grammar does. `command` means it was understood completely; `ask` means a name was ambiguous (answer the question, do not
 * guess); `refuse` means it asked for something that cannot be (a value out of range); `none` means this layer does not handle it (a question, or wording it does not know).
 */
export function parseCanvasCommand(input: string, ctx: ParseContext): ParseResult {
  const clauses = clausesOf(input).map(cleanClause);
  if (clauses.length === 0 || clauses.every((c) => !c.text)) return { status: "none" };
  const commands: CanvasCommand[] = [];
  const summaries: string[] = [];
  for (const clause of clauses) {
    const result = parseClause(clause, ctx);
    // A request is all or nothing: a part that is not understood leaves the whole to the model, rather than doing half of what was asked.
    if (result.status === "none") return { status: "none" };
    if (result.status === "ask") return { status: "ask", question: result.question, candidates: result.candidates, ...(result.kind ? { kind: result.kind } : {}) };
    if (result.status === "refuse") return { status: "refuse", reason: result.reason };
    commands.push(result.command);
    summaries.push(result.summary);
  }
  return { status: "command", commands, summary: summaries.join("; then ") };
}
