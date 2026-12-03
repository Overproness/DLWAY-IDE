// dashboard/goalStore.ts
// The goals of a project, kept in this browser with the project (and travelling with it through the project folder like its other documents). A check-in is written under the name on the profile and goes to the activity log.
import { kvRead, kvWrite, serial } from "@/lib/governance/kv";
import { personName, recordActivity } from "@/lib/governance/activity";
import { addCheckIn, goalProblem, STATUS_LABEL, type Goal, type GoalStatus } from "./goals";

const keyOf = (projectId: string): string => `goals:${projectId}`;
const newId = (): string => globalThis.crypto?.randomUUID?.() ?? `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const loadGoals = (projectId: string): Promise<Goal[]> => kvRead<Goal[]>(keyOf(projectId), []);

export function saveGoal(projectId: string, input: Omit<Goal, "id" | "checkIns"> & { id?: string; checkIns?: Goal["checkIns"] }): Promise<{ ok: true; goal: Goal } | { ok: false; message: string }> {
  return serial(keyOf(projectId), async () => {
    const all = await loadGoals(projectId);
    const existing = input.id ? all.find((g) => g.id === input.id) : undefined;
    const goal: Goal = { ...input, id: input.id ?? newId(), checkIns: input.checkIns ?? existing?.checkIns ?? [] };
    const problem = goalProblem(goal, all);
    if (problem) return { ok: false as const, message: problem };
    await kvWrite(keyOf(projectId), existing ? all.map((g) => (g.id === goal.id ? goal : g)) : [...all, goal]);
    void recordActivity(projectId, { kind: "edit", action: `${existing ? "Changed" : "Added"} the goal “${goal.name}”`, target: goal.id });
    return { ok: true as const, goal };
  });
}

export function removeGoal(projectId: string, goalId: string): Promise<void> {
  return serial(keyOf(projectId), async () => {
    const all = await loadGoals(projectId);
    const gone = all.find((g) => g.id === goalId);
    // the parts of a removed goal become goals of their own
    await kvWrite(keyOf(projectId), all.filter((g) => g.id !== goalId).map((g) => (g.parentId === goalId ? { ...g, parentId: undefined } : g)));
    if (gone) void recordActivity(projectId, { kind: "edit", action: `Removed the goal “${gone.name}”`, target: goalId });
  });
}

/** A check-in on a goal by the person on this profile. */
export function checkIn(projectId: string, goalId: string, input: { value?: unknown; note?: string; status?: GoalStatus; at?: number }, now = Date.now()): Promise<{ ok: true; goal: Goal } | { ok: false; message: string }> {
  return serial(keyOf(projectId), async () => {
    const all = await loadGoals(projectId);
    const goal = all.find((g) => g.id === goalId);
    if (!goal) return { ok: false as const, message: "That goal is not there any more." };
    const by = personName();
    const result = addCheckIn(goal, { id: newId(), at: input.at ?? now, by, value: input.value, note: input.note, status: input.status }, now);
    if (!result.ok) return result;
    await kvWrite(keyOf(projectId), all.map((g) => (g.id === goalId ? result.goal : g)));
    const added = result.goal.checkIns[result.goal.checkIns.length - 1];
    void recordActivity(projectId, { kind: "edit", action: `Checked in on “${goal.name}”`, target: goalId, by, detail: [added.value !== undefined ? `value ${added.value}` : "", added.status ? STATUS_LABEL[added.status] : "", added.note ?? ""].filter(Boolean).join(" · ") });
    return { ok: true as const, goal: result.goal };
  });
}
