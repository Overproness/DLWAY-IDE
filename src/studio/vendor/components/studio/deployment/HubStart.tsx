"use client";

// A Hugging Face model, from the start screen: find one that transformers.js can run, read what the Hub says about it before choosing (whether it runs in a browser, the precisions it
// comes in and their sizes, the licence, whether it is gated), and set up the page for it. Nothing is downloaded here: the model is only looked up.

import { useRef, useState } from "react";
import { Loader2, Lock, Search } from "lucide-react";
import { formatBytes } from "@/lib/deploy/card";
import { DTYPE_LABEL, downloadBytes, modelIdFrom, recommendedDtypes, suggestedTask, taskProblem, type HubFacts } from "@/lib/deploy/hub/facts";
import { searchRunnableModels, STARTER_MODELS, type RunnableModel } from "@/lib/deploy/hub/search";
import { startingSource } from "@/lib/deploy/hub/start";
import { HUB_TASKS, hubTask, type HubTaskId } from "@/lib/deploy/hub/tasks";
import { Callout, FieldLabel, HubButton, Tag } from "../datahub/ui/hub";
import { Card, SectionHeader, SelectField, TextInput } from "../research/kit";
import type { DeploymentController } from "./useDeployment";
import { useHubFacts } from "./useHub";

const compact = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n));

