"use client";

// "Tell the canvas…": a line of text that edits the model. It reads the text with the canvas's own grammar (lib/ai/canvas/commands.ts), so it works with AI off and sends
// nothing anywhere, shows what the edit WOULD do (canvasProposal.ts), and changes the canvas only when Apply is pressed: one undoable edit. Anything it does not fully
// understand it says so, rather than doing part of it, unless the person has connected a model on their own computer (Settings → AI → Offline AI): then the request goes to
// that model, from the browser, and what it answers is checked and shown the same way (localCopilot.ts).

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check, CornerDownLeft, Sparkles, X } from "lucide-react";
import { parseCanvasCommand, type CanvasLayer } from "@/lib/ai/canvas/commands";
import { browserCommandSchema } from "@/lib/ai/canvas/modelCommands";
import { BROWSER_MODEL, browserModelOn, chatInBrowser, subscribeBrowserModel } from "@/lib/ai/local/browserModel";
import { canvasVocabulary } from "@/lib/ai/canvas/vocabulary";
import { cn } from "@/lib/utils";
import { useLocalModelName, useLocalModelOrigin } from "../ai/useLocalModel";
import { HubButton } from "../datahub/ui/hub";
import { describeCanvas } from "./canvasDescribe";
import { explainCanvas } from "./canvasExplain";
import type { XrayFinding } from "@/lib/xray/rules";
import { proposeCommands, type Proposal } from "./canvasProposal";
import { askLocalModel, type LocalCopilotResult } from "./localCopilot";
import { isAnnotation, layerNames } from "./nodeMeta";
import { inferGraphShapes, shapeContextFor } from "./shapes";
import type { ModelGraph, SharedDataset, TrainingSettings } from "./types";
import { Floating, MOD_KEY } from "./ui";
import { validateGraph } from "./validation";

const VOCABULARY = canvasVocabulary();

interface Submitted {
  text: string;
  /** Answers to "which Dense?": the kind of layer, and the layer chosen. */
  resolved: Record<string, string>;
}

/** The request that went to the model on this computer, and what came back. */
type ModelRun = { text: string; model: string; status: "thinking" } | { text: string; model: string; status: "done"; result: LocalCopilotResult };

interface Props {
  graph: ModelGraph;
  selected: string[];
  dataset: SharedDataset | null;
  training: Pick<TrainingSettings, "epochs" | "batchSize" | "seed">;
  disabled: boolean;
  disabledReason?: string | null;
  /** Commits a proposal; false when the canvas is no longer the one it was made from. */
  onApply: (proposal: Proposal) => boolean;
  /** Told of the proposal on show (or null), so the canvas can draw what it would leave. */
  onPreview?: (proposal: Proposal | null) => void;
  /** What the last run stopped with, and what its X-ray found: questions about them are answered from these. */
  lastRunError?: string | null;
  xray?: readonly XrayFinding[];
}

/** A few requests that fit the model on the canvas, for someone who has not used the bar. */
function examples(graph: ModelGraph): string[] {
  const names = layerNames(graph.nodes);
  const nameOfType = (type: string, last = false): string | null => {
    const found = graph.nodes.filter((n) => n.type === type);
    const node = last ? found[found.length - 1] : found[0];
    return node ? (names.get(node.id) ?? null) : null;
  };
  const out: string[] = [];
  const dense = nameOfType("dense");
  if (dense) out.push(`add dropout 0.3 after ${dense}`);
  const pool = nameOfType("max_pool2d") ?? nameOfType("conv2d");
  if (pool) out.push(`add a conv block with 64 filters after ${pool}`);
  if (dense) out.push(`set ${dense} to 256 units`);
  out.push("train for 20 epochs");
  return out.slice(0, 3);
}

