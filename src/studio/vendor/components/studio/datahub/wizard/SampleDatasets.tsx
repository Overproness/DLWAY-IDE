"use client";

import { useState } from "react";
import { Database, Loader2 } from "lucide-react";
import { SAMPLES, type SampleId } from "@/lib/dataHub/samples";
import { Callout } from "../ui/hub";

export function SampleDatasets({ onImport }: { onImport: (id: SampleId) => Promise<void> }) {
  const [busy, setBusy] = useState<SampleId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async (id: SampleId) => {
    setBusy(id); setError(null);
    try { await onImport(id); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(null); }
  };
  return <div className="space-y-3">
    <p className="text-sm leading-relaxed text-muted-foreground">These samples are always available. Add one alongside your own data to try profiling, cleaning, image annotations or relationships.</p>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {SAMPLES.map(sample => <button key={sample.id} type="button" disabled={busy !== null} onClick={() => void load(sample.id)} className="flex gap-3 rounded-xl border border-border p-4 text-left transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-wait disabled:opacity-60">
        {busy === sample.id ? <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin motion-reduce:animate-none text-primary" /> : <Database className="mt-0.5 h-5 w-5 shrink-0 text-primary" />}
        <span className="flex flex-col gap-1"><span className="text-sm font-semibold">{sample.name}</span><span className="text-xs text-primary">{sample.tag}</span><span className="text-xs leading-relaxed text-muted-foreground">{sample.description}</span></span>
      </button>)}
    </div>
    {busy && <p role="status" className="text-xs text-muted-foreground">Adding {SAMPLES.find(sample => sample.id === busy)?.name}…</p>}
    {error && <Callout tone="danger"><span role="alert">{error}</span></Callout>}
  </div>;
}
