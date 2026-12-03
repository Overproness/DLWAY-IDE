"use client";

// The thin strip above the canvas that says whether the dashboard keeps itself up to date: the interval, when it last looked and when the data last changed, and a button to look now. Off, it is a single quiet line.
import { RefreshCw } from "lucide-react";
import { REFRESH_CHOICES, describeRefresh, type AutoRefreshSettings, type AutoRefreshState } from "./autoRefresh";

export function AutoRefreshBar({ settings, state, onChange, onRefreshNow, now }: { settings: AutoRefreshSettings; state: AutoRefreshState; onChange: (patch: Partial<AutoRefreshSettings>) => void; onRefreshNow: () => void; now: number }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-studio-border bg-studio-panel/60 px-3 py-1 text-[11px] text-muted-foreground" data-auto-refresh>
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={settings.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} aria-label="Refresh the data automatically" />
        Refresh automatically
      </label>
      {settings.enabled && (
        <>
          <label className="flex items-center gap-1">
            every
            <select value={settings.everyMinutes} onChange={(e) => onChange({ everyMinutes: Number(e.target.value) })} aria-label="Minutes between checks" className="rounded border border-border bg-background px-1 py-0.5">
              {[...new Set([...REFRESH_CHOICES, settings.everyMinutes])].sort((a, b) => a - b).map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5" title="Redraw only the datasets whose rows changed">
            <input type="checkbox" checked={settings.onlyWhenChanged} onChange={(e) => onChange({ onlyWhenChanged: e.target.checked })} />
            only when the data changed
          </label>
          <span className={state.stopped ? "text-destructive" : undefined}>{describeRefresh(state, now)}</span>
          <button type="button" onClick={onRefreshNow} disabled={state.running} className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent disabled:opacity-50">
            <RefreshCw className={`h-3 w-3 ${state.running ? "animate-spin" : ""}`} /> Check now
          </button>
        </>
      )}
    </div>
  );
}
