export interface FileConflict { path: string; baseline: string | null; current: string; generated: string | null; }
export function mergeGeneratedFiles(baseline: Record<string, string>, current: Record<string, string>, generated: Record<string, string>, decisions: Record<string, "keep" | "replace"> = {}): { files: Record<string, string>; conflicts: FileConflict[]; deletions: string[] } {
  const files = { ...current }; const conflicts: FileConflict[] = [], deletions: string[] = [];
  for (const path of new Set([...Object.keys(baseline), ...Object.keys(generated)])) {
    const old = baseline[path], now = current[path], next = generated[path];
    if (now !== undefined && now !== old && now !== next && decisions[path] !== "replace") {
      if (decisions[path] !== "keep") conflicts.push({ path, baseline: old ?? null, current: now, generated: next ?? null });
      continue;
    }
    if (decisions[path] === "keep") continue;
    if (next === undefined) { if (old !== undefined && now === old) { delete files[path]; deletions.push(path); } }
    else files[path] = next;
  }
  return { files, conflicts, deletions };
}
