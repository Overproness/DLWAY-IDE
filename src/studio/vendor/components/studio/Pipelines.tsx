"use client";
import { memo, useEffect, useState } from "react";
import { PipelinesLibrary } from "@/components/studio/pipelines/library/PipelinesLibrary";
import { PipelineEditor } from "@/components/studio/pipelines/editor/PipelineEditor";
import { recoverInterruptedRunsSafely } from "@/lib/pipelines/runtime/recovery";
import { OPEN_VIEW_EVENT, consumeOpenViewRequest, type OpenViewRequest } from "@/lib/studioNavigation";
import { addStepFrom, type AddStepRequest } from "@/lib/pipelines/operations/addToPipeline";

interface PipelinesViewProps {
  projectId: string | null;
}

type Screen = { kind: "library" } | { kind: "editor"; definitionId?: string; focusRunId?: string; addStep?: AddStepRequest };

/** A request to open one pipeline (and, optionally, one of its runs) — a clicked run alert, say — or to add a step to one
 *  (or to a new pipeline) from another module. */
function screenFor(request: OpenViewRequest | null): Screen | null {
  const definitionId = request?.target?.definitionId;
  const addStep = addStepFrom(request) ?? undefined;
  return definitionId || addStep ? { kind: "editor", definitionId, focusRunId: request?.target?.runId, addStep } : null;
}

// Projects whose interrupted runs were already settled in this page session — a run can only be cut
// off by a reload, so once per session is enough.
const settledProjects = new Set<string>();

function PipelinesScreens({ projectId }: { projectId: string }) {
  const [screen, setScreen] = useState<Screen>(() => (typeof window === "undefined" ? null : screenFor(consumeOpenViewRequest("pipelines"))) ?? { kind: "library" });
  // Asked to open a pipeline while this view is already showing: a run alert was clicked, or another view added something here.
  useEffect(() => {
    const onOpenView = () => {
      const next = screenFor(consumeOpenViewRequest("pipelines"));
      if (!next) return;
      // A step for the pipeline that is already open goes into it as it is (unsaved changes and all), not into a fresh copy.
      setScreen((current) => (current.kind === "editor" && next.kind === "editor" && next.definitionId && current.definitionId === next.definitionId ? { ...current, addStep: next.addStep ?? current.addStep } : next));
    };
    window.addEventListener(OPEN_VIEW_EVENT, onOpenView);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, onOpenView);
  }, []);
  // A run the tab was closed on stays "running" in storage until something settles it; do that
  // before the library reads run statuses, so it never shows a run that no longer exists as live.
  const [settled, setSettled] = useState(() => settledProjects.has(projectId));
  useEffect(() => {
    if (settled) return;
    let cancelled = false;
    void recoverInterruptedRunsSafely(projectId)
      .then((ran) => {
        if (ran) settledProjects.add(projectId);
      })
      .catch((err) => console.warn("Could not settle interrupted pipeline runs:", err))
      .finally(() => {
        if (!cancelled) setSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, settled]);

  if (!settled) return <div className="flex h-full flex-1 items-center justify-center text-xs text-muted-foreground">Loading pipelines…</div>;
  if (screen.kind === "editor") {
    // A new pipeline started from "Add to pipeline" is its own editor each time; a saved one keeps its editor while steps are added.
    const editorKey = `${screen.definitionId ?? `new:${screen.addStep?.token ?? ""}`}:${screen.focusRunId ?? ""}`;
    return <PipelineEditor key={editorKey} projectId={projectId} definitionId={screen.definitionId} focusRunId={screen.focusRunId} addStep={screen.addStep} onExit={() => setScreen({ kind: "library" })} />;
  }
  return <PipelinesLibrary projectId={projectId} onOpen={(definitionId) => setScreen({ kind: "editor", definitionId })} />;
}

/** Thin top-level entry point switching between the library and editor screens — mirrors
 *  DataHub.tsx's own role as a stateful top-level screen-switcher for its module. Keyed by project
 *  so an open editor never carries one project's graph into another. */
export const PipelinesView = memo(function PipelinesView({ projectId }: PipelinesViewProps) {
  if (!projectId) {
    return <div className="flex h-full flex-1 items-center justify-center text-xs text-muted-foreground">Open a project to use Pipelines.</div>;
  }
  return <PipelinesScreens key={projectId} projectId={projectId} />;
});
