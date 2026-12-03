"use client";

// Model: a Hugging Face model's section in place of "Inputs and outputs". What the Hub says about the model, how it runs (the back end and the precision on each), the task's
// own settings, the languages a model that needs two is given, and whether the model's files come from the Hub or travel with the page.

import { Loader2, RefreshCw } from "lucide-react";
import { formatBytes } from "@/lib/deploy/card";
import { DTYPE_LABEL, downloadBytes, taskProblem, type HubDtype } from "@/lib/deploy/hub/facts";
import { hearsManyLanguages, spokenLanguages, translationFamily, translationLanguages } from "@/lib/deploy/hub/languages";
import { HUB_DTYPES, resolveOptions, type HubDevice } from "@/lib/deploy/hub/source";
import { defaultOptions, HUB_TASKS, hubTask, usesMicrophone, type HubOptionDef, type HubOptionValue, type HubTaskId } from "@/lib/deploy/hub/tasks";
import { GITHUB_FILE_LIMIT, mayUseGpu } from "@/lib/deploy/hub/weights";
import { Callout, HubButton, Segmented, Tag, Toggle } from "../datahub/ui/hub";
import { Card, SectionHeader, SelectField, TextInput } from "../research/kit";
import { Caption, Field } from "./ui";
import type { DeploymentController } from "./useDeployment";

const DEVICE_LABEL: Record<HubDevice, string> = { auto: "Automatic", webgpu: "Graphics chip", wasm: "Processor" };

