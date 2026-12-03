// collab/CommentThreadsView.tsx
// The comments on one place (a cell, a visual, a page): the threads with their replies, a box to write a comment or a note, @mentions of the people in the project, resolve and delete.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addThread, deleteMessage, knownPeople, reply, setResolved, threadsOn, unknownMentions, type CommentTarget } from "@/lib/collab/comments";
import { useComments } from "./useComments";

const newId = (): string => globalThis.crypto.randomUUID();
const when = (at: number): string => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

interface CommentThreadsViewProps {
  target: CommentTarget;
  /** Offer a note (one text, no replies) besides a comment thread: for a cell. */
  allowNote?: boolean;
}

export function CommentThreadsView({ target, allowNote = false }: CommentThreadsViewProps) {
  const { store, update, me } = useComments();
  const threads = threadsOn(store, target);
  const people = knownPeople(store);
  const [text, setText] = useState("");
  const [asNote, setAsNote] = useState(false);
  const [replyText, setReplyText] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const unknown = unknownMentions(text, [...people, me]);

  const guard = (run: () => void) => {
    try {
      run();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="space-y-2 text-xs" aria-label="Comments">
      {threads.length === 0 && <p className="text-muted-foreground">No comments here yet.</p>}
      {threads.map((t) => (
        <div key={t.id} className={`rounded border p-2 ${t.resolvedAt ? "border-border/40 opacity-70" : "border-border/70"}`}>
          <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wide text-muted-foreground">
            <span>{t.style === "note" ? "Note" : t.resolvedAt ? `Resolved by ${t.resolvedBy}` : "Comment"}</span>
            {t.style === "thread" && (
              <button className="hover:text-foreground" onClick={() => guard(() => update((s) => setResolved(s, t.id, t.resolvedAt ? null : me, Date.now())))}>
                {t.resolvedAt ? "Reopen" : "Resolve"}
              </button>
            )}
          </div>
          {t.messages.map((m) => (
            <div key={m.id} className="mb-1.5">
              <p className="font-medium">
                {m.author} <span className="font-normal text-muted-foreground">{when(m.at)}{m.editedAt ? " (edited)" : ""}</span>
              </p>
              <p className="whitespace-pre-wrap">{m.text}</p>
              {m.author === me && (
                <button className="text-[10px] text-muted-foreground hover:text-destructive" onClick={() => guard(() => update((s) => deleteMessage(s, t.id, m.id)))}>
                  Delete
                </button>
              )}
            </div>
          ))}
          {t.style === "thread" && (
            <div className="flex gap-1">
              <Input className="h-7 text-xs" placeholder="Reply" aria-label="Reply" value={replyText[t.id] ?? ""} onChange={(e) => setReplyText((r) => ({ ...r, [t.id]: e.target.value }))} />
              <Button size="sm" className="h-7 px-2 text-[10px]" disabled={(replyText[t.id] ?? "").trim() === ""} onClick={() => guard(() => { update((s) => reply(s, t.id, me, replyText[t.id] ?? "", Date.now(), newId)); setReplyText((r) => ({ ...r, [t.id]: "" })); })}>
                Reply
              </Button>
            </div>
          )}
        </div>
      ))}
      <div className="space-y-1">
        <textarea className="w-full rounded border border-border/70 bg-transparent px-2 py-1 text-xs" rows={2} aria-label="New comment" placeholder={people.length > 0 ? `Write a comment, @${people[0]} to mention` : "Write a comment"} value={text} onChange={(e) => setText(e.target.value)} />
        {people.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {people.map((p) => (
              <button key={p} className="rounded bg-muted px-1.5 py-0.5 text-[10px] hover:bg-muted/70" onClick={() => setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}@${p} `)}>
                @{p}
              </button>
            ))}
          </div>
        )}
        {unknown.length > 0 && (
          <p className="text-[10px] text-amber-600">
            Nobody in the project is called {unknown.map((u) => `@${u}`).join(", ")}.{" "}
            {unknown.map((u) => (
              <button key={u} className="underline" onClick={() => update((s) => ({ ...s, people: [...new Set([...s.people, u])] }))}>
                Add {u}
              </button>
            ))}
          </p>
        )}
        <div className="flex items-center justify-between">
          {allowNote ? (
            <label className="flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" checked={asNote} onChange={(e) => setAsNote(e.target.checked)} /> A note (one text, no replies)
            </label>
          ) : (
            <span />
          )}
          <Button size="sm" className="h-7 px-2 text-[10px]" disabled={text.trim() === ""} onClick={() => guard(() => { update((s) => addThread(s, { target, author: me, text, style: asNote ? "note" : "thread" }, Date.now(), newId)); setText(""); })}>
            {asNote ? "Add note" : "Comment"}
          </Button>
        </div>
        {error && <p className="text-[11px] text-destructive">{error}</p>}
      </div>
    </div>
  );
}
