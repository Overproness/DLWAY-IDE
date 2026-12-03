// The steps a project's people have written: kept in the project's own storage (so they go with it and are deleted with it), and put in the transform registry so a flow can use them like any
// built-in step. The registry is global to the page, so it is set to exactly the steps of the project that is open.

import { create } from "zustand";
import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { customTransformIds, replaceCustomTransform, unregisterCustomTransform } from "../registry";
import { buildCustomTransform } from "./transform";
import { newCustomStepId, parseShared, toShared, validateDefinition, type CustomStepDefinition, type SharedCustomStep } from "./types";

const keyOf = (projectId: string) => `prepflow:custom-steps:${projectId}`;

export async function readCustomSteps(projectId: string): Promise<CustomStepDefinition[]> {
  try {
    const record = await idbGet<{ value: CustomStepDefinition[] }>(await openStudioDb(), "kv", keyOf(projectId));
    return Array.isArray(record?.value) ? record.value : [];
  } catch {
    return [];
  }
}

async function writeCustomSteps(projectId: string, steps: CustomStepDefinition[]): Promise<void> {
  await idbPut(await openStudioDb(), "kv", { key: keyOf(projectId), projectId, value: steps });
}

let registeredFor: string | null = null;

/** Makes the registry hold exactly these steps. A step that was edited is replaced, one that was deleted is dropped, and another project's are gone. */
export function registerCustomSteps(steps: readonly CustomStepDefinition[]): void {
  const wanted = new Set(steps.map((s) => s.id));
  for (const id of customTransformIds()) if (!wanted.has(id)) unregisterCustomTransform(id);
  for (const step of steps) replaceCustomTransform(buildCustomTransform(step));
}

/** Reads the project's steps and registers them. Run before a flow that may use them runs (a pipeline does this itself), and when a project opens. */
export async function ensureCustomStepsRegistered(projectId: string, options: { force?: boolean } = {}): Promise<CustomStepDefinition[]> {
  const steps = await readCustomSteps(projectId);
  if (options.force || registeredFor !== projectId) registeredFor = projectId;
  registerCustomSteps(steps);
  return steps;
}

export interface CustomStepsState {
  projectId: string | null;
  steps: CustomStepDefinition[];
  /** Counts up on every change, so a list of the palette's steps knows to be drawn again. */
  revision: number;
  load(projectId: string): Promise<void>;
  /** Saves a new or edited step. Returns why it cannot be saved, or null. */
  save(def: Omit<CustomStepDefinition, "version" | "createdAt" | "updatedAt"> & Partial<Pick<CustomStepDefinition, "version" | "createdAt" | "updatedAt">>): Promise<string | null>;
  remove(id: string): Promise<void>;
  duplicate(id: string): Promise<string | null>;
  /** A step from a file's text. Gets a free id when its own is taken. Returns the step's id or why the text is not a step. */
  importText(text: string): Promise<{ ok: true; id: string } | { ok: false; message: string }>;
  exportText(id: string): string | null;
}

export const useCustomSteps = create<CustomStepsState>((set, getState) => {
  const persist = async (projectId: string, steps: CustomStepDefinition[]) => {
    await writeCustomSteps(projectId, steps);
    registerCustomSteps(steps);
    registeredFor = projectId;
    set((s) => ({ steps, revision: s.revision + 1 }));
  };
  return {
    projectId: null,
    steps: [],
    revision: 0,

    async load(projectId) {
      const steps = await ensureCustomStepsRegistered(projectId, { force: true });
      set((s) => ({ projectId, steps, revision: s.revision + 1 }));
    },

    async save(def) {
      const { projectId, steps } = getState();
      if (!projectId) return "Open a project first: steps are kept in the project.";
      const now = Date.now();
      const existing = steps.find((s) => s.id === def.id);
      const full: CustomStepDefinition = { ...def, version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now, updatedAt: now };
      const problem = validateDefinition(full);
      if (problem) return problem;
      if (steps.some((s) => s.id !== full.id && s.name.trim().toLowerCase() === full.name.trim().toLowerCase())) return `Another of your steps is called “${full.name}”. Choose a different name.`;
      await persist(projectId, existing ? steps.map((s) => (s.id === full.id ? full : s)) : [...steps, full]);
      return null;
    },

    async remove(id) {
      const { projectId, steps } = getState();
      if (!projectId) return;
      await persist(projectId, steps.filter((s) => s.id !== id));
    },

    async duplicate(id) {
      const { steps } = getState();
      const source = steps.find((s) => s.id === id);
      if (!source) return "That step is not in this project.";
      const name = `${source.name} copy`;
      return getState().save({ ...source, id: newCustomStepId(name, steps.map((s) => s.id)), name, version: undefined, createdAt: undefined, updatedAt: undefined });
    },

    async importText(text) {
      const parsed = parseShared(text);
      if (!parsed.ok) return parsed;
      const { steps } = getState();
      const id = steps.some((s) => s.id === parsed.step.id) ? newCustomStepId(parsed.step.name, steps.map((s) => s.id)) : parsed.step.id;
      let name = parsed.step.name;
      for (let n = 2; steps.some((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase()); n++) name = `${parsed.step.name} (${n})`;
      const problem = await getState().save({ ...parsed.step, id, name });
      return problem ? { ok: false, message: problem } : { ok: true, id };
    },

    exportText(id) {
      const step = getState().steps.find((s) => s.id === id);
      return step ? JSON.stringify(toShared(step) satisfies SharedCustomStep, null, 2) : null;
    },
  };
});
