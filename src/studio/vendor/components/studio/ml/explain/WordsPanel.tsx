"use client";
// Explain for a head on a text encoder. A table model is explained on the rows of a dataset; this one reads a single text, so the person types or picks one and
// sees which of its words moved the answer, by leaving each out in turn or by SHAP over the words (lib/ml/explain/words.ts). Nothing is saved: it is quick to make again.

import { useMemo, useRef, useState } from "react";
import { describeTextHead, explainTextOfModel } from "@/lib/ml/explain/textHead";
import { MAX_SHAP_WORDS, MAX_WORDS, shapReadings, splitWords, strongestWords, type WordExplanation } from "@/lib/ml/explain/words";
import { formatNumber } from "@/lib/ml/explain/answers";
import { HubButton, Segmented } from "../../datahub/ui/hub";
import type { ExplainData } from "@/lib/ml/explain/run";

const UP = "var(--viz-2)";
const DOWN = "var(--viz-1)";
const selectClass = "h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs";
const labelClass = "flex min-w-0 flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground";

const percent = (v: number): string => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)} pts`;
const chance = (v: number): string => `${(v * 100).toFixed(1)}%`;

/** How strongly a word is marked: its effect against the largest effect in the text, from 0 to 1. */
function strength(effect: number, largest: number): number {
  return largest > 0 ? Math.min(1, Math.abs(effect) / largest) : 0;
}

export function WordsPanel({ projectId, modelId, dataset }: { projectId: string; modelId: string; dataset: (ExplainData & { name?: string }) | null }) {
  const info = useMemo(() => {
    try {
      return { ok: true as const, ...describeTextHead(projectId, modelId) };
    } catch (err) {
      return { ok: false as const, message: err instanceof Error ? err.message : String(err) };
    }
  }, [projectId, modelId]);

  const [text, setText] = useState("");
  const [positive, setPositive] = useState("");
  const [method, setMethod] = useState<WordExplanation["method"]>("leave-one-out");
  // How long one reading of a text took on this computer, once one has run: what the estimate for SHAP is made from.
  const [secondsPerReading, setSecondsPerReading] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WordExplanation | null>(null);
  const cursor = useRef(0);
  const abort = useRef<AbortController | null>(null);

  if (!info.ok) return <p role="alert" className="text-[11px] text-hub-danger">{info.message}</p>;

  // A text from the open dataset: the column the head was tuned on, when this dataset has it.
  const column = info.inputColumn && dataset?.headers.includes(info.inputColumn) ? info.inputColumn : null;
  const pickSample = () => {
    if (!dataset || !column) return;
    const records = dataset.records;
    for (let step = 0; step < records.length; step++) {
      const at = (cursor.current + step) % records.length;
      const value = records[at]?.[column];
      const words = typeof value === "string" ? splitWords(value).length : 0;
      if (words >= 2 && words <= MAX_WORDS) {
        cursor.current = at + 1;
        setText(String(value));
        setResult(null);
        setError(null);
        return;
      }
    }
    setError(`No row of the open dataset has between 2 and ${MAX_WORDS} words in "${column}".`);
  };

  const run = async () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setError(null);
    setStatus("Starting…");
    const startedAt = performance.now();
    try {
      const out = await explainTextOfModel({ projectId, modelAssetId: modelId, text, method, positiveClass: positive || undefined, signal: controller.signal, onStatus: setStatus });
      // The first run also loads the encoder, so it overstates the time; a later run corrects it.
      setSecondsPerReading((performance.now() - startedAt) / 1000 / (method === "kernel-shap" ? shapReadings(out.words.length) : out.words.length + 1));
      setResult(out);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (abort.current === controller) {
        setBusy(false);
        setStatus("");
      }
    }
  };

  const words = splitWords(text).length;
  const limit = method === "kernel-shap" ? MAX_SHAP_WORDS : MAX_WORDS;
  const readings = method === "kernel-shap" ? shapReadings(Math.max(2, words)) : words + 1;

  return (
    <div className="max-w-3xl space-y-3">
      <p className="text-xs text-muted-foreground">
        This model reads one text through <strong>{info.encoder.modelId}</strong>, so it is explained a text at a time, by what happens to the answer when words are taken out of the text.
      </p>
      <Segmented<WordExplanation["method"]>
        size="sm"
        value={method}
        onChange={(next) => {
          setMethod(next);
          setResult(null);
          setError(null);
        }}
        options={[
          { value: "leave-one-out", label: "Leave one word out", title: "Each word is left out in turn: one reading per word, plus one" },
          { value: "kernel-shap", label: "SHAP over words", title: `Shares the answer between the words, over many variants of the text. Up to ${MAX_SHAP_WORDS} words.` },
        ]}
      />
      <label className={labelClass}>
        Text to explain
        <textarea
          className="min-h-24 w-full rounded-md border border-input bg-background p-2 text-sm normal-case tracking-normal text-foreground"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
          placeholder="Type or paste a sentence or two"
          aria-label="Text to explain"
        />
      </label>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        {info.classNames.length >= 2 && (
          <label className={`${labelClass} w-48`}>
            Explain the chance of
            <select className={selectClass} value={positive} onChange={(e) => setPositive(e.target.value)} aria-label="Class to explain">
              <option value="">the class it gives this text</option>
              {info.classNames.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
        <HubButton variant="gradient" size="sm" disabled={busy || words < 2 || words > limit} busy={busy} onClick={() => void run()}>
          Explain by word
        </HubButton>
        {busy && (
          <HubButton variant="danger" size="sm" onClick={() => abort.current?.abort()}>
            Stop
          </HubButton>
        )}
        {column && (
          <HubButton variant="outline" size="sm" disabled={busy} onClick={pickSample}>
            Use a text from the data
          </HubButton>
        )}
        <span className="pb-1 text-[10.5px] text-muted-foreground">
          {words} word{words === 1 ? "" : "s"}
          {words > limit ? ` · up to ${limit} are read at once` : words >= 2 ? ` · ${readings.toLocaleString()} readings of the text${method === "kernel-shap" && secondsPerReading ? `, about ${Math.max(1, Math.round(readings * secondsPerReading)).toLocaleString()} s` : ""}` : ""}
        </span>
      </div>
      {busy && (
        <p aria-live="polite" className="text-[10.5px] text-muted-foreground">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-hub-danger">
          {error}
        </p>
      )}
      {!result && !busy && !error && <p className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">Write or pick a text and press <strong>Explain by word</strong>. The first run loads the encoder, which is downloaded once.</p>}
      {result && <WordsResult result={result} />}
    </div>
  );
}

/** One text's explanation: the head's answer, the words marked by their effect, and the strongest of them. */
export function WordsResult({ result }: { result: WordExplanation }) {
  const number = result.output === "number";
  const moved = (v: number) => (number ? `${v >= 0 ? "+" : "−"}${formatNumber(Math.abs(v))}` : percent(v));
  const level = (v: number) => (number ? formatNumber(v) : chance(v));
  const largest = Math.max(0, ...result.words.map((w) => Math.abs(w.effect)));
  const top = strongestWords(result, 8).filter((w) => Math.abs(w.effect) >= (number ? largest * 0.001 : 0.0005) && w.effect !== 0);
  return (
    <div className="space-y-3" data-testid="word-explanation">
      <p className="text-sm">
        The head says <strong>{result.predicted}</strong>{number ? ". Effects below are changes in that number." : ` (${chance(Math.max(...result.probabilities))}).`}
        {!number && result.positiveClass !== result.predicted && (
          <>
            {" "}
            Effects below are on the chance of <strong>{result.positiveClass}</strong>, {level(result.prediction)}.
          </>
        )}
      </p>
      <p className="rounded-md border bg-card p-3 text-sm leading-7" aria-label="The text, each word marked by its effect">
        {result.words.map((w, i) => {
          const s = strength(w.effect, largest);
          return (
            <span key={`${w.start}-${i}`}>
              <span
                className="rounded-sm px-0.5"
                style={s > 0.02 ? { background: `color-mix(in srgb, ${w.effect > 0 ? UP : DOWN} ${Math.round(s * 70)}%, transparent)` } : undefined}
                title={`${w.word}: ${moved(w.effect)}`}
              >
                {w.word}
              </span>{" "}
            </span>
          );
        })}
      </p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-muted-foreground">
        <span>
          <span aria-hidden className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: UP }} />
          {number ? "raised the number" : `pushed toward ${result.positiveClass}`}
        </span>
        <span>
          <span aria-hidden className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: DOWN }} />
          {number ? "lowered it" : "pushed away from it"}
        </span>
      </div>
      {top.length > 0 ? (
        <ol className="space-y-1 text-xs" aria-label="Words that moved the answer most">
          {top.map((w) => (
            <li key={`${w.start}`} className="flex items-center gap-2">
              <span className="w-28 truncate text-right font-medium" title={w.word}>
                {w.word}
              </span>
              <span aria-hidden className="h-2 rounded-sm" style={{ width: `${Math.max(2, strength(w.effect, largest) * 100)}%`, maxWidth: "50%", background: w.effect > 0 ? UP : DOWN }} />
              <span className="tabular-nums text-muted-foreground">{moved(w.effect)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-xs text-muted-foreground">No single word moved the answer. It may rest on the text as a whole, or on words that matter only together.</p>
      )}
      <p className="text-[10.5px] leading-snug text-muted-foreground">
        {result.method === "kernel-shap"
          ? `SHAP over words: the effects add up to the answer (${level(result.prediction)}) less the answer for an empty text (${level(result.base ?? 0)}). Words that matter only together share the credit. With many words the values are an estimate from a sample of the combinations.`
          : "This is leave-one-out, not SHAP: the effects do not add up to the answer, and two words that matter only together (“not” and “good”) each show less than they should."}
      </p>
    </div>
  );
}
