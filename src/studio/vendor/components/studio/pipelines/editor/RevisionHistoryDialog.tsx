"use client";
import { useEffect, useMemo, useState } from "react";
import { History, RotateCcw } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HubButton } from "@/components/studio/datahub/ui/hub";
import { diffPipelineGraphs, type GraphSide } from "@/lib/pipelines/definitions/diffGraphs";
import { getDefinition, listRevisionsByDefinition } from "@/lib/pipelines/definitions/revisionStore";
import type { PipelineRevision } from "@/lib/pipelines/types";
import { GraphDiffView } from "./GraphDiffView";
import { nodeDisplayNames } from "./nodeSummary";

interface RevisionHistoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  definitionId: string | undefined;
  /** The steps as they are on the canvas now (saved or not): what a revision is compared with. */
  working: GraphSide;
  /** True when the canvas has changes that aren't saved: restoring a revision would replace them. */
  hasUnsavedChanges: boolean;
  /** Puts a revision's steps on the canvas, unsaved. */
  onRestore: (revision: PipelineRevision) => void;
}

type Against = "working" | "previous";

/** The pipeline's published revisions, newest first: what each changed from the one before, how it differs from the canvas now, and a way
 *  to bring one back as the working copy. Nothing is saved or published by looking. */
export function RevisionHistoryDialog({ open, onOpenChange, projectId, definitionId, working, hasUnsavedChanges, onRestore }: RevisionHistoryDialogProps) {
  const [revisions, setRevisions] = useState<PipelineRevision[] | null>(null);
  const [publishedId, setPublishedId] = useState<string | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [against, setAgainst] = useState<Against>("previous");
  const [confirmRestore, setConfirmRestore] = useState(false);

  useEffect(() => {
    if (!open || !definitionId) return;
    let cancelled = false;
    void Promise.all([listRevisionsByDefinition(definitionId), getDefinition(definitionId)]).then(([list, definition]) => {
      if (cancelled) return;
      const newestFirst = [...list].sort((a, b) => b.revisionNumber - a.revisionNumber);
      setRevisions(newestFirst);
      setPublishedId(definition?.publishedRevisionId);
      setSelectedId((current) => (current && newestFirst.some((r) => r.id === current) ? current : (newestFirst[0]?.id ?? null)));
    });
    return () => {
      cancelled = true;
    };
  }, [open, definitionId]);

  const selected = revisions?.find((r) => r.id === selectedId);
  const previous = revisions && selected ? revisions.find((r) => r.revisionNumber === selected.revisionNumber - 1) : undefined;

  const { diff, names } = useMemo(() => {
    if (!selected) return { diff: null, names: new Map<string, string>() };
    const side = (r: PipelineRevision): GraphSide => ({ nodes: r.nodes, edges: r.edges, parameterSchema: r.parameterSchema, dependencySnapshots: r.dependencySnapshots });
    // "what the canvas has that this revision didn't": revision -> working copy; "what this revision changed": previous -> revision
    const comparison = against === "working" || !previous ? diffPipelineGraphs(side(selected), working) : diffPipelineGraphs(side(previous), side(selected));
    const known = new Map<string, { id: string; data: { operationId: string; operationVersion: number; config: unknown } }>();
    for (const n of [...(previous && against === "previous" ? previous.nodes : []), ...selected.nodes, ...working.nodes]) known.set(n.id, { id: n.id, data: { operationId: n.operationId, operationVersion: n.operationVersion, config: n.config } });
    return { diff: comparison, names: nodeDisplayNames([...known.values()]) };
  }, [selected, previous, against, working]);

  const showingPrevious = against === "previous" && !!previous;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setConfirmRestore(false);
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="h-4 w-4" /> Revision history
          </DialogTitle>
          <DialogDescription>Each time this pipeline is published its steps are kept as a numbered revision. Looking here changes nothing.</DialogDescription>
        </DialogHeader>

        {!definitionId && <p className="text-xs text-muted-foreground">Save and run this pipeline once to start its history.</p>}
        {definitionId && revisions === null && <p className="text-xs text-muted-foreground">Loading…</p>}
        {revisions && revisions.length === 0 && <p className="text-xs text-muted-foreground">This pipeline has no published revision yet. Publish &amp; Run creates the first.</p>}

        {revisions && revisions.length > 0 && (
          <div className="grid min-h-[16rem] grid-cols-[13rem_1fr] gap-4">
            <ul className="max-h-[22rem] space-y-1 overflow-y-auto pr-1" aria-label="Revisions">
              {revisions.map((revision) => (
                <li key={revision.id}>
                  <button
                    type="button"
                    aria-pressed={revision.id === selectedId}
                    onClick={() => {
                      setSelectedId(revision.id);
                      setConfirmRestore(false);
                    }}
                    className={`w-full rounded-md border px-2.5 py-1.5 text-left text-xs ${revision.id === selectedId ? "border-primary bg-primary/10" : "border-border hover:bg-muted"}`}
                  >
                    <span className="font-medium">Revision {revision.revisionNumber}</span>
                    {revision.id === publishedId && <span className="ml-1.5 rounded bg-hub-success/15 px-1 text-[9px] font-medium text-hub-success">current</span>}
                    <span className="block text-[10px] text-muted-foreground">
                      {new Date(revision.createdAt).toLocaleString()} · {revision.nodes.length} step{revision.nodes.length === 1 ? "" : "s"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <div className="min-w-0 space-y-3">
              {selected && (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-medium">Revision {selected.revisionNumber}</span>
                    <span className="text-muted-foreground">compared with</span>
                    <select aria-label="Compare with" className="h-7 rounded-md border border-border bg-background px-1.5 text-xs" value={showingPrevious ? "previous" : "working"} onChange={(e) => setAgainst(e.target.value as Against)}>
                      {previous && <option value="previous">the revision before it (what it changed)</option>}
                      <option value="working">the canvas now (what has changed since)</option>
                    </select>
                  </div>
                  <div className="max-h-[17rem] overflow-y-auto rounded-md border border-border/70 bg-muted/20 p-3">
                    {diff && (
                      <GraphDiffView
                        diff={diff}
                        names={names}
                        projectId={projectId}
                        empty={showingPrevious ? "Nothing differs from the revision before it." : "The canvas matches this revision."}
                      />
                    )}
                    {!previous && against === "previous" && <p className="mb-2 text-[11px] text-muted-foreground">This is the first revision, so there is nothing before it, showing it against the canvas.</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {!confirmRestore ? (
                      <HubButton variant="outline" size="sm" onClick={() => (hasUnsavedChanges ? setConfirmRestore(true) : (onRestore(selected), onOpenChange(false)))}>
                        <RotateCcw className="h-3 w-3" /> Restore as the working copy
                      </HubButton>
                    ) : (
                      <>
                        <span className="text-[11px] text-hub-warn">The canvas has unsaved changes; restoring replaces them.</span>
                        <HubButton variant="outline" size="sm" onClick={() => setConfirmRestore(false)}>
                          Keep them
                        </HubButton>
                        <HubButton
                          variant="gradient"
                          size="sm"
                          onClick={() => {
                            onRestore(selected);
                            setConfirmRestore(false);
                            onOpenChange(false);
                          }}
                        >
                          Replace the canvas
                        </HubButton>
                      </>
                    )}
                    <span className="text-[10px] text-muted-foreground">It is put on the canvas unsaved; the pipeline itself changes only when you save or publish.</span>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
