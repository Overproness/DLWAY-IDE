// lib/governance/stages.ts
// Deployment pipelines for content: a dashboard (or a model) is kept in stages — Development, Test, Production — each holding a copy of it. Comparing two stages lists what differs, item by item; pushing
// one stage to the next copies the differences you pick (or all of them), after the deployment rules have kept what must differ between stages (the parameter that names the environment, the dataset a
// visual reads). A stage can only be pushed to the one after it, unless the push says it may skip; every push is recorded with who made it and what the target looked like before, so it can be rolled back.
import { compareDocuments, DASHBOARD_KEYS, same, type Difference } from "./merge";

export type StageContent = Record<string, unknown>;

export interface Stage {
  id: string;
  name: string;
  content: StageContent | null;
  updatedAt?: number;
  updatedBy?: string;
}

export interface DeploymentRule {
  /** Where, in the same notation as a comparison: `parameters[env].currentValue`. */
  path: string;
  /** Keep what the target stage has (the default) or set a value. */
  value?: unknown;
}

export interface Deployment {
  id: string;
  at: number;
  by: string;
  from: string;
  to: string;
  /** The differences that were pushed. */
  pushed: Difference[];
  /** The rules that kept the target's own values, with what they kept. */
  kept: string[];
  /** The target as it was before, to go back to. */
  before: StageContent | null;
  note?: string;
}

export interface StageStore {
  stages: Stage[];
  deployments: Deployment[];
}

export const defaultStages = (): StageStore => ({ stages: [{ id: "dev", name: "Development", content: null }, { id: "test", name: "Test", content: null }, { id: "prod", name: "Production", content: null }], deployments: [] });

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const stageOf = (store: StageStore, id: string): Stage => {
  const s = store.stages.find((x) => x.id === id);
  if (!s) throw new Error(`There is no stage "${id}".`);
  return s;
};

/** Saves the content as it is now into a stage. */
export function captureStage(store: StageStore, stageId: string, content: StageContent, by: string, now: number): StageStore {
  stageOf(store, stageId);
  return { ...store, stages: store.stages.map((s) => (s.id === stageId ? { ...s, content: clone(content), updatedAt: now, updatedBy: by } : s)) };
}

export interface StageComparison {
  from: string;
  to: string;
  differences: Difference[];
  counts: { added: number; removed: number; changed: number };
}

/** What is different between two stages. A stage with nothing in it is all missing. */
export function compareStages(store: StageStore, fromId: string, toId: string): StageComparison {
  const from = stageOf(store, fromId);
  const to = stageOf(store, toId);
  const differences = compareDocuments(to.content ?? {}, from.content ?? {}, DASHBOARD_KEYS);
  const counts = { added: 0, removed: 0, changed: 0 };
  for (const d of differences) counts[d.kind]++;
  return { from: from.name, to: to.name, differences, counts };
}

// ── paths ─────────────────────────────────────────────────────────────────────

type Token = { key: string } | { id: string };

/** `pages[p1].widgets[a].marks.title` as steps: names to go into, and ids to pick out of a list. */
export function pathTokens(path: string): Token[] {
  const tokens: Token[] = [];
  for (const m of path.matchAll(/([^.[\]]+)|\[([^\]]*)\]/g)) {
    if (m[2] !== undefined) tokens.push({ id: m[2] });
    else tokens.push({ key: m[1] });
  }
  return tokens;
}

function idOf(item: unknown): string | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const v = item as Record<string, unknown>;
  return typeof v.id === "string" ? v.id : typeof v.name === "string" ? v.name : undefined;
}

function walk(root: unknown, tokens: Token[], create: boolean): { parent: unknown; last: Token } | null {
  let node: unknown = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i];
    if ("key" in t) {
      const next = (node as Record<string, unknown>)?.[t.key];
      if (next === undefined && create) (node as Record<string, unknown>)[t.key] = {};
      node = (node as Record<string, unknown>)?.[t.key];
    } else {
      node = Array.isArray(node) ? node.find((x) => idOf(x) === t.id) : undefined;
    }
    if (node === undefined || node === null) return null;
  }
  return { parent: node, last: tokens[tokens.length - 1] };
}

export function getAtPath(root: unknown, path: string): unknown {
  const tokens = pathTokens(path);
  const at = walk(root, tokens, false);
  if (!at) return undefined;
  const { parent, last } = at;
  if ("key" in last) return (parent as Record<string, unknown>)?.[last.key];
  return Array.isArray(parent) ? parent.find((x) => idOf(x) === last.id) : undefined;
}

