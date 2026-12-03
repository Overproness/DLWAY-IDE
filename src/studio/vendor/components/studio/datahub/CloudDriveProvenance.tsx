"use client";

// Top-bar provenance for a dataset that came from Google Drive or OneDrive: which files, when, and an on-demand "check for updates" that looks at them again and compares with what this
// version recorded (lib/cloudDrive/updates.ts). When something changed it offers to pull it as the next version, which downloads only what changed. Nothing polls; nothing is pulled
// without the person asking.

import { useSyncExternalStore } from "react";
import type { DriveRef } from "@/lib/dataHub/model/types";
import { PROVIDER_NAME, type DriveReauth } from "@/lib/cloudDrive/types";
import { useDriveAccounts } from "@/lib/cloudDrive/useDriveAccounts";
import type { DriveDiff, DrivePullInput } from "@/lib/cloudDrive/updates";
import { enqueueJobAndAwait } from "@/lib/jobs/enqueueAndAwait";
import { getActiveProject } from "@/lib/project-store";
import { DriveSignInAgain } from "./DriveSignInAgain";
import { Tag } from "./ui/hub";
import { formatBytes } from "./ui/format";

type State =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "checked"; diff: DriveDiff; text: string; changes: boolean; accountId: string }
  | { status: "pulling" }
  | { status: "pulled"; text: string }
  | { status: "error"; message: string; reauth?: DriveReauth };

// What the last check or pull of each dataset found, kept by dataset for as long as the page is open: a pull makes a new version, and the screen around the chip is drawn again for it.
const remembered = new Map<string, State>();
const listeners = new Set<() => void>();
const IDLE: State = { status: "idle" };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function CloudDriveProvenance({ datasetId, versionId, driveRef, compact = false }: { datasetId: string; versionId: string; driveRef: DriveRef; compact?: boolean }) {
  const state = useSyncExternalStore(subscribe, () => remembered.get(datasetId) ?? IDLE, () => IDLE);
  const setState = (next: State) => {
    remembered.set(datasetId, next);
    listeners.forEach((listener) => listener());
  };
  const { accounts } = useDriveAccounts(driveRef.provider);
  const name = PROVIDER_NAME[driveRef.provider];
  // the account that imported it when this browser has it, else any account of the same drive (a dataset from a bundle names none)
  const accountId = accounts.find((a) => a.id === driveRef.accountId)?.id ?? (driveRef.accountId ? undefined : accounts[0]?.id);
  const first = driveRef.items[0]?.name ?? name;
  const what = driveRef.items.length === 1 ? first : `${driveRef.items.length.toLocaleString()} files`;

  const check = async (withAccount = accountId) => {
    setState({ status: "checking" });
    try {
      const { checkDrive, describeDriveDiff, hasDriveChanges } = await import("@/lib/cloudDrive/updates");
      const { DriveError } = await import("@/lib/cloudDrive/types");
      if (!withAccount) {
        setState({ status: "error", message: `Sign in to ${name} to check this dataset.`, reauth: { provider: driveRef.provider, accountId: driveRef.accountId } });
        return;
      }
      try {
        const diff = await checkDrive(driveRef, { accountId: withAccount });
        setState({ status: "checked", diff, text: describeDriveDiff(diff, driveRef.provider), changes: hasDriveChanges(diff), accountId: withAccount });
      } catch (error) {
        setState({ status: "error", message: error instanceof Error ? error.message : String(error), reauth: error instanceof DriveError ? error.reauth : undefined });
      }
    } catch (error) {
      setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
    }
  };

  const pull = async (withAccount: string) => {
    setState({ status: "pulling" });
    const input: DrivePullInput = { drivePull: true, datasetId, versionId, provider: driveRef.provider, accountId: withAccount };
    const job = await enqueueJobAndAwait({ projectId: getActiveProject()?.id ?? "", kind: "import", title: `Pull from ${name}: ${what}`, input });
    if (job.state === "done") setState({ status: "pulled", text: "Pulled as a new version." });
    else setState({ status: "error", message: job.error?.message ?? "The pull was stopped.", reauth: job.error?.reauth });
  };

  const busy = state.status === "checking" || state.status === "pulling";
  return (
    <span className={compact ? "flex flex-wrap items-center gap-1.5" : "contents"}>
      <Tag tone="accent" title={`Imported ${new Date(driveRef.importedAt).toLocaleString()}${driveRef.accountLabel ? ` from ${driveRef.accountLabel}` : ""}`}>
        {name} · {what}
      </Tag>
      <button
        type="button"
        className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50"
        disabled={busy}
        onClick={() => void check()}
      >
        {state.status === "checking" ? "Checking…" : "Check for updates"}
      </button>
      {state.status === "checked" && (
        <>
          <span className={state.changes ? "text-[11px] text-hub-warn" : "text-[11px] text-muted-foreground"}>{state.text}</span>
          {state.changes && (
            <button type="button" className="rounded-md bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground hover:brightness-110" onClick={() => void pull(state.accountId)} title="Makes the next version; files that did not change are not downloaded again">
              Pull changes{state.diff.bytesToFetch > 0 ? ` · ${formatBytes(state.diff.bytesToFetch)}` : ""}
            </button>
          )}
        </>
      )}
      {state.status === "pulling" && <span className="text-[11px] text-muted-foreground">Pulling…</span>}
      {state.status === "pulled" && <span className="text-[11px] text-muted-foreground">{state.text}</span>}
      {state.status === "error" && (
        <>
          <span className="text-[11px] text-hub-danger" title={state.message}>
            {state.message.length > 140 ? `${state.message.slice(0, 140)}…` : state.message}
          </span>
          {state.reauth && <DriveSignInAgain reauth={state.reauth} label={state.reauth.accountId ? "Sign in again" : "Sign in"} onSignedIn={(account) => void check(account.id)} />}
        </>
      )}
    </span>
  );
}
