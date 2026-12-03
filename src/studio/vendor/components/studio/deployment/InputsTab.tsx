"use client";

// Inputs and outputs: what the model takes and gives, in a person's words, with everything that could not be told written down as a finding.
// Every edit here is a correction kept on the deployment (and applied over what the model recorded), never a change to the model.

import { Info, TriangleAlert } from "lucide-react";
import type { Finding, ModelSignature, SignatureCorrections, SignatureField } from "@/lib/deploy/signature/types";
import { describeInput } from "@/lib/deploy/runtime/describe";
import { Callout, Segmented, Toggle } from "../datahub/ui/hub";
import { Card, Disclosure, SectionHeader, SelectField, TextInput } from "../research/kit";
import { Caption } from "./ui";
import type { DeploymentController } from "./useDeployment";

type FieldEdit = NonNullable<SignatureCorrections["fields"]>[string];

function range(field: SignatureField): string {
  return field.min !== undefined && field.max !== undefined ? `${field.min} to ${field.max}` : "no range known";
}

function FieldsTable({ fields, corrections, onChange }: { fields: SignatureField[]; corrections: SignatureCorrections; onChange: (next: SignatureCorrections) => void }) {
  const edit = (name: string, patch: FieldEdit, remove: (keyof FieldEdit)[] = []) => {
    const previous = { ...(corrections.fields?.[name] ?? {}) };
    for (const key of remove) delete previous[key];
    onChange({ ...corrections, fields: { ...corrections.fields, [name]: { ...previous, ...patch } } });
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[600px] border-collapse text-[12.5px]">
        <thead>
          <tr className="text-left">
            {["Column", "Shown as", "Kind", "Seen in training", "Starts at", "Needed"].map((heading) => (
              <th key={heading} scope="col" className="pb-2 pr-3 font-normal">
                <Caption>{heading}</Caption>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => {
            const numeric = field.type === "number" || field.type === "integer";
            return (
              <tr key={field.name} className="border-t border-border/70 align-middle">
                <th scope="row" className="py-2 pr-3 text-left font-mono text-[11.5px] font-normal text-foreground/90">
                  {field.name}
                </th>
                <td className="py-2 pr-3">
                  <TextInput aria-label={`How ${field.name} is shown`} value={field.label} onChange={(e) => edit(field.name, { label: e.target.value })} className="min-w-[110px]" />
                </td>
                <td className="py-2 pr-3">
                  {numeric ? (
                    <Segmented size="sm" className="flex-nowrap" value={field.type} onChange={(type) => edit(field.name, { type })} options={[{ value: "number", label: "number" }, { value: "integer", label: "integer" }]} />
                  ) : (
                    <span className="text-muted-foreground">{field.type === "boolean" ? "yes / no" : field.type}</span>
                  )}
                </td>
                <td className="py-2 pr-3 font-mono text-[11.5px] text-muted-foreground">{range(field)}</td>
                <td className="py-2 pr-3">
                  <TextInput
                    aria-label={`What ${field.name} starts at`}
                    value={field.default === undefined ? "" : String(field.default)}
                    onChange={(e) => (e.target.value === "" ? edit(field.name, {}, ["default"]) : edit(field.name, { default: numeric && Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : e.target.value }))}
                    className="w-[76px] font-mono"
                  />
                </td>
                <td className="py-2">
                  <Toggle checked={field.required} onChange={(required) => edit(field.name, { required })} label={`${field.name} is needed`} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LabelsEditor({ signature, corrections, onChange }: { signature: ModelSignature; corrections: SignatureCorrections; onChange: (next: SignatureCorrections) => void }) {
  const [only] = signature.outputs;
  if (signature.outputs.length !== 1 || (only.kind !== "classes" && only.kind !== "binary")) return null;
  const labels = only.labels;
  const set = (index: number, value: string) => onChange({ ...corrections, classNames: labels.map((l, i) => (i === index ? value : l)) });
  return (
    <div className="space-y-1.5">
      <Caption>Labels</Caption>
      <div className="flex flex-wrap items-center gap-2">
        {labels.map((label, i) => (
          <div key={i} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden className="text-muted-foreground">{only.kind === "binary" ? "→" : "·"}</span>}
            <TextInput aria-label={`Name of class ${i + 1}`} value={label} onChange={(e) => set(i, e.target.value)} className="w-[130px]" />
          </div>
        ))}
        {only.kind === "binary" && <span className="rounded-full border border-primary/40 bg-primary/[0.08] px-2 py-0.5 text-[11px] text-primary">second label = the probability</span>}
      </div>
    </div>
  );
}

function FindingRow({ finding }: { finding: Finding }) {
  const tone = finding.severity === "blocking" ? "danger" : finding.severity === "warning" ? "warn" : "neutral";
  return (
    <Callout tone={tone} icon={finding.severity === "info" ? <Info className="h-3.5 w-3.5" /> : <TriangleAlert className="h-3.5 w-3.5" />}>
      <span className="font-medium">{finding.message}</span>
      {finding.fix && <span className="text-muted-foreground"> {finding.fix}</span>}
    </Callout>
  );
}

const STEP_WORDS: Record<string, string> = {
  fill: "fill what is missing",
  affine: "scale a number",
  clip: "limit a number to a range",
  flag: "flag an outlier",
  onehot: "turn a category into columns of 0 and 1",
  ordinal: "turn a category into a whole number",
  lookup: "replace a category",
  case: "change the case of a text",
  trim: "trim spaces",
  dateParts: "take the parts of a date",
  tfidf: "weigh the words of a text",
  rename: "rename a column",
};

/** What the preparation does, in a sentence: each kind of step once, with how many. */
function describeSteps(program: { steps: { op: string }[] }): string {
  const counts = new Map<string, number>();
  for (const step of program.steps) counts.set(step.op, (counts.get(step.op) ?? 0) + 1);
  return [...counts.entries()].map(([op, n]) => `${STEP_WORDS[op] ?? op}${n > 1 ? ` (${n} times)` : ""}`).join("; ");
}

/** The preparation the model was trained behind, when the project knows it: whether visitors enter the values as they are in the person's data, and why not when they cannot. */
function Preparation({ controller }: { controller: DeploymentController }) {
  const { prep, setInputMode } = controller;
  if (!prep.found || !prep.lowered) return null;
  const { lowered } = prep;
  return (
    <Card className="space-y-3 p-4">
      <SectionHeader
        level={3}
        title="What visitors enter"
        description={`The model was trained on data prepared by ${prep.found.name}. ${lowered.ok ? "That preparation can go with the model, so visitors can enter their values as they are in your data." : "It cannot go with the model yet, so visitors enter the numbers the model reads."}`}
      />
      {lowered.ok ? (
        <>
          <Segmented
            value={prep.usingRaw ? "raw" : "features"}
            onChange={(mode) => setInputMode(mode as "raw" | "features")}
            options={[
              { value: "raw", label: "The values in your data" },
              { value: "features", label: "The numbers the model reads" },
            ]}
          />
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">
            {prep.usingRaw
              ? `The page asks for ${lowered.inputs.map((i) => i.name).join(", ")}, and does what the preparation did: ${describeSteps(lowered.program) || "nothing to the values"}. A column left blank is filled as in training where the preparation filled it. The answer of a model that predicts a scaled number is given back in the units of your data.`
              : "The page asks for the numbers after preparation (a scaled income, a column of 0 and 1 for each category), which is harder to use but needs nothing else."}
          </p>
          {lowered.skipped.length > 0 && <p className="text-[11.5px] text-muted-foreground">Steps that choose rows (filters, sorting, resampling) have nothing to do for one row asked about, and are left out: {lowered.skipped.join(", ")}.</p>}
        </>
      ) : (
        <ul className="space-y-1.5">
          {lowered.blockers.map((blocker) => (
            <li key={`${blocker.stepId}-${blocker.reason}`}>
              <Callout tone="warn">{blocker.reason}</Callout>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function InputsTab({ controller }: { controller: DeploymentController }) {
  const { working, corrections, setCorrections } = controller;
  const resolved = working?.resolved;
  if (!working || !resolved) {
    return <p className="py-6 text-[12.5px] text-muted-foreground">{working?.error ?? "Reading the model…"}</p>;
  }
  const { signature, findings } = resolved;
  const unknown = findings.some((f) => f.id === "input-unknown" || f.id === "output-unknown");
  const input = signature.input;
  const profile = working.profile;
  const heads = signature.outputs.length > 1;

  return (
    <div className="flex flex-col gap-4">
      <Preparation controller={controller} />
      <Card className="space-y-3 p-4">
        <SectionHeader level={3} title="What it takes" description={input.kind === "tabular" ? (input.prep ? "A table row, with the columns as they are in your data." : "A table row: one value per column the model was trained on.") : `${describeInput(input)}.`} />
        {input.kind === "tabular" ? <FieldsTable fields={input.fields} corrections={corrections} onChange={setCorrections} /> : null}
        {input.kind === "encoded" && (
          <p className="text-[12.5px] text-muted-foreground">
            A head on <span className="font-mono">{input.encoder.modelId}</span>: the encoder reads the {input.source === "text" ? "text" : "picture"} here in the visitor&apos;s browser and the head answers from the {input.encoder.dimension} numbers it makes. The first visit downloads the encoder from Hugging Face; the browser keeps it.
          </p>
        )}
        {input.kind === "image" && (
          <div className="space-y-1.5">
            <Caption>Pixel values the model was trained on</Caption>
            <Segmented
              size="sm"
              value={input.scale}
              onChange={(scale) => setCorrections({ ...corrections, scale })}
              options={[
                { value: "0..1", label: "0 to 1" },
                { value: "-1..1", label: "-1 to 1" },
              ]}
            />
            <p className="text-[11.5px] leading-snug text-muted-foreground">A picture is scaled to {input.width} × {input.height} and its pixel values to this range before the model sees it. Models made with Teachable Machine, and many built on MobileNet, expect -1 to 1.</p>
          </div>
        )}
        {input.kind === "text" && <p className="text-[12.5px] text-muted-foreground">The text is cut or padded to {input.maxLength} words and turned into numbers with the {input.tokenizer.scheme} scheme.</p>}
        {input.kind === "audio" && <p className="text-[12.5px] text-muted-foreground">Audio input is not supported for models trained in DLWAY yet.</p>}
      </Card>

      <Card className="space-y-3 p-4">
        <SectionHeader
          level={3}
          title="What it gives"
          description={heads ? `${signature.outputs.length} outputs, each read by its own task: ${signature.outputs.map((o) => o.name).join(", ")}.` : signature.outputs[0]?.kind === "binary" ? "One sigmoid unit: the probability of the second label." : signature.outputs[0]?.kind === "classes" ? "One score per class." : signature.outputs[0]?.kind === "number" ? "One number." : "The model's raw numbers."}
        />
        <LabelsEditor signature={signature} corrections={corrections} onChange={setCorrections} />
        {working.deployment.onnx && signature.outputs.some((o) => o.kind === "classes") && (
          <div className="space-y-1.5">
            <Caption>The model&apos;s scores are</Caption>
            <Segmented
              size="sm"
              value={corrections.scores ?? (signature.outputs.some((o) => o.kind === "classes" && o.form === "logits") ? "raw" : "probabilities")}
              onChange={(scores) => setCorrections({ ...corrections, scores })}
              options={[
                { value: "raw", label: "Raw scores" },
                { value: "probabilities", label: "Probabilities" },
              ]}
            />
            <p className="text-[11.5px] leading-snug text-muted-foreground">A file does not always say. Raw scores are made into probabilities with a softmax; probabilities are shown as they are.</p>
          </div>
        )}
        {heads && (
          <ul className="space-y-1 text-[12.5px] text-muted-foreground">
            {signature.outputs.map((output) => (
              <li key={output.name}>
                <span className="font-mono text-foreground/90">{output.name}</span>: {output.kind === "classes" || output.kind === "binary" ? `one of ${output.labels.join(", ")}` : output.kind === "number" ? "a number" : output.kind}
              </li>
            ))}
          </ul>
        )}
        <Disclosure summary="Something wrong? Say what it takes and gives" defaultOpen={unknown}>
          <div className="grid gap-3 @lg:grid-cols-2">
            <label className="flex flex-col gap-1">
              <Caption>It takes</Caption>
              <SelectField
                aria-label="What the model takes"
                value={corrections.modality?.input ?? ""}
                onChange={(e) => setCorrections({ ...corrections, modality: { ...corrections.modality, input: (e.target.value || undefined) as NonNullable<SignatureCorrections["modality"]>["input"] } })}
              >
                <option value="">What the model recorded</option>
                <option value="tabular">A row of values</option>
                <option value="image">A picture</option>
                <option value="text">Text</option>
                <option value="audio">Audio</option>
              </SelectField>
            </label>
            <label className="flex flex-col gap-1">
              <Caption>It gives</Caption>
              <SelectField
                aria-label="What the model gives"
                value={corrections.modality?.output ?? ""}
                disabled={heads}
                onChange={(e) => setCorrections({ ...corrections, modality: { ...corrections.modality, output: (e.target.value || undefined) as NonNullable<SignatureCorrections["modality"]>["output"] } })}
              >
                <option value="">What the model recorded</option>
                <option value="classification">Classes</option>
                <option value="regression">A number</option>
                <option value="text">Text</option>
                <option value="image">A picture</option>
              </SelectField>
            </label>
          </div>
          <p className="mt-2 text-[11.5px] text-muted-foreground">This is kept with the deployment. The model itself is not changed.</p>
        </Disclosure>
      </Card>

      <div className="space-y-2">
        <Caption>Findings</Caption>
        {profile ? (
          <Callout tone="neutral" icon={<Info className="h-3.5 w-3.5" />}>
            Ranges and starting values come from the Data Hub&apos;s profile of <span className="font-medium">{profile.source}</span>, the data this model was trained on.
          </Callout>
        ) : null}
        {findings.filter((f) => f.id !== "field-ranges-unknown" || !profile).map((finding) => (
          <FindingRow key={finding.id} finding={finding} />
        ))}
        {findings.length === 0 && profile === null && <p className="text-[12.5px] text-muted-foreground">Nothing is in doubt about this model.</p>}
      </div>
    </div>
  );
}
