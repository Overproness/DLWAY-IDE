"use client";

// The setup half of tuning a head on an encoder, in this browser: choose what to do with the Hugging Face model (tune a head here, or
// write a LoRA script to run elsewhere), which columns hold the text and the class, and the head's settings, then read the checks
// (lib/fineTune/head/plan.ts) and start. What runs, and what comes out of it, is said at the choice and not left to be found out.

import { Info } from "lucide-react";
import { HEAD_DEFAULTS, HEAD_MAX_ROWS, HIDDEN_CHOICES } from "@/lib/fineTune/head/defaults";
import { headGraphFromSettings } from "../builder/hubGraph";
import { openHubGraphInBuilder } from "../builder/hubGraphAsset";
import { formatBytes } from "../datahub/ui/format";
import { HubButton, Segmented } from "../datahub/ui/hub";
import { Card, SectionHeader, SelectField, TextInput } from "../research/kit";
import { Field, FindingsCard, NumberField } from "./SetupPanels";
import type { FineTuneController } from "./useFineTune";
import type { HeadMode } from "./useHeadTune";

const MODES: Record<HeadMode, { label: string; what: string }> = {
  head: {
    label: "Tune a head here",
    what: "The encoder reads each text once, here in the browser, and a small classifier is trained on what it reads. It takes seconds to minutes, with live metrics, and the result is a model that works in Deployment. The encoder's own weights are not changed.",
  },
  script: {
    label: "Write a LoRA script",
    what: "DLWAY writes a finetune.py (transformers + LoRA) that changes the model's own weights. You run it on Colab or a GPU machine; DLWAY does not run it, and no model comes back to the project.",
  },
};

/** The choice between the two things a text encoder can be used for. Offered only when this model can run as an encoder. A picture encoder
 *  has one use here, so it is told what that is and not asked. */
export function HeadModeCard({ ft }: { ft: FineTuneController }) {
  const { head } = ft;
  if (!head.canTuneHead) return null;
  if (!head.canWriteScript) {
    return (
      <Card className="space-y-3 p-4">
        <SectionHeader title="What to do with it" description="This model can be used as an encoder in your browser." />
        <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-foreground/90">
          <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          The encoder reads each picture once, here in the browser, and a small classifier is trained on what it reads. The result is a model that works in Deployment. The encoder&apos;s own weights are not changed. There is no LoRA script for pictures.
        </p>
      </Card>
    );
  }
  return (
    <Card className="space-y-3 p-4">
      <SectionHeader
        title="What to do with it"
        description="This model can be used as an encoder in your browser."
        right={
          <Segmented
            size="sm"
            value={head.mode}
            onChange={head.setMode}
            options={[
              { value: "head", label: MODES.head.label },
              { value: "script", label: MODES.script.label },
            ]}
          />
        }
      />
      <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-foreground/90">
        <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
        {MODES[head.mode].what}
      </p>
    </Card>
  );
}

/** Which column is the text, which is the class, and the encoder's precision. */
export function HeadDataCard({ ft }: { ft: FineTuneController }) {
  const { head, dataset } = ft;
  const headers = dataset?.headers ?? [];
  const options = head.support?.options ?? [];
  const pictures = head.support?.kind === "image";
  return (
    <Card className="space-y-3 p-4">
      <SectionHeader title="What it learns from" description={pictures ? "The column that names each picture's file, and the column holding the class each picture belongs to (the folder it was in)." : "The column of text the encoder reads, and the column holding the class each text belongs to."} />
      {!dataset ? (
        <p className="text-[12.5px] text-muted-foreground">Choose a dataset above.</p>
      ) : (
        <div className="grid gap-3 @xl:grid-cols-3">
          <Field label={`${pictures ? "Picture" : "Text"} column`} htmlFor="head-input" hint={pictures ? "A picture dataset names each file in media_ref." : undefined}>
            <SelectField id="head-input" className="w-full" value={head.inputColumn ?? ""} disabled={pictures} onChange={(event) => head.setInputColumn(event.target.value || null)}>
              <option value="">Choose a column…</option>
              {(pictures ? headers.filter((header) => header === "media_ref") : headers).map((header) => (
                <option key={header} value={header}>
                  {header}
                </option>
              ))}
            </SelectField>
          </Field>
          <Field label="Class column" htmlFor="head-label" hint={head.plan.classNames.length > 0 ? `${head.plan.classNames.length} classes: ${head.plan.classNames.slice(0, 6).join(", ")}${head.plan.classNames.length > 6 ? "…" : ""}` : undefined}>
            <SelectField id="head-label" className="w-full" value={head.labelColumn ?? ""} onChange={(event) => head.setLabelColumn(event.target.value || null)}>
              <option value="">Choose a column…</option>
              {headers.map((header) => (
                <option key={header} value={header}>
                  {header}
                </option>
              ))}
            </SelectField>
          </Field>
          {options.length > 1 && (
            <Field label="Encoder precision" htmlFor="head-dtype" hint={`Smaller is quicker to download and run; full precision is exact. A head is tuned and used with one precision.${head.support?.kind === "image" ? " For pictures, full precision runs on the graphics card when this browser allows it, which is several times quicker than the smaller one on the processor." : ""}`}>
              <SelectField id="head-dtype" className="w-full" value={head.dtype ?? ""} onChange={(event) => head.setDtype(event.target.value as typeof options[number]["dtype"])}>
                {options.map((option) => (
                  <option key={option.dtype} value={option.dtype}>
                    {option.dtype === "q8" ? "Quantized (q8)" : "Full precision (fp32)"}
                    {option.file.size !== null ? ` · ${formatBytes(option.file.size)}` : ""}
                  </option>
                ))}
              </SelectField>
            </Field>
          )}
        </div>
      )}
    </Card>
  );
}