/** One setting of a task, in the control its type calls for. */
function OptionField({ def, value, onChange }: { def: HubOptionDef; value: HubOptionValue; onChange: (value: HubOptionValue) => void }) {
  const id = `option-${def.key}`;
  if (def.type === "boolean") {
    return (
      <div className="flex items-start gap-3">
        <Toggle checked={value === true} onChange={onChange} label={def.label} />
        <div className="min-w-0">
          <p className="text-[12.5px] text-foreground">{def.label}</p>
          {def.help && <p className="text-[11.5px] text-muted-foreground">{def.help}</p>}
        </div>
      </div>
    );
  }
  return (
    <Field label={def.label} htmlFor={id}>
      {def.type === "select" ? (
        <SelectField id={id} value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {(def.choices ?? []).map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </SelectField>
      ) : def.type === "number" ? (
        <TextInput id={id} type="number" min={def.min} max={def.max} step={def.step} value={Number(value)} onChange={(e) => onChange(Number(e.target.value))} className="w-[120px]" />
      ) : (
        <TextInput id={id} value={String(value)} onChange={(e) => onChange(e.target.value)} />
      )}
      {def.help && <span className="text-[11.5px] text-muted-foreground">{def.help}</span>}
    </Field>
  );
}

export function HubModelTab({ controller }: { controller: DeploymentController }) {
  const { hub, working } = controller;
  if (!hub || !working) return null;
  const { source, facts: factsState, plan } = hub;
  const { facts } = factsState;
  const task = hubTask(source.task);
  if (!task) return <p className="py-6 text-[12.5px] text-muted-foreground">This deployment is for a task the page does not know: {source.task}.</p>;

  const dtypes: HubDtype[] = facts?.onnx ? facts.onnx.options.map((o) => o.dtype) : HUB_DTYPES;
  const sizeOf = (dtype: HubDtype) => facts?.onnx?.options.find((o) => o.dtype === dtype)?.bytes;
  const dtypeLabel = (dtype: HubDtype) => `${DTYPE_LABEL[dtype]}${sizeOf(dtype) !== undefined ? `, ${formatBytes(sizeOf(dtype)!)}` : ""}`;
  const problem = facts ? taskProblem(facts) : null;
  const setOption = (key: string, value: HubOptionValue) => hub.setSource({ options: { ...source.options, [key]: value } });
  const family = task.id === "translation" ? translationFamily(source.modelId, facts?.modelType) : null;
  const manySpoken = task.id === "automatic-speech-recognition" && hearsManyLanguages(source.modelId, facts?.modelType);
  // The settings the languages and the labels have their own controls for are not repeated in the list.
  const own = new Set<string>([...(family ? ["src_lang", "tgt_lang"] : task.id === "translation" ? ["src_lang", "tgt_lang"] : []), ...(manySpoken ? [] : ["language", "translate"])]);
  const options = task.options.filter((option) => !own.has(option.key));
  const cpuDtype = source.dtype.cpu;
  const first = facts ? downloadBytes(facts, source.device === "webgpu" ? source.dtype.gpu : cpuDtype) : null;

  const changeTask = (id: HubTaskId) => {
    const next = hubTask(id);
    if (!next) return;
    hub.setSource({ task: id, options: { ...defaultOptions(next), ...resolveOptions(id, source.options) } });
  };

  return (
    <div className="flex flex-col gap-4">
      {hub.newerRevision && (
        <Callout tone="accent" icon="↑" actions={<HubButton size="sm" variant="gradient" onClick={hub.useLatestRevision}>Use the latest</HubButton>}>
          <span className="font-semibold">The model has changed on Hugging Face</span> since this page was set up (commit {hub.newerRevision.slice(0, 7)}; the page loads {source.revision?.slice(0, 7)}). The page keeps loading the commit it was set up with until you update it.
        </Callout>
      )}

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <SectionHeader level={3} title="The model" />
          <span className="flex-1" />
          <HubButton size="sm" variant="outline" disabled={factsState.loading} onClick={factsState.refresh}>
            {factsState.loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Ask Hugging Face again
          </HubButton>
        </div>
        <p className="text-[13px]">
          <a href={`https://huggingface.co/${source.modelId}`} target="_blank" rel="noopener noreferrer" className="font-mono text-primary underline-offset-2 hover:underline">
            {source.modelId} ↗
          </a>
          {source.revision && <span className="ml-2 font-mono text-[11.5px] text-muted-foreground">commit {source.revision.slice(0, 7)}</span>}
        </p>
        {facts && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag tone={facts.runs.ok ? "success" : "danger"} filled mono={false}>
              {facts.runs.ok ? "Runs in a browser" : "Cannot run in a browser"}
            </Tag>
            {facts.gated !== false && (
              <Tag tone="warn" filled mono={false}>
                Gated
              </Tag>
            )}
            <Tag mono={false}>{facts.license ? `Licence: ${facts.license}` : "No licence stated"}</Tag>
            {facts.pipelineTag && <Tag mono={false}>Hub task: {facts.pipelineTag}</Tag>}
          </div>
        )}
        {!facts && !factsState.loading && <p className="text-[12px] text-muted-foreground">{factsState.error ?? "Hugging Face has not been asked about this model yet."}</p>}
        {facts && !facts.runs.ok && <Callout tone="danger">{facts.runs.reason}</Callout>}
        {problem && <Callout tone="warn">{problem}</Callout>}
        <Field label="What the page does" htmlFor="hub-task">
          <SelectField id="hub-task" value={source.task} onChange={(e) => changeTask(e.target.value as HubTaskId)} className="max-w-[360px]">
            {HUB_TASKS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </SelectField>
          <span className="text-[11.5px] text-muted-foreground">{task.blurb}</span>
        </Field>
      </Card>

      <Card className="space-y-3 p-4">
        <SectionHeader level={3} title="How it runs" description="The page runs the model in a worker, on the visitor's graphics chip (WebGPU) when it suits and on their processor (WebAssembly) otherwise." />
        <div className="space-y-1">
          <Caption>Runs on</Caption>
          <Segmented<HubDevice> size="sm" value={source.device} onChange={(device) => hub.setSource({ device })} options={(Object.keys(DEVICE_LABEL) as HubDevice[]).map((d) => ({ value: d, label: DEVICE_LABEL[d] }))} />
          <p className="text-[11.5px] text-muted-foreground">
            {source.device === "auto" ? "Automatic uses the graphics chip for a model that writes text, where it is several times quicker, and the processor for the rest, where it always works." : source.device === "webgpu" ? "A visitor whose browser has no WebGPU is run on the processor instead, and is told." : "The processor works on every device, and is the slower of the two for large models."}
          </p>
        </div>
        <div className="grid gap-3 @lg:grid-cols-2">
          <Field label="Precision on the processor" htmlFor="hub-cpu">
            <SelectField id="hub-cpu" value={source.dtype.cpu} onChange={(e) => hub.setSource({ dtype: { cpu: e.target.value as HubDtype } })}>
              {dtypes.map((d) => (
                <option key={d} value={d}>
                  {dtypeLabel(d)}
                </option>
              ))}
            </SelectField>
          </Field>
          <Field label="Precision on the graphics chip" htmlFor="hub-gpu">
            <SelectField id="hub-gpu" value={source.dtype.gpu} onChange={(e) => hub.setSource({ dtype: { gpu: e.target.value as HubDtype } })}>
              {dtypes.map((d) => (
                <option key={d} value={d}>
                  {dtypeLabel(d)}
                </option>
              ))}
            </SelectField>
          </Field>
        </div>
        {mayUseGpu(source) && (["q8", "int8", "uint8"] as HubDtype[]).includes(source.dtype.gpu) && <Callout tone="warn">8-bit files mostly do not run on the graphics chip. A visitor whose chip cannot is run on the processor instead, after a failed start.</Callout>}
        {facts?.onnx && !facts.onnx.options.some((o) => o.dtype === source.dtype.cpu) && <Callout tone="danger">The repository has no {source.dtype.cpu} files for this model, so the page could not load it on the processor.</Callout>}
        <p className="text-[12px] text-muted-foreground">
          {first === null ? "The size of a first visit is not known." : <>A first visit downloads about <span className="font-semibold text-foreground">{formatBytes(first)}</span>; the browser keeps the files after.</>}
        </p>
      </Card>

      {(options.length > 0 || family || manySpoken) && (
        <Card className="space-y-3 p-4">
          <SectionHeader level={3} title="Settings" description="What the model starts with. The ones a visitor can change on the page are marked." />
          {family && (
            <div className="grid gap-3 @lg:grid-cols-2">
              {(["src_lang", "tgt_lang"] as const).map((key) => (
                <Field key={key} label={key === "src_lang" ? "Translates from" : "Translates to"} htmlFor={`hub-${key}`}>
                  <SelectField id={`hub-${key}`} value={String(source.options[key] ?? "")} onChange={(e) => setOption(key, e.target.value)}>
                    {translationLanguages(family).map((language) => (
                      <option key={language.code} value={language.code}>
                        {language.name}
                      </option>
                    ))}
                  </SelectField>
                </Field>
              ))}
              <p className="text-[11.5px] text-muted-foreground @lg:col-span-2">A visitor chooses both on the page; these are what it starts with.</p>
            </div>
          )}
          {manySpoken && (
            <div className="grid gap-3 @lg:grid-cols-2">
              <Field label="Language spoken" htmlFor="hub-language">
                <SelectField id="hub-language" value={String(source.options.language ?? "")} onChange={(e) => setOption("language", e.target.value)}>
                  <option value="">Let the model decide</option>
                  {spokenLanguages().map((language) => (
                    <option key={language.code} value={language.code}>
                      {language.name}
                    </option>
                  ))}
                </SelectField>
              </Field>
              <OptionField def={task.options.find((o) => o.key === "translate")!} value={source.options.translate ?? false} onChange={(v) => setOption("translate", v)} />
            </div>
          )}
          {options.map((def) => (
            <div key={def.key} className="space-y-1">
              <OptionField def={def} value={source.options[def.key] ?? def.default} onChange={(v) => setOption(def.key, v)} />
              {def.visitor && <Tag mono={false}>a visitor can change this</Tag>}
            </div>
          ))}
        </Card>
      )}

      <Card className="space-y-3 p-4">
        <SectionHeader level={3} title="Where the model's files come from" description="The page needs the model's files to run it." />
        <div role="radiogroup" aria-label="Where the model's files come from" className="flex flex-col gap-2">
          {(
            [
              { value: "hub", title: "The Hugging Face Hub", note: "Each visitor downloads the model from Hugging Face the first time. Your page stays small, and the page stops working if the model is deleted." },
              { value: "bundle", title: "A copy inside the page", note: "The model's files are published with the page, so it does not depend on the Hub. The page is as large as the model. Not possible for a gated or private model." },
            ] as const
          ).map((choice) => {
            const refused = choice.value === "bundle" && source.weights !== "bundle" && facts !== null && (facts.gated !== false || facts.private);
            return (
              <button
                key={choice.value}
                type="button"
                role="radio"
                aria-checked={source.weights === choice.value}
                disabled={refused}
                onClick={() => hub.setSource({ weights: choice.value })}
                className={`rounded-[10px] border px-3 py-2 text-left text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${source.weights === choice.value ? "border-primary/60 bg-primary/[0.07]" : "border-border hover:bg-foreground/[0.03]"}`}
              >
                <span className="block font-semibold text-foreground">{choice.title}</span>
                <span className="block text-[11.5px] text-muted-foreground">{choice.note}</span>
              </button>
            );
          })}
        </div>
        {source.weights === "bundle" && plan && !plan.ok && <Callout tone="danger">{plan.reason}</Callout>}
        {source.weights === "bundle" && plan?.ok && (
          <>
            <p className="text-[12px] text-muted-foreground">
              {hub.copying ? `Copying the model's files into the page: ${formatBytes(hub.copying.done)} of ${formatBytes(hub.copying.total)}…` : `The copy holds ${plan.files.length} files, ${formatBytes(plan.totalBytes)}${source.device === "wasm" ? "" : ", for both the processor and the graphics chip, so the page also works on a device without one"}. They are copied from the commit the page is set up with.`}
            </p>
            {plan.largestBytes > GITHUB_FILE_LIMIT && <Callout tone="warn">The largest file is {formatBytes(plan.largestBytes)}. GitHub does not take a file over 100 MB, so this cannot be published to GitHub Pages; a Hugging Face Space takes it.</Callout>}
          </>
        )}
        {usesMicrophone(task) && <p className="text-[11.5px] text-muted-foreground">The page asks the visitor&apos;s browser for the microphone only when they press Record.</p>}
      </Card>
    </div>
  );
}
