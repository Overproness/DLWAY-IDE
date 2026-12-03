// The error analysis as small tables a Dashboard can draw (module plan M13 §3.3, "Add to Dashboard"): the mistakes the model makes most, how each class fares, the failure
// slices, and the calibration curve, each with the chart that suits it. They are made into ordinary datasets and an ordinary Dashboard page, so the person edits them like any other.

import type { CellValue, Column, DataFrame } from "../preprocessing/types";
import type { ErrorAnalysis } from "./analyze";

export interface ErrorTable {
  key: "confusions" | "classes" | "slices" | "calibration";
  /** The dataset's name after the model's: "mistakes", "classes", … */
  title: string;
  df: DataFrame;
  widget: { title: string; chartType: "bar" | "column" | "line"; dimensions: string[]; measures: { column: string; aggregation: "sum" | "avg" }[] };
}

const col = (name: string, type: Column["type"], values: CellValue[]): Column => ({ name, type, values });
const frame = (columns: Column[]): DataFrame => ({ columns, rowCount: columns[0]?.values.length ?? 0 });
const round = (v: number, digits = 4): number => Math.round(v * 10 ** digits) / 10 ** digits;

/** The tables for a classifier's analysis. Empty for a regression, whose views (residuals) are not charts of this kind yet. */
export function errorTables(analysis: ErrorAnalysis): ErrorTable[] {
  if (analysis.task !== "classification" || analysis.overview.kind !== "classification") return [];
  const out: ErrorTable[] = [];

  const pairs = (analysis.confusion?.pairs ?? []).slice(0, 12);
  if (pairs.length > 0) {
    out.push({
      key: "confusions",
      title: "mistakes",
      df: frame([
        col("mistake", "string", pairs.map((p) => `${p.actual} → ${p.predicted}`)),
        col("mistakes", "int64", pairs.map((p) => p.count)),
        col("share_of_actual", "float64", pairs.map((p) => round(p.shareOfActual))),
      ]),
      widget: { title: "Mistakes the model makes most", chartType: "bar", dimensions: ["mistake"], measures: [{ column: "mistakes", aggregation: "sum" }] },
    });
  }

  const classes = analysis.overview.classes.filter((c) => c.support > 0);
  if (classes.length > 0) {
    out.push({
      key: "classes",
      title: "classes",
      df: frame([
        col("class", "string", classes.map((c) => c.label)),
        col("support", "int64", classes.map((c) => c.support)),
        col("precision", "float64", classes.map((c) => round(c.precision))),
        col("recall", "float64", classes.map((c) => round(c.recall))),
        col("f1", "float64", classes.map((c) => round(c.f1))),
      ]),
      widget: { title: "Recall by class", chartType: "column", dimensions: ["class"], measures: [{ column: "recall", aggregation: "avg" }] },
    });
  }

  const slices = analysis.slices?.slices ?? [];
  if (slices.length > 0) {
    out.push({
      key: "slices",
      title: "slices",
      df: frame([
        col("slice", "string", slices.map((s) => s.label)),
        col("support", "int64", slices.map((s) => s.support)),
        col("error_rate", "float64", slices.map((s) => round(s.rate))),
        col("error_rate_elsewhere", "float64", slices.map((s) => round(s.restRate))),
      ]),
      widget: { title: "Failure slices: error rate inside", chartType: "bar", dimensions: ["slice"], measures: [{ column: "error_rate", aggregation: "avg" }] },
    });
  }

  const bins = analysis.calibration?.topLabel?.bins ?? [];
  if (bins.length > 1) {
    out.push({
      key: "calibration",
      title: "calibration",
      df: frame([
        col("confidence", "float64", bins.map((b) => round(b.predicted, 2))),
        col("accuracy", "float64", bins.map((b) => round(b.observed))),
        col("n", "int64", bins.map((b) => b.rows)),
      ]),
      widget: { title: "How often the model is right at each confidence", chartType: "line", dimensions: ["confidence"], measures: [{ column: "accuracy", aggregation: "avg" }] },
    });
  }
  return out;
}
