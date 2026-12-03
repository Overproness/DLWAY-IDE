"use client";
import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { resolveDataSourceSample } from "@/lib/ml/preprocessing/datasetLoader";
import { inferSchema } from "@/lib/ml/preprocessing/schemaInference";
import { bridgeToDataFrame } from "@/lib/ml/preprocessing/dataframeBridge";
import {
  serializeDataFrame,
  type SerializedDataFrame,
} from "@/lib/ml/preprocessing/types";
import type { NodeFormProps } from "./types";
interface Calculation {
  sourceDatasetId?: string;
  sourceDatasetSnapshot?: SerializedDataFrame;
  sourceJoinKey: string;
  sourceColumn: string;
  aggFn: string;
  newColumnName: string;
}
const funcs = [
  { value: "count", label: "Count" },
  { value: "sum", label: "Sum" },
  { value: "mean", label: "Average" },
  { value: "min", label: "Smallest" },
  { value: "max", label: "Largest" },
  { value: "nunique", label: "Count distinct" },
];
const cls = "h-10 w-full min-w-0 rounded-md border bg-background px-3 text-sm";
export function RelationalFeaturesForm({
  draftParams,
  onChange,
  inputDfs,
}: NodeFormProps) {
  const datasets = usePrepFlowStore((s) => s.availableDatasets);
  const [loading, setLoading] = useState<number | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(draftParams);
  useEffect(() => {
    latest.current = draftParams;
  }, [draftParams]);
  const rows = Array.isArray(draftParams.aggregations)
    ? (draftParams.aggregations as Calculation[])
    : [];
  const update = (i: number, patch: Partial<Calculation>) =>
    onChange({
      ...draftParams,
      aggregations: rows.map((row, j) =>
        i === j ? { ...row, ...patch } : row,
      ),
    });
  const load = async (i: number) => {
    const source = datasets.find((d) => d.id === rows[i].sourceDatasetId);
    if (!source) return;
    if (source.queryBacked && source.access !== "cursor") {
      setError(
        "Import a complete snapshot before using this live database table.",
      );
      return;
    }
    setLoading(i);
    setError("");
    try {
      const resolved = await resolveDataSourceSample(source);
      if (!resolved) throw new Error("The table could not be loaded.");
      const schema = inferSchema(
        source.id,
        source.name,
        resolved.parsed.headers,
        resolved.parsed.rows,
        resolved.sourceKind,
      );
      const df = bridgeToDataFrame(
        resolved.parsed.headers,
        resolved.parsed.rows,
        schema,
      );
      const current = latest.current;
      const calculations = Array.isArray(current.aggregations)
        ? (current.aggregations as Calculation[])
        : [];
      if (calculations[i]?.sourceDatasetId === source.id)
        onChange({
          ...current,
          aggregations: calculations.map((row, index) =>
            index === i
              ? { ...row, sourceDatasetSnapshot: serializeDataFrame(df) }
              : row,
          ),
        });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(null);
    }
  };
  return (
    <div className="space-y-5">
      <label className="block space-y-2 text-sm font-medium">
        Match this table using
        <select
          aria-label="Primary matching key"
          className={cls}
          value={String(draftParams.joinKey ?? "")}
          onChange={(e) =>
            onChange({ ...draftParams, joinKey: e.target.value })
          }
        >
          <option value="">Choose a key…</option>
          {inputDfs[0]?.columns.map((c) => (
            <option key={c.name}>{c.name}</option>
          ))}
        </select>
      </label>
      {rows.map((row, i) => (
        <section key={i} className="space-y-3 rounded-lg border p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Calculation {i + 1}</h3>
            <button
              type="button"
              aria-label={`Remove calculation ${i + 1}`}
              onClick={() =>
                onChange({
                  ...draftParams,
                  aggregations: rows.filter((_, j) => i !== j),
                })
              }
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <label className="block space-y-1 text-[13px]">
            Reference dataset
            <select
              className={cls}
              value={row.sourceDatasetId ?? ""}
              onChange={(e) =>
                update(i, {
                  sourceDatasetId: e.target.value,
                  sourceDatasetSnapshot: undefined,
                  sourceJoinKey: "",
                  sourceColumn: "",
                })
              }
            >
              <option value="">Choose a dataset…</option>
              {datasets.map((d) => (
                <option value={d.id} key={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="rounded-md border px-3 py-2 text-sm"
            disabled={!row.sourceDatasetId || loading !== null}
            onClick={() => void load(i)}
          >
            {loading === i
              ? "Loading complete table…"
              : row.sourceDatasetSnapshot
                ? "Refresh table snapshot"
                : "Load table snapshot"}
          </button>
          {row.sourceDatasetSnapshot && (
            <p className="text-xs text-muted-foreground">
              Complete snapshot ·{" "}
              {row.sourceDatasetSnapshot.rowCount.toLocaleString()} rows
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {["sourceJoinKey", "sourceColumn"].map((key) => (
              <label key={key} className="space-y-1 text-[13px]">
                {key === "sourceJoinKey"
                  ? "Matching key in reference"
                  : "Value to calculate"}
                <select
                  className={cls}
                  value={row[key as "sourceJoinKey" | "sourceColumn"]}
                  onChange={(e) => update(i, { [key]: e.target.value })}
                >
                  <option value="">Choose a column…</option>
                  {row.sourceDatasetSnapshot?.columnNames.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <label className="block space-y-1 text-[13px]">
            Calculation
            <select
              className={cls}
              value={row.aggFn}
              onChange={(e) => update(i, { aggFn: e.target.value })}
            >
              <option value="">Choose a calculation…</option>
              {funcs.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-[13px]">
            Output column name
            <input
              className={cls}
              value={row.newColumnName}
              onChange={(e) => update(i, { newColumnName: e.target.value })}
            />
          </label>
        </section>
      ))}
      <button
        type="button"
        onClick={() =>
          onChange({
            ...draftParams,
            aggregations: [
              ...rows,
              {
                sourceJoinKey: "",
                sourceColumn: "",
                aggFn: "",
                newColumnName: "",
              },
            ],
          })
        }
        className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
      >
        <Plus className="h-4 w-4" />
        Add calculation
      </button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
