"use client";

// A run's capsule in the Runs tab (M4): a strip under the run's figures that says what the run recorded and how it was last verified, and a dialog with the whole record, where a run can be
// done again. Everything it shows is read from the run's record (lib/repro); a fact the run did not record is listed as not recorded, never filled in.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, FileCheck2, ShieldAlert } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { capsuleOfRun, type ReadCapsule } from "@/lib/repro/capsule/read";
import { projectBlobs } from "@/lib/repro/capsule/blobs";
import { exportRunCapsule } from "@/lib/repro/archive/project";
import { capsuleCard } from "@/lib/repro/card";
import { methodsOf, type MethodsDesign } from "@/lib/repro/methods";
import { downloadBlob } from "@/lib/download";
import { toast } from "sonner";
import { prepareVerification, startVerification, type VerificationPlan } from "@/lib/repro/verify/run";
import { verificationsOf } from "@/lib/repro/verify/record";
import { getAsset, subscribeProject } from "@/lib/project-store";
import { useTrainingQueue } from "@/lib/studio/trainingQueue";
import { cn } from "@/lib/utils";
import { HubButton, Tag } from "../datahub/ui/hub";
import { CopyButton } from "../research/kit";
import { MicroLabel } from "./ui";
import { CapsuleFacts, RecordView, VerdictTag, shortHash } from "./capsuleViews";

const short = shortHash;

