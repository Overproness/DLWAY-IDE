"use client";

import { useEffect, useState } from "react";
import { listConnections, subscribeConnections } from "./connections";
import type { ObjectStoreConnection } from "./types";

/** The buckets this browser knows, kept up to date as they are added, changed and removed; `loaded` is false until the first answer (an empty list before that is not "none saved"). */
export function useBucketConnectionsState(): { connections: ObjectStoreConnection[]; loaded: boolean } {
  const [state, setState] = useState<{ connections: ObjectStoreConnection[]; loaded: boolean }>({ connections: [], loaded: false });
  useEffect(() => {
    let cancelled = false;
    const load = () => void listConnections().then((next) => !cancelled && setState({ connections: next, loaded: true }));
    load();
    const unsubscribe = subscribeConnections(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  return state;
}

/** The buckets this browser knows, kept up to date as they are added, changed and removed. */
export function useBucketConnections(): ObjectStoreConnection[] {
  return useBucketConnectionsState().connections;
}
