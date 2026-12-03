"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { HubButton } from "@/components/studio/datahub/ui/hub";
import { summarizeGraphChange } from "@/lib/pipelines/definitions/diffGraphs";
import { getDefinition, getRevision } from "@/lib/pipelines/definitions/revisionStore";
import { listPinnedDrift, type PinnedDrift } from "@/lib/pipelines/assets/pinnedContent";
import { subscribeProject } from "@/lib/project-store";
import { nodeDisplayNames } from "./nodeSummary";

interface PinnedUpdatesBannerProps {
  projectId: string;
  definitionId: string | undefined;
  /** Saves the pipeline and publishes it as a new revision, which pins the graphs as they are now. */
  onPublish: () => Promise<void>;
  /** Re-check when this changes (the pipeline was published or saved). */
  checkKey: number;
  disabled: boolean;
}

/** One line above the canvas when a model graph or PrepFlow workflow this pipeline pinned when it was published has been edited (or removed) since: which
 *  one, what changed in it, and a way to publish the update. A schedule runs the published revision, so it keeps using the OLD graph until then. */
export function PinnedUpdatesBanner({ projectId, definitionId, onPublish, checkKey, disabled }: PinnedUpdatesBannerProps) {
  const [drift, setDrift] = useState<{ items: PinnedDrift[]; names: Map<string, string> } | null>(null);
  const [open, setOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // Editing a graph in Model Builder or PrepFlow changes the project; look again when it does.
  useEffect(() => subscribeProject(() => setTick((n) => n + 1)), []);

  useEffect(() => {
    if (!definitionId) return;
    let cancelled = false;
    void (async () => {
      const definition = await getDefinition(definitionId);
      const revision = definition?.publishedRevisionId ? await getRevision(definition.publishedRevisionId) : undefined;
      if (cancelled) return;
      if (!revision) return setDrift(null);
      const items = await listPinnedDrift(projectId, revision.nodes, revision.dependencySnapshots);
      if (cancelled) return;
      setDrift(items.length > 0 ? { items, names: nodeDisplayNames(revision.nodes.map((n) => ({ id: n.id, data: { operationId: n.operationId, operationVersion: n.operationVersion, config: n.config } }))) } : null);
    })().catch(() => {
      if (!cancelled) setDrift(null);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, definitionId, checkKey, tick]);

  if (!definitionId || !drift) return null;
  const publish = async () => {
    setPublishing(true);
    setError(null);
    try {
      await onPublish();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishing(false);
      setTick((n) => n + 1);
    }
  };

  return (
    <div className="shrink-0 border-b border-hub-warn/40 bg-hub-warn/10 px-3 py-1.5 text-xs" data-testid="pinned-updates-banner">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-hub-warn" aria-hidden />
        <span>
          {drift.items.length === 1 ? "A graph this pipeline uses has" : `${drift.items.length} graphs this pipeline uses have`} changed since it was published
          <span className="text-muted-foreground">, a schedule keeps running the old one until you publish the update.</span>
        </span>
        <button type="button" aria-expanded={open} className="flex items-center gap-0.5 text-primary underline-offset-2 hover:underline" onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />} What changed
        </button>
        <span className="flex-1" />
        <HubButton variant="outline" size="sm" busy={publishing} disabled={disabled || publishing} onClick={() => void publish()} title="Saves this pipeline and publishes it as a new revision, which pins the changed graph">
          Publish the update
        </HubButton>
      </div>
      {open && (
        <ul className="mt-1.5 space-y-1.5 pl-5">
          {drift.items.map((item) => {
            const lines = item.state === "changed" ? summarizeGraphChange(item.pinned, item.current) : [];
            return (
              <li key={item.assetId}>
                <span className="font-medium">{item.assetName}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {item.state === "removed" ? "no longer exists" : item.state === "added" ? "was empty when published, has a graph now" : "edited"} · used by {item.nodeIds.map((id) => drift.names.get(id) ?? id).join(", ")}
                </span>
                {lines.length > 0 && (
                  <ul className="mt-0.5 space-y-0.5 text-[10px] text-muted-foreground">
                    {lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && <p className="mt-1 text-hub-danger">Couldn&rsquo;t publish: {error}</p>}
    </div>
  );
}
