// dashboard/qa/QaBox.tsx
// The question box: a question typed in words, the answer under it with its numbers linked to the query that made them, how each word was read, the SQL, the words it did not know (with the
// fields they are close to), questions to try, and a place to teach it a word. Used in a popover of the toolbar and as a box on the page itself.
import { useState } from "react";
import { Lightbulb, MessageCircleQuestion, Plus, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { QaOutcome } from "./session";

export interface QaHost {
  /** Asks a question of the data; null when there is no data to ask. */
  ask: (question: string) => QaOutcome | null;
  suggestions: string[];
  /** Why the box is switched off (Settings), when it is. */
  disabledReason?: string | null;
  /** Adds the answer to the page as a visual. */
  onAddVisual?: (outcome: QaOutcome) => void;
  /** Builds a page from a description. */
  onBuildPage?: (description: string) => void;
  /** Teaches a word; returns what is wrong with the meaning, or null when it was taken. */
  onTeach?: (phrase: string, meaning: string) => string | null;
  /** Names a question could use for the fields, and the way to take one. */
  synonymOffers?: Record<string, string[]>;
  onAddSynonym?: (fieldId: string, synonym: string) => void;
  fieldNames?: Record<string, string>;
}

const input = "h-7 w-full rounded border border-studio-border bg-studio-bg px-2 text-xs";

/** The answer's text cut into plain text and the numbers that are cited, in order. */
export function answerParts(text: string, citations: { text: string }[]): { text: string; cite: number | null }[] {
  const parts: { text: string; cite: number | null }[] = [];
  let at = 0;
  citations.forEach((c, i) => {
    const found = text.indexOf(c.text, at);
    if (found < 0) return;
    if (found > at) parts.push({ text: text.slice(at, found), cite: null });
    parts.push({ text: c.text, cite: i });
    at = found + c.text.length;
  });
  if (at < text.length) parts.push({ text: text.slice(at), cite: null });
  return parts;
}

export function QaBox({ host, compact = false }: { host: QaHost; compact?: boolean }) {
  const [question, setQuestion] = useState("");
  const [outcome, setOutcome] = useState<QaOutcome | null>(null);
  const [cited, setCited] = useState<number | null>(null);
  const [phrase, setPhrase] = useState("");
  const [meaning, setMeaning] = useState("");
  const [teachError, setTeachError] = useState<string | null>(null);
  const [taught, setTaught] = useState(false);
  const run = (q: string) => {
    setQuestion(q);
    setCited(null);
    setOutcome(q.trim() ? host.ask(q) : null);
  };
  if (host.disabledReason) return <div className="p-2 text-[11px] text-muted-foreground" data-qa="off">{host.disabledReason}</div>;
  const answer = outcome?.answer;
  return (
    <div className={`flex h-full flex-col gap-2 overflow-auto ${compact ? "" : "p-2"}`} data-qa="box">
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); run(question); }}>
        <input className={input} aria-label="Ask a question" placeholder="Ask in words: total sales by region" value={question} onChange={(e) => setQuestion(e.target.value)} />
        <Button type="submit" size="sm" className="gap-1"><MessageCircleQuestion className="h-3.5 w-3.5" /> Ask</Button>
      </form>
      {!outcome && host.suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="Questions to try">
          {host.suggestions.map((s) => (
            <button key={s} className="rounded-full border border-studio-border px-2 py-0.5 text-[10px] text-muted-foreground hover:border-primary hover:text-primary" onClick={() => run(s)}>{s}</button>
          ))}
        </div>
      )}
      {outcome && !outcome.parse.ok && (
        <div className="rounded border border-amber-500/40 bg-amber-500/5 p-2 text-[11px]" role="status">
          <div>{outcome.parse.reason}</div>
          {outcome.parse.unresolved.length > 0 && <div className="mt-1 text-muted-foreground">I did not know: {outcome.parse.unresolved.join(", ")}</div>}
          {outcome.parse.didYouMean.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1">Did you mean {outcome.parse.didYouMean.map((n) => <button key={n} className="rounded border border-studio-border px-1.5 text-[10px] hover:border-primary" onClick={() => run(`${question} ${n}`)}>{n}</button>)}</div>
          )}
        </div>
      )}
      {answer && outcome?.query && (
        <div className="space-y-1.5 text-xs">
          <p data-qa="answer">
            {answerParts(answer.text, answer.citations).map((p, i) =>
              p.cite === null ? <span key={i}>{p.text}</span> : (
                <button key={i} className={`rounded px-0.5 font-semibold underline decoration-dotted ${cited === p.cite ? "bg-primary/15" : ""}`} data-cite={p.cite} aria-label={`Where ${p.text} comes from`} onClick={() => setCited(cited === p.cite ? null : p.cite)}>{p.text}</button>
              ))}
          </p>
          {cited !== null && answer.citations[cited] && (
            <div className="rounded bg-muted/40 p-1.5 text-[10px]" data-qa="citation">
              {answer.citations[cited].text} is {answer.citations[cited].measure}{answer.citations[cited].keys.length > 0 ? ` for ${answer.citations[cited].keys.join(" / ")}` : " over all the rows that match"}, from this query:
              <pre className="mt-1 overflow-auto whitespace-pre-wrap">{answer.query}</pre>
            </div>
          )}
          {outcome.query.unresolved.length > 0 && (
            <div className="text-[10px] text-amber-600" role="status">
              I did not know: {outcome.query.unresolved.join(", ")}.{outcome.query.didYouMean.length > 0 ? ` Did you mean ${outcome.query.didYouMean.join(", ")}?` : ""}
            </div>
          )}
          <details className="text-[10px] text-muted-foreground">
            <summary className="cursor-pointer">How I read it</summary>
            <ul className="mt-1 list-disc pl-4">{outcome.query.understood.map((u, i) => <li key={i}>{u.phrase ? <><b>{u.phrase}</b> → </> : null}{u.meaning}</li>)}</ul>
          </details>
          <details className="text-[10px] text-muted-foreground">
            <summary className="cursor-pointer">Show the query</summary>
            <pre className="mt-1 overflow-auto rounded bg-muted/40 p-1.5" data-qa="sql">{outcome.sql}</pre>
          </details>
          <div className="flex gap-1.5">
            {host.onAddVisual && <Button size="sm" variant="outline" className="h-6 gap-1 text-[11px]" onClick={() => host.onAddVisual!(outcome)}><Plus className="h-3 w-3" /> Add to page</Button>}
            {host.onBuildPage && <Button size="sm" variant="outline" className="h-6 gap-1 text-[11px]" onClick={() => host.onBuildPage!(question)}><Table2 className="h-3 w-3" /> Build a page</Button>}
          </div>
        </div>
      )}
      {!compact && host.onTeach && (
        <details className="text-[10px] text-muted-foreground">
          <summary className="cursor-pointer">Teach a word</summary>
          <form className="mt-1 space-y-1" onSubmit={(e) => { e.preventDefault(); const err = host.onTeach!(phrase, meaning); setTeachError(err); setTaught(err === null); }}>
            <input className={input} aria-label="Word" placeholder="big orders" value={phrase} onChange={(e) => { setPhrase(e.target.value); setTaught(false); }} />
            <input className={input} aria-label="Means" placeholder="qty > 20" value={meaning} onChange={(e) => { setMeaning(e.target.value); setTaught(false); }} />
            <Button type="submit" size="sm" variant="outline" className="h-6 text-[11px]">Teach</Button>
            {teachError && <div className="text-red-500" role="alert">{teachError}</div>}
            {taught && <div className="text-primary">Taught: “{phrase}” means {meaning}.</div>}
          </form>
        </details>
      )}
      {!compact && host.synonymOffers && Object.keys(host.synonymOffers).length > 0 && (
        <details className="text-[10px] text-muted-foreground">
          <summary className="flex cursor-pointer items-center gap-1"><Lightbulb className="h-3 w-3" /> Other names for the fields</summary>
          <ul className="mt-1 space-y-1">
            {Object.entries(host.synonymOffers).slice(0, 8).map(([id, names]) => (
              <li key={id}><b>{host.fieldNames?.[id] ?? id}</b>: {names.slice(0, 5).map((n) => <button key={n} className="mr-1 rounded border border-studio-border px-1.5 hover:border-primary" onClick={() => host.onAddSynonym?.(id, n)}>+ {n}</button>)}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
