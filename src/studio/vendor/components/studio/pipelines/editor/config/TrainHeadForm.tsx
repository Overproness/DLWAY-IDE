"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { HEAD_DEFAULTS, HIDDEN_CHOICES } from "@/lib/fineTune/head/defaults";
import { RECOMMENDED_ENCODERS } from "@/lib/fineTune/head/encoderSupport";
import type { TrainHeadAdapterConfig } from "@/lib/pipelines/adapters/trainHeadAdapter";

const FieldLabel = ({ children, htmlFor }: { children: string; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
  </Label>
);

const OTHER = "__other__";

export function TrainHeadForm({ config, update }: { config: TrainHeadAdapterConfig; update: (config: TrainHeadAdapterConfig) => void }) {
  const id = useId();
  const recommended = RECOMMENDED_ENCODERS.find((e) => e.modelId === config.encoderModelId);
  const pictures = config.encoderKind === "image";

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Trains a classifier on text or pictures, in the browser. A small pretrained model from Hugging Face (the encoder) reads each row and turns it into numbers, and a small head is trained on them, the way the Fine-Tune screen&rsquo;s head
        method does. The model it makes remembers its encoder, so Evaluate model, Batch predict and Deployment read text or pictures with it. The encoder is downloaded the first time (a few dozen MB) and kept by the browser.
      </p>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-encoder`}>Encoder</FieldLabel>
        <select
          id={`${id}-encoder`}
          className={`${hubSelectClass} w-full`}
          value={recommended ? recommended.modelId : OTHER}
          onChange={(e) => {
            const pick = RECOMMENDED_ENCODERS.find((r) => r.modelId === e.target.value);
            if (pick) update({ ...config, encoderModelId: pick.modelId, encoderKind: pick.kind });
            else update({ ...config, encoderModelId: "" });
          }}
        >
          {RECOMMENDED_ENCODERS.map((r) => (
            <option key={r.modelId} value={r.modelId}>
              {r.modelId} ({r.kind === "text" ? "text" : "pictures"})
            </option>
          ))}
          <option value={OTHER}>Another Hugging Face model…</option>
        </select>
        {recommended && <p className="text-[10px] text-muted-foreground">{recommended.note}</p>}
      </div>

      {!recommended && (
        <div className="grid grid-cols-[1fr_8rem] gap-2">
          <div className="space-y-1">
            <FieldLabel htmlFor={`${id}-model`}>Model id</FieldLabel>
            <Input id={`${id}-model`} value={config.encoderModelId} onChange={(e) => update({ ...config, encoderModelId: e.target.value })} placeholder="Xenova/all-MiniLM-L6-v2" className="h-8 text-xs" />
          </div>
          <div className="space-y-1">
            <FieldLabel htmlFor={`${id}-kind`}>Reads</FieldLabel>
            <select id={`${id}-kind`} className={`${hubSelectClass} w-full`} value={config.encoderKind} onChange={(e) => update({ ...config, encoderKind: e.target.value as "text" | "image" })}>
              <option value="text">Text</option>
              <option value="image">Pictures</option>
            </select>
          </div>
          <p className="col-span-2 text-[10px] text-muted-foreground">It has to be a model that makes a vector of its input and has ONNX files (Xenova/… models do); the Fine-Tune screen&rsquo;s head method checks a model against the Hub before you pick it.</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-input`}>{pictures ? "Picture column" : "Text column"}</FieldLabel>
          <Input id={`${id}-input`} value={config.inputColumn} onChange={(e) => update({ ...config, inputColumn: e.target.value })} placeholder={pictures ? "media_ref" : "review"} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-label`}>Class column</FieldLabel>
          <Input id={`${id}-label`} value={config.labelColumn} onChange={(e) => update({ ...config, labelColumn: e.target.value })} placeholder="sentiment" className="h-8 text-xs" />
        </div>
      </div>
      <p className="text-[10px] text-muted-foreground">
        {pictures ? "A dataset of pictures is a table with a media_ref column naming each file (import a folder of images in Data Hub, one folder for each class)." : "One row per text. A row with no text or no class is left out."} If the data has a
        split column its train and val rows are used; otherwise a fixed share of every class is held out to check against. At most 20,000 rows.
      </p>

      <div className="grid grid-cols-3 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-hidden`}>Hidden layer</FieldLabel>
          <select id={`${id}-hidden`} className={`${hubSelectClass} w-full`} value={config.hidden ?? HEAD_DEFAULTS.hidden} onChange={(e) => update({ ...config, hidden: Number(e.target.value) })}>
            {HIDDEN_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n === 0 ? "None (linear)" : `${n} units`}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-epochs`}>Epochs (at most)</FieldLabel>
          <Input id={`${id}-epochs`} type="number" min={1} max={1000} value={config.epochs ?? HEAD_DEFAULTS.epochs} onChange={(e) => update({ ...config, epochs: Math.max(1, Math.trunc(Number(e.target.value) || HEAD_DEFAULTS.epochs)) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-lr`}>Learning rate</FieldLabel>
          <Input id={`${id}-lr`} type="number" step="0.001" min={0.0001} max={1} value={config.learningRate ?? HEAD_DEFAULTS.learningRate} onChange={(e) => update({ ...config, learningRate: Number(e.target.value) || HEAD_DEFAULTS.learningRate })} className="h-8 text-xs" />
        </div>
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-name`}>Model name (optional)</FieldLabel>
        <Input id={`${id}-name`} value={config.modelName ?? ""} onChange={(e) => update({ ...config, modelName: e.target.value || undefined })} placeholder="the class column, read from the text column" className="h-8 text-xs" />
      </div>
    </>
  );
}