/** One model, read from the Hub: what a person needs to know before choosing it. */
function Chosen({ controller, modelId, onClose }: { controller: DeploymentController; modelId: string; onClose: () => void }) {
  const state = useHubFacts(modelId);
  const { facts, error, loading } = state;
  const suggestion = facts ? suggestedTask(facts) : null;
  const [picked, setPicked] = useState<HubTaskId | null>(null);
  const taskId = picked ?? suggestion?.id ?? null;
  const task = hubTask(taskId);
  const problem = facts ? taskProblem(facts) : null;
  const recommended = facts && task ? recommendedDtypes(facts, task) : null;

  const set = (facts: HubFacts | null) => {
    if (!task) return;
    controller.deployHub(startingSource(modelId, task.id, facts));
  };

  return (
    <Card className="space-y-4 p-4" tone="accent">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold tracking-tight text-foreground">{modelId}</h3>
        <a href={`https://huggingface.co/${modelId}`} target="_blank" rel="noopener noreferrer" className="text-[12px] text-primary underline-offset-2 hover:underline">
          Open on Hugging Face ↗
        </a>
        <HubButton size="sm" variant="text" onClick={onClose}>
          Choose another
        </HubButton>
      </div>

      {loading && (
        <p className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Asking Hugging Face about it…
        </p>
      )}
      {error && !facts && <Callout tone="warn">{error}</Callout>}

      {facts && (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag tone={facts.runs.ok ? "success" : "danger"} filled mono={false}>
              {facts.runs.ok ? "Runs in a browser" : "Cannot run in a browser"}
            </Tag>
            {facts.gated !== false && (
              <Tag tone="warn" filled mono={false}>
                <Lock className="h-3 w-3" /> Gated
              </Tag>
            )}
            {facts.private && (
              <Tag tone="warn" filled mono={false}>
                Private
              </Tag>
            )}
            <Tag mono={false}>{facts.license ? `Licence: ${facts.license}` : "No licence stated"}</Tag>
            {facts.pipelineTag && <Tag mono={false}>{facts.pipelineTag}</Tag>}
            <Tag mono={false}>{compact(facts.downloads)} downloads</Tag>
          </div>
          {!facts.runs.ok && <Callout tone="danger">{facts.runs.reason}</Callout>}
          {facts.gated !== false && <Callout tone="warn">This model is gated: a visitor would have to sign in to Hugging Face and accept its terms, which a published page cannot ask them to do. You can set the page up, but its checks will not pass.</Callout>}
          {problem && <Callout tone="warn">{problem}</Callout>}

          <div className="grid gap-3 @lg:grid-cols-2">
            <label className="flex flex-col gap-1">
              <FieldLabel>What the page does</FieldLabel>
              <SelectField aria-label="Task" value={taskId ?? ""} onChange={(e) => setPicked(e.target.value as HubTaskId)}>
                {!taskId && <option value="">Choose a task…</option>}
                {HUB_TASKS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                    {facts.pipelineTag === t.id ? " (what Hugging Face lists)" : ""}
                  </option>
                ))}
              </SelectField>
              {task && <span className="text-[11.5px] text-muted-foreground">{task.blurb}</span>}
            </label>
            {facts.onnx && (
              <div className="flex flex-col gap-1">
                <FieldLabel>Precisions in the repository</FieldLabel>
                <ul className="divide-y divide-border/70 rounded-lg border border-border text-[12px]">
                  {facts.onnx.options.map((option) => {
                    const mark = recommended?.cpu === option.dtype ? "processor" : recommended?.gpu === option.dtype ? "graphics chip" : null;
                    return (
                      <li key={option.dtype} className="flex items-center gap-2 px-2.5 py-1.5">
                        <span className="min-w-0 flex-1 truncate">{DTYPE_LABEL[option.dtype]}</span>
                        <span className="font-mono text-[11.5px] text-muted-foreground">{formatBytes(option.bytes)}</span>
                        {mark && (
                          <Tag tone="accent" mono={false}>
                            starts on {mark}
                          </Tag>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
          {recommended && downloadBytes(facts, recommended.cpu) !== null && (
            <p className="text-[12.5px] text-muted-foreground">
              A first visit downloads about <span className="font-semibold text-foreground">{formatBytes(downloadBytes(facts, recommended.cpu)!)}</span> with the starting precision, and the browser keeps the files after. A page asks before it downloads more than 40 MB.
            </p>
          )}
        </>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <HubButton variant="gradient" size="lg" disabled={!task || loading || (!!facts && !facts.runs.ok)} title={!task ? "Choose what the page does" : facts && !facts.runs.ok ? facts.runs.reason : undefined} onClick={() => set(facts)}>
          Set up the page
        </HubButton>
        {error && !facts && (
          <HubButton variant="outline" size="lg" disabled={!task} onClick={() => set(null)}>
            Set it up without the Hub&apos;s facts
          </HubButton>
        )}
        {error && !facts && (
          <HubButton variant="text" size="md" onClick={state.refresh}>
            Ask again
          </HubButton>
        )}
      </div>
      {error && !facts && (
        <div className="max-w-[320px]">
          <FieldLabel>What the page does</FieldLabel>
          <SelectField aria-label="Task without facts" value={taskId ?? ""} onChange={(e) => setPicked(e.target.value as HubTaskId)}>
            <option value="">Choose a task…</option>
            {HUB_TASKS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </SelectField>
        </div>
      )}
    </Card>
  );
}

export function HubStart({ controller }: { controller: DeploymentController }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<string>("");
  const [results, setResults] = useState<RunnableModel[]>([]);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const latest = useRef(0);

  const search = async () => {
    const ask = ++latest.current;
    setSearching(true);
    setMessage(null);
    try {
      const found = await searchRunnableModels(query, { task: filter || null });
      if (ask !== latest.current) return;
      setResults(found);
      if (found.length === 0) setMessage("Nothing found for that. Try fewer words, or another task.");
    } catch (error) {
      if (ask === latest.current) {
        setResults([]);
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (ask === latest.current) setSearching(false);
    }
  };

  const pick = (modelId: string) => {
    setChosen(modelId);
    setMessage(null);
  };

  return (
    <Card className="space-y-4 p-5">
      <SectionHeader
        title="A Hugging Face model"
        description="Choose a model that transformers.js can run and DLWAY makes a page for it: the right form for what it does (labels for zero-shot, a question and a passage, a microphone for speech, boxes for detection, a conversation for chat). The model runs in the visitor's browser."
      />

      {chosen ? (
        <Chosen controller={controller} modelId={chosen} onClose={() => setChosen(null)} />
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <FieldLabel>Task</FieldLabel>
              <SelectField aria-label="Task to search" value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="">Any task</option>
                {HUB_TASKS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </SelectField>
            </label>
            <label className="flex min-w-[220px] flex-1 flex-col gap-1">
              <FieldLabel>Find a model</FieldLabel>
              <TextInput aria-label="Search Hugging Face models" value={query} placeholder="whisper, bert, sentiment…" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !searching && void search()} />
            </label>
            <HubButton variant="outline" size="lg" busy={searching} disabled={searching} onClick={() => void search()}>
              <Search className="h-3.5 w-3.5" /> Search
            </HubButton>
          </div>
          <p className="-mt-2 text-[11.5px] text-muted-foreground">Only models that carry the transformers.js tag are listed: they are converted to run in a browser.</p>
          {message && <p className="text-[12px] text-muted-foreground">{message}</p>}
          {results.length > 0 && (
            <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto">
              {results.map((model) => (
                <li key={model.modelId}>
                  <button type="button" onClick={() => pick(model.modelId)} className="flex w-full items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-left hover:bg-foreground/[0.04]">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-semibold text-foreground">{model.modelId}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {model.pipelineTag ?? "no task listed"} · {compact(model.downloads)} downloads · {compact(model.likes)} likes
                      </span>
                    </span>
                    {model.gated && <Lock aria-label="Gated" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-end gap-2 border-t border-border/70 pt-4">
            <label className="flex min-w-[260px] flex-1 flex-col gap-1">
              <FieldLabel>Or paste a model&apos;s id or address</FieldLabel>
              <TextInput aria-label="Model id" value={pasted} placeholder="Xenova/whisper-tiny.en" onChange={(e) => setPasted(e.target.value)} onKeyDown={(e) => e.key === "Enter" && pasted.trim() && pick(modelIdFrom(pasted))} />
            </label>
            <HubButton variant="outline" size="lg" disabled={!pasted.trim()} onClick={() => pick(modelIdFrom(pasted))}>
              Look it up
            </HubButton>
          </div>

          <div className="space-y-2 border-t border-border/70 pt-4">
            <FieldLabel>Or start from a small one</FieldLabel>
            <div className="flex flex-wrap gap-1.5">
              {HUB_TASKS.filter((t) => !filter || t.id === filter).map((t) => (
                <button key={t.id} type="button" onClick={() => pick(STARTER_MODELS[t.id])} title={STARTER_MODELS[t.id]} className="rounded-full border border-border px-2.5 py-1 text-[11.5px] text-muted-foreground hover:border-primary/50 hover:text-foreground">
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </Card>
  );
}
