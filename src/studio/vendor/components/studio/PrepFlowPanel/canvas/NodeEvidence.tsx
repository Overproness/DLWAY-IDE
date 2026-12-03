"use client";
import { useState, useEffect } from "react";
import { BarChart3, Search, Table2, Info } from "lucide-react";
import { ROW_PRESERVING_PREVIEWS } from "@/lib/ml/preprocessing/nodeInspection";
import type {
  InputProfile,
  PreviewResult,
} from "@/lib/ml/preprocessing/nodeInspection";
import type { NodePresentation } from "@/lib/ml/preprocessing/nodePresentation";
import { formatStat } from "@/lib/ml/preprocessing/columnStats";
import { MediaExamples } from "./MediaExamples";
import { MiniGridPreview } from "./MiniGridPreview";
import { ColumnTypeIcon } from "../ColumnTypeIcon";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { StepChangeSummary } from "./StepChangeSummary";

const REVIEW: Record<NodePresentation["evidence"], string> = {
  missing:
    "Compare missing counts, known values and distributions before deciding what to fill or remove.",
  distribution:
    "Inspect the range and spread. The chosen boundary or scaling rule determines what changes.",
  categories:
    "Compare category frequencies and distinct values. The output preview shows the mappings or generated fields.",
  rows: "Inspect the input, then preview to review retained rows, excluded rows and the output size.",
  join: "Inspect each named input. Preview to verify matches, output columns and whether repeated keys multiply records.",
  shape:
    "Review column types and examples. Preview to inspect output names, structure and generated values.",
  text: "Inspect actual text and its common values. Preview to test matching, tokenization and replacement rules.",
  time: "Check date values, groups and row order. The preview shows the result of the chosen interval or window.",
  statistics:
    "Check the selected fields and their distributions. Preview to inspect calculated statistics and diagnostics.",
  media:
    "Review the input references and processing settings. Preview runs the operation and may load additional resources.",
  code: "Review the code and its input columns. Preview executes it in the selected runtime and reports the output or error.",
};

