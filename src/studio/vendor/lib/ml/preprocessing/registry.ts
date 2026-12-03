import type { Transform, TransformCategory } from "./types";

const registry = new Map<string, Transform>();

export function registerTransform(t: Transform): void {
  if (registry.has(t.id)) {
    throw new Error(`Duplicate transform id: "${t.id}". Each transform must have a unique stable id.`);
  }
  registry.set(t.id, t);
}

/** Puts a transform in the registry, replacing one of the same id. For the steps a person writes, which change while they are edited; a built-in id is never replaced. */
export function replaceCustomTransform(t: Transform): void {
  const existing = registry.get(t.id);
  if (existing && existing.category !== "custom") throw new Error(`"${t.id}" is a built-in step and cannot be replaced.`);
  registry.set(t.id, t);
}

/** Takes a custom step out of the registry (a built-in step cannot be removed). */
export function unregisterCustomTransform(id: string): void {
  if (registry.get(id)?.category === "custom") registry.delete(id);
}

/** The ids of the steps people wrote. */
export function customTransformIds(): string[] {
  return [...registry.values()].filter((t) => t.category === "custom").map((t) => t.id);
}

export function getTransform(id: string): Transform | undefined {
  return registry.get(id);
}

/** Throws if the transform is not registered — used inside PipelineRunner to surface missing transforms early. */
export function requireTransform(id: string): Transform {
  const t = registry.get(id);
  if (!t) {
    throw new Error(
      `Unknown transform id: "${id}". Make sure transforms/index.ts is imported before running the pipeline.`,
    );
  }
  return t;
}

export function getAllTransforms(): Transform[] {
  return [...registry.values()].sort((a, b) => b.priority - a.priority);
}

export function getTransformsByCategory(category: TransformCategory): Transform[] {
  return getAllTransforms().filter(t => t.category === category);
}

export function getTransformIds(): string[] {
  return [...registry.keys()];
}

export function hasTransform(id: string): boolean {
  return registry.has(id);
}

/** Returns default params for a transform, derived from its paramsSchema defaults. */
export function defaultParams(transformId: string): Record<string, unknown> {
  const t = registry.get(transformId);
  if (!t) return {};
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(t.paramsSchema.properties)) {
    // A default that is an object or a list is copied, so editing one step's settings can never change another step's (or the schema's) default.
    if (field.default !== undefined) result[key] = typeof field.default === "object" && field.default !== null ? structuredClone(field.default) : field.default;
  }
  return result;
}
