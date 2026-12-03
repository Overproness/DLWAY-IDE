// Several seeds of one experiment (M9, §4.3): full runs with the same configuration and seeds s, s+1, s+2, sharing a group, whose spread is the interval the paper is compared with. The
// configuration is the one a full run would read now; the code is the generation's, as for a verification.

import { currentProjectFiles } from "../generation/publish";
import { newId } from "../hash";
import type { GenerationManifest, ResearchRun, ResearchSpec } from "../types";

export const DEFAULT_SEEDS = 3;

/** The configurations of a group: the one a full run would read now, with seeds counting up from its own. */
export function seedConfigs(generation: GenerationManifest, files: Record<string, string>, count: number): ResearchRun["config"][] {
  const written = JSON.parse(files["configs/effective.json"] ?? generation.files["configs/effective.json"]) as { values: ResearchRun["config"] };
  const base = typeof written.values.seed === "number" ? written.values.seed : 0;
  return Array.from({ length: count }, (_, i) => ({ ...written.values, seed: base + i }));
}

export async function runSeedGroup(
  generation: GenerationManifest,
  spec: ResearchSpec,
  count: number,
  signal: AbortSignal,
  observe: { row: (row: ResearchRun["history"][number]) => void; text: (text: string) => void; started: (index: number, count: number) => void },
): Promise<ResearchRun[]> {
  const configs = seedConfigs(generation, currentProjectFiles(generation.projectId), count);
  const group = newId("group");
  const done: ResearchRun[] = [];
  for (let index = 0; index < configs.length; index++) {
    signal.throwIfAborted();
    observe.started(index, configs.length);
    const frozen = { config: configs[index], group };
    if (generation.target === "tfjs") {
      const { runBrowser } = await import("./browser");
      done.push(await runBrowser(generation, spec, "full", signal, observe.row, undefined, undefined, frozen));
    } else {
      const { runNative } = await import("./native");
      let run = await runNative(generation, spec, "full", signal, observe.text, undefined, false, undefined, frozen);
      const segments = Math.ceil(Number(configs[index].epochs ?? 2) / 2) + 2;
      for (let segment = 0; segment < segments && run.status === "running" && run.environment.segmentState === "paused"; segment++) {
        signal.throwIfAborted();
        run = await runNative(generation, spec, "full", signal, observe.text, run);
      }
      done.push(run);
    }
  }
  return done;
}