export function CanvasCommandBar({ graph, selected, dataset, training, disabled, disabledReason, onApply, onPreview, lastRunError = null, xray }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [focused, setFocused] = useState(false);
  const [stale, setStale] = useState(false);
  const [modelRun, setModelRun] = useState<ModelRun | null>(null);
  const modelAbort = useRef<AbortController | null>(null);
  const localOrigin = useLocalModelOrigin();
  const localName = useLocalModelName();
  const inBrowser = useSyncExternalStore(subscribeBrowserModel, browserModelOn, () => false);
  // A server on this computer is used when there is one; otherwise the model in the browser, when it is turned on.
  const local = useMemo(() => (localOrigin && localName ? { origin: localOrigin, model: localName, browser: false } : inBrowser ? { origin: "", model: BROWSER_MODEL.label, browser: true } : null), [localOrigin, localName, inBrowser]);

  const layers = useMemo<CanvasLayer[]>(() => {
    const names = layerNames(graph.nodes);
    return graph.nodes.filter((n) => !isAnnotation(n.type)).map((n) => ({ id: n.id, name: names.get(n.id) ?? n.type, type: n.type }));
  }, [graph]);
  const selectedId = selected.length === 1 ? selected[0] : null;
  const selectedName = selectedId ? (layers.find((l) => l.id === selectedId)?.name ?? null) : null;

  // What the model on this computer proposed for the request on show, as commands: the proposal is made again from them below, on the canvas as it is by then.
  const modelCommands = modelRun?.status === "done" && modelRun.result.status === "proposal" && modelRun.text === submitted?.text ? modelRun.result.commands : null;

  // The answer is worked out again whenever the canvas changes under it, so what Apply commits is always the proposal for the canvas as it is now.
  const answer = useMemo(() => {
    if (!submitted) return null;
    const parsed = parseCanvasCommand(submitted.text, { layers, vocabulary: VOCABULARY, selectedId, resolved: submitted.resolved });
    if (parsed.status === "command") return { parsed, outcome: proposeCommands(graph, parsed.commands, { dataset, training }), source: "typed" as const };
    if (parsed.status === "none" && modelCommands) return { parsed, outcome: proposeCommands(graph, modelCommands, { dataset, training }), source: "model" as const };
    return { parsed, outcome: null, source: "typed" as const };
  }, [submitted, layers, selectedId, graph, dataset, training, modelCommands]);

  // A question about the canvas ("what is wrong?", "explain Dense 1", "why is it slow?") is answered from DLWAY's own checks, with no model: builder.explain (M12 §4.5, layer 4).
  const explain = useCallback(
    (request: string) => {
      const report = inferGraphShapes(graph, shapeContextFor(dataset, graph.nodes));
      return explainCanvas(request, { graph, report, problems: validateGraph(graph, dataset, {}, report), selected, lastRunError, xray });
    },
    [graph, dataset, selected, lastRunError, xray],
  );
  const explanation = useMemo(() => (submitted ? explain(submitted.text) : null), [submitted, explain]);

  useEffect(() => () => modelAbort.current?.abort(), []);

  // Ctrl/⌘ J from anywhere in the Model Builder.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "j") return;
      const field = input.current;
      // This view stays mounted while another is shown.
      if (!field || field.offsetParent === null || field.disabled) return;
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      event.preventDefault();
      field.focus();
      field.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const discard = useCallback(() => {
    modelAbort.current?.abort();
    setSubmitted(null);
    setModelRun(null);
    setStale(false);
  }, []);

  const apply = useCallback(
    (proposal: Proposal) => {
      if (onApply(proposal)) {
        setText("");
        discard();
      } else {
        setStale(true);
      }
    },
    [discard, onApply],
  );

  const submit = useCallback(() => {
    const clean = text.trim();
    if (!clean) return;
    // Enter again on a request that has a good proposal is "yes, apply it".
    if (submitted && submitted.text === clean && answer?.outcome?.ok) {
      apply(answer.outcome.proposal);
      return;
    }
    setStale(false);
    modelAbort.current?.abort();
    setModelRun(null);
    setSubmitted({ text: clean, resolved: {} });
    // A question DLWAY's own checks can answer needs no model.
    if (explain(clean)) return;
    // What the grammar does not read goes to the model on this computer, when there is one. The canvas is described to it as text, and nothing else leaves the page.
    const parsed = parseCanvasCommand(clean, { layers, vocabulary: VOCABULARY, selectedId });
    if (parsed.status === "none" && local) {
      const controller = new AbortController();
      modelAbort.current = controller;
      setModelRun({ text: clean, model: local.model, status: "thinking" });
      const report = inferGraphShapes(graph, shapeContextFor(dataset, graph.nodes));
      const canvasText = describeCanvas({ graph, report, problems: validateGraph(graph, dataset, {}, report), training, dataset });
      askLocalModel({
        origin: local.origin, model: local.model, request: clean, graph, layers, vocabulary: VOCABULARY, canvasText, context: { dataset, training }, signal: controller.signal,
        ...(local.browser ? { schema: browserCommandSchema(layers, VOCABULARY), chat: (request) => chatInBrowser(request, { signal: controller.signal }) } : null),
      })
        .catch((): LocalCopilotResult => ({ status: "failed", reason: "Something went wrong while asking the model." }))
        .then((result) => {
          if (!controller.signal.aborted) setModelRun({ text: clean, model: local.model, status: "done", result });
        });
    }
  }, [answer, apply, dataset, explain, graph, layers, local, selectedId, submitted, text, training]);

  const proposal = !explanation && answer?.outcome?.ok ? answer.outcome.proposal : null;
  // The canvas draws the proposal while it is waiting, and goes back to the real graph the moment it is applied, discarded or replaced.
  useEffect(() => {
    onPreview?.(proposal);
    return () => onPreview?.(null);
  }, [proposal, onPreview]);
  const run = modelRun && submitted && modelRun.text === submitted.text ? modelRun : null;
  const ask = answer?.parsed.status === "ask" ? answer.parsed : null;
  const showExamples = focused && !submitted && text.trim() === "";

  return (
    <Floating className="pointer-events-auto w-full">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="flex items-center gap-2 px-2.5 py-1.5"
      >
        <Sparkles aria-hidden className="h-3.5 w-3.5 shrink-0 text-primary" />
        <input
          ref={input}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (submitted && event.target.value.trim() !== submitted.text) setSubmitted(null);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              discard();
              setText("");
              input.current?.blur();
            }
          }}
          disabled={disabled}
          placeholder={disabled ? (disabledReason ?? "The canvas cannot be edited now") : "Tell the canvas what to change, or ask about it…"}
          aria-label="Tell the canvas what to change"
          spellCheck={false}
          autoComplete="off"
          title="Reads add, insert, remove, set, connect, rename and training requests, and answers questions about the model from DLWAY's own checks, on this computer. Nothing is sent anywhere."
          className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed"
        />
        {text.trim() ? (
          <button type="submit" aria-label="Preview the change" title="Preview the change (Enter)" className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground">
            <CornerDownLeft className="h-3.5 w-3.5" />
          </button>
        ) : (
          <kbd className="shrink-0 rounded border border-border px-1 font-mono text-[10px] text-muted-foreground">{MOD_KEY} J</kbd>
        )}
      </form>

      {selectedName && !submitted && (
        <p className="border-t border-border/60 px-3 py-1.5 font-mono text-[10.5px] text-muted-foreground">
          Selected: <span className="text-foreground">{selectedName}</span> · say “it” to mean this layer
        </p>
      )}

      {showExamples && (
        <ul className="border-t border-border/60 px-1.5 py-1" aria-label="Examples">
          {examples(graph).map((example) => (
            <li key={example}>
              {/* The input keeps focus: mouse down would blur it and unmount this list before the click. */}
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setText(example);
                  input.current?.focus();
                }}
                className="w-full rounded-md px-2 py-1 text-left text-[11.5px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
              >
                {example}
              </button>
            </li>
          ))}
        </ul>
      )}

      {explanation && (
        <div className="space-y-1.5 border-t border-border/60 px-3 py-2.5 text-[12px]" role="status" aria-live="polite" aria-label="Answer from DLWAY's checks">
          <p className="font-semibold text-foreground">{explanation.title}</p>
          <p className="text-foreground">{explanation.text}</p>
          {explanation.evidence.length > 0 && (
            <ul className="space-y-0.5 border-l-2 border-border pl-2 font-mono text-[10.5px] text-muted-foreground" aria-label="What the checks found">
              {explanation.evidence.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-muted-foreground">From DLWAY&apos;s own checks, not a model&apos;s words. Nothing was changed.</p>
        </div>
      )}

      {answer && !explanation && (
        <div className="border-t border-border/60 px-3 py-2.5 text-[12px]" role="status" aria-live="polite">
          {answer.parsed.status === "none" && !run && (
            <p className="text-muted-foreground">
              This bar reads <strong className="font-semibold text-foreground">add, insert, remove, set, connect, disconnect, rename</strong> and training settings, for example “add a conv block with 64 filters after MaxPool2D 1”.{" "}
              {local ? "" : "To have a model read anything else, connect one on this computer, or turn on the experimental model in this browser, in Settings → AI → Offline AI. For anything else, ask the Studio Agent."}
            </p>
          )}

          {answer.parsed.status === "none" && run?.status === "thinking" && (
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
              <span>
                Asking <strong className="font-semibold text-foreground">{run.model}</strong> {local?.browser ? "in this browser (experimental; the first load takes a while)" : "on this computer"}…
              </span>
              <HubButton size="sm" variant="outline" onClick={discard}>
                Stop
              </HubButton>
            </div>
          )}

          {answer.parsed.status === "none" && run?.status === "done" && run.result.status === "reply" && (
            <div className="space-y-1">
              <p className="text-foreground">
                <span className="font-semibold">{run.model} says: </span>
                {run.result.text}
              </p>
              <p className="text-[11px] text-muted-foreground">A model&apos;s words, not DLWAY&apos;s. Check them against the Problems tab. Nothing was changed.</p>
            </div>
          )}

          {answer.parsed.status === "none" && run?.status === "done" && run.result.status === "failed" && <p className="text-hub-danger">{run.result.reason}</p>}

          {answer.parsed.status === "refuse" && <p className="text-hub-danger">{answer.parsed.reason}</p>}

          {ask && (
            <div className="space-y-2">
              <p className="text-foreground">{ask.question}</p>
              {ask.kind && submitted && (
                <div className="flex flex-wrap gap-1.5">
                  {ask.candidates.map((candidate) => {
                    const layer = layers.find((l) => l.name === candidate);
                    const kind = ask.kind;
                    if (!layer || !kind) return null;
                    return (
                      <HubButton key={candidate} size="sm" variant="outline" onClick={() => setSubmitted({ ...submitted, resolved: { ...submitted.resolved, [kind]: layer.id } })}>
                        {candidate}
                      </HubButton>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {answer.outcome && !answer.outcome.ok && (
            <p className="text-hub-danger">
              <span className="font-semibold">Not proposed. </span>
              {answer.outcome.reason}
            </p>
          )}

          {proposal && (
            <div className="space-y-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                {answer.source === "model" && run ? `${run.model} proposes. This would` : "This would"}
              </p>
              <ul className="space-y-0.5">
                {proposal.lines.map((line) => (
                  <li key={line} className="flex gap-1.5 text-foreground">
                    <span aria-hidden className="text-primary">
                      ·
                    </span>
                    {line}
                  </li>
                ))}
              </ul>
              {proposal.warnings.length > 0 && (
                <ul className="space-y-0.5 text-hub-warn">
                  {proposal.warnings.map((warning) => (
                    <li key={warning}>Warning: {warning}</li>
                  ))}
                </ul>
              )}
              {proposal.fixed > 0 && <p className="text-hub-success">Clears {proposal.fixed === 1 ? "a problem" : `${proposal.fixed} problems`} the model has now.</p>}
              {stale && <p className="text-hub-warn">The canvas changed while this was open. Press Enter to ask again.</p>}
              <div className="flex items-center gap-1.5 pt-0.5">
                <HubButton size="sm" variant="solid" onClick={() => apply(proposal)} className={cn(stale && "opacity-60")}>
                  <Check className="h-3 w-3" />
                  Apply
                </HubButton>
                <HubButton size="sm" variant="outline" onClick={discard}>
                  <X className="h-3 w-3" />
                  Discard
                </HubButton>
                <span className="ml-auto font-mono text-[10px] text-muted-foreground">{proposal.training && !proposal.added.length && proposal.graph === proposal.before ? "Training settings" : `One undo step (${MOD_KEY} Z)`}</span>
              </div>
            </div>
          )}
        </div>
      )}
    </Floating>
  );
}