/** The run's capsule, read from its record, and read again when the project changes (a verification ending is a change to it). */
function useRunCapsule(runId: string, projectId: string) {
  const [tick, setTick] = useState(0);
  const [read, setRead] = useState<ReadCapsule | null | undefined>(undefined);
  useEffect(() => subscribeProject(() => setTick((value) => value + 1)), []);
  useEffect(() => {
    let live = true;
    const asset = getAsset(runId, projectId);
    void Promise.resolve(asset ? capsuleOfRun(asset, projectId) : null).then((next) => live && setRead(next));
    return () => {
      live = false;
    };
  }, [runId, projectId, tick]);
  const verifications = useMemo(() => verificationsOf(getAsset(runId, projectId)?.metadata), [runId, projectId, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { read, verifications };
}

/** One line in the run's detail: what the run recorded of itself, how it was last verified, and the way into the dialog. */
export function CapsuleStrip({ runId, projectId, canVerify, className }: { runId: string; projectId: string; canVerify: boolean; className?: string }) {
  const { read, verifications } = useRunCapsule(runId, projectId);
  const [open, setOpen] = useState(false);
  const queue = useTrainingQueue().filter((entry) => entry.verify?.of === runId);
  if (!read) return null;
  const { capsule, recorded } = read;
  const last = verifications[verifications.length - 1];
  const verifying = queue.find((entry) => entry.status === "queued" || entry.status === "starting" || entry.status === "running");
  return (
    <>
      <div className={cn("flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-4 pb-2 text-[11px] text-muted-foreground", className)} aria-label="Capsule">
        <FileCheck2 aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="font-mono" title={capsule.hash}>{recorded ? `capsule ${short(capsule.hash)}` : "no capsule: this run is older than capsules"}</span>
        {capsule.training.seed !== null && <Tag title={capsule.training.seeded ? "The run was seeded: the same seed trains it the same way again" : "The seed was written into the run's settings, but the worker did not say it was applied"}>seed {capsule.training.seed}</Tag>}
        {capsule.environment.tfjs?.backend && <Tag title={[capsule.environment.gpu?.description, `TensorFlow.js ${capsule.environment.tfjs.version ?? ""}`].filter(Boolean).join(" · ")}>{capsule.environment.tfjs.backend}</Tag>}
        {verifying ? <Tag tone="accent" title="A run that repeats this one is in the queue">verifying: {verifying.status === "running" ? "training" : "waiting"}</Tag> : last ? <VerdictTag record={last} /> : null}
        <span className="flex-1" />
        <HubButton size="xs" variant="outline" onClick={() => setOpen(true)} title="What this run recorded, and doing it again to check it comes out the same">
          Capsule{canVerify ? " and Verify" : ""}
        </HubButton>
      </div>
      {open && <CapsuleDialog runId={runId} projectId={projectId} canVerify={canVerify} onClose={() => setOpen(false)} />}
    </>
  );
}

function CapsuleDialog({ runId, projectId, canVerify, onClose }: { runId: string; projectId: string; canVerify: boolean; onClose: () => void }) {
  const { read, verifications } = useRunCapsule(runId, projectId);
  const queue = useTrainingQueue().filter((entry) => entry.verify?.of === runId);
  const [plan, setPlan] = useState<VerificationPlan | null | "checking">(null);
  const [message, setMessage] = useState<string | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [includeData, setIncludeData] = useState(true);
  const [exporting, setExporting] = useState(false);

  const designOf = useCallback((): MethodsDesign | null => {
    const design = getAsset(runId, projectId)?.metadata?.design as { nodes?: unknown; training?: Record<string, unknown> } | undefined;
    return design && Array.isArray(design.nodes) ? { nodes: design.nodes as MethodsDesign["nodes"], training: design.training } : null;
  }, [projectId, runId]);

  const copy = useCallback(
    async (what: "markdown" | "latex" | "card") => {
      if (!read) return;
      const design = designOf();
      const text = what === "card" ? capsuleCard(read.capsule, design, { name: String(getAsset(runId, projectId)?.metadata?.modelName ?? "Model"), verifications }) : methodsOf(read.capsule, design)[what];
      try {
        await navigator.clipboard.writeText(text);
        toast.success(what === "card" ? "Copied the model card." : `Copied the Methods paragraph as ${what === "markdown" ? "Markdown" : "LaTeX"}.`);
      } catch {
        toast.error("The browser would not let this page copy to the clipboard.");
      }
    },
    [designOf, projectId, read, runId, verifications],
  );

  const exportCapsule = useCallback(async () => {
    setExporting(true);
    try {
      const result = await exportRunCapsule(projectId, runId, { includeData, includeModel: true });
      if (!result.ok) return void toast.error(result.reason);
      downloadBlob(result.blob, result.name);
      toast.success(`Saved ${result.name}.`, { description: result.leftOut.length ? `Left out: ${result.leftOut.map((entry) => entry.path).join(", ")}. The README inside says why.` : "Open it in DLWAY with Import capsule to check it." });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The capsule could not be made.");
    } finally {
      setExporting(false);
    }
  }, [includeData, projectId, runId]);

  async function check() {
    setPlan("checking");
    setMessage(null);
    setPlan(await prepareVerification(projectId, runId));
  }

  function begin(allowToday: boolean) {
    if (!plan || plan === "checking") return;
    const started = startVerification(projectId, plan, { allowToday });
    setMessage(started.ok ? (started.script === "stored" ? "Queued. It starts when the runner is free, and runs the script this run kept." : "Queued, with today's code.") : started.reason);
    if (started.ok) setPlan(null);
  }

  const showCode = useCallback(async () => {
    if (!read?.capsule.code) return;
    setCodeOpen((open) => !open);
    if (code === null) setCode((await projectBlobs(projectId).get(read.capsule.code.blob)) ?? "The script is not in this project's store.");
  }, [code, projectId, read]);

  const active = queue.find((entry) => entry.status === "queued" || entry.status === "starting" || entry.status === "running");
  const failed = queue.find((entry) => entry.status === "failed");
  // Verify repeats a run through the Model Builder's runner, which a pipeline step's run and a run on a kernel did not go through.
  const fromPipeline = read?.capsule.run.kind === "pipeline-step";
  const fromKernel = read?.capsule.run.kind === "finetune-kernel";
  const fromBrowserTune = read?.capsule.run.kind === "finetune-browser";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[86vh] max-w-[720px] gap-0 overflow-hidden rounded-[14px] border-border bg-background p-0 sm:rounded-[14px]">
        <div className="border-b border-border/70 px-5 pb-3.5 pt-4 pr-12">
          <DialogTitle className="font-display text-[15px] font-semibold tracking-tight">Capsule</DialogTitle>
          <DialogDescription className="mt-1 text-[12.5px] leading-snug text-muted-foreground">
            What this run recorded about itself, and a check that doing it again gives the same result. “Reproduced” here means this run came out the same again, which is not the same as matching a paper.
          </DialogDescription>
        </div>
        <div className="max-h-[calc(86vh-120px)] space-y-4 overflow-y-auto px-5 py-4">
          {!read ? (
            <p className="text-[12.5px] text-muted-foreground">This record could not be read.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="font-mono text-foreground">{read.recorded ? short(read.capsule.hash) : "built from what the run kept"}</span>
                {read.recorded && <CopyButton text={read.capsule.hash} label="Copy hash" />}
                {!read.recorded && <Tag tone="warn" title="This run was made before runs recorded a capsule. What is shown was read from what the run kept, and lacks its script, its data's hash and its environment.">capsule version 0</Tag>}
                {!read.intact && <Tag tone="danger" title="The hash of this capsule is not the hash of what it holds: it was changed after it was written."><ShieldAlert aria-hidden className="h-3 w-3" /> changed since it was written</Tag>}
              </div>
              <CapsuleFacts capsule={read.capsule} />
              {read.capsule.code && (
                <div>
                  <HubButton size="xs" variant="outline" onClick={() => void showCode()}>{codeOpen ? "Hide the script" : "Show the script that ran"}</HubButton>
                  {codeOpen && <pre className="mt-2 max-h-56 overflow-auto rounded-lg border border-border/70 bg-foreground/[0.03] p-3 font-mono text-[10.5px] leading-snug">{code ?? "…"}</pre>}
                </div>
              )}
              {read.capsule.notRecorded.length > 0 && (
                <div>
                  <MicroLabel>Not recorded</MicroLabel>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11.5px] leading-snug text-muted-foreground">
                    {read.capsule.notRecorded.map((entry) => (
                      <li key={entry.field}><span className="font-mono">{entry.field}</span>: {entry.reason}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
                <MicroLabel>Share</MicroLabel>
                <HubButton size="xs" variant="outline" onClick={() => void copy("markdown")} title="A paragraph for a Methods section, made from this record: every number in it is in the capsule">Copy Methods (Markdown)</HubButton>
                <HubButton size="xs" variant="outline" onClick={() => void copy("latex")}>Copy Methods (LaTeX)</HubButton>
                <HubButton size="xs" variant="outline" onClick={() => void copy("card")} title="A model card from this record. Intended use and limitations are left as Not stated for you to write">Copy model card</HubButton>
                <span className="flex-1" />
                <label className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground" title="Carry the rows the run read, so whoever opens the capsule can run it again. Leave this off for data that is private.">
                  <input type="checkbox" checked={includeData} onChange={(event) => setIncludeData(event.target.checked)} className="h-3.5 w-3.5 accent-[hsl(var(--primary))]" />
                  with the data
                </label>
                <HubButton size="xs" variant="solid" busy={exporting} disabled={exporting} onClick={() => void exportCapsule()} title="A file with this run, its script, its design and its model, that anyone can open in DLWAY and check">Export capsule</HubButton>
              </div>

              <div className="border-t border-border/70 pt-3">
                <div className="flex items-center gap-2">
                  <MicroLabel>Verify</MicroLabel>
                  <span className="flex-1" />
                  {canVerify && !active && plan === null && <HubButton size="xs" variant="outline" onClick={() => void check()}>Check, then run it again…</HubButton>}
                </div>
                {fromBrowserTune && <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">A fine-tune cannot be run again from here. Its script, settings, the data's hash and its weights are in this record.</p>}
                {!canVerify && !fromPipeline && !fromKernel && !fromBrowserTune && <p className="mt-1 text-[11.5px] text-muted-foreground">A run cannot be verified while another holds the canvas, or from a project that is not open.</p>}
                {fromKernel && <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">A run on a kernel cannot be run again from here yet. The script, the settings and the data's hash are in this record.</p>}
                {fromPipeline && !canVerify && <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">This pipeline step's run cannot be run again from here. To repeat it, run the pipeline again with {read.capsule.training.seed !== null ? `seed ${read.capsule.training.seed}` : "a pinned seed"}.</p>}
                {active && <p className="mt-1.5 text-[12px] text-foreground/90">{active.status === "running" ? "A run that repeats this one is training." : "A run that repeats this one is waiting for the runner."} The verdict appears here when it ends.</p>}
                {failed && !active && <p className="mt-1.5 text-[12px] text-hub-danger">The last attempt failed: {failed.reason ?? "it did not finish"}.</p>}
                {message && <p role="status" className="mt-1.5 text-[12px] text-foreground/90">{message}</p>}
                {plan === "checking" && <p className="mt-1.5 text-[12px] text-muted-foreground">Checking the data, the script and the design…</p>}
                {plan && plan !== "checking" && (
                  <div className="mt-2 space-y-2 rounded-lg border border-border/70 p-3">
                    <ul className="space-y-1.5">
                      {plan.preconditions.checks.map((check) => (
                        <li key={check.id} className="flex items-start gap-2 text-[12px] leading-snug">
                          {check.state === "ok" ? <Check aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-hub-success" /> : <span aria-hidden className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", check.state === "fail" ? "bg-hub-danger" : "bg-hub-warn")} />}
                          <span className="min-w-0">
                            <span className={cn("block font-medium", check.state === "fail" ? "text-hub-danger" : "text-foreground")}>{check.title}</span>
                            <span className="block text-muted-foreground">{check.detail}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-[11.5px] leading-snug text-muted-foreground"><span className="font-medium text-foreground/85">What to expect, if it runs where this run did: </span>{plan.preconditions.expected.expectation}</p>
                    <div className="flex items-center justify-end gap-2">
                      <HubButton size="xs" variant="outline" onClick={() => setPlan(null)}>Cancel</HubButton>
                      {plan.preconditions.canRun && (
                        <HubButton size="xs" variant="solid" onClick={() => begin(plan.preconditions.script === "today")}>{plan.preconditions.script === "today" ? "Run today's code instead" : "Run it again"}</HubButton>
                      )}
                    </div>
                  </div>
                )}
                {verifications.length > 0 && (
                  <ul className="mt-3 space-y-2">
                    {[...verifications].reverse().map((record) => (
                      <RecordView key={record.id} record={record} />
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
