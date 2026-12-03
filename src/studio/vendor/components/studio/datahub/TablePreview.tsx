"use client";

import { useMemo, useState } from "react";
import { DataGrid } from "../grid/DataGrid";
import { arraySource } from "../grid/adapters/arraySource";
import type { DataHubCell } from "@/lib/dataHub/types";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";

export function TablePreview({ headers, rows, formats }: { headers: string[]; rows: DataHubCell[][]; /** The display formats saved with the dataset version, by column. */ formats?: Record<string, ColumnFormatSpec> }) {
  // A fresh id per distinct headers/rows reference — PageCache invalidates its cache only when
  // the source id changes, so a constant id here would let an earlier (e.g. empty/loading) fetch
  // permanently shadow real data loaded afterward. useState + the "adjust state during render"
  // pattern, not a ref: React Compiler's react-hooks/refs rule flags reading a ref's value during
  // render (even just to bump a counter inside useMemo) as unsafe.
  const [tracked, setTracked] = useState({ id: 0, headers, rows });
  let id = tracked.id;
  if (tracked.headers !== headers || tracked.rows !== rows) {
    id = tracked.id + 1;
    setTracked({ id, headers, rows });
  }
  const source = useMemo(() => arraySource(`table-preview-${id}`, headers, rows, formats), [id, headers, rows, formats]);
  return (
    <DataGrid source={source} emptyMessage="This file couldn't be parsed, or parsing hasn't finished yet." />
  );
}
