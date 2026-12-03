// A Data Hub source as the Model Builder's code generators read it. Shared by the builder's view and
// the training queue, which both have to turn a dataset (at some version) into rows to train on.

import { partOf } from "@/lib/dataHub/integrity/context";
import type { SharedDataset } from "@/components/studio/builder/types";
import type { DataHubCell, DataSource } from "@/lib/dataHub/types";

/** Which version of its dataset a source is, and which version the dataset is on now. */
export interface VersionInfo {
  number?: number;
  current?: number;
}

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
  return {
    name: source.name,
    datasetId: source.id,
    versionId: source.versionId,
    versionNumber: version?.number,
    currentVersionNumber: version?.current,
    headers: added ? [...source.headers, "split"] : source.headers,
    rows: source.rows.map((row, i) => (added ? [...row.map(normalize), part(source.records[i]?.[added])] : row.map(normalize))),
    records: source.records.map((record) => ({
      ...Object.fromEntries(Object.entries(record).map(([key, value]) => [key, normalize(value)])),
      ...(added ? { split: part(record[added]) } : {}),
    })),
    queryBacked: source.queryBacked,
    databaseToken: source.databaseToken,
    serverDatasetId: source.serverDatasetId,
    modelMeta: source.modelMeta,
    mlSchema: source.mlSchema,
  };
}
