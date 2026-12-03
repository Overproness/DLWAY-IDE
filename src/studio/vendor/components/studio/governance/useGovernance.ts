// governance/useGovernance.ts
// The governance of one asset (label, owner, endorsement, warnings), kept current as the project changes, with the name the person goes by and the people who may certify.
import { useCallback, useEffect, useState } from "react";
import { getProfile } from "@/lib/account-store";
import { certifiersOf, governanceOf, updateGovernance, type AssetGovernance } from "@/lib/governance/assets";
import { getActiveProjectId, getAsset, subscribeProject } from "@/lib/project-store";

export function useGovernance(assetId: string | null | undefined) {
  const [tick, setTick] = useState(0);
  useEffect(() => subscribeProject(() => setTick((t) => t + 1)), []);
  const projectId = getActiveProjectId();
  void tick;
  const governance: AssetGovernance = assetId && projectId ? governanceOf(assetId, projectId) : {};
  const asset = assetId && projectId ? getAsset(assetId, projectId) : undefined;
  const certifiers = projectId ? certifiersOf(projectId) : [];
  let me = "You";
  try {
    me = getProfile().name?.trim() || "You";
  } catch {
    me = "You";
  }
  const update = useCallback(
    (change: (g: AssetGovernance) => AssetGovernance) => {
      if (!assetId) return;
      updateGovernance(assetId, change);
      setTick((t) => t + 1);
    },
    [assetId],
  );
  return { governance, asset, certifiers, me, update, projectId };
}
