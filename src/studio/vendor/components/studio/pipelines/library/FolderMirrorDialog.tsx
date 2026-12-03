"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { HubButton } from "@/components/studio/datahub/ui/hub";
import { formatRelativeTime } from "@/components/studio/datahub/ui/format";
import type { FolderPipeline, MirrorState } from "@/lib/pipelines/portability/folderMirror";

type Scan = { ok: true; pipelines: FolderPipeline[] } | { ok: false; reason: string };
interface Snapshot {
  state: MirrorState;
  scan: Scan;
}

/** "Project folder": whether the pipelines are copied into the project's folder on disk, what is there, and how to save or restore them. */
export function FolderMirrorButton({ projectId, onChanged }: { projectId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground">
        Project folder
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Pipelines in the project folder</DialogTitle>
            <DialogDescription>
              Pipelines live in this browser. With the project&rsquo;s folder open they are also copied into it as plain files under <span className="font-mono">.dlway/pipelines/</span>, definitions, published revisions and small run
              summaries, so they can be kept in git or brought back later.
            </DialogDescription>
          </DialogHeader>
          {open && <MirrorBody projectId={projectId} onChanged={onChanged} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function MirrorBody({ projectId, onChanged }: { projectId: string; onChanged: () => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Bumped after anything that changes what is shown, so the status is read again.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const mirror = await import("@/lib/pipelines/portability/folderMirror");
      const [state, scan] = await Promise.all([mirror.getMirrorState(projectId), mirror.scanFolderPipelines(projectId, { prompt: false })]);
      if (!cancelled) setSnapshot({ state, scan });
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, reloadKey]);

  const refresh = () => setReloadKey((k) => k + 1);

  const saveAll = async () => {
    setBusy("save");
    try {
      const mirror = await import("@/lib/pipelines/portability/folderMirror");
      const result = await mirror.mirrorEverything(projectId, { prompt: true });
      if (result.ok) toast.success(`Saved ${result.pipelines ?? 0} pipeline${result.pipelines === 1 ? "" : "s"} and ${result.runs ?? 0} run summar${result.runs === 1 ? "y" : "ies"} to the project folder.`);
      else toast.error(result.reason);
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const toggle = async (enabled: boolean) => {
    const mirror = await import("@/lib/pipelines/portability/folderMirror");
    await mirror.setMirrorEnabled(projectId, enabled);
    refresh();
  };

  const restore = async (pipeline: FolderPipeline) => {
    setBusy(pipeline.id);
    try {
      const mirror = await import("@/lib/pipelines/portability/folderMirror");
      const result = await mirror.restoreFolderPipeline(projectId, pipeline.id, { prompt: true });
      if (!result.ok) return void toast.error(result.message);
      toast.success(`Restored "${result.report.definition.name}" as a draft. Nothing is published or run${result.report.codeSteps.length > 0 ? "; its code needs your trust again" : ""}.`);
      onChanged();
    } finally {
      setBusy(null);
      refresh();
    }
  };

  if (!snapshot) return <p className="text-xs text-muted-foreground">Looking at the project folder…</p>;
  const { state, scan } = snapshot;
  const missing = scan.ok ? scan.pipelines.filter((p) => !p.inLibrary) : [];

  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-1">
        {scan.ok ? (
          <p>
            <span className="font-medium text-hub-success">Connected.</span> {scan.pipelines.length === 0 ? "Nothing has been copied there yet." : `${scan.pipelines.length} pipeline${scan.pipelines.length === 1 ? " is" : "s are"} in the folder.`}
          </p>
        ) : (
          <p className="text-muted-foreground">{scan.reason}</p>
        )}
        {state.lastError && (
          <p className="text-hub-danger" role="alert">
            The last copy failed{state.lastErrorAt ? ` (${formatRelativeTime(state.lastErrorAt)})` : ""}: {state.lastError}
          </p>
        )}
        {!state.lastError && state.lastWriteAt && <p className="text-muted-foreground">Last copied {formatRelativeTime(state.lastWriteAt)}.</p>}
      </div>

      <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
        <span>
          <span className="block font-medium">Keep the folder up to date</span>
          <span className="block text-[11px] text-muted-foreground">Copy a pipeline whenever it is saved, published or run.</span>
        </span>
        <Switch checked={state.enabled} onCheckedChange={(checked) => void toggle(checked)} aria-label="Keep the project folder up to date" />
      </label>

      <div className="flex items-center gap-2">
        <HubButton variant="outline" size="sm" disabled={busy !== null} onClick={() => void saveAll()}>
          {busy === "save" ? "Saving…" : "Save all now"}
        </HubButton>
        <span className="text-[11px] text-muted-foreground">Asks the browser for permission to write, if it needs it.</span>
      </div>

      {scan.ok && (
        <div className="space-y-1.5">
          <p className="font-medium">In the folder but not in this project</p>
          {missing.length === 0 ? (
            <p className="text-muted-foreground">Every pipeline in the folder is already here.</p>
          ) : (
            <ul className="space-y-1.5">
              {missing.map((p) => (
                <li key={p.id} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{p.name}</span>
                    <span className="block text-[11px] text-muted-foreground">{p.problem ?? `${p.steps} step${p.steps === 1 ? "" : "s"}${p.savedAt ? ` · saved ${formatRelativeTime(p.savedAt)}` : ""}`}</span>
                  </span>
                  <HubButton variant="outline" size="sm" disabled={busy !== null || !!p.problem} onClick={() => void restore(p)}>
                    {busy === p.id ? "Restoring…" : "Restore"}
                  </HubButton>
                </li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-muted-foreground">Restoring brings back the pipeline&rsquo;s steps as a draft. Datasets and models aren&rsquo;t in the folder, so any it uses that are missing here show up under &ldquo;Missing assets&rdquo;.</p>
        </div>
      )}
    </div>
  );
}