/** Sets (or, with `undefined`, removes) the value at a path, adding an item to a list when its id is not in it. */
export function setAtPath(root: unknown, path: string, value: unknown): void {
  const tokens = pathTokens(path);
  const at = walk(root, tokens, true);
  if (!at) throw new Error(`The path ${path} is not in the content.`);
  const { parent, last } = at;
  if ("key" in last) {
    if (value === undefined) delete (parent as Record<string, unknown>)[last.key];
    else (parent as Record<string, unknown>)[last.key] = clone(value);
    return;
  }
  if (!Array.isArray(parent)) throw new Error(`The path ${path} is not a list.`);
  const index = parent.findIndex((x) => idOf(x) === last.id);
  if (value === undefined) {
    if (index >= 0) parent.splice(index, 1);
  } else if (index >= 0) parent[index] = clone(value);
  else parent.push(clone(value));
}

export interface PushOptions {
  by: string;
  now: number;
  id: string;
  /** Only these differences (by path); all of them when not given. */
  paths?: string[];
  rules?: DeploymentRule[];
  /** Push to a stage that is not the next one. */
  allowSkip?: boolean;
  note?: string;
}

/** Pushes one stage onto another: the differences picked are copied, then the rules keep what has to stay different. */
export function pushStage(store: StageStore, fromId: string, toId: string, options: PushOptions): { store: StageStore; deployment: Deployment } {
  const fromAt = store.stages.findIndex((s) => s.id === fromId);
  const toAt = store.stages.findIndex((s) => s.id === toId);
  const from = stageOf(store, fromId);
  const to = stageOf(store, toId);
  if (toAt !== fromAt + 1 && !options.allowSkip) throw new Error(`${from.name} goes to ${store.stages[fromAt + 1]?.name ?? "nothing"} next. Push to ${to.name} from ${store.stages[toAt - 1]?.name ?? "the stage before it"}, or say that skipping a stage is intended.`);
  if (!from.content) throw new Error(`${from.name} has nothing in it to push.`);
  const comparison = compareStages(store, fromId, toId);
  const chosen = comparison.differences.filter((d) => !options.paths || options.paths.includes(d.path));
  if (chosen.length === 0) throw new Error(`${to.name} already has everything that ${from.name} has${options.paths ? " of what was picked" : ""}.`);
  const next = clone(to.content ?? {});
  const before = to.content ? clone(to.content) : null;
  for (const d of chosen) setAtPath(next, d.path, d.kind === "removed" ? undefined : d.to);
  // the rules: what has to differ between stages stays as the target had it, or is set
  const kept: string[] = [];
  for (const rule of options.rules ?? []) {
    const had = getAtPath(before ?? {}, rule.path);
    const now = "value" in rule ? rule.value : had;
    if (!same(getAtPath(next, rule.path), now)) {
      if (now === undefined && had === undefined && getAtPath(next, rule.path) === undefined) continue;
      setAtPath(next, rule.path, now);
      kept.push(rule.path);
    }
  }
  const deployment: Deployment = { id: options.id, at: options.now, by: options.by, from: from.name, to: to.name, pushed: chosen, kept, before, ...(options.note ? { note: options.note } : {}) };
  return { store: { stages: store.stages.map((s) => (s.id === toId ? { ...s, content: next, updatedAt: options.now, updatedBy: options.by } : s)), deployments: [...store.deployments, deployment] }, deployment };
}

/** Puts a stage back as it was before a deployment. */
export function rollBack(store: StageStore, deploymentId: string, by: string, now: number): StageStore {
  const deployment = store.deployments.find((d) => d.id === deploymentId);
  if (!deployment) throw new Error("That deployment is not in the history.");
  const target = store.stages.find((s) => s.name === deployment.to);
  if (!target) throw new Error(`The stage ${deployment.to} is gone.`);
  if (store.deployments.some((d) => d.at > deployment.at && d.to === deployment.to)) throw new Error(`${deployment.to} has been pushed to since: roll back the latest push first.`);
  return {
    stages: store.stages.map((s) => (s.id === target.id ? { ...s, content: deployment.before ? clone(deployment.before) : null, updatedAt: now, updatedBy: by } : s)),
    deployments: [...store.deployments, { id: `rollback:${deployment.id}`, at: now, by, from: deployment.to, to: deployment.to, pushed: [], kept: [], before: target.content ? clone(target.content) : null, note: `Rolled back the push from ${deployment.from}` }],
  };
}
