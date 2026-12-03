"use client";

// What the Hub says about a model the graph names — its size, licence and architecture, and its own
// config.json — read once per model and kept for the session. Nothing is read until a graph has a model
// id, and a model the Hub does not answer for (gated, misspelt, offline) is simply unknown: the graph
// then writes its script without the architecture's attention layers or a size figure.

import { useEffect, useState } from "react";
import { fetchHubConfig, fetchHubDetail, type HubModelDetail } from "@/lib/fineTune/hubSearch";

export interface HubInfo {
  modelId: string;
  detail: HubModelDetail | null;
  config: Record<string, unknown> | null;
}

const known = new Map<string, HubInfo>();
const pending = new Map<string, Promise<HubInfo>>();

function read(modelId: string): Promise<HubInfo> {
  const cached = known.get(modelId);
  if (cached) return Promise.resolve(cached);
  let request = pending.get(modelId);
  if (!request) {
    request = Promise.all([fetchHubDetail(modelId).catch(() => null), fetchHubConfig(modelId)]).then(([detail, config]) => {
      const info = { modelId, detail, config };
      // A model the Hub had nothing for is asked about again next time: the network may have been away.
      if (detail || config) known.set(modelId, info);
      pending.delete(modelId);
      return info;
    });
    pending.set(modelId, request);
  }
  return request;
}

/** The Hub's information about `modelId`: undefined while it is being read, then null if there is none. */
export function useHubInfo(modelId: string): HubInfo | null | undefined {
  const [read_, setRead] = useState<HubInfo | null>(null);
  useEffect(() => {
    if (!modelId) return;
    let cancelled = false;
    void read(modelId).then((info) => {
      if (!cancelled) setRead(info);
    });
    return () => {
      cancelled = true;
    };
  }, [modelId]);
  if (!modelId) return null;
  const cached = known.get(modelId);
  if (cached) return cached;
  return read_ && read_.modelId === modelId ? (read_.detail || read_.config ? read_ : null) : undefined;
}
