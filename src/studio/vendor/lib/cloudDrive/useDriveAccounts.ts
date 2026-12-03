"use client";

import { useEffect, useState } from "react";
import { listDriveAccounts, subscribeDriveAccounts } from "./accounts";
import type { DriveAccount, DriveProviderId } from "./types";

/** The drive accounts this browser knows, kept up to date; `loaded` is false until the first answer. */
export function useDriveAccounts(provider?: DriveProviderId): { accounts: DriveAccount[]; loaded: boolean } {
  const [state, setState] = useState<{ accounts: DriveAccount[]; loaded: boolean }>({ accounts: [], loaded: false });
  useEffect(() => {
    let cancelled = false;
    const load = () => void listDriveAccounts(provider).then((accounts) => !cancelled && setState({ accounts, loaded: true }));
    load();
    const unsubscribe = subscribeDriveAccounts(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [provider]);
  return state;
}