export function NodeEvidence({
  presentation,
  profiles,
  progress,
  error,
  inputLabels,
  selectedColumns,
  preview,
  stale,
  before,
  transformId,
  incomplete,
}: {
  presentation: NodePresentation;
  profiles: InputProfile[];
  progress?: string;
  error?: string;
  inputLabels: string[];
  selectedColumns: string[];
  preview?: PreviewResult;
  stale: boolean;
  before?: DataFrame;
  transformId: string;
  incomplete: boolean;
}) {
  const [view, setView] = useState<"data" | "result">("data");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reveal an explicitly requested asynchronous preview
    if (preview) setView("result");
  }, [preview]);
  const [inputIndex, setInputIndex] = useState(0);
  const [columnName, setColumnName] = useState("");
  const [search, setSearch] = useState("");
  const profile = profiles[inputIndex];
  const columns =
    profile?.columns.filter((c) =>
      c.name.toLowerCase().includes(search.toLowerCase()),
    ) ?? [];
  const column =
    profile?.columns.find((c) => c.name === columnName) ??
    profile?.columns.find((c) => selectedColumns.includes(c.name)) ??
    profile?.columns[0];
  return (
    <section
      className="flex min-h-0 min-w-0 flex-col bg-muted/20"
      aria-label="Data evidence"
    >
      <div className="flex shrink-0 items-center gap-1 border-b px-5 py-3">
        <button
          type="button"
          onClick={() => setView("data")}
          aria-pressed={view === "data"}
          className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm ${view === "data" ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:bg-muted"}`}
        >
          <BarChart3 className="h-4 w-4" />
          Your data
        </button>
        <button
          type="button"
          onClick={() => setView("result")}
          aria-pressed={view === "result"}
          className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm ${view === "result" ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:bg-muted"}`}
        >
          <Table2 className="h-4 w-4" />
          Result{" "}
          {preview && (
            <span
              className={`h-1.5 w-1.5 rounded-full ${stale ? "bg-warning" : "bg-success"}`}
            />
          )}
        </button>
      </div>
      <div className="space-y-5 p-5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        <p className="flex gap-2 text-[13px] leading-relaxed text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          {REVIEW[presentation.evidence]}
        </p>
        {presentation.evidence === "media" && !incomplete && (
          <MediaExamples
            input={before}
            output={stale ? undefined : preview?.df}
            columns={selectedColumns}
          />
        )}
        {incomplete ? (
          <div className="rounded-lg border border-warning/40 p-4 text-sm">
            <p className="font-medium">This live input is incomplete</p>
            <p className="mt-2 text-[13px] text-muted-foreground">
              Import a complete snapshot in Data Hub to calculate exact
              statistics and preview the full result. The database preview is
              not the entire table.
            </p>
          </div>
        ) : view === "result" ? (
          <>
            {!preview ? (
              <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-center">
                <Table2 className="h-8 w-8 text-muted-foreground/60" />
                <h3 className="text-sm font-medium">
                  See your choices in action
                </h3>
                <p className="max-w-72 text-[13px] leading-relaxed text-muted-foreground">
                  Choose your settings, then select Preview result. Your
                  workflow is unchanged while you explore.
                </p>
              </div>
            ) : (
              <>
                {stale && (
                  <p
                    role="status"
                    className="rounded-md bg-warning/10 p-3 text-[13px] text-warning"
                  >
                    Settings or input data changed. Run Preview result again to
                    update these results.
                  </p>
                )}
                <div className={stale ? "opacity-60" : ""}>
                  <h3 className="mb-3 text-sm font-semibold">
                    What this step produces
                  </h3>
                  {ROW_PRESERVING_PREVIEWS.has(transformId) ? (
                    <StepChangeSummary
                      before={before}
                      after={preview.df}
                      prepared={preview.changes}
                    />
                  ) : (
                    <p className="text-[13px]">
                      {before?.rowCount.toLocaleString() ?? "—"} input rows →{" "}
                      {preview.df.rowCount.toLocaleString()} output rows ·{" "}
                      {preview.df.columns.length} output columns. Rows may be
                      reordered or combined; positions are not matched to input
                      records.
                    </p>
                  )}
                  {preview.examples && preview.examples.length > 0 && (
                    <div className="mt-4 overflow-x-auto rounded-lg border">
                      <table className="w-full text-left text-[13px]">
                        <caption className="p-3 text-left font-medium">
                          Examples of changed values
                        </caption>
                        <thead className="bg-muted/30">
                          <tr>
                            <th className="px-3 py-2 font-medium">
                              Column / row
                            </th>
                            <th className="px-3 py-2 font-medium">Before</th>
                            <th className="px-3 py-2 font-medium">After</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {preview.examples.map((example, i) => (
                            <tr key={i}>
                              <td className="px-3 py-2">
                                {example.column} · {example.row}
                              </td>
                              <td
                                className="max-w-48 truncate px-3 py-2"
                                title={String(example.before)}
                              >
                                {example.before == null
                                  ? "Missing"
                                  : String(example.before)}
                              </td>
                              <td
                                className="max-w-48 truncate px-3 py-2 font-medium text-primary"
                                title={String(example.after)}
                              >
                                {example.after == null
                                  ? "Missing"
                                  : String(example.after)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <div className="mt-4">
                    <MiniGridPreview df={preview.df} />
                  </div>
                  {preview.log.length > 0 && (
                    <details className="mt-4">
                      <summary className="cursor-pointer text-sm font-medium">
                        Step messages ({preview.log.length})
                      </summary>
                      <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] text-muted-foreground">
                        {preview.log.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          <>
            {progress && (
              <p
                role="status"
                className="animate-pulse py-8 text-sm text-muted-foreground"
              >
                {progress}
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {profiles.length > 1 && (
              <label className="block space-y-1 text-[13px] font-medium">
                Inspect input
                <select
                  value={inputIndex}
                  onChange={(e) => {
                    setInputIndex(Number(e.target.value));
                    setColumnName("");
                  }}
                  className="block h-10 w-full rounded-md border bg-background px-3 text-sm"
                >
                  {profiles.map((_, i) => (
                    <option key={i} value={i}>
                      {inputLabels[i] ?? `Input ${i + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {profile && (
              <>
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted-foreground">
                  <span>
                    <strong className="font-medium text-foreground">
                      {profile.rows.toLocaleString()}
                    </strong>{" "}
                    rows
                  </span>
                  <span>
                    <strong className="font-medium text-foreground">
                      {profile.columns.length}
                    </strong>{" "}
                    columns
                  </span>
                  <span>
                    <strong className="font-medium text-foreground">
                      {profile.columns
                        .reduce((n, c) => n + c.empty, 0)
                        .toLocaleString()}
                    </strong>{" "}
                    missing cells
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Exact statistics · complete input
                  {profile.trainCount !== undefined
                    ? ` · fitted methods learn from ${profile.trainCount.toLocaleString()} training rows`
                    : ""}
                </p>
                <div className="relative">
                  <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <input
                    type="search"
                    aria-label="Search column profiles"
                    placeholder="Search columns…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="h-10 w-full rounded-md border bg-background pl-9 pr-3 text-sm"
                  />
                </div>
                <div className="max-h-48 overflow-y-auto rounded-lg border bg-background">
                  {columns.map((c) => (
                    <button
                      type="button"
                      key={c.name}
                      onClick={() => setColumnName(c.name)}
                      aria-pressed={column?.name === c.name}
                      className={`flex w-full items-center gap-2 border-b px-3 py-2.5 text-left text-[13px] last:border-0 ${column?.name === c.name ? "bg-primary/[0.07]" : "hover:bg-muted/50"}`}
                    >
                      <ColumnTypeIcon type={c.type} />
                      <span
                        className="min-w-0 flex-1 truncate font-medium"
                        title={c.name}
                      >
                        {c.name}
                      </span>
                      {selectedColumns.includes(c.name) && (
                        <span className="text-xs text-primary">selected</span>
                      )}
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {c.empty.toLocaleString()} missing ·{" "}
                        {c.distinct.toLocaleString()} distinct
                      </span>
                    </button>
                  ))}
                  {!columns.length && (
                    <p className="p-3 text-[13px] text-muted-foreground">
                      No matching columns.
                    </p>
                  )}
                </div>
                {column && (
                  <div className="space-y-4">
                    <h3 className="break-words text-sm font-semibold">
                      {column.name}
                    </h3>
                    {column.numeric && (
                      <>
                        <dl className="grid grid-cols-3 gap-3 text-[13px]">
                          {[
                            ["Minimum", column.numeric.min],
                            ["Mean", column.numeric.mean],
                            ["Median", column.numeric.median],
                            ["Maximum", column.numeric.max],
                            ["Lower quartile", column.numeric.q1],
                            ["Upper quartile", column.numeric.q3],
                            ["Standard deviation", column.numeric.std],
                            ["Known numbers", column.numeric.n],
                          ].map(([label, value]) => (
                            <div key={label}>
                              <dt className="text-muted-foreground">{label}</dt>
                              <dd className="mt-1 font-medium tabular-nums">
                                {formatStat(Number(value))}
                              </dd>
                            </div>
                          ))}
                        </dl>
                        <div
                          role="img"
                          aria-label={`Distribution of ${column.name}`}
                          className="flex h-28 items-end gap-1 border-b px-1"
                        >
                          {column.numeric.histogram.map((bin, i) => (
                            <div
                              key={i}
                              title={`${formatStat(bin.from)} to ${formatStat(bin.to)}: ${bin.count.toLocaleString()} values`}
                              className="min-w-0 flex-1 rounded-t bg-primary/50"
                              style={{
                                height: `${Math.max(2, (100 * bin.count) / Math.max(...column.numeric!.histogram.map((b) => b.count), 1))}%`,
                              }}
                            />
                          ))}
                        </div>
                      </>
                    )}
                    <div>
                      <p className="mb-2 text-[13px] font-medium">
                        Most frequent values
                      </p>
                      <div className="space-y-2">
                        {column.top.map((item, i) => (
                          <div
                            key={i}
                            className="flex items-center gap-3 text-[13px]"
                          >
                            <span
                              className="min-w-0 flex-1 truncate"
                              title={item.value}
                            >
                              {item.value.trim()
                                ? item.value
                                : "(whitespace or empty text)"}
                            </span>
                            <span className="tabular-nums text-muted-foreground">
                              {item.count.toLocaleString()} ·{" "}
                              {column.rows
                                ? ((100 * item.count) / column.rows).toFixed(1)
                                : 0}
                              %
                            </span>
                          </div>
                        ))}
                        {!column.top.length && (
                          <p className="text-[13px] text-muted-foreground">
                            There are no known values to learn from.
                          </p>
                        )}
                      </div>
                    </div>
                    {column.blank > 0 && (
                      <p className="text-[13px] text-warning">
                        {column.blank.toLocaleString()} text cells contain only
                        whitespace. They are separate from missing values.
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
