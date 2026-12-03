"use client";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HubButton } from "@/components/studio/datahub/ui/hub";
import type { ImportReport } from "@/lib/pipelines/portability/importDefinition";
import type { PackagePlan, PackagePlanResult } from "@/lib/pipelines/portability/exportPackage";
import type { PipelineDefinition } from "@/lib/pipelines/types";

function downloadText(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** The pipeline as its export file's text (also what "View definition" shows), or a reason it can't be. */
async function definitionText(definition: PipelineDefinition): Promise<{ ok: true; text: string; fileName: string } | { ok: false; message: string }> {
  const { buildPipelineExport, serializePipelineExport, exportFileName } = await import("@/lib/pipelines/portability/exportDefinition");
  const built = await buildPipelineExport(definition.projectId, definition);
  if (!built.ok) return built;
  return { ok: true, text: serializePipelineExport(built.file), fileName: exportFileName(definition.name) };
}

/** Downloads the pipeline's definition file. */
export async function exportPipeline(definition: PipelineDefinition): Promise<void> {
  const result = await definitionText(definition);
  if (!result.ok) return void toast.error(result.message);
  downloadText(result.text, result.fileName);
  toast.success(`Exported "${definition.name}". The file names its datasets and models but doesn't contain them.`);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** "Export package…": says what a self-contained copy of the pipeline would carry (and what it can't), then saves it. */
export function PackageDialog({ definition, open, onOpenChange }: { definition: PipelineDefinition; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [state, setState] = useState<{ key: string; result: PackagePlanResult } | null>(null);
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null);
  const key = `${definition.id}:${definition.updatedAt}`;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void import("@/lib/pipelines/portability/exportPackage")
      .then((m) => m.planPackage(definition.projectId, definition))
      .then((result) => {
        if (!cancelled) setState({ key, result });
      });
    return () => {
      cancelled = true;
    };
  }, [open, definition, key]);
  const result = state?.key === key ? state.result : null;

  const save = async (plan: PackagePlan) => {
    const [pkg, target] = await Promise.all([import("@/lib/pipelines/portability/exportPackage"), import("@/lib/dataHub/bundle/exportBundle")]);
    // The save picker only opens while the click that asked for it is still fresh, so it comes before anything slow.
    const chosen = await target.chooseBundleTarget(pkg.packageFileName(definition.name), { description: "DLWAY pipeline package", extension: pkg.PACKAGE_EXTENSION });
    if (!chosen) return;
    setSaving({ done: 0, total: plan.totalBytes });
    try {
      const bytes = await target.writeToTarget(chosen, (sink) => pkg.writePackage(definition.projectId, plan, sink, { onProgress: (done, total) => setSaving({ done, total }) }));
      toast.success(`Saved the package (${formatBytes(bytes)}).`);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the package.");
    } finally {
      setSaving(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{definition.name}, package</DialogTitle>
          <DialogDescription>
            A self-contained copy: the pipeline together with the datasets, models and saved graphs its steps read, so it works after being imported somewhere else. Code steps still have to be trusted again there.
          </DialogDescription>
        </DialogHeader>
        {!result && <p className="text-xs text-muted-foreground">Working out what to include…</p>}
        {result && !result.ok && <p className="text-xs text-destructive">{result.message}</p>}
        {result?.ok && (
          <>
            <div aria-label="Package contents" className="max-h-[45vh] space-y-3 overflow-y-auto text-xs">
              <div>
                <p className="font-medium">Included</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                  {result.plan.datasets.map((d) => (
                    <li key={d.id}>
                      Dataset &ldquo;{d.name}&rdquo;: {d.versions} version{d.versions === 1 ? "" : "s"}
                    </li>
                  ))}
                  {result.plan.info.models.map((m) => (
                    <li key={m.assetId}>Model &ldquo;{m.name}&rdquo;</li>
                  ))}
                  {result.plan.info.workflows.map((w) => (
                    <li key={w.assetId}>
                      {w.type === "prepFlow" ? "PrepFlow workflow" : "Model graph"} &ldquo;{w.name}&rdquo;
                    </li>
                  ))}
                  {result.plan.info.fitted.map((f) => (
                    <li key={f.assetId}>Fitted preprocessing &ldquo;{f.name}&rdquo;</li>
                  ))}
                  {result.plan.info.recipes.map((r) => (
                    <li key={r.assetId}>Recipe &ldquo;{r.name}&rdquo;</li>
                  ))}
                  <li>The pipeline&rsquo;s steps, settings and connections</li>
                </ul>
              </div>
              {result.plan.info.notIncluded.length > 0 && (
                <div>
                  <p className="font-medium">Left out</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                    {result.plan.info.notIncluded.map((n, i) => (
                      <li key={i}>
                        {n.assetType} &ldquo;{n.name}&rdquo;: {n.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-muted-foreground">Never included: the project itself, the trust given to code, schedules and run history.</p>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {saving ? `Saving… ${formatBytes(saving.done)} of ${formatBytes(saving.total)}` : `About ${formatBytes(result.plan.totalBytes)}`}
              </span>
              <HubButton size="sm" disabled={saving !== null} onClick={() => void save(result.plan)}>
                Save package…
              </HubButton>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A read-only look at what would be exported: the pipeline as text. The visual editor stays the way to change it. */
export function DefinitionDialog({ definition, open, onOpenChange }: { definition: PipelineDefinition; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [state, setState] = useState<{ key: string; result: Awaited<ReturnType<typeof definitionText>> } | null>(null);
  // A different pipeline, or the same one saved since, is a different text.
  const key = `${definition.id}:${definition.updatedAt}`;

  // Read whenever the dialog is opened by the menu (Radix only reports changes the user makes, so this can't hang off onOpenChange).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void definitionText(definition).then((result) => {
      if (!cancelled) setState({ key, result });
    });
    return () => {
      cancelled = true;
    };
  }, [open, definition, key]);
  const result = state?.key === key ? state.result : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{definition.name}, definition</DialogTitle>
          <DialogDescription>
            Read-only. This is exactly what Export writes: the steps, their settings and how they connect. Change a pipeline in the editor; the visual pipeline is the source of truth.
          </DialogDescription>
        </DialogHeader>
        {!result && <p className="text-xs text-muted-foreground">Reading…</p>}
        {result && !result.ok && <p className="text-xs text-destructive">{result.message}</p>}
        {result?.ok && (
          <>
            <pre aria-label="Pipeline definition" className="max-h-[50vh] overflow-auto rounded-md border border-border bg-background p-3 font-mono text-[11px] leading-snug">
              {result.text}
            </pre>
            <div className="flex justify-end gap-2">
              <HubButton
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(result.text).then(
                    () => toast.success("Copied."),
                    () => toast.error("Couldn't copy, select the text instead."),
                  );
                }}
              >
                Copy
              </HubButton>
              <HubButton variant="outline" size="sm" onClick={() => downloadText(result.text, result.fileName)}>
                Download
              </HubButton>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** "Import": picks a pipeline file and saves it as a new draft, then says what still needs attention. */
export function ImportPipelineButton({ projectId, onImported, onOpen }: { projectId: string; onImported: () => void; onOpen: (definitionId: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [report, setReport] = useState<(ImportReport & { added?: { datasets: string[]; models: string[]; workflows: string[]; fitted: string[]; recipes: string[] } }) | null>(null);
  const [busy, setBusy] = useState(false);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const { isPackageFile, importPipelinePackage } = await import("@/lib/pipelines/portability/importPackage");
      if (isPackageFile(file)) {
        setBusy(true);
        const result = await importPipelinePackage(projectId, file);
        if (!result.ok) return void toast.error(result.message);
        const { datasets, models, workflows, fitted, recipes, ...rest } = result.report;
        setReport({ ...rest, added: { datasets, models, workflows, fitted, recipes } });
        onImported();
        return;
      }
      const { importPipelineDefinition } = await import("@/lib/pipelines/portability/importDefinition");
      const result = await importPipelineDefinition(projectId, await file.text());
      if (!result.ok) return void toast.error(result.message);
      setReport(result.report);
      onImported();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't import that file.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = ""; // so the same file can be chosen again
    }
  };

  return (
    <>
      <input ref={input} type="file" accept=".json,.dlway-package,application/json,application/zip" className="hidden" aria-label="Pipeline file to import" onChange={(e) => void handleFile(e.target.files?.[0])} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-60">
        {busy ? "Importing…" : "Import"}
      </button>
      <AlertDialog open={report !== null} onOpenChange={(open) => !open && setReport(null)}>
        <AlertDialogContent>
          {report && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Imported &ldquo;{report.definition.name}&rdquo;</AlertDialogTitle>
                <AlertDialogDescription>
                  {report.stepCount} step{report.stepCount === 1 ? "" : "s"}, saved as a draft in this project. Nothing is published, scheduled or run.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="max-h-[45vh] space-y-3 overflow-y-auto text-xs">
                {report.added && Object.values(report.added).some((list) => list.length > 0) && (
                  <div>
                    <p className="font-medium">Came with the package</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {report.added.datasets.map((n) => (
                        <li key={`d:${n}`}>Dataset &ldquo;{n}&rdquo; (added as a copy)</li>
                      ))}
                      {report.added.models.map((n) => (
                        <li key={`m:${n}`}>Model &ldquo;{n}&rdquo;</li>
                      ))}
                      {report.added.workflows.map((n) => (
                        <li key={`w:${n}`}>Workflow or model graph &ldquo;{n}&rdquo;</li>
                      ))}
                      {report.added.fitted.map((n) => (
                        <li key={`f:${n}`}>Fitted preprocessing &ldquo;{n}&rdquo;</li>
                      ))}
                      {report.added.recipes.map((n) => (
                        <li key={`r:${n}`}>Recipe &ldquo;{n}&rdquo;</li>
                      ))}
                    </ul>
                  </div>
                )}
                {report.missing.length > 0 && (
                  <div>
                    <p className="font-medium">Not in this project yet</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {report.missing.map((m, i) => (
                        <li key={i}>
                          Step &ldquo;{m.step}&rdquo; uses {m.assetType === "dataSource" ? "the dataset" : `the ${m.assetType}`} &ldquo;{m.name}&rdquo; open the pipeline and choose what to use instead under Missing assets.
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {report.codeSteps.length > 0 && (
                  <div>
                    <p className="font-medium">Code needs your review</p>
                    <p className="mt-1 text-muted-foreground">
                      {report.codeSteps.length === 1 ? `Step “${report.codeSteps[0]}” runs` : `Steps ${report.codeSteps.map((s) => `“${s}”`).join(", ")} run`} code from the file. It won&rsquo;t run until you read it and trust it in the step&rsquo;s settings.
                    </p>
                  </div>
                )}
                {report.notes.length > 0 && (
                  <div>
                    <p className="font-medium">Also worth a look</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {report.notes.map((n, i) => (
                        <li key={i}>{n}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              <AlertDialogFooter>
                <AlertDialogCancel>Stay here</AlertDialogCancel>
                <AlertDialogAction onClick={() => onOpen(report.definition.id)}>Open pipeline</AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
