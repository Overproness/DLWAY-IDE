"use client";

import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { websocketProblem } from "@/lib/dataHub/streaming/records";
import type { CaptureWebSocketAdapterConfig } from "@/lib/pipelines/adapters/captureWebSocketAdapter";
import { OutputDatasetSection } from "./OutputDatasetSection";

export function CaptureWebSocketForm({ config, update }: { config: CaptureWebSocketAdapterConfig; update: (config: CaptureWebSocketAdapterConfig) => void }) {
  const id = useId();
  const problem = config.url.trim() ? websocketProblem(config.url) : null;
  return <>
    <p className="text-xs leading-relaxed text-muted-foreground">Collect a bounded stream window, save it as a dataset version, then pass it to downstream steps. Runs in this browser while Studio is open. Serial and USB devices can be captured through Data Hub → Add data → Live stream / device, then used here with Read Dataset.</p>
    <div className="space-y-1.5"><Label htmlFor={`${id}-url`}>WebSocket address</Label><Input id={`${id}-url`} value={config.url} onChange={event => update({ ...config, url: event.target.value })} placeholder="wss://example.com/stream" className="text-xs" />{problem && <p className="text-xs text-destructive">{problem}</p>}<p className="text-xs text-muted-foreground">The server must accept this site’s origin and start sending on connection. No subscription messages are sent. The address is saved in pipeline exports; avoid embedding secret tokens.</p></div>
    <div className="space-y-1.5"><Label htmlFor={`${id}-format`}>Record format</Label><select id={`${id}-format`} value={config.format} onChange={event => update({ ...config, format: event.target.value as "jsonl" | "text" })} className="w-full rounded-md border border-input bg-background p-2 text-xs"><option value="jsonl">JSON Lines</option><option value="text">Text lines</option></select></div>
    <div className="grid grid-cols-2 gap-3"><div className="space-y-1.5"><Label htmlFor={`${id}-duration`}>Duration (seconds)</Label><Input id={`${id}-duration`} type="number" min={1} max={600} value={config.durationSeconds} onChange={event => update({ ...config, durationSeconds: Number(event.target.value) })} /></div><div className="space-y-1.5"><Label htmlFor={`${id}-limit`}>Maximum records</Label><Input id={`${id}-limit`} type="number" min={1} max={50000} value={config.maxRecords} onChange={event => update({ ...config, maxRecords: Number(event.target.value) })} /></div></div>
    <p className="text-xs leading-relaxed text-muted-foreground">Stops at the duration or record limit, whichever comes first; 20 MB maximum. Unexpected disconnects preserve received records with a note in the run. Output is a partial stream window, so it cannot establish that missing rows should be deleted.</p>
    <OutputDatasetSection value={config.output} onChange={output => update({ ...config, output })} excludeDatasetIds={[]} defaultNameHint="WebSocket capture" />
  </>;
}
