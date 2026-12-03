"use client";

// Which project and model design are open in the Builder, and a stamp that changes whenever the project
// does — for a list that is read from the project (the designs, the kept runs) and has to be read again.

import { useSyncExternalStore } from "react";
import { getActiveProject, subscribeProject } from "@/lib/project-store";

const SEPARATOR = "|";
const NONE = `${SEPARATOR}${SEPARATOR}`;

function read(): string {
  const project = getActiveProject();
  return project ? [project.id, project.active.modelGraphId ?? "", project.updatedAt].join(SEPARATOR) : NONE;
}

export function useActiveDesign(): { projectId: string | null; graphId: string | null; stamp: string } {
  const key = useSyncExternalStore(subscribeProject, read, () => NONE);
  const [projectId, graphId, stamp] = key.split(SEPARATOR);
  return { projectId: projectId || null, graphId: graphId || null, stamp };
}
