// lib/governance/notifications.ts
// The notifications centre: one list of the things that want a person's attention — a comment that mentions them, a certification waiting for their decision (or decided), a pipeline that failed, a
// warning set on something they own — each with a title, a sentence, when, and where to go. Items are addressed to a person (or to everyone), are read once, and the same event does not appear
// twice. Run alerts to the desktop or a webhook keep working as they do; this is the place they, and the rest, are listed.
import { kvRead, kvWrite, serial } from "./kv";
import type { CommentStore } from "@/lib/collab/comments";
import type { AssetGovernance } from "./assets";

export type NotificationKind = "mention" | "run" | "certification" | "warning" | "export" | "other";

export interface AppNotification {
  id: string;
  at: number;
  kind: NotificationKind;
  title: string;
  body: string;
  /** Who it is for; everyone in the project when not set. */
  to?: string;
  /** Needs a look, as opposed to simply done. */
  attention?: boolean;
  /** Where to go: the view of the studio and what to open in it. */
  link?: { view: string; target?: Record<string, unknown> };
  /** The same event twice is shown once. */
  key?: string;
  /** When each person read it (by lower-case name): an item for everyone is read by each on their own. */
  readBy?: Record<string, number>;
}

export const isRead = (n: AppNotification, person: string): boolean => n.readBy?.[person.toLowerCase()] !== undefined;

export const MAX_NOTIFICATIONS = 500;
const keyOf = (projectId: string): string => `notifications:${projectId}`;
export const NOTIFICATIONS_EVENT = "studio:notifications";

export function added(list: readonly AppNotification[], item: AppNotification, limit = MAX_NOTIFICATIONS): AppNotification[] {
  if (item.key && list.some((n) => n.key === item.key)) return [...list];
  const next = [...list, item];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

const forPerson = (n: AppNotification, person: string): boolean => !n.to || n.to.toLowerCase() === person.toLowerCase();

/** The notifications for a person, newest first. */
export function forMe(list: readonly AppNotification[], person: string): AppNotification[] {
  return list.filter((n) => forPerson(n, person)).sort((a, b) => b.at - a.at);
}

export const unreadFor = (list: readonly AppNotification[], person: string): AppNotification[] => forMe(list, person).filter((n) => !isRead(n, person));

/** Marks one (by id) or all of a person's notifications read, for that person only. */
export function markedRead(list: readonly AppNotification[], person: string, now: number, id?: string): AppNotification[] {
  return list.map((n) => (!isRead(n, person) && forPerson(n, person) && (id === undefined || n.id === id) ? { ...n, readBy: { ...n.readBy, [person.toLowerCase()]: now } } : n));
}

// ── what raises one ───────────────────────────────────────────────────────────

/** Notifications for the comments that are new in `next` and mention someone other than their author. */
export function mentionNotifications(before: CommentStore, after: CommentStore, where: (thread: CommentStore["threads"][number]) => string, now: number, newId: () => string): AppNotification[] {
  const known = new Set(before.threads.flatMap((t) => t.messages.map((m) => m.id)));
  const out: AppNotification[] = [];
  for (const t of after.threads) {
    for (const m of t.messages) {
      if (known.has(m.id)) continue;
      for (const person of m.mentions) {
        if (person.toLowerCase() === m.author.toLowerCase()) continue;
        out.push({ id: newId(), at: now, kind: "mention", title: `${m.author} mentioned you`, body: `${where(t)}: ${m.text.length > 140 ? `${m.text.slice(0, 139)}…` : m.text}`, to: person, key: `mention:${m.id}:${person}`, link: { view: "visuals" } });
      }
    }
  }
  return out;
}

/** Notifications for a change in an asset's governance: a request for certification goes to the certifiers, a decision to the person who asked, a new warning to the owner. */
export function governanceNotifications(before: AssetGovernance, after: AssetGovernance, asset: { id: string; name: string }, certifiers: readonly string[], now: number, newId: () => string): AppNotification[] {
  const out: AppNotification[] = [];
  if (after.request?.status === "pending" && before.request?.at !== after.request.at) {
    const note = `${after.request.by} asked for “${asset.name}” to be certified${after.request.note ? `: ${after.request.note}` : ""}.`;
    const recipients = certifiers.filter((c) => c.toLowerCase() !== after.request!.by.toLowerCase());
    for (const to of recipients.length > 0 ? recipients : [undefined]) out.push({ id: newId(), at: now, kind: "certification", title: "Certification waiting", body: note, ...(to ? { to } : {}), attention: true, key: `cert-request:${asset.id}:${after.request.at}:${to ?? "all"}`, link: { view: "data" } });
  }
  const decided = before.request?.status === "pending" && (!after.request || after.request.status === "rejected");
  if (decided && before.request) {
    const approved = after.endorsement?.level === "certified";
    out.push({ id: newId(), at: now, kind: "certification", title: approved ? "Certified" : "Certification rejected", body: approved ? `“${asset.name}” was certified by ${after.endorsement!.by}.` : `“${asset.name}” was rejected by ${after.request?.decidedBy ?? "a certifier"}${after.request?.decisionNote ? `: ${after.request.decisionNote}` : ""}.`, to: before.request.by, attention: !approved, key: `cert-decision:${asset.id}:${before.request.at}`, link: { view: "data" } });
  }
  const known = new Set((before.warnings ?? []).map((w) => w.id));
  for (const w of after.warnings ?? []) {
    if (known.has(w.id) || !after.owner || after.owner.toLowerCase() === w.setBy.toLowerCase()) continue;
    out.push({ id: newId(), at: now, kind: "warning", title: `Warning on ${asset.name}`, body: `${w.setBy} marked it ${w.kind === "custom" ? "with a note" : w.kind}: ${w.note}`, to: after.owner, attention: true, key: `warning:${w.id}`, link: { view: "data" } });
  }
  return out;
}

// ── keeping them ──────────────────────────────────────────────────────────────

const newId = (): string => globalThis.crypto?.randomUUID?.() ?? `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const loadNotifications = (projectId: string): Promise<AppNotification[]> => kvRead<AppNotification[]>(keyOf(projectId), []);

/** Adds notifications to the project's list. Never throws. */
export type NewNotification = Omit<AppNotification, "id" | "at"> & Partial<Pick<AppNotification, "id" | "at">>;
export function notify(projectId: string | null | undefined, items: readonly NewNotification[]): Promise<void> {
  if (!projectId || items.length === 0) return Promise.resolve();
  return serial(keyOf(projectId), async () => {
    let list = await loadNotifications(projectId);
    for (const item of items) list = added(list, { ...item, id: item.id ?? newId(), at: item.at ?? Date.now() });
    await kvWrite(keyOf(projectId), list);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(NOTIFICATIONS_EVENT, { detail: { projectId } }));
  }).catch(() => {});
}

export function markStoredRead(projectId: string, person: string, id?: string): Promise<void> {
  return serial(keyOf(projectId), async () => {
    await kvWrite(keyOf(projectId), markedRead(await loadNotifications(projectId), person, Date.now(), id));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(NOTIFICATIONS_EVENT, { detail: { projectId } }));
  }).catch(() => {});
}