/** The head's own settings. */
export function HeadSettingsCard({ ft }: { ft: FineTuneController }) {
  const { head } = ft;
  const { settings } = head;
  const same = (Object.keys(HEAD_DEFAULTS) as (keyof typeof HEAD_DEFAULTS)[]).every((key) => settings[key] === HEAD_DEFAULTS[key]);
  return (
    <Card className="space-y-4 p-4">
      <SectionHeader title="Settings" description="A straight line through the encoder's vectors is usually enough. Add a hidden layer only if it is not." />
      <div className="grid gap-3 @xl:grid-cols-3">
        <Field label="Hidden layer" htmlFor="head-hidden" hint="None is a linear probe: one softmax layer.">
          <SelectField id="head-hidden" className="w-full" value={String(settings.hidden)} onChange={(event) => head.patchSettings({ hidden: Number(event.target.value) })}>
            {HIDDEN_CHOICES.map((units) => (
              <option key={units} value={units}>
                {units === 0 ? "None (a linear probe)" : `${units} units`}
              </option>
            ))}
          </SelectField>
        </Field>
        <NumberField id="head-epochs" label="Epochs (at most)" value={settings.epochs} onChange={(epochs) => head.patchSettings({ epochs })} max={1000} />
        <NumberField id="head-batch" label="Batch size" value={settings.batchSize} onChange={(batchSize) => head.patchSettings({ batchSize })} max={4096} />
        <NumberField id="head-lr" label="Learning rate" value={settings.learningRate} onChange={(learningRate) => head.patchSettings({ learningRate })} min={1e-9} max={1} step="any" />
        <NumberField id="head-patience" label="Stop after" value={settings.earlyStopPatience} onChange={(earlyStopPatience) => head.patchSettings({ earlyStopPatience })} min={0} max={50} hint="Epochs without improvement on validation; 0 never stops early. The best epoch is the one kept." />
        <Field label="Name of the tuned model" htmlFor="head-name">
          <TextInput id="head-name" value={ft.outputName} onChange={(event) => ft.setCustomName(event.target.value)} />
        </Field>
      </div>
      {!same && (
        <button type="button" className="text-[11.5px] text-primary underline-offset-2 hover:underline" onClick={head.resetSettings}>
          Back to the defaults
        </button>
      )}
    </Card>
  );
}

export function HeadChecksCard({ ft }: { ft: FineTuneController }) {
  // "Reading what the model holds…" is said on the model's own card; here it would only be a check that has not finished.
  return <FindingsCard findings={ft.head.plan.findings.filter((finding) => finding.id !== "reading-encoder")} />;
}

/** Start, with what has to be true first, what it will do, and how long the reading is likely to take. */
export function HeadStartBar({ ft }: { ft: FineTuneController }) {
  const { head } = ft;
  const { plan } = head;
  const blocking = plan.findings.find((finding) => finding.severity === "blocking");
  const why = !ft.hub ? "Choose an encoder." : !ft.dataset ? "Choose a dataset to learn from." : blocking ? "Fix what the checks above say." : null;
  const file = head.support?.options.find((option) => option.dtype === head.dtype)?.file;
  const noun = head.support?.kind === "image" ? "pictures" : "texts";
  const reading = plan.rowsToEmbed > 0 ? `${plan.rowsToEmbed.toLocaleString()} ${noun} to read${plan.estimateSeconds !== null ? `, about ${plan.estimateSeconds < 60 ? `${plan.estimateSeconds} s` : `${Math.round(plan.estimateSeconds / 60)} min`} at the speed measured on this device` : ""}` : null;
  return (
    <Card className="flex flex-wrap items-center gap-4 p-4">
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{why ?? "Ready."}</p>
        <p className="mt-0.5 text-[12px] text-muted-foreground">
          {ft.waiting ??
            [
              file?.size ? `The encoder (${formatBytes(file.size)}) is downloaded the first time, and the browser keeps it.` : "The encoder is downloaded the first time, and the browser keeps it.",
              reading,
              `Up to ${HEAD_MAX_ROWS.toLocaleString()} rows.`,
            ]
              .filter(Boolean)
              .join(" ")}
        </p>
      </div>
      {(head.support?.kind === "text" || head.support?.kind === "image") && ft.hub && head.inputColumn && head.labelColumn && (
        <HubButton
          variant="outline"
          size="lg"
          disabled={!plan.ready || ft.running}
          title="Draw this head on the Model Builder's canvas, to add layers or change them there. It trains the same way, in this browser."
          onClick={() =>
            openHubGraphInBuilder(
              headGraphFromSettings({ modelId: ft.hub!.selection.modelId, kind: head.support?.kind === "image" ? "image" : "text", textColumn: head.inputColumn!, labelColumn: head.labelColumn!, classes: plan.classNames.length, hidden: head.settings.hidden, dropout: head.settings.dropout }),
              { name: ft.outputName, epochs: head.settings.epochs, batchSize: head.settings.batchSize, earlyStopPatience: head.settings.earlyStopPatience, datasetAssetId: ft.datasetAssetId },
            )
          }
        >
          Open as a graph
        </HubButton>
      )}
      <HubButton variant="gradient" size="lg" disabled={!plan.ready || ft.running} busy={ft.running} onClick={() => void head.start()}>
        Tune the head
      </HubButton>
    </Card>
  );
}
