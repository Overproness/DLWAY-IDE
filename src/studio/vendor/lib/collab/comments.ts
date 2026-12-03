// lib/collab/comments.ts
// Notes and comments, as Excel and Power BI have them: a note on a cell, or a thread of comments on a cell, a visual, a page or a dataset, each comment saying who wrote it and when, with @mentions of
// the people in the project, replies, and a thread that is resolved when it is dealt with. The comments are a plain document kept with the project (and in .dlway/comments.json when the project
// lives in a folder), so they travel with the project through Git to the people who work on it. There are no accounts to notify: a mention puts the comment in that person's inbox, which they see
// when they open the project as themselves.
import { getActiveProjectId, getAsset, upsertAsset } from "@/lib/project-store";

export type CommentTarget =
  | { kind: "cell"; dataset: string; column: string; row: string }
  | { kind: "visual"; page: string; widget: string }
  | { kind: "page"; page: string }
  | { kind: "dataset"; dataset: string };

export interface CommentMessage {
  id: string;
  author: string;
  at: number;
  text: string;
  /** The people the text mentions, as they are named in the project. */
  mentions: string[];
  editedAt?: number;
}

export interface CommentThread {
  id: string;
  target: CommentTarget;
  /** A note is one text on a cell, with no replies; a thread has replies and can be resolved. */
  style: "note" | "thread";
  messages: CommentMessage[];
  resolvedAt?: number;
  resolvedBy?: string;
}

export interface CommentStore {
  threads: CommentThread[];
  /** Names that can be mentioned besides the authors of comments. */
  people: string[];
  /** When each person last read their inbox. */
  seen: Record<string, number>;
}

export const emptyComments = (): CommentStore => ({ threads: [], people: [], seen: {} });

export function sameTarget(a: CommentTarget, b: CommentTarget): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "cell": { const o = b as typeof a; return a.dataset === o.dataset && a.column === o.column && a.row === o.row; }
    case "visual": { const o = b as typeof a; return a.page === o.page && a.widget === o.widget; }
    case "page": return a.page === (b as typeof a).page;
    case "dataset": return a.dataset === (b as typeof a).dataset;
  }
}

