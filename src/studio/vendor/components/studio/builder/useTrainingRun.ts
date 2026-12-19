"use client";

// Training from the builder. The Studio has one code runner — the Code editor's — so a run started
// here is handed to it, and what this view shows of the run is read from the shared run console
// (lib/studio/runConsole.ts). `active` is true only for a run this view started: that is the one
// whose graph should stay as it is until it ends.
//
// The runner is shared by every project, but a run belongs to the one it began in. While another
// project's run is going, this project shows no run (its output and curves are not ours) and Train
// waits: `busyElsewhere` says so, and `elsewhere` names the project. The run keeps going and is
// saved into the project it began in (lib/ml/runContext.ts).

import { useCallback, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { getActiveProjectId, loadSavedProjects, subscribeProject } from "@/lib/project-store";
import { ensureRunner, getRunConsole, requestStopRun, runGeneratedCode, useRunConsole, type RunConsole, type RunDataset, type RunExtras } from "@/lib/studio/runConsole";

const RUNNER_NAME = { tfjs: "TF.js", python: "Python" } as const;

/** The shared console as a project that did not start the run sees it: the runtimes' state is shared, the run is not. */
function withoutRun(shared: RunConsole): RunConsole {
  return { ...shared, running: false, runner: null, command: null, lines: [], epochs: [], progress: null, resources: null, result: null, startedAt: null, finishedAt: null };
}

export function useTrainingRun() {
  const shared = useRunConsole();
  const projectId = useSyncExternalStore(subscribeProject, getActiveProjectId, () => null);
  const foreign = shared.projectId !== null && shared.projectId !== projectId;
  const run = foreign ? withoutRun(shared) : shared;
  const busyElsewhere = foreign && shared.running && shared.finishedAt === null;
  const elsewhere = busyElsewhere ? (loadSavedProjects().find((project) => project.id === shared.projectId)?.projectName ?? "another project") : null;

  const [startedRunId, setStartedRunId] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const active = !foreign && startedRunId !== null && run.runId === startedRunId && run.running && run.finishedAt === null;

  /** Runs generated source on the runtime its file type names, reading `dataset` — the one the
   *  source was generated for — as its data. Resolves false, having said why, when the run could
   *  not start. */
  const start = useCallback(async (code: string, filename: string, dataset: RunDataset | null, extras?: RunExtras): Promise<boolean> => {
    const runner = filename.toLowerCase().endsWith(".py") ? "python" : "tfjs";
    setStarting(true);
    try {
      if (!(await ensureRunner(runner))) {
        toast.error(
          getRunConsole()[runner] === "error"
            ? `The ${RUNNER_NAME[runner]} runtime failed to load, so training could not start.`
            : `The ${RUNNER_NAME[runner]} runtime did not become ready in time. Try again in a moment.`,
        );
        return false;
      }
      const before = getRunConsole().runId;
      runGeneratedCode(code, filename, dataset, extras);
      const after = getRunConsole().runId;
      // The editor starts the run in the same tick, or says why it did not (a run already in flight).
      if (after === before) return false;
      setStartedRunId(after);
      return true;
    } finally {
      setStarting(false);
    }
  }, []);

  return { run, active, busyElsewhere, elsewhere, starting, start, stop: requestStopRun };
}

export type TrainingRun = ReturnType<typeof useTrainingRun>;
