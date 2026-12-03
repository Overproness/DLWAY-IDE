// dashboard/VersionsPanel.tsx
// Undo, redo and the dashboard's named versions: save the dashboard as it is now under a name, and go back to any saved version (the dashboard as it was just before going back is kept as a version too).
import { useState } from "react";
import { History, Redo2, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import type { DashboardVersion } from "./history";
import type { MergeConflict, MergeResult, Resolution } from "@/lib/governance/merge";

interface VersionsPanelProps {
  versions: DashboardVersion[];
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: (name: string) => void;
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
  /** Branches: start one from the dashboard now, keep the dashboard now as a branch's latest, and merge a branch into the dashboard now (with the choices made for conflicts). */
  onStartBranch?: (name: string) => void;
  onUpdateBranch?: (id: string) => void;
  onMerge?: (id: string, resolutions: Record<string, Resolution>) => MergeResult<unknown> | null;
}

export function VersionsPanel({ versions, canUndo, canRedo, onUndo, onRedo, onSave, onRestore, onDelete, onStartBranch, onUpdateBranch, onMerge }: VersionsPanelProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [branchName, setBranchName] = useState("");
  const [merging, setMerging] = useState<{ id: string; name: string; conflicts: MergeConflict[]; taken: number } | null>(null);
  const [choices, setChoices] = useState<Record<string, Resolution>>({});
  const [done, setDone] = useState<string | null>(null);
  const merge = (id: string, label: string, resolutions: Record<string, Resolution>) => {
    const result = onMerge?.(id, resolutions);
    if (!result) return;
    if (result.conflicts.length > 0) {
      setMerging({ id, name: label, conflicts: result.conflicts, taken: result.taken.length });
      return;
    }
    setMerging(null);
    setChoices({});
    setDone(`Merged “${label}”: ${result.taken.length} change${result.taken.length === 1 ? "" : "s"} taken from it.`);
  };
  return (
    <>
      <ToolButton icon={Undo2} label="Undo" hint="Ctrl+Z" disabled={!canUndo} onClick={onUndo} />
      <ToolButton icon={Redo2} label="Redo" hint="Ctrl+Y" disabled={!canRedo} onClick={onRedo} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <ToolButton icon={History} label="Versions" hint="Save named versions of the dashboard and go back to one" />
        </PopoverTrigger>
        <PopoverContent className="w-80 space-y-2 p-3" align="end">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Versions of this dashboard</div>
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              onSave(name.trim() || `Version ${versions.length + 1}`);
              setName("");
            }}
          >
            <input className="h-7 flex-1 rounded border border-studio-border bg-studio-bg px-2 text-xs" aria-label="Version name" placeholder="Name this version" value={name} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" size="sm">Save</Button>
          </form>
          {versions.length === 0 ? (
            <div className="text-[11px] text-muted-foreground/60">No versions saved yet.</div>
          ) : (
            <ul className="max-h-56 space-y-0.5 overflow-auto">
              {versions.map((v) => (
                <li key={v.id} className="group flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted/50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{v.name}</span>
                    <span className="block text-[10px] text-muted-foreground">{new Date(v.at).toLocaleString()}{v.auto ? " · automatic" : ""}</span>
                  </span>
                  {v.branch && onUpdateBranch && <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" title="Keep the dashboard as it is now as this branch" onClick={() => onUpdateBranch(v.id)}>Save here</Button>}
                  {v.branch && onMerge && <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => merge(v.id, v.branch!, {})}>Merge</Button>}
                  <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => { onRestore(v.id); setOpen(false); }}>Restore</Button>
                  <button className="opacity-0 group-hover:opacity-60 hover:!opacity-100" aria-label={`Delete ${v.name}`} onClick={() => onDelete(v.id)}>
                    <Trash2 className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {onStartBranch && (
            <form
              className="flex gap-1.5 border-t border-studio-border pt-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (branchName.trim()) onStartBranch(branchName.trim());
                setBranchName("");
              }}
            >
              <input className="h-7 flex-1 rounded border border-studio-border bg-studio-bg px-2 text-xs" aria-label="Branch name" placeholder="Start a branch from this dashboard" value={branchName} onChange={(e) => setBranchName(e.target.value)} />
              <Button type="submit" size="sm" variant="secondary">Branch</Button>
            </form>
          )}
          {merging && (
            <div className="space-y-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs" role="group" aria-label="Conflicts to settle">
              <p className="font-semibold">“{merging.name}” and this dashboard both changed {merging.conflicts.length} thing{merging.conflicts.length === 1 ? "" : "s"} differently ({merging.taken} others merged by themselves).</p>
              {merging.conflicts.map((c) => (
                <div key={c.path} className="space-y-0.5">
                  <p className="break-all text-[11px]">{c.path}</p>
                  <div className="flex gap-3">
                    <label className="flex items-center gap-1"><input type="radio" name={c.path} checked={(choices[c.path] ?? "ours") === "ours"} onChange={() => setChoices((p) => ({ ...p, [c.path]: "ours" }))} /> Keep mine</label>
                    <label className="flex items-center gap-1"><input type="radio" name={c.path} checked={choices[c.path] === "theirs"} onChange={() => setChoices((p) => ({ ...p, [c.path]: "theirs" }))} /> Take the branch’s</label>
                  </div>
                </div>
              ))}
              <div className="flex gap-1.5">
                <Button size="sm" onClick={() => merge(merging.id, merging.name, Object.fromEntries(merging.conflicts.map((c) => [c.path, choices[c.path] ?? "ours"])))}>Merge</Button>
                <Button size="sm" variant="ghost" onClick={() => { setMerging(null); setChoices({}); }}>Cancel</Button>
              </div>
            </div>
          )}
          {done && <p className="text-xs text-green-700" role="status">{done}</p>}
        </PopoverContent>
      </Popover>
    </>
  );
}
