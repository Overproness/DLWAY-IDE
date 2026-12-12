"use client";

// Confirms deleting versions: which go, where the dataset moves if its current one is among them, and what still refers to each.

import { useEffect, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { applyVersionRemoval, planVersionRemoval, type VersionRemovalPlan } from "@/lib/dataHub/versionRemoval";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { Callout, HubButton } from "./ui/hub";
import { formatBytes } from "./ui/format";

export const versionNames = (numbers: number[]): string => {
  const names = numbers.map((n) => `v${n}`);
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
};

/** Open while `versionIds` is set. Mount it with a key per request, so each opening works out its own plan. */
export function DeleteVersionsDialog({ datasetId, versionIds, onClose, onDeleted }: { datasetId: string; versionIds: string[]; onClose: () => void; onDeleted: (message: string) => void }) {
  const projectId = useDatasetStore((s) => s.datasets[datasetId]?.projectId);
  const [plan, setPlan] = useState<VersionRemovalPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    planVersionRemoval(projectId, datasetId, versionIds).then(
      (p) => !cancelled && setPlan(p),
      (e) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, datasetId, versionIds]);

  const remove = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const result = await applyVersionRemoval(plan);
      const moved = plan.moveTo ? ` You're on v${plan.moveTo.versionNumber} now.` : "";
      onDeleted(`Deleted ${versionNames(plan.remove.map((v) => v.versionNumber))}, freeing ${formatBytes(result.freedBytes)}.${moved}`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const numbers = plan?.remove.map((v) => v.versionNumber) ?? [];
  const used = plan?.remove.filter((v) => plan.references.has(v.id)) ?? [];

  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{!plan ? "Delete versions" : numbers.length > 0 ? `Delete ${versionNames(numbers)}?` : "Nothing to delete"}</AlertDialogTitle>
          <AlertDialogDescription>
            {!plan
              ? error
                ? "These versions can't be deleted."
                : "Checking what uses them…"
              : numbers.length > 0
                ? "This is permanent. The other versions stay, and version numbers are not reused."
                : "The version you picked is pinned for training. Unpin it first."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {plan?.moveTo && (
          <p className="text-sm">
            You&apos;re on one of these, so the dataset moves back to <strong>v{plan.moveTo.versionNumber}</strong> first.
          </p>
        )}
        {plan?.pinned && numbers.length > 0 && <p className="text-sm text-muted-foreground">v{plan.pinned.versionNumber} is pinned for training, so it stays.</p>}
        {plan && used.length > 0 && (
          <Callout tone="warn">
            <span className="block">Something still refers to {used.length === 1 ? "one of these" : "some of these"}. After deleting, it can no longer read that version.</span>
            <ul className="mt-1.5 max-h-40 overflow-y-auto">
              {used.map((v) => (
                <li key={v.id}>
                  v{v.versionNumber}: {plan.references.get(v.id)!.join("; ")}
                </li>
              ))}
            </ul>
          </Callout>
        )}
        {error && <Callout tone="danger">{error}</Callout>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <HubButton variant="solid" disabled={busy || numbers.length === 0} onClick={() => void remove()}>
            {busy ? "Deleting…" : "Delete permanently"}
          </HubButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
