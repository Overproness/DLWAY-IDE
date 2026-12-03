"use client";
import { ColumnMultiPicker } from "../../fields/ColumnMultiPicker";
import { formatStat } from "@/lib/ml/preprocessing/columnStats";
import type { NodeFormProps } from "./types";
export function ImputeConstantForm({
  draftParams,
  onChange,
  profiles,
  explicitChoices,
}: NodeFormProps) {
  const profile = profiles?.[0];
  const columns = Array.isArray(draftParams.columns)
    ? (draftParams.columns as string[])
    : [];
  const legacy = !explicitChoices && !columns.length;
  const fill =
    draftParams.fillValue === undefined ? "" : String(draftParams.fillValue);
  const chosen =
    profile?.columns.filter((c) => legacy || columns.includes(c.name)) ?? [];
  const set = (patch: Record<string, unknown>) =>
    onChange({ ...draftParams, ...patch });
  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Columns</h3>
        {legacy && (
          <p className="text-[13px] text-muted-foreground">
            This saved step targets all eligible columns. Selecting columns
            replaces that automatic scope with an explicit list.
          </p>
        )}
        <ColumnMultiPicker
          columns={profile?.schema.columns ?? []}
          value={columns}
          onChange={(columns) => set({ columns })}
          explicit
          emptyMeans="Select the columns to fill, or choose All compatible columns."
        />
      </section>
      <section className="space-y-3">
        <label className="block space-y-2 text-sm font-semibold">
          Fill missing cells with
          <input
            aria-label="Fill value"
            value={fill}
            onChange={(e) => set({ fillValue: e.target.value })}
            placeholder="Enter the replacement value…"
            className="h-10 w-full rounded-md border bg-background px-3 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={Object.hasOwn(draftParams, "fillValue") && fill === ""}
            onChange={(event) =>
              set({ fillValue: event.target.checked ? "" : undefined })
            }
          />
          Use empty text as the replacement
        </label>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          This is one fixed value for the selected columns. Mean, median and
          most common values learned for each column are available in Fill
          missing values with statistics.
        </p>
      </section>
      {profile && chosen.length > 0 && (
        <div className="divide-y rounded-lg border">
          {chosen.map((c) => {
            const numeric = c.type === "float64" || c.type === "int64";
            const compatible = numeric
              ? fill.trim() !== "" && Number.isFinite(Number(fill))
              : c.type === "boolean"
                ? /^(true|false)$/i.test(fill)
                : true;
            return (
              <div key={c.name} className="space-y-1 p-3 text-[13px]">
                <p className="font-medium">
                  {c.name}{" "}
                  <span className="font-normal text-muted-foreground">
                    · {c.empty.toLocaleString()} missing
                  </span>
                </p>
                {c.numeric && (
                  <p className="text-muted-foreground">
                    Mean {formatStat(c.numeric.mean)} · median{" "}
                    {formatStat(c.numeric.median)}
                  </p>
                )}
                <p
                  className={
                    compatible ? "text-muted-foreground" : "text-warning"
                  }
                >
                  {compatible
                    ? `${c.empty.toLocaleString()} missing cells → ${fill === "" ? "(empty text)" : fill}`
                    : `“${fill}” cannot fill this ${numeric ? "numeric" : c.type} column. Choose another value or remove the column from this step.`}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
