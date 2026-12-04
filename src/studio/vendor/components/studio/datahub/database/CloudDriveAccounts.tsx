"use client";

// The Google Drive, OneDrive and Dropbox accounts this browser knows, on the Connections screen: what each is, whether it is kept on this device, how many datasets came from it, and disconnecting.
// The sign-in itself is in the Add data wizard. Like bucket keys, and unlike database connections, nothing here is on DLWAY's server.

import { useEffect, useMemo, useState } from "react";
import { getDriveToken } from "@/lib/cloudDrive/accounts";
import { disconnectDropbox } from "@/lib/cloudDrive/dropbox/auth";
import { disconnectGoogle } from "@/lib/cloudDrive/google/auth";
import { disconnectMicrosoft } from "@/lib/cloudDrive/microsoft/msal";
import { driveAvailability } from "@/lib/cloudDrive/config";
import { PROVIDER_GLYPH, PROVIDER_NAME, type DriveAccount, type DriveProviderId } from "@/lib/cloudDrive/types";
import { useDriveAccounts } from "@/lib/cloudDrive/useDriveAccounts";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { Dot, HubButton, TypeBadge } from "../ui/hub";
import { formatShortDate } from "../ui/format";

export function CloudDriveAccounts({ onAdd }: { onAdd: (provider: DriveProviderId) => void }) {
  const { accounts } = useDriveAccounts();
  const versions = useDatasetStore((s) => s.versions);
  const datasets = useDatasetStore((s) => s.datasets);
  const [note, setNote] = useState<string | null>(null);
  /** Google: whether the hour-long token of each account still works. (Microsoft renews by itself until it can't, which only shows when used.) */
  const [expired, setExpired] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<string, boolean> = {};
      for (const account of accounts) {
        if (account.provider !== "google") continue;
        const token = await getDriveToken(account.id);
        next[account.id] = !token || token.expiresAt <= Date.now();
      }
      if (!cancelled) setExpired(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [accounts]);

  const linked = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dataset of Object.values(datasets)) {
      if (dataset.deletedAt) continue;
      const ref = versions[dataset.currentVersionId]?.driveRef;
      if (ref?.accountId) counts.set(ref.accountId, (counts.get(ref.accountId) ?? 0) + 1);
    }
    return counts;
  }, [datasets, versions]);

  const disconnect = async (account: DriveAccount, revoke: boolean) => {
    setNote(null);
    try {
      if (account.provider === "google") {
        const { revoked } = await disconnectGoogle(account.id, { revoke });
        if (revoke && !revoked) setNote("Forgotten here. The permission couldn't be taken back because the sign-in had expired: remove DLWAY at myaccount.google.com/permissions.");
      } else if (account.provider === "dropbox") {
        const { revoked } = await disconnectDropbox(account.id, { revoke });
        if (revoke && !revoked) setNote("Forgotten here. DLWAY couldn't end the sign-in at Dropbox (you may be offline, or it had already ended): remove DLWAY at dropbox.com/account/connected_apps.");
      } else {
        await disconnectMicrosoft(account.id);
        setNote("Forgotten here. Only you can take the permission back: account.live.com/consent/Manage for a personal account, myapps.microsoft.com for work or school.");
      }
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="mt-[34px]">
      <div className="mb-3 flex items-center gap-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground/80">cloud drives</span>
        <span className="h-px flex-1 bg-border" />
        {(["google", "microsoft", "dropbox"] as const).map((provider) => {
          const availability = driveAvailability(provider);
          return (
            <HubButton key={provider} variant="outline" size="sm" disabled={!availability.ok} title={availability.ok ? undefined : availability.reason} onClick={() => onAdd(provider)}>
              ＋ {PROVIDER_NAME[provider]}
            </HubButton>
          );
        })}
      </div>
      <p className="mb-2 text-[11.5px] leading-snug text-muted-foreground">Signed in from this browser only; nothing here is kept on DLWAY&apos;s server. Signing out of DLWAY forgets these.</p>
      {accounts.length === 0 ? (
        <p className="text-xs text-muted-foreground">No drive accounts yet. Add data → Google Drive, OneDrive or Dropbox signs one in.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {accounts.map((account) => (
            <div key={account.id} className="flex flex-wrap items-center gap-2.5 rounded-lg border border-border px-3 py-2 text-xs">
              <TypeBadge label={PROVIDER_GLYPH[account.provider]} size={26} tone="neutral" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{account.label}</span>
                <span className="block text-[11px] text-muted-foreground">
                  {PROVIDER_NAME[account.provider]} · {account.remember ? "kept on this device" : "this tab only"} · last used {formatShortDate(account.lastUsedAt)} · {linked.get(account.id) ?? 0} dataset
                  {linked.get(account.id) === 1 ? "" : "s"}
                </span>
              </span>
              {account.provider === "google" && (
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Dot tone={expired[account.id] ? "warn" : "success"} />
                  {expired[account.id] ? "sign-in expired" : "signed in"}
                </span>
              )}
              <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => void disconnect(account, false)}>
                Disconnect
              </HubButton>
              {(account.provider === "google" || account.provider === "dropbox") && (
                <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => void disconnect(account, true)} title={`Also ends this sign-in at ${PROVIDER_NAME[account.provider]}`}>
                  Disconnect and revoke
                </HubButton>
              )}
            </div>
          ))}
        </div>
      )}
      {note && <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">{note}</p>}
    </div>
  );
}
