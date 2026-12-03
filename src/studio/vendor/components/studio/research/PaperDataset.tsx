"use client";

// The benchmark a paper names (M9, §4.4): where it is, at which revision it was checked, what its source says of the licence, the official split, and a button that opens the Data Hub's
// Hugging Face import on it. A near name is offered, never taken as a match.

import { ExternalLink } from "lucide-react";
import { matchDataset, suggestDatasets, type RegistryEntry } from "@/lib/research/datasets/registry";
import { requestOpenView } from "@/lib/studioNavigation";
import { HubButton } from "../datahub/ui/hub";

function Entry({ entry, near }: { entry: RegistryEntry; near: boolean }) {
  const source = entry.source!;
  return (
    <div className="rounded-[10px] border border-border bg-foreground/[0.02] px-3 py-2.5 text-[12px] leading-snug">
      <p className="font-medium text-foreground">
        {near ? "Did the paper mean " : ""}
        {entry.name}
        {near ? "?" : ""}
      </p>
      <p className="text-muted-foreground">
        {entry.split.note} Hugging Face <span className="font-mono">{source.id}</span>
        {source.revision ? <> at <span className="font-mono">{source.revision.slice(0, 7)}</span></> : null}. Licence: {entry.licence ?? "not checked"}.
      </p>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">{entry.attribution}</p>
      <HubButton size="xs" variant="outline" className="mt-2" onClick={() => requestOpenView({ view: "data", payload: { huggingFace: source.id } })}>
        <ExternalLink aria-hidden className="h-3 w-3" /> Get this dataset
      </HubButton>
    </div>
  );
}

export function PaperDataset({ name, native }: { name: string; /** A PyTorch project, whose machine can download a benchmark itself. */ native?: boolean }) {
  const exact = matchDataset(name);
  const near = exact ? [] : suggestDatasets(name);
  const entries = exact ? [exact] : near;
  if (entries.length === 0 || entries.every((e) => !e.source)) return null;
  return (
    <div className="mb-3 space-y-2" aria-label="The paper's dataset">
      {entries.filter((e) => e.source).map((entry) => (
        <Entry key={entry.id} entry={entry} near={!exact} />
      ))}
      {native && <p className="text-[11.5px] leading-snug text-muted-foreground">A PyTorch run can also download it on the machine that runs it: set &quot;Benchmark the machine downloads&quot; in Configuration.</p>}
    </div>
  );
}
