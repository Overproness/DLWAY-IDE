import { stepChanges, type StepChanges } from "./stepChanges";
import type { DataFrame } from "./types";
import type { DatasetSchema } from "./columnSchema";
import { columnStatsCached, type ColumnStats } from "./columnStats";
import { dataFrameToSchema } from "./graph/schemaAtNode";
import { trainRowsOf } from "./trainRows";
import {
  imputeStatistic,
  type ImputeStrategy,
} from "./transforms/cleaning/imputeStatistic";

export interface InputProfile {
  columns: ColumnStats[];
  learned: ColumnStats[];
  schema: DatasetSchema;
  fills: Record<
    string,
    Partial<Record<ImputeStrategy, string | number | boolean>>
  >;
  trainCount?: number;
  rows: number;
}
export function inspectInput(df: DataFrame, index = 0): InputProfile {
  const split = trainRowsOf(df);
  const learn = split?.train ?? df;
  const columns = df.columns.map(columnStatsCached);
  const learned = learn === df ? columns : learn.columns.map(columnStatsCached);
  const fills: InputProfile["fills"] = {};
  for (const strategy of ["mean", "median", "mode"] as const) {
    const fitted = imputeStatistic.fit(learn, { strategy });
    for (const [name, value] of Object.entries(fitted.fillValues))
      (fills[name] ??= {})[strategy] = value;
  }
  const schema = dataFrameToSchema(df, `input-${index}`, `Input ${index + 1}`);
  schema.columns = schema.columns.map((column, i) => ({
    ...column,
    missingCount: columns[i].empty,
  }));
  return {
    columns,
    learned,
    fills,
    schema,
    rows: df.rowCount,
    trainCount: split?.trainCount,
  };
}
export interface ValueExample {
  column: string;
  row: number;
  before: unknown;
  after: unknown;
}
export interface PreviewResult {
  df: DataFrame;
  log: string[];
  assertionPassed?: boolean;
  changes?: StepChanges;
  examples?: ValueExample[];
}
export const ROW_PRESERVING_PREVIEWS = new Set([
  "impute-statistic",
  "impute-constant",
  "cast-type",
  "trim-whitespace",
  "normalize-case",
  "find-replace",
  "round-numbers",
  "z-score-standardization",
  "min-max-scaling",
  "fill-forward-backward",
  "outlier-flag",
  "percentile-flag",
  "derive-column",
  "derive-columns",
  "format-column",
  "standardize-values",
  "regex-extract",
  "remove-stopwords",
  "normalize-delimited-tokens",
  "frequency-encode",
  "ordinal-encode",
  "one-hot-encode",
  "hashing-encode",
  "target-encode",
  "woe-encode",
  "rare-label-grouping",
  "extract-date-parts",
  "lag-lead",
  "rolling-window",
  "hash-column",
  "image-resize",
  "image-normalize",
  "resample-waveform",
  "mel-spectrogram",
]);
export function inspectPreview(
  transformId: string,
  before: DataFrame,
  result: PreviewResult,
): PreviewResult {
  if (
    !ROW_PRESERVING_PREVIEWS.has(transformId) ||
    before.rowCount !== result.df.rowCount
  )
    return result;
  const changes = stepChanges(before, result.df);
  const examples: ValueExample[] = [];
  for (const column of result.df.columns) {
    const previous = before.columns.find((c) => c.name === column.name);
    if (!previous || previous.values === column.values) continue;
    let shown = 0;
    for (
      let row = 0;
      row < column.values.length && shown < 3 && examples.length < 12;
      row++
    ) {
      if (!Object.is(previous.values[row], column.values[row])) {
        examples.push({
          column: column.name,
          row: row + 1,
          before: previous.values[row],
          after: column.values[row],
        });
        shown++;
      }
    }
    if (examples.length >= 12) break;
  }
  return { ...result, changes, examples };
}
export type InspectionRequest =
  | { type: "profile"; inputs: DataFrame[] }
  | {
      type: "preview";
      inputs: DataFrame[];
      transformId: string;
      params: Record<string, unknown>;
      targetColumn?: string;
    };
export type InspectionResponse =
  | { type: "profiles"; profiles: InputProfile[] }
  | { type: "preview"; result: PreviewResult }
  | { type: "progress"; message: string }
  | { type: "error"; error: string };
