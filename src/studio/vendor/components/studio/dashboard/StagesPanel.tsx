// dashboard/StagesPanel.tsx
// The dashboard in stages (Development, Test, Production): save the dashboard into a stage, compare a stage with the next, pick what to push, keep what must differ between stages with rules, push, and
// roll a push back. The stages are kept in this browser for the project.
import { useCallback, useEffect, useState } from "react";
import { Layers3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import { getProfile } from "@/lib/account-store";
import { getActiveProjectId } from "@/lib/project-store";
import { kvRead, kvWrite } from "@/lib/governance/kv";
import { captureStage, compareStages, defaultStages, pushStage, rollBack, type StageContent, type StageStore } from "@/lib/governance/stages";
import { recordActivity } from "@/lib/governance/activity";

const key = (projectId: string): string => `stages:${projectId}`;

export function StagesPanel({ current }: { current: () => StageContent }) {
  const projectId = getActiveProjectId();
  const [store, setStore] = useState<StageStore>(defaultStages());
  const [pick, setPick] = useState<{ from: string; paths: string[] } | null>(null);
  const [rules, setRules] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    if (!projectId) return;
    void kvRead<StageStore>(key(projectId), defaultStages()).then(setStore);
  }, [projectId]);
  const me = (() => { try { return getProfile().name?.trim() || "You"; } catch { return "You"; } })();
  const save = useCallback(async (next: StageStore) => {
    setStore(next);
    if (projectId) await kvWrite(key(projectId), next);
  }, [projectId]);
  const guard = async (run: () => Promise<void> | void) => {
    try {
      await run();
      setMessage(null);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  if (!projectId) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ToolButton icon={Layers3} label="Stages" hint="Development, test and production copies of the dashboard" />
      </PopoverTrigger>
      <PopoverContent className="w-[26rem] max-h-[75vh] space-y-3 overflow-auto p-3 text-xs" align="end">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Dashboard stages</p>
        {store.stages.map((stage, at) => {
          const next = store.stages[at + 1];
          const comparison = next ? compareStages(store, stage.id, next.id) : null;
          return (
            <section key={stage.id} className="rounded border border-border/60 p-2">
              <div className="flex items-center justify-between">
                <b>{stage.name}</b>
                <span className="text-muted-foreground">{stage.updatedAt ? `${new Date(stage.updatedAt).toLocaleDateString()} · ${stage.updatedBy}` : "empty"}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                <Button size="sm" variant="secondary" className="h-6 px-2 text-[10px]" onClick={() => void guard(() => save(captureStage(store, stage.id, current(), me, Date.now())))}>Save the dashboard here</Button>
                {next && stage.content && <Button size="sm" variant="outline" className="h-6 px-2 text-[10px]" onClick={() => setPick({ from: stage.id, paths: comparison!.differences.map((d) => d.path) })}>Compare with {next.name}{comparison ? ` (${comparison.differences.length})` : ""}</Button>}
              </div>
              {pick?.from === stage.id && next && comparison && (
                <div className="mt-2 space-y-1">
                  {comparison.differences.length === 0 && <p className="text-muted-foreground">{next.name} has everything {stage.name} has.</p>}
                  <ul className="max-h-40 space-y-0.5 overflow-auto">
                    {comparison.differences.map((d) => (
                      <li key={d.path}>
                        <label className="flex items-start gap-1.5">
                          <input type="checkbox" checked={pick.paths.includes(d.path)} onChange={(e) => setPick({ from: stage.id, paths: e.target.checked ? [...pick.paths, d.path] : pick.paths.filter((p) => p !== d.path) })} />
                          <span className="break-all"><b>{d.kind}</b> {d.path}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <textarea className="w-full rounded border border-border bg-transparent px-2 py-1 text-xs" rows={2} aria-label="Keep these as they are in the target" placeholder="Keep as they are there, one per line: parameters[env].currentValue" value={rules} onChange={(e) => setRules(e.target.value)} />
                  <Button size="sm" className="h-6 px-2 text-[10px]" disabled={pick.paths.length === 0} onClick={() => void guard(async () => {
                    const out = pushStage(store, stage.id, next.id, { by: me, now: Date.now(), id: globalThis.crypto.randomUUID(), paths: pick.paths, rules: rules.split("\n").map((r) => r.trim()).filter(Boolean).map((path) => ({ path })) });
                    await save(out.store);
                    void recordActivity(projectId, { kind: "share", action: `Pushed ${stage.name} to ${next.name}`, detail: `${out.deployment.pushed.length} change${out.deployment.pushed.length === 1 ? "" : "s"}` });
                    setPick(null);
                  })}>Push {pick.paths.length} to {next.name}</Button>
                </div>
              )}
            </section>
          );
        })}
        {store.deployments.length > 0 && (
          <section>
            <p className="mb-1 font-semibold">Pushes</p>
            <ul className="space-y-0.5">
              {[...store.deployments].reverse().slice(0, 8).map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2">
                  <span>{new Date(d.at).toLocaleString()} · {d.by}: {d.from} → {d.to} ({d.pushed.length})</span>
                  {!d.id.startsWith("rollback:") && <button className="underline" onClick={() => void guard(() => save(rollBack(store, d.id, me, Date.now())))}>Roll back</button>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {message && <p className="text-destructive" role="alert">{message}</p>}
      </PopoverContent>
    </Popover>
  );
}
