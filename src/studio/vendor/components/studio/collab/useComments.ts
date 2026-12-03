// collab/useComments.ts
// The comments of the open project, kept current as they change, with the name the person goes by.
import { useCallback, useEffect, useState } from "react";
import { getProfile } from "@/lib/account-store";
import { loadComments, saveComments, type CommentStore } from "@/lib/collab/comments";
import { recordActivity } from "@/lib/governance/activity";
import { mentionNotifications, notify } from "@/lib/governance/notifications";
import { getActiveProjectId, subscribeProject } from "@/lib/project-store";

export function useComments(): { store: CommentStore; update: (change: (store: CommentStore) => CommentStore) => void; me: string } {
  const [store, setStore] = useState<CommentStore>(() => loadComments());
  useEffect(() => subscribeProject(() => setStore(loadComments())), []);
  const update = useCallback((change: (current: CommentStore) => CommentStore) => {
    const projectId = getActiveProjectId();
    const before = loadComments(projectId ?? undefined);
    const next = change(before);
    saveComments(next);
    setStore(next);
    // new comments are in the activity log, and the people they mention hear of them
    const known = new Set(before.threads.flatMap((t) => t.messages.map((m) => m.id)));
    for (const t of next.threads) for (const m of t.messages) if (!known.has(m.id)) void recordActivity(projectId, { kind: "comment", action: `Commented: ${m.text.length > 80 ? `${m.text.slice(0, 79)}…` : m.text}`, target: t.target.kind, by: m.author, at: m.at });
    const unique = () => globalThis.crypto?.randomUUID?.() ?? `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    void notify(projectId, mentionNotifications(before, next, (t) => (t.target.kind === "cell" ? `${t.target.dataset} / ${t.target.column}` : t.target.kind === "visual" ? "a visual" : t.target.kind === "page" ? "a dashboard page" : "a dataset"), Date.now(), unique));
  }, []);
  let me = "You";
  try {
    me = getProfile().name?.trim() || "You";
  } catch {
    me = "You";
  }
  return { store, update, me };
}
