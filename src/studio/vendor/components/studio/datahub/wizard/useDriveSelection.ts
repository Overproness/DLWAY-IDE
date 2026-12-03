"use client";

// The state both drive sources keep: what is picked, how it will be laid out, the dataset's name, how much room there is, and which files the library already has.

import { useCallback, useEffect, useMemo, useState } from "react";
import { getActiveProject } from "@/lib/project-store";
import { findDatasetsByContentHash } from "@/lib/dataHub/store/findDuplicateDatasets";
import { defaultLayout, withExport, type Layout, type PickedItem } from "@/lib/cloudDrive/selection";

/** Our content hash of a file up to one 8 MB piece is the plain SHA-256 of its bytes, which Google publishes for each file: so such a file can be recognised before it is downloaded. */
const SINGLE_PIECE_BYTES = 8 * 1024 * 1024;

export function useDriveSelection(hasFolders: boolean) {
  const [picked, setPicked] = useState<PickedItem[]>([]);
  const [layoutChoice, setLayoutChoice] = useState<Layout | null>(null);
  const [datasetName, setDatasetName] = useState("");
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const [alreadyHave, setAlreadyHave] = useState<Record<string, string>>({});

  useEffect(() => {
    void navigator.storage?.estimate?.().then((e) => e.quota !== undefined && setFreeBytes(e.quota - (e.usage ?? 0)));
  }, []);

  const add = useCallback((items: PickedItem[]) => {
    setPicked((previous) => {
      const byId = new Map(previous.map((i) => [i.id, i]));
      for (const item of items) byId.set(item.id, item);
      return [...byId.values()];
    });
  }, []);
  const remove = useCallback((ids: string | string[]) => {
    const gone = new Set(Array.isArray(ids) ? ids : [ids]);
    setPicked((previous) => previous.filter((i) => !gone.has(i.id)));
  }, []);
  const changeExport = useCallback((id: string, exportAs: string) => setPicked((previous) => previous.map((i) => (i.id === id ? withExport(i, exportAs) : i))), []);
  const reset = useCallback(() => {
    setPicked([]);
    setLayoutChoice(null);
    setDatasetName("");
  }, []);

  useEffect(() => {
    const projectId = getActiveProject()?.id;
    if (!projectId) return;
    let cancelled = false;
    void (async () => {
      for (const item of picked) {
        if (item.checksum?.kind !== "sha256" || item.size > SINGLE_PIECE_BYTES || alreadyHave[item.id] !== undefined) continue;
        const matches = await findDatasetsByContentHash(projectId, `sha256-${item.checksum.value}`).catch(() => []);
        if (cancelled) return;
        if (matches.length > 0) setAlreadyHave((previous) => ({ ...previous, [item.id]: matches[0].datasetName }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [picked, alreadyHave]);

  const layout = useMemo(() => layoutChoice ?? defaultLayout(picked, hasFolders), [layoutChoice, picked, hasFolders]);

  return { picked, add, remove, changeExport, reset, layout, setLayout: setLayoutChoice, datasetName, setDatasetName, freeBytes, alreadyHave };
}
