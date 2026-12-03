// Adds the Compare models page to a project's dashboard on its own, the first time scoring leaves it with two models to compare. It watches the
// project for NEW evaluation records (not for ones that were already there when it was opened), so opening an old project does not change its
// dashboard, and never adds the page twice (see maybeAddCompareModelsPage), so a person who deletes it is not given it back.
import { subscribeProject } from "@/lib/project-store";
import { maybeAddCompareModelsPage } from "./compareModelsPage";

export function watchForModelsToCompare(): () => void {
  const seen = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = subscribeProject((project) => {
    if (!project) return;
    const count = Object.values(project.assets).filter((a) => a.type === "evaluationRun").length;
    const before = seen.get(project.id);
    seen.set(project.id, count);
    if (before === undefined || count <= before) return;
    // Scoring writes several records one after another: wait for them to settle.
    if (timer) clearTimeout(timer);
    const projectId = project.id;
    timer = setTimeout(() => {
      timer = null;
      try {
        maybeAddCompareModelsPage(projectId);
      } catch {
        /* The page is a convenience: a failure to add it must never disturb scoring. */
      }
    }, 600);
  });
  return () => {
    if (timer) clearTimeout(timer);
    unsubscribe();
  };
}
