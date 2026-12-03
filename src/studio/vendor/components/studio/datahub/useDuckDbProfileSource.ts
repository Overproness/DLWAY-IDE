"use client";
// Live-wires chunk 5's DuckDB engine into DataHub's profiling view — the disclosed gap from the
// plan ("live-wiring this engine into DataHub.tsx's actual ingest path... nothing calls
// createEngine() from product code yet"). Deliberately scoped narrower than "wire it into ingest":
// rather than touching DataHub.tsx's addFile() (a 3500-line, test-uncovered function handling 57
// formats — see its own header notes on how much risk chunk 2 already assigned to touching it),
// this hooks DuckDB in at the point of *use* instead. LoadedFile always retains the original
// `File` object (lib/dataHub/types.ts's LoadedFile.file), so the engine can register it directly
// — no OPFS/blob resolution needed, and no ingest-path changes at all. Registering-and-querying
// the raw file (not converting to Parquet first) means every profile is a fresh read rather than
// a cached one; that's an intentional, disclosed scope cut — Parquet-conversion-on-ingest for
// repeat-access speed is a separate, larger follow-on, not required for correctness here.

import { useEffect, useRef, useState } from "react";
import { createEngine } from "@/lib/dataHub/engine";
import { getFormat } from "@/lib/dataHub/formats/registry";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DuckDbProfileSource } from "@/lib/dataHub/profile";

/** Returns a live DuckDB-backed profile source for `file` once the engine has registered it and
 *  probed its schema — null while loading, when the format has no duckdbReader (most of the 57
 *  formats DataHub imports — this only ever applies to the ~7 tabular ones), or if engine setup
 *  fails for any reason. Callers should treat null as "fall back to the existing preview-sample
 *  profiling", never as an error state to surface. */
export function useDuckDbProfileSource(file: File | null, formatId: string | undefined): DuckDbProfileSource | null {
  // Keyed rather than reset-in-effect: setting state to null synchronously at the top of an
  // effect body is flagged by react-hooks/set-state-in-effect (risks cascading renders) — the
  // same class of bug this session already fixed in useTransformSession.ts/TransformWindow.tsx.
  // Instead, each resolved source is tagged with the (file, formatId) identity it belongs to, and
  // the hook derives its return value during render by comparing that tag to the current
  // identity — a stale source from the previous file is never returned, without ever needing to
  // synchronously clear state from inside the effect.
  const key = file && formatId ? `${file.name}:${file.size}:${file.lastModified}:${formatId}` : null;
  const [resolved, setResolved] = useState<{ key: string; source: DuckDbProfileSource } | null>(null);
  const engineRef = useRef<EngineHandle | null>(null);
  const registeredNameRef = useRef<string | null>(null);

  useEffect(() => {
    if (!file || !formatId || !key) return;
    const descriptor = getFormat(formatId);
    const duckdbReader = descriptor?.duckdbReader;
    if (!duckdbReader) return;
    let cancelled = false;

    (async () => {
      const engine = engineRef.current ?? (await createEngine());
      if (cancelled) {
        // A newer effect run already superseded this one — don't leak the engine we just made.
        if (!engineRef.current) engine.close().catch(() => {});
        return;
      }
      engineRef.current = engine;

      if (registeredNameRef.current) {
        await engine.dropFile(registeredNameRef.current).catch(() => {});
      }
      const name = `profile-src-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await engine.registerFile(name, file);
      registeredNameRef.current = name;
      if (cancelled) return;

      // A bare FROM-clause reference (e.g. `read_csv_auto('f')`), not a full SELECT — matches
      // DuckDbProfileSource.tableSql's documented contract exactly. profileTableSql (and any
      // other consumer) does its own `FROM ${tableSql}` wrapping; wrapping it again here first
      // produced `FROM SELECT * FROM read_csv_auto(...)`, a parser error caught live.
      const tableSql = duckdbReader(name);
      const probe = await engine.query(`SELECT * FROM ${tableSql} LIMIT 0`);
      if (cancelled) return;

      setResolved({ key, source: { kind: "duckdb", engine, tableSql, columns: probe.columns } });
    })().catch(() => {
      // Leave `resolved` alone — the key-comparison below already returns null for a mismatched
      // or not-yet-resolved key, which is exactly the "fall back to preview-sample profiling"
      // behavior a failure should produce too.
    });

    return () => {
      cancelled = true;
    };
  }, [file, formatId, key]);

  useEffect(() => {
    return () => {
      engineRef.current?.close().catch(() => {});
    };
  }, []);

  return resolved && resolved.key === key ? resolved.source : null;
}
