// A Data Hub source as the Model Builder's code generators read it. Shared by the builder's view and
// the training queue, which both have to turn a dataset (at some version) into rows to train on.

import { partOf } from "@/lib/dataHub/integrity/context";
import { noteRecordRows } from "./recordRows";
import type { SharedDataset } from "@/components/studio/builder/types";
import type { DataHubCell, DataSource } from "@/lib/dataHub/types";

/** Which version of its dataset a source is, and which version the dataset is on now. */
export interface VersionInfo {
  number?: number;
  current?: number;
}

/** Which rows of a rows array hold a cell to change, by the array (the rows of a dataset version are never changed in place). */
const dirtyRowsMemo = new WeakMap<object, Uint8Array>();

/** True when a cell would be changed by `normalize` (an empty cell or a true/false). */
const needsNormalizing = (value: unknown): boolean => value === null || typeof value === "boolean";

/**
 * The builder's view of a source. A table of a few million cells (48,842 rows × 108 columns after one-hot encoding) used to be copied
 * twice here on every open of the Model Builder, which froze the page for seconds and doubled the memory the dataset takes. Now:
 * - a row or record with nothing to change is reused as it is (the common case after scaling and one-hot encoding), and
 * - `rows` and `records` are worked out only when something reads them, once.
 * The source's rows and records are never changed, here or by the code that reads the result.
 */
export function toBuilderDataset(source: Extract<DataSource, { access: "inline" }>, version?: VersionInfo): SharedDataset {
  const normalize = (value: DataHubCell): string | number => {
    if (value === null) return "";
    if (typeof value === "boolean") return String(value);
    return value;
  };
  // A column the Schema Editor marks as the split, under another name, is read as the "split" column the training code reads (M8, D3). The column itself stays, and is not a feature.
  const splitRole = source.mlSchema?.roles.find((role) => role.role === "split" && source.headers.includes(role.name))?.name;
  const added = splitRole && !source.headers.includes("split") ? splitRole : null;
  const part = (value: unknown) => {
    const found = partOf(value);
    return found === "validation" ? "val" : (found ?? "");
  };
  // Which rows hold a cell to change, found once by scanning the rows (arrays are quick to scan; a record's keys are not). A record
  // holds the same values as its row, so the answer is shared.
  // Kept per rows array: the Model Builder makes more than one view of the same dataset, and the scan is the slow part.
  let dirty: Uint8Array | null = dirtyRowsMemo.get(source.rows) ?? null;
  const isDirty = (i: number): boolean => {
    if (!dirty) {
      dirty = new Uint8Array(source.rows.length);
      for (let r = 0; r < source.rows.length; r++) {
        const row = source.rows[r];
        for (let c = 0; c < row.length; c++) {
          if (needsNormalizing(row[c])) {
            dirty[r] = 1;
            break;
          }
        }
      }
      dirtyRowsMemo.set(source.rows, dirty);
    }
    // A record with no row (they should match) is treated as needing the change, which is always safe.
    return i >= dirty.length || dirty[i] === 1;
  };
  const toRow = (row: DataHubCell[], i: number): (string | number)[] => {
    if (added) return [...row.map(normalize), part(source.records[i]?.[added])];
    return isDirty(i) ? row.map(normalize) : (row as (string | number)[]);
  };
  const toRecord = (record: Record<string, DataHubCell>, i: number): Record<string, string | number> => {
    if (added) return { ...Object.fromEntries(Object.entries(record).map(([key, value]) => [key, normalize(value)])), split: part(record[added]) };
    if (!isDirty(i)) return record as Record<string, string | number>;
    // A plain loop: Object.entries/fromEntries made this several times slower on wide tables.
    const out: Record<string, string | number> = {};
    for (const key in record) out[key] = normalize(record[key]);
    return out;
  };
  const dataset = {
    name: source.name,
    datasetId: source.id,
    versionId: source.versionId,
    versionNumber: version?.number,
    currentVersionNumber: version?.current,
    headers: added ? [...source.headers, "split"] : source.headers,
    queryBacked: source.queryBacked,
    databaseToken: source.databaseToken,
    serverDatasetId: source.serverDatasetId,
    modelMeta: source.modelMeta,
    mlSchema: source.mlSchema,
  } as SharedDataset;
  lazy(dataset, "rows", () => source.rows.map(toRow));
  lazy(dataset, "records", () => {
    const records = source.records.map(toRecord);
    // The rows hold the same values, in the headers' order: what reads every cell reads them instead (lib/ml/recordRows.ts).
    if (source.rows.length === source.records.length) noteRecordRows(records, () => ({ headers: dataset.headers, rows: dataset.rows }));
    return records;
  });
  return dataset;
}

/** An enumerable property worked out on first read and kept (so spreading, cloning and JSON still see the value). */
function lazy<T extends object, K extends keyof T>(target: T, key: K, make: () => T[K]): void {
  let value: T[K] | undefined;
  let made = false;
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get() {
      if (!made) {
        value = make();
        made = true;
      }
      return value as T[K];
    },
    set(next: T[K]) {
      value = next;
      made = true;
    },
  });
}
