"use client";

// App: the web page, designed beside its live preview. Everything here edits the app description (`app.json`); the page in the preview is
// redrawn from it as it changes, without loading the model again.

import { useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { BLOCK_LABEL, DEFAULT_STRINGS, REQUIRED_BLOCKS, type AppSpec, type BlockId, type ControlKind, type StringKey } from "@/lib/deploy/app/spec";
import { HUB_HIDDEN_BLOCKS } from "@/lib/deploy/hub/app";
import { HUB_STRINGS, type HubStringKey } from "@/lib/deploy/hub/source";
import { hubTask } from "@/lib/deploy/hub/tasks";
import { controlFor } from "@/lib/deploy/runtime/controls";
import type { SignatureField } from "@/lib/deploy/signature/types";
import { typicalValue } from "@/lib/deploy/runtime/explain";
import { HubButton, Segmented, Toggle } from "../datahub/ui/hub";
import { Card, Disclosure, FileButton, SectionHeader, SelectField, TextInput } from "../research/kit";
import { Caption, Field } from "./ui";
import type { DeploymentController } from "./useDeployment";

const area = "min-h-[84px] w-full resize-y rounded-lg border border-border bg-background px-2.5 py-2 text-[12.5px] text-foreground outline-none focus:border-primary/60 focus:ring-2 focus:ring-primary/15";

/** Words of a table model's page that a Hugging Face page never says. */
const HUB_UNUSED_STRINGS: StringKey[] = ["outsideRange", "batchTitle", "batchHelp", "batchChoose", "batchProgress", "batchDone", "batchDownload", "parameters"];

const CONTROL_LABEL: Record<ControlKind, string> = { auto: "Automatic", number: "Number box", slider: "Slider", select: "Drop-down", switch: "Switch", text: "Text" };

function controlOptions(field: SignatureField): ControlKind[] {
  const numeric = field.type === "number" || field.type === "integer";
  const out: ControlKind[] = ["auto"];
  if (numeric) out.push("number");
  if (numeric && field.min !== undefined && field.max !== undefined && field.max > field.min) out.push("slider");
  if (field.options && field.options.length > 0) out.push("select");
  if (field.type === "boolean") out.push("switch");
  out.push("text");
  return out;
}

function Blocks({ app, onChange, hidden }: { app: AppSpec; onChange: (next: AppSpec) => void; hidden: BlockId[] }) {
  const move = (id: BlockId, by: -1 | 1) => {
    const list = [...app.blocks];
    const at = list.findIndex((b) => b.id === id);
    const to = at + by;
    // The header is always first; the blocks below it are the ones that can be moved.
    if (to < 1 || to >= list.length || id === "header") return;
    [list[at], list[to]] = [list[to], list[at]];
    onChange({ ...app, blocks: list });
  };
  return (
    <ul className="divide-y divide-border/70">
      {app.blocks.map((block, i) => {
        if (hidden.includes(block.id)) return null;
        const required = REQUIRED_BLOCKS.includes(block.id);
        return (
          <li key={block.id} className="flex items-center gap-2 py-2">
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground">{BLOCK_LABEL[block.id]}</span>
            {block.id !== "header" && (
              <>
                <button type="button" aria-label={`Move ${BLOCK_LABEL[block.id]} up`} disabled={i <= 1} onClick={() => move(block.id, -1)} className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-30">
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label={`Move ${BLOCK_LABEL[block.id]} down`} disabled={i === app.blocks.length - 1} onClick={() => move(block.id, 1)} className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-30">
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            <Toggle
              checked={block.enabled}
              disabled={required}
              title={required ? "The page needs this" : undefined}
              label={`Show ${BLOCK_LABEL[block.id]}`}
              onChange={(enabled) => onChange({ ...app, blocks: app.blocks.map((b) => (b.id === block.id ? { ...b, enabled } : b)) })}
            />
          </li>
        );
      })}
    </ul>
  );
}

export function AppTab({ controller }: { controller: DeploymentController }) {
  const { app, working, updateApp, resetApp, previewApi, hub } = controller;
  const [exampleLabel, setExampleLabel] = useState("");
  const signature = working?.resolved?.signature;
  if (!app || (!signature && !hub)) return <p className="py-6 text-[12.5px] text-muted-foreground">{working?.error ?? "Reading the model…"}</p>;
  const set = (change: (spec: AppSpec) => AppSpec) => updateApp(change);
  const tabular = signature && signature.input.kind === "tabular" ? signature.input : null;
  const text = !!signature && (signature.input.kind === "text" || (signature.input.kind === "encoded" && signature.input.source === "text"));
  // A Hugging Face page offers examples for any task that is asked a text; the others take a picture or a sound, which an example cannot hold.
  const hubTaskDef = hub ? hubTask(hub.source.task) : null;
  const hubExampleable = !!hubTaskDef && hubTaskDef.needs.some((need) => need === "text" || need === "question" || need === "context" || need === "labels" || need === "chat");
  const canExample = !!tabular || text || hubExampleable;
  const outputs = signature?.outputs ?? [];
  // "Why?" compares each field with a typical value; a field without one (a dataset never profiled) cannot be compared.
  const untypical = app.explain && tabular ? tabular.fields.filter((field) => typicalValue(field) === undefined) : [];
  const classes = outputs.some((o) => o.kind === "classes" || o.kind === "binary") || hubTaskDef?.output === "classes";

  const addExample = async () => {
    try {
      const entered = await previewApi.current?.entered();
      if (!entered) return;
      const label = exampleLabel.trim() || `Example ${app.examples.length + 1}`;
      if (hub) {
        if (Object.keys(entered.values).length === 0) return void toast.error("Fill in the form in the preview first.");
        set((spec) => ({ ...spec, examples: [...spec.examples, { label, values: entered.values }], blocks: spec.blocks.map((b) => (b.id === "examples" ? { ...b, enabled: true } : b)) }));
      } else if (tabular) {
        if (Object.keys(entered.values).length === 0) return void toast.error("Fill in the form in the preview first.");
        set((spec) => ({ ...spec, examples: [...spec.examples, { label, values: entered.values }], blocks: spec.blocks.map((b) => (b.id === "examples" ? { ...b, enabled: true } : b)) }));
      } else {
        if (!entered.text.trim()) return void toast.error("Type some text in the preview first.");
        set((spec) => ({ ...spec, examples: [...spec.examples, { label, text: entered.text }], blocks: spec.blocks.map((b) => (b.id === "examples" ? { ...b, enabled: true } : b)) }));
      }
      setExampleLabel("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const logoFile = async (files: File[]) => {
    const [file] = files;
    if (!file) return;
    if (file.size > 300 * 1024) return void toast.error("Choose an image under 300 KB: it is written into the page.");
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    set((spec) => ({ ...spec, page: { ...spec.page, logo: url } }));
  };

  return (
    <div className="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <Card className="space-y-3 p-4">
          <SectionHeader level={3} title="Page" />
          <Field label="Title" htmlFor="app-title">
            <TextInput id="app-title" value={app.page.title} onChange={(e) => set((s) => ({ ...s, page: { ...s.page, title: e.target.value } }))} />
          </Field>
          <Field label="Tagline" htmlFor="app-tagline">
            <TextInput id="app-tagline" value={app.page.tagline} onChange={(e) => set((s) => ({ ...s, page: { ...s.page, tagline: e.target.value } }))} />
          </Field>
          <Field label="Description (markdown)" htmlFor="app-description">
            <textarea id="app-description" className={area} value={app.page.description} placeholder="What this model is for, in a few sentences." onChange={(e) => set((s) => ({ ...s, page: { ...s.page, description: e.target.value }, blocks: s.blocks.map((b) => (b.id === "description" && e.target.value.trim() && !b.enabled ? { ...b, enabled: true } : b)) }))} />
          </Field>
        </Card>

        <Card className="space-y-3 p-4">
          <SectionHeader level={3} title="Look" />
          <div className="flex flex-wrap items-center gap-3">
            <Segmented size="sm" value={app.look.theme} onChange={(theme) => set((s) => ({ ...s, look: { ...s.look, theme } }))} options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "auto", label: "Automatic" }]} />
            <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
              Accent
              <input type="color" aria-label="Accent colour" value={app.look.accent} onChange={(e) => set((s) => ({ ...s, look: { ...s.look, accent: e.target.value } }))} className="h-6 w-8 cursor-pointer rounded border border-border bg-transparent p-0" />
              <span className="font-mono text-[11.5px] text-foreground/90">{app.look.accent}</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Caption>Corners</Caption>
            <Segmented size="sm" value={app.look.radius} onChange={(radius) => set((s) => ({ ...s, look: { ...s.look, radius } }))} options={[{ value: "sharp", label: "Sharp" }, { value: "soft", label: "Soft" }, { value: "round", label: "Round" }]} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FileButton label="Choose a logo" accept="image/png,image/jpeg,image/svg+xml,image/webp" variant="outline" size="sm" onFiles={(files) => void logoFile(files)} />
            {app.page.logo && (
              <HubButton variant="text" size="sm" onClick={() => set((s) => ({ ...s, page: { ...s.page, logo: "" } }))}>
                Remove the logo
              </HubButton>
            )}
          </div>
        </Card>

        {tabular && (
          <Card className="space-y-3 p-4">
            <SectionHeader level={3} title="Controls" description="How each value is asked for. Automatic picks by what the column is." />
            <ul className="divide-y divide-border/70">
              {tabular.fields.map((field) => (
                <li key={field.name} className="flex items-center gap-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">{field.label}</span>
                  <SelectField
                    aria-label={`Control for ${field.label}`}
                    size="sm"
                    value={app.fields[field.name]?.control ?? "auto"}
                    onChange={(e) => set((s) => ({ ...s, fields: { ...s.fields, [field.name]: { control: e.target.value as ControlKind } } }))}
                  >
                    {controlOptions(field).map((kind) => (
                      <option key={kind} value={kind}>
                        {CONTROL_LABEL[kind]}
                        {kind === "auto" ? ` (${CONTROL_LABEL[controlFor(field, "auto")].toLowerCase()})` : ""}
                      </option>
                    ))}
                  </SelectField>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card className="space-y-3 p-4">
          <SectionHeader level={3} title="Results" description="How the answer is shown." />
          {outputs.length === 0 && !classes && <p className="text-[12.5px] text-muted-foreground">The answer is shown in the form the task gives it. Its settings are in the Model section.</p>}
          {outputs.map((output) => {
            const setting = app.results[output.name] ?? {};
            const patch = (next: typeof setting) => set((s) => ({ ...s, results: { ...s.results, [output.name]: { ...s.results[output.name], ...next } } }));
            return (
              <div key={output.name} className="space-y-2">
                {outputs.length > 1 && <Caption>{output.name}</Caption>}
                {output.kind === "classes" && (
                  <Field label="Classes listed" htmlFor={`topk-${output.name}`}>
                    <TextInput id={`topk-${output.name}`} type="number" min={1} max={50} value={setting.topK ?? output.topK} onChange={(e) => patch({ topK: Number(e.target.value) || 1 })} className="w-[90px]" />
                  </Field>
                )}
                {output.kind === "binary" && (
                  <Field label={`Counts as "${output.labels[1]}" from`} htmlFor={`threshold-${output.name}`}>
                    <div className="flex items-center gap-3">
                      <input id={`threshold-${output.name}`} type="range" min={0} max={1} step={0.01} value={setting.threshold ?? output.threshold} onChange={(e) => patch({ threshold: Number(e.target.value) })} className="flex-1 accent-primary" />
                      <span className="w-10 text-right font-mono text-[12px]">{(setting.threshold ?? output.threshold).toFixed(2)}</span>
                    </div>
                  </Field>
                )}
                {output.kind === "number" && (
                  <div className="flex gap-3">
                    <Field label="Decimals" htmlFor={`decimals-${output.name}`}>
                      <TextInput id={`decimals-${output.name}`} type="number" min={0} max={8} value={setting.decimals ?? output.decimals} onChange={(e) => patch({ decimals: Math.max(0, Math.min(8, Number(e.target.value) || 0)) })} className="w-[90px]" />
                    </Field>
                    <Field label="Unit" htmlFor={`unit-${output.name}`}>
                      <TextInput id={`unit-${output.name}`} value={setting.unit ?? output.unit ?? ""} onChange={(e) => patch({ unit: e.target.value })} className="w-[120px]" />
                    </Field>
                  </div>
                )}
              </div>
            );
          })}
          {classes && (
            <div className="space-y-2 border-t border-border/70 pt-3">
              <Field label="Say something when the model is less sure than" htmlFor="low-confidence">
                <div className="flex items-center gap-3">
                  <input id="low-confidence" type="range" min={0} max={1} step={0.05} value={app.lowConfidence.below} onChange={(e) => set((s) => ({ ...s, lowConfidence: { ...s.lowConfidence, below: Number(e.target.value) } }))} className="flex-1 accent-primary" />
                  <span className="w-12 text-right font-mono text-[12px]">{app.lowConfidence.below === 0 ? "never" : `${Math.round(app.lowConfidence.below * 100)}%`}</span>
                </div>
              </Field>
              {app.lowConfidence.below > 0 && <TextInput aria-label="What to say when the model is unsure" value={app.lowConfidence.message} onChange={(e) => set((s) => ({ ...s, lowConfidence: { ...s.lowConfidence, message: e.target.value } }))} />}
            </div>
          )}
        </Card>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <Card className="space-y-2 p-4">
          <SectionHeader level={3} title="Blocks" />
          <Blocks app={app} onChange={(next) => set(() => next)} hidden={hub ? HUB_HIDDEN_BLOCKS : []} />
        </Card>

        <Card className="space-y-3 p-4">
          <SectionHeader level={3} title="Examples people can click" description={canExample ? "A click fills the form and answers. Use made-up values: a published page is public." : hub ? "Examples are offered for tasks that are asked for text. This one takes a picture or a sound." : "Examples are offered for models that take a row of values or text."} />
          {app.examples.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {app.examples.map((example, i) => (
                <span key={`${example.label}-${i}`} className="inline-flex items-center gap-1 rounded-full border border-border py-[2px] pl-2.5 pr-1.5 text-[11px] text-foreground/90">
                  {example.label}
                  <button type="button" aria-label={`Remove ${example.label}`} onClick={() => set((s) => ({ ...s, examples: s.examples.filter((_, j) => j !== i) }))} className="grid h-4 w-4 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          {canExample && (
            <div className="flex flex-wrap items-center gap-2">
              <TextInput aria-label="Name of the new example" value={exampleLabel} onChange={(e) => setExampleLabel(e.target.value)} placeholder="Name it" className="w-[150px]" />
              <HubButton variant="outline" size="sm" onClick={() => void addExample()}>
                + Add the current values
              </HubButton>
              <HubButton variant="text" size="sm" onClick={() => set((s) => ({ ...s, examples: [] }))} disabled={app.examples.length === 0}>
                Clear
              </HubButton>
            </div>
          )}
        </Card>

        <Card className="space-y-3 p-4">
          <SectionHeader level={3} title="Model card" description="What a reader needs to know before trusting the model. It is shown on the page under “About this model” and written into the downloads." />
          <Field label="What it is" htmlFor="card-summary">
            <textarea id="card-summary" className={area} value={app.card.summary} onChange={(e) => set((s) => ({ ...s, card: { ...s.card, summary: e.target.value } }))} />
          </Field>
          <Field label="Intended use" htmlFor="card-use">
            <textarea id="card-use" className={area} value={app.card.intendedUse} onChange={(e) => set((s) => ({ ...s, card: { ...s.card, intendedUse: e.target.value } }))} />
          </Field>
          <Field label="Where it falls short" htmlFor="card-limits">
            <textarea id="card-limits" className={area} value={app.card.limits} onChange={(e) => set((s) => ({ ...s, card: { ...s.card, limits: e.target.value } }))} />
          </Field>
          <Field label="Licence" htmlFor="card-license">
            <TextInput id="card-license" list="licences" value={app.card.license} onChange={(e) => set((s) => ({ ...s, card: { ...s.card, license: e.target.value } }))} placeholder="MIT, Apache-2.0, CC-BY-4.0…" />
            <datalist id="licences">
              {["MIT", "Apache-2.0", "BSD-3-Clause", "GPL-3.0", "CC-BY-4.0", "CC-BY-NC-4.0", "CC0-1.0", "All rights reserved"].map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
          </Field>
        </Card>

        <Card className="space-y-3 p-4">
          <SectionHeader level={3} title="More" />
          <div className="flex items-center gap-3">
            <Toggle checked={app.offline} onChange={(offline) => set((s) => ({ ...s, offline }))} label="Works offline and can be installed" />
            <span className="text-[12.5px] text-foreground">Works offline and can be installed</span>
          </div>
          <div className="flex items-start gap-3">
            <Toggle checked={app.speedCheck} onChange={(speedCheck) => set((s) => ({ ...s, speedCheck }))} label="Let visitors time the model on their own device" />
            <span className="text-[12.5px] text-foreground">
              Let visitors time the model on their own device
              <span className="block text-[11.5px] text-muted-foreground">Adds “Speed on this device” to the page&apos;s About section. It runs the model ten times, shows the result and a short code to copy. Nothing is sent anywhere. Off by default.</span>
            </span>
          </div>
          <div className="flex items-start gap-3">
            <Toggle checked={app.explain} onChange={(explain) => set((s) => ({ ...s, explain }))} label="Offer “Why?” under each answer" />
            <span className="text-[12.5px] text-foreground">
              Offer “Why?” under each answer
              <span className="block text-[11.5px] text-muted-foreground">Shows what the answer rests on: each field against a typical row (medians and most common values, never a row of your data), each word, or each part of a picture. Worked out on the visitor’s device only when pressed, which runs the model many times. Off by default.{hub ? " On a Hugging Face model it is offered for sorting a text or a picture into classes." : ""}</span>
              {untypical.length > 0 && (
                <span role="alert" className="mt-1 block text-[11.5px] text-hub-warn">
                  {untypical.length === tabular!.fields.length ? "No field has a typical value, so the page will not offer “Why?”." : `${untypical.map((field) => field.label).join(", ")} ${untypical.length === 1 ? "has" : "have"} no typical value and will be left out.`} Typical values come from the data the model was trained on; they are missing when that data cannot be read (an imported model, a dataset that was removed).
                </span>
              )}
            </span>
          </div>
          <Field label="Language of the page" htmlFor="app-lang">
            <TextInput id="app-lang" value={app.page.language} onChange={(e) => set((s) => ({ ...s, page: { ...s.page, language: e.target.value } }))} className="w-[90px] font-mono" />
          </Field>
          <Field label="Picture shown when the link is shared (address)" htmlFor="app-social">
            <TextInput id="app-social" value={app.page.socialImage} onChange={(e) => set((s) => ({ ...s, page: { ...s.page, socialImage: e.target.value } }))} placeholder="https://…" />
          </Field>
          <Field label="Disclaimer (markdown)" htmlFor="app-disclaimer">
            <textarea id="app-disclaimer" className={area} value={app.disclaimer} onChange={(e) => set((s) => ({ ...s, disclaimer: e.target.value, blocks: s.blocks.map((b) => (b.id === "disclaimer" && e.target.value.trim() && !b.enabled ? { ...b, enabled: true } : b)) }))} />
          </Field>
          <Field label="Footer" htmlFor="app-footer">
            <TextInput id="app-footer" value={app.footer} onChange={(e) => set((s) => ({ ...s, footer: e.target.value }))} />
          </Field>
          <Disclosure summary="Every word on the page">
            <p className="mb-2 text-[11.5px] text-muted-foreground">Rewording these is also how the page is translated.</p>
            <ul className="space-y-2">
              {(Object.keys(DEFAULT_STRINGS) as StringKey[])
                .filter((key) => !hub || !HUB_UNUSED_STRINGS.includes(key))
                .map((key) => (
                  <li key={key}>
                    <label className="flex flex-col gap-1">
                      <Caption>{key}</Caption>
                      <TextInput value={app.strings[key]} onChange={(e) => set((s) => ({ ...s, strings: { ...s.strings, [key]: e.target.value } }))} />
                    </label>
                  </li>
                ))}
              {hub &&
                (Object.keys(HUB_STRINGS) as HubStringKey[]).map((key) => (
                  <li key={`hub-${key}`}>
                    <label className="flex flex-col gap-1">
                      <Caption>{key}</Caption>
                      <TextInput value={hub.strings[key]} onChange={(e) => hub.setStrings({ ...hub.strings, [key]: e.target.value })} />
                    </label>
                  </li>
                ))}
            </ul>
          </Disclosure>
          <Disclosure summary="Your own CSS">
            <textarea aria-label="Custom CSS" className={`${area} font-mono text-[11.5px]`} value={app.look.customCss} placeholder=".dlway-app h1 { letter-spacing: 0 }" onChange={(e) => set((s) => ({ ...s, look: { ...s.look, customCss: e.target.value } }))} />
          </Disclosure>
          <HubButton variant="text" size="sm" onClick={resetApp}>
            Start the page again from the model
          </HubButton>
        </Card>
      </div>
    </div>
  );
}
