// Fitting on the rows a model learns from. A scaler's mean, an imputer's median, an encoder's categories are worked out from data; worked out from the validation
// and test rows too, they carry what is in those rows into training, and the score on them is no longer an honest one. When a table has a "split" column
// (Data Hub's Splits screen and the Split dataset step write one, with "train", "val" and "test"), a transform that learns from the data learns from the "train"
// rows only and is then applied to all of them.

import { dfFilterRows, type DataFrame } from "./types";

/** The name of the column that says which rows are train, validation and test. */
export const SPLIT_COLUMN = "split";

const TRAIN_WORDS = new Set(["train", "training"]);

/** Whether a cell of the split column marks a train row (the same reading `trainRowsOf` has; the SQL folders of the steps that fit on train rows use it for the values they find). */
export const isTrainValue = (value: unknown): boolean => typeof value === "string" && TRAIN_WORDS.has(value.trim().toLowerCase());

export interface TrainRows {
  /** The table cut down to its train rows. */
  train: DataFrame;
  /** The validation and test rows, as they were. */
  rest: DataFrame;
  trainCount: number;
  totalCount: number;
}

/** The train rows of a table that has been split, or null when there is nothing to leave out: no split column, no train rows in it (nothing to learn
 *  from, so everything is used), or every row is train. */
export function trainRowsOf(df: DataFrame): TrainRows | null {
  const split = df.columns.find((c) => c.name === SPLIT_COLUMN);
  if (!split || df.rowCount === 0) return null;
  const mask = split.values.map(isTrainValue);
  const trainCount = mask.filter(Boolean).length;
  if (trainCount === 0 || trainCount === df.rowCount) return null;
  return { train: dfFilterRows(df, mask), rest: dfFilterRows(df, mask.map((m) => !m)), trainCount, totalCount: df.rowCount };
}

/** Rows added below a table, matched to its columns by name (a column the added rows lack is empty there). */
export function appendRowsByName(top: DataFrame, below: DataFrame): DataFrame {
  const byName = new Map(below.columns.map((c) => [c.name, c]));
  const columns = top.columns.map((col) => ({ ...col, values: [...col.values, ...(byName.get(col.name)?.values ?? new Array(below.rowCount).fill(null))] }));
  return { ...top, columns, rowCount: top.rowCount + below.rowCount };
}

/** What a resampling step says when it worked on the train rows only. */
export const resampledNote = (rows: TrainRows): string => `Resampled the ${rows.trainCount.toLocaleString()} train rows (of ${rows.totalCount.toLocaleString()}); the validation and test rows are left as they are`;