/** The people who can be mentioned: those listed for the project and everyone who has written a comment, in alphabetical order. */
export function knownPeople(store: CommentStore): string[] {
  const names = new Set(store.people.map((p) => p.trim()).filter(Boolean));
  for (const t of store.threads) for (const m of t.messages) if (m.author.trim()) names.add(m.author.trim());
  return [...names].sort((a, b) => a.localeCompare(b));
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The people a text mentions: "@Ana" or "@Ana Ruiz" (the longest name that fits wins, not case sensitive, and the name ends at a word end), written as they are named in the project. */
export function mentionsIn(text: string, people: readonly string[]): string[] {
  const found: string[] = [];
  const byLength = [...people].sort((a, b) => b.length - a.length);
  for (const m of text.matchAll(/(^|[^\w@])@/g)) {
    const rest = text.slice((m.index ?? 0) + m[0].length);
    const hit = byLength.find((p) => new RegExp(`^${escape(p)}(?![\\w])`, "i").test(rest));
    if (hit && !found.includes(hit)) found.push(hit);
  }
  return found;
}

/** The names a text mentions that nobody in the project goes by (a mistyped @name), so the box can say so. */
export function unknownMentions(text: string, people: readonly string[]): string[] {
  const known = new Set(mentionsIn(text, people).map((p) => p.toLowerCase()));
  const out: string[] = [];
  for (const m of text.matchAll(/(^|[^\w@])@([\w][\w.-]*)/g)) {
    const first = m[2];
    const covered = [...known].some((k) => k.startsWith(first.toLowerCase()));
    if (!covered && !out.includes(first)) out.push(first);
  }
  return out;
}

export interface NewComment {
  target: CommentTarget;
  author: string;
  text: string;
  style?: "note" | "thread";
}

function message(store: CommentStore, author: string, text: string, now: number, id: string): CommentMessage {
  return { id, author, at: now, text, mentions: mentionsIn(text, [...knownPeople(store), author]) };
}

/** A new note or thread. A target holds one note, or any number of threads. */
export function addThread(store: CommentStore, input: NewComment, now: number, newId: () => string): CommentStore {
  const text = input.text.trim();
  if (text === "") throw new Error("A comment needs some text.");
  const style = input.style ?? "thread";
  if (style === "note" && store.threads.some((t) => t.style === "note" && sameTarget(t.target, input.target))) throw new Error("This place already has a note; edit it instead.");
  const thread: CommentThread = { id: newId(), target: input.target, style, messages: [message(store, input.author, text, now, newId())] };
  return { ...store, threads: [...store.threads, thread] };
}

const mapThread = (store: CommentStore, id: string, change: (t: CommentThread) => CommentThread): CommentStore => {
  if (!store.threads.some((t) => t.id === id)) throw new Error("That conversation is gone.");
  return { ...store, threads: store.threads.map((t) => (t.id === id ? change(t) : t)) };
};

/** A reply to a thread. A note takes no replies; a resolved thread is reopened by one. */
export function reply(store: CommentStore, threadId: string, author: string, text: string, now: number, newId: () => string): CommentStore {
  if (text.trim() === "") throw new Error("A comment needs some text.");
  return mapThread(store, threadId, (t) => {
    if (t.style === "note") throw new Error("A note has no replies; start a comment thread instead.");
    const { resolvedAt: _at, resolvedBy: _by, ...open } = t;
    void _at; void _by;
    return { ...open, messages: [...t.messages, message(store, author, text.trim(), now, newId())] };
  });
}

export function editMessage(store: CommentStore, threadId: string, messageId: string, text: string, now: number): CommentStore {
  if (text.trim() === "") throw new Error("A comment needs some text.");
  return mapThread(store, threadId, (t) => ({ ...t, messages: t.messages.map((m) => (m.id === messageId ? { ...m, text: text.trim(), editedAt: now, mentions: mentionsIn(text, [...knownPeople(store), m.author]) } : m)) }));
}

/** Removes one comment; the last one removes the thread. */
export function deleteMessage(store: CommentStore, threadId: string, messageId: string): CommentStore {
  const thread = store.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error("That conversation is gone.");
  const rest = thread.messages.filter((m) => m.id !== messageId);
  return rest.length === 0 ? { ...store, threads: store.threads.filter((t) => t.id !== threadId) } : mapThread(store, threadId, (t) => ({ ...t, messages: rest }));
}

export function setResolved(store: CommentStore, threadId: string, by: string | null, now: number): CommentStore {
  return mapThread(store, threadId, (t) => {
    if (t.style === "note") throw new Error("A note cannot be resolved; delete it when it is no longer needed.");
    const { resolvedAt: _at, resolvedBy: _by, ...open } = t;
    void _at; void _by;
    return by === null ? open : { ...open, resolvedAt: now, resolvedBy: by };
  });
}

export const threadsOn = (store: CommentStore, target: CommentTarget): CommentThread[] => store.threads.filter((t) => sameTarget(t.target, target));
export const openThreads = (store: CommentStore): CommentThread[] => store.threads.filter((t) => t.style === "thread" && t.resolvedAt === undefined);

/** What a place with comments shows: how many threads are open and how many comments there are in all. */
export function badgeFor(store: CommentStore, target: CommentTarget): { open: number; comments: number; note: boolean } {
  const here = threadsOn(store, target);
  return { open: here.filter((t) => t.style === "thread" && t.resolvedAt === undefined).length, comments: here.reduce((n, t) => n + t.messages.length, 0), note: here.some((t) => t.style === "note") };
}

export interface InboxItem {
  thread: CommentThread;
  message: CommentMessage;
}

/** The comments that mention a person, written by someone else since they last read their inbox, newest first. */
export function inbox(store: CommentStore, person: string): InboxItem[] {
  const since = store.seen[person] ?? 0;
  const out: InboxItem[] = [];
  for (const thread of store.threads) {
    for (const m of thread.messages) if (m.at > since && m.author !== person && m.mentions.some((x) => x.toLowerCase() === person.toLowerCase())) out.push({ thread, message: m });
  }
  return out.sort((a, b) => b.message.at - a.message.at);
}

export function markSeen(store: CommentStore, person: string, now: number): CommentStore {
  return { ...store, seen: { ...store.seen, [person]: now } };
}

/** When a dataset's rows are removed or reordered, a cell's comment follows its row only when the row is named by its key; this moves the comments of cells of one dataset to the rows' new names. */
export function moveCellComments(store: CommentStore, dataset: string, renamed: ReadonlyMap<string, string | null>): CommentStore {
  return {
    ...store,
    threads: store.threads.flatMap((t) => {
      if (t.target.kind !== "cell" || t.target.dataset !== dataset || !renamed.has(t.target.row)) return [t];
      const to = renamed.get(t.target.row);
      return to === null || to === undefined ? [] : [{ ...t, target: { ...t.target, row: to } }];
    }),
  };
}

/** The comments as text, for a report or an export: one line per comment, where it is, who, when. */
export function commentsAsText(store: CommentStore, describe: (target: CommentTarget) => string = defaultDescribe): string {
  const lines: string[] = [];
  for (const t of store.threads) {
    for (const m of t.messages) lines.push(`${describe(t.target)} | ${m.author} | ${new Date(m.at).toISOString()} | ${t.style === "note" ? "note" : t.resolvedAt ? "resolved" : "open"} | ${m.text.replace(/\s+/g, " ")}`);
  }
  return lines.join("\n");
}

function defaultDescribe(target: CommentTarget): string {
  switch (target.kind) {
    case "cell": return `${target.dataset} / ${target.column} / row ${target.row}`;
    case "visual": return `page ${target.page} / visual ${target.widget}`;
    case "page": return `page ${target.page}`;
    case "dataset": return `dataset ${target.dataset}`;
  }
}

// ── keeping them with the project ─────────────────────────────────────────────

export const COMMENTS_ASSET_ID = "comment-threads-main";

export function isCommentStore(value: unknown): value is CommentStore {
  return !!value && typeof value === "object" && Array.isArray((value as CommentStore).threads) && Array.isArray((value as CommentStore).people);
}

export function loadComments(projectId?: string): CommentStore {
  const id = projectId || getActiveProjectId();
  if (!id) return emptyComments();
  const stored = getAsset(COMMENTS_ASSET_ID, id)?.metadata?.comments;
  return isCommentStore(stored) ? { ...emptyComments(), ...stored } : emptyComments();
}

export function saveComments(store: CommentStore, projectId?: string): void {
  const id = projectId || getActiveProjectId();
  if (!id) return;
  upsertAsset({ id: COMMENTS_ASSET_ID, type: "commentThreads", name: "Comments", module: "explorer", status: "ready", metadata: { comments: store } }, id);
  void mirrorToDisk(id, store).catch(() => { /* the project asset remains */ });
}

async function mirrorToDisk(projectId: string, store: CommentStore): Promise<void> {
  const { getDiskHandle } = await import("@/lib/idb/diskHandles");
  const root = await getDiskHandle(projectId);
  if (!root) return;
  const folder = await root.getDirectoryHandle(".dlway", { create: true });
  const file = await folder.getFileHandle("comments.json", { create: true });
  const writable = await file.createWritable();
  await writable.write(JSON.stringify(store, null, 2));
  await writable.close();
}

/** The comments as a CSV table for a report: where, kind, author, when, status, text and the people mentioned, one row per comment. */
export function commentsAsCsv(store: CommentStore, describe: (target: CommentTarget) => string = defaultDescribe): string {
  const cell = (v: string): string => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = [["where", "kind", "author", "when", "status", "text", "mentions"]];
  for (const t of store.threads) {
    for (const m of t.messages) rows.push([describe(t.target), t.style, m.author, new Date(m.at).toISOString(), t.style === "note" ? "note" : t.resolvedAt ? "resolved" : "open", m.text, m.mentions.join("; ")]);
  }
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}
