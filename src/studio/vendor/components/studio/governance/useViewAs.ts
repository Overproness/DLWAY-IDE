// governance/useViewAs.ts
// The role the person is looking as, and the masking rules of the tables, kept current.
import { useCallback, useEffect, useState } from "react";
import { getActiveProjectId, subscribeProject } from "@/lib/project-store";
import { getViewAs, setViewAs, VIEW_AS_EVENT } from "@/lib/governance/viewAs";
import { masksOf } from "@/lib/governance/assets";
import type { MaskRule } from "@/lib/governance/masking";

export function useViewAs(assetIds: readonly string[]) {
  const projectId = getActiveProjectId();
  const [role, setRole] = useState<string | null>(() => getViewAs(projectId));
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onChange = () => setRole(getViewAs(getActiveProjectId()));
    window.addEventListener(VIEW_AS_EVENT, onChange);
    const stop = subscribeProject(() => setTick((t) => t + 1));
    return () => {
      window.removeEventListener(VIEW_AS_EVENT, onChange);
      stop();
    };
  }, []);
  void tick;
  const rules: Record<string, MaskRule[]> = {};
  if (projectId) for (const id of assetIds) {
    const m = masksOf(id, projectId);
    if (m.length > 0) rules[id] = m;
  }
  const choose = useCallback((next: string | null) => setViewAs(projectId, next), [projectId]);
  return { role, rules, choose, hasMasks: Object.keys(rules).length > 0 };
}
