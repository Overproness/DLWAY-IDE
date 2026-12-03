"use client";
import { ColumnSinglePicker } from "../../fields/ColumnSinglePicker";
import { useId, useMemo } from "react";
import { Label } from "../../../../ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../../ui/select";
import { Switch } from "../../../../ui/switch";
import { Slider } from "../../../../ui/slider";
import { RadioGroup, RadioGroupItem } from "../../../../ui/radio-group";
import { Input } from "../../../../ui/input";
import { KeyPairsField, type KeyPair } from "../../fields/KeyPairsField";
import type {
  JoinType,
  ConflictStrategy,
  FuzzyMethod,
  MatchMode,
} from "../../../../../lib/ml/preprocessing/transforms/combine/join";
import {
  joinMatchStats,
  matchSentence,
  suggestKeyPairs,
} from "../../../../../lib/ml/preprocessing/transforms/combine/combineStats";
import type { NodeFormProps } from "./types";

/** The ways to join, each with a picture of which rows are kept and a sentence that says it. The first four are the usual ones. */
const JOIN_KINDS: {
  value: JoinType;
  label: string;
  sentence: string;
  more?: boolean;
}[] = [
  {
    value: "inner",
    label: "Only matching rows",
    sentence: "Keep the rows that have a partner in both tables.",
  },
  {
    value: "left",
    label: "All of the left table",
    sentence:
      "Keep every row of the left table, and add the right table's columns where a row has a partner.",
  },
  {
    value: "right",
    label: "All of the right table",
    sentence:
      "Keep every row of the right table, and add the left table's columns where a row has a partner.",
  },
  {
    value: "outer",
    label: "Everything from both",
    sentence:
      "Keep every row of both tables, side by side where they have a partner.",
  },
  {
    value: "anti_left",
    label: "Left rows with no partner",
    sentence: "Keep only the left rows that find nothing in the right table.",
    more: true,
  },
  {
    value: "anti_right",
    label: "Right rows with no partner",
    sentence: "Keep only the right rows that find nothing in the left table.",
    more: true,
  },
];

const CONFLICT_OPTIONS: {
  value: ConflictStrategy;
  label: string;
  description: string;
}[] = [
  {
    value: "suffix_both",
    label: "Suffix both",
    description: '"id" → "id_left" / "id_right"',
  },
  {
    value: "prefer_left",
    label: "Prefer left",
    description: "Drop the right column on collision",
  },
  {
    value: "prefer_right",
    label: "Prefer right",
    description: "Drop the left column on collision",
  },
  {
    value: "manual",
    label: "Manual rename",
    description: "Pick the name for each colliding column",
  },
];

/** Two overlapping circles, the rows kept filled in: the picture of a join. */
export function JoinPicture({
  kind,
  className,
}: {
  kind: JoinType;
  className?: string;
}) {
  const id = useId().replace(/:/g, "");
  const leftFilled =
    kind === "left" || kind === "outer" || kind === "anti_left";
  const rightFilled =
    kind === "right" || kind === "outer" || kind === "anti_right";
  const overlapFilled =
    kind === "inner" || kind === "left" || kind === "right" || kind === "outer";
  return (
    <svg
      viewBox="0 0 44 28"
      className={className ?? "h-7 w-11 shrink-0"}
      role="img"
      aria-label={`Rows kept: ${JOIN_KINDS.find((k) => k.value === kind)?.label ?? kind}`}
    >
      <defs>
        <clipPath id={`${id}-a`}>
          <circle cx="16" cy="14" r="11" />
        </clipPath>
        <clipPath id={`${id}-b`}>
          <circle cx="28" cy="14" r="11" />
        </clipPath>
        <mask id={`${id}-not-b`}>
          <rect width="44" height="28" fill="white" />
          <circle cx="28" cy="14" r="11" fill="black" />
        </mask>
        <mask id={`${id}-not-a`}>
          <rect width="44" height="28" fill="white" />
          <circle cx="16" cy="14" r="11" fill="black" />
        </mask>
      </defs>
      {leftFilled && (
        <circle
          cx="16"
          cy="14"
          r="11"
          className="fill-primary/45"
          mask={kind === "anti_left" ? `url(#${id}-not-b)` : undefined}
        />
      )}
      {rightFilled && (
        <circle
          cx="28"
          cy="14"
          r="11"
          className="fill-primary/45"
          mask={kind === "anti_right" ? `url(#${id}-not-a)` : undefined}
        />
      )}
      {overlapFilled && (
        <circle
          cx="28"
          cy="14"
          r="11"
          clipPath={`url(#${id}-a)`}
          className="fill-primary/70"
        />
      )}
      <circle
        cx="16"
        cy="14"
        r="11"
        className="fill-none stroke-muted-foreground"
        strokeWidth="1"
      />
      <circle
        cx="28"
        cy="14"
        r="11"
        className="fill-none stroke-muted-foreground"
        strokeWidth="1"
      />
    </svg>
  );
}

const n = (value: number) => value.toLocaleString();

/** A column picked from a list of the names of one table, with an empty choice when one is allowed. */
function ColumnSelect({
  label,
  value,
  names,
  onChange,
  allowNone,
  source,
}: {
  label: string;
  value: string;
  names: string[];
  onChange: (v: string) => void;
  allowNone?: boolean;
  source?: "right";
}) {
  return (
    <label className="block min-w-0 space-y-1.5 text-[13px] text-muted-foreground">
      {label}
      <ColumnSinglePicker
        label={label}
        value={value}
        names={names}
        source={source}
        onChange={onChange}
        allowNone={allowNone}
        className="w-full"
      />
    </label>
  );
}

/** Join config (PLAN §4.2): left/right summary, the way to join as a picture and a sentence, repeatable key-pair rows (KeyPairsField, schema-aware on both
 *  sides via inputSchema/inputSchemaRight) with the shared columns suggested, how many rows find a partner, fuzzy match threshold + method,
 *  column-collision handling (including a manual rename table), and a live estimated row-count / %-change banner sourced from the panel's
 *  already-computed preview. */
export function JoinNodeForm({
  draftParams,
  onChange,
  inputDfs,
  previewDf,
  inputLabels,
  inputTotals,
  explicitChoices = false,
}: NodeFormProps) {
  const params = draftParams as {
    keyPairs?: KeyPair[];
    joinType?: JoinType;
    fuzzyMatch?: boolean;
    fuzzyThreshold?: number;
    fuzzyMethod?: FuzzyMethod;
    columnConflictResolution?: ConflictStrategy;
    manualRenames?: Record<string, string>;
    matchMode?: MatchMode;
    rangeValue?: string;
    rangeLow?: string;
    rangeHigh?: string;
    rangeLowInclusive?: boolean;
    rangeHighInclusive?: boolean;
    rangeMultiple?: "all" | "first" | "error";
    asofLeft?: string;
    asofRight?: string;
    asofDirection?: "backward" | "forward" | "nearest";
    asofTolerance?: number;
    asofAllowExact?: boolean;
    spatialPredicate?: "within" | "nearest" | "distance";
    spatialLat?: string;
    spatialLon?: string;
    spatialGeometry?: string;
    spatialRightLat?: string;
    spatialRightLon?: string;
    spatialKm?: number;
    spatialDistanceColumn?: string;
  };
  const [leftDf, rightDf] = inputDfs;
  const matchMode = params.matchMode ?? (explicitChoices ? "" : "equal");
  const leftNames = leftDf?.columns.map((c) => c.name) ?? [];
  const rightNames = rightDf?.columns.map((c) => c.name) ?? [];
  const fuzzyMethod =
    params.fuzzyMethod ?? (explicitChoices ? "" : "levenshtein");
  const joinType = params.joinType ?? (explicitChoices ? "" : "inner");
  const keyPairs = useMemo(() => params.keyPairs ?? [], [params.keyPairs]);

  const set = (patch: Record<string, unknown>) =>
    onChange({ ...draftParams, ...patch });

  const collidingNames = useMemo(() => {
    if (!leftDf || !rightDf) return [];
    const rightNames = new Set(rightDf.columns.map((c) => c.name));
    return leftDf.columns
      .map((c) => c.name)
      .filter((name) => rightNames.has(name));
  }, [leftDf, rightDf]);

  const keysReady = keyPairs.some((k) => k.left && k.right);
  const suggestions = useMemo(
    () =>
      leftDf && rightDf && !keysReady
        ? suggestKeyPairs(
            leftDf.columns.map((c) => c.name),
            rightDf.columns.map((c) => c.name),
          )
        : [],
    [leftDf, rightDf, keysReady],
  );
  const stats = useMemo(
    () =>
      leftDf && rightDf ? joinMatchStats(leftDf, rightDf, keyPairs) : null,
    [leftDf, rightDf, keyPairs],
  );
  const rightTotal = inputTotals?.[1];
  const rightCut =
    rightDf && rightTotal !== undefined && rightTotal > rightDf.rowCount;

  const leftDelta =
    leftDf && previewDf && leftDf.rowCount > 0
      ? Math.round(
          ((previewDf.rowCount - leftDf.rowCount) / leftDf.rowCount) * 1000,
        ) / 10
      : null;
  const rightDelta =
    rightDf && previewDf && rightDf.rowCount > 0
      ? Math.round(
          ((previewDf.rowCount - rightDf.rowCount) / rightDf.rowCount) * 1000,
        ) / 10
      : null;
  const bigFanOut =
    (leftDelta != null && leftDelta > 50) ||
    (rightDelta != null && rightDelta > 50);

  const rows = (df: typeof leftDf, total?: number) =>
    df
      ? `${n(total ?? df.rowCount)} rows · ${df.columns.length} cols`
      : "Not connected";
  const kind = JOIN_KINDS.find((k) => k.value === joinType) ?? JOIN_KINDS[0];
  const showMore = kind.more;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="min-w-0 rounded border border-studio-border p-2">
          <p className="font-medium text-muted-foreground">
            Left · {inputLabels?.[0] ?? "input"}
          </p>
          <p>{rows(leftDf, inputTotals?.[0])}</p>
        </div>
        <div className="min-w-0 rounded border border-studio-border p-2">
          <p
            className="truncate font-medium text-muted-foreground"
            title={inputLabels?.[1]}
          >
            Right · {inputLabels?.[1] ?? "input"}
          </p>
          <p>{rows(rightDf, rightTotal)}</p>
        </div>
      </div>

      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs font-medium">How to combine</legend>
        <RadioGroup
          value={joinType}
          onValueChange={(v) => set({ joinType: v as JoinType })}
          className="grid gap-1.5"
          aria-label="How to combine the tables"
        >
          {JOIN_KINDS.filter((k) => !k.more || showMore).map((k) => (
            <label
              key={k.value}
              className={`flex cursor-pointer items-center gap-2.5 rounded border px-2 py-1.5 text-xs focus-within:ring-1 focus-within:ring-primary/50 ${joinType === k.value ? "border-primary bg-primary/[0.06]" : "border-studio-border hover:bg-muted/40"}`}
            >
              <RadioGroupItem value={k.value} className="sr-only" />
              <JoinPicture kind={k.value} />
              <span className="min-w-0">
                <span className="block font-medium">{k.label}</span>
                <span className="block text-[11px] leading-snug text-muted-foreground">
                  {k.sentence}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {!showMore && (
          <button
            type="button"
            className="text-[11px] text-primary hover:underline"
            onClick={() => set({ joinType: "anti_left" })}
          >
            Rows with no partner…
          </button>
        )}
        {showMore && (
          <button
            type="button"
            className="text-[11px] text-primary hover:underline"
            onClick={() => set({ joinType: "inner" })}
          >
            Back to the usual ways
          </button>
        )}
      </fieldset>

      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs font-medium">Match rows by</legend>
        <Select
          value={matchMode}
          onValueChange={(v) => set({ matchMode: v as MatchMode })}
        >
          <SelectTrigger className="h-8 text-xs" aria-label="Match rows by">
            <SelectValue placeholder="Choose an option…" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="equal" className="text-xs">
              Equal keys (the usual join)
            </SelectItem>
            <SelectItem value="range" className="text-xs">
              A value inside a range (dates between a start and an end, a price
              band)
            </SelectItem>
            <SelectItem value="asof" className="text-xs">
              The nearest value (the rate in force on a day)
            </SelectItem>
            <SelectItem value="position" className="text-xs">
              Row position (two tables side by side)
            </SelectItem>
            <SelectItem value="spatial" className="text-xs">
              Place on a map (the area a point is in, the nearest place, places
              within a distance)
            </SelectItem>
          </SelectContent>
        </Select>
        {matchMode === "range" && (
          <div className="space-y-2 rounded border border-studio-border p-2">
            <ColumnSelect
              label="Left column that has the value"
              value={params.rangeValue ?? ""}
              names={leftNames}
              onChange={(v) => set({ rangeValue: v })}
            />
            <div className="grid grid-cols-2 gap-2">
              <ColumnSelect
                label="Right column: start of the range"
                value={params.rangeLow ?? ""}
                names={rightNames}
                source="right"
                allowNone
                onChange={(v) => set({ rangeLow: v })}
              />
              <ColumnSelect
                label="Right column: end of the range"
                value={params.rangeHigh ?? ""}
                names={rightNames}
                source="right"
                allowNone
                onChange={(v) => set({ rangeHigh: v })}
              />
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <label className="flex items-center justify-between gap-2">
                The start is inside{" "}
                <Switch
                  checked={params.rangeLowInclusive !== false}
                  onCheckedChange={(v) => set({ rangeLowInclusive: v })}
                />
              </label>
              <label className="flex items-center justify-between gap-2">
                The end is inside{" "}
                <Switch
                  checked={params.rangeHighInclusive !== false}
                  onCheckedChange={(v) => set({ rangeHighInclusive: v })}
                />
              </label>
            </div>
            <div className="space-y-0.5">
              <Label className="text-[11px] text-muted-foreground">
                A value inside several ranges
              </Label>
              <Select
                value={params.rangeMultiple ?? (explicitChoices ? "" : "all")}
                onValueChange={(v) => set({ rangeMultiple: v })}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Choose an option…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" className="text-xs">
                    Pairs with each one
                  </SelectItem>
                  <SelectItem value="first" className="text-xs">
                    Pairs with the first
                  </SelectItem>
                  <SelectItem value="error" className="text-xs">
                    Is an error
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
        {matchMode === "asof" && (
          <div className="space-y-2 rounded border border-studio-border p-2">
            <div className="grid grid-cols-2 gap-2">
              <ColumnSelect
                label="Left column: the value to look up"
                value={params.asofLeft ?? ""}
                names={leftNames}
                onChange={(v) => set({ asofLeft: v })}
              />
              <ColumnSelect
                label="Right column: where to find it"
                value={params.asofRight ?? ""}
                names={rightNames}
                source="right"
                onChange={(v) => set({ asofRight: v })}
              />
            </div>
            <div className="space-y-0.5">
              <Label className="text-[11px] text-muted-foreground">
                Take the value that is
              </Label>
              <Select
                value={
                  params.asofDirection ?? (explicitChoices ? "" : "backward")
                }
                onValueChange={(v) => set({ asofDirection: v })}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Choose an option…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="backward" className="text-xs">
                    On or before it
                  </SelectItem>
                  <SelectItem value="forward" className="text-xs">
                    On or after it
                  </SelectItem>
                  <SelectItem value="nearest" className="text-xs">
                    The nearest
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 items-end gap-2">
              <div className="space-y-0.5">
                <Label className="text-[11px] text-muted-foreground">
                  No further away than (0: no limit; days for dates)
                </Label>
                <Input
                  className="h-8 text-xs"
                  type="number"
                  min={0}
                  value={params.asofTolerance ?? 0}
                  onChange={(e) =>
                    set({ asofTolerance: Number(e.target.value) })
                  }
                />
              </div>
              <label className="flex items-center justify-between gap-2 text-[11px]">
                An equal value counts{" "}
                <Switch
                  checked={params.asofAllowExact !== false}
                  onCheckedChange={(v) => set({ asofAllowExact: v })}
                />
              </label>
            </div>
          </div>
        )}
        {matchMode === "spatial" && (
          <div className="space-y-2 rounded border border-studio-border p-2">
            <div className="space-y-0.5">
              <Label className="text-[11px] text-muted-foreground">
                Pair each point with
              </Label>
              <Select
                value={
                  params.spatialPredicate ?? (explicitChoices ? "" : "within")
                }
                onValueChange={(v) => set({ spatialPredicate: v })}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Choose an option…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="within" className="text-xs">
                    The area it is inside
                  </SelectItem>
                  <SelectItem value="nearest" className="text-xs">
                    The nearest place
                  </SelectItem>
                  <SelectItem value="distance" className="text-xs">
                    Every place within a distance
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <ColumnSelect
                label="Left column: latitude"
                value={params.spatialLat ?? ""}
                names={leftNames}
                onChange={(v) => set({ spatialLat: v })}
              />
              <ColumnSelect
                label="Left column: longitude"
                value={params.spatialLon ?? ""}
                names={leftNames}
                onChange={(v) => set({ spatialLon: v })}
              />
            </div>
            <ColumnSelect
              label="Right column: the area or place (WKT or a map shape)"
              value={params.spatialGeometry ?? ""}
              names={rightNames}
              source="right"
              allowNone
              onChange={(v) => set({ spatialGeometry: v })}
            />
            {!params.spatialGeometry && (
              <div className="grid grid-cols-2 gap-2">
                <ColumnSelect
                  label="Right column: latitude"
                  value={params.spatialRightLat ?? ""}
                  names={rightNames}
                  source="right"
                  onChange={(v) => set({ spatialRightLat: v })}
                />
                <ColumnSelect
                  label="Right column: longitude"
                  value={params.spatialRightLon ?? ""}
                  names={rightNames}
                  source="right"
                  onChange={(v) => set({ spatialRightLon: v })}
                />
              </div>
            )}
            {(params.spatialPredicate ?? (explicitChoices ? "" : "within")) !==
              "within" && (
              <div className="space-y-0.5">
                <Label className="text-[11px] text-muted-foreground">
                  {params.spatialPredicate === "distance"
                    ? "Within (km)"
                    : "No further than (km; 0: no limit)"}
                </Label>
                <Input
                  className="h-8 text-xs"
                  type="number"
                  min={0}
                  value={params.spatialKm ?? 0}
                  onChange={(e) => set({ spatialKm: Number(e.target.value) })}
                />
              </div>
            )}
            <div className="space-y-0.5">
              <Label className="text-[11px] text-muted-foreground">
                Add the distance in km as a column named (optional)
              </Label>
              <Input
                className="h-8 text-xs"
                value={params.spatialDistanceColumn ?? ""}
                onChange={(e) => set({ spatialDistanceColumn: e.target.value })}
              />
            </div>
          </div>
        )}
      </fieldset>

      <div className="space-y-1">
        {matchMode !== "position" && matchMode !== "spatial" && (
          <Label className="text-xs font-medium">
            {matchMode === "equal"
              ? `Match rows where${keyPairs.length ? "" : " *"}`
              : "…and these are also equal (optional)"}
          </Label>
        )}
        {suggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-muted-foreground">Both tables have</span>
            {suggestions.slice(0, 4).map((s) => (
              <button
                key={`${s.left}|${s.right}`}
                type="button"
                className="rounded-full border border-primary/40 bg-primary/[0.06] px-2 py-0.5 text-primary hover:bg-primary/10"
                onClick={() => set({ keyPairs: [s] })}
              >
                {s.left === s.right ? s.left : `${s.left} = ${s.right}`}
              </button>
            ))}
            <span className="text-muted-foreground">
              — click one to match on it.
            </span>
          </div>
        )}
        {matchMode !== "position" && matchMode !== "spatial" && (
          <KeyPairsField
            value={keyPairs}
            onChange={(v) => set({ keyPairs: v })}
          />
        )}
        {matchMode === "equal" && joinType && stats && leftDf && (
          <div className="space-y-0.5 rounded border border-studio-border bg-muted/30 px-2 py-1.5 text-[11.5px]">
            <p>
              {matchSentence(
                stats,
                joinType,
                `In the ${n(stats.leftRows)} rows shown`,
              )}
              {params.fuzzyMatch && (
                <span className="text-muted-foreground">
                  {" "}
                  (Counted as exact matches; near matches add to them.)
                </span>
              )}
            </p>
            {stats.repeatedRightKeys > 0 && (
              <p className="text-warning">
                {n(stats.repeatedRightKeys)} key
                {stats.repeatedRightKeys === 1 ? "" : "s"} appear
                {stats.repeatedRightKeys === 1 ? "s" : ""} on more than one
                right row, so each left row with{" "}
                {stats.repeatedRightKeys === 1 ? "that key" : "such a key"} is
                repeated for every one.
              </p>
            )}
            {rightCut && (
              <p className="text-muted-foreground">
                Counted against the first {n(rightDf!.rowCount)} of the right
                table&rsquo;s {n(rightTotal!)} rows.
              </p>
            )}
          </div>
        )}
      </div>

      {matchMode === "equal" && (
        <div className="space-y-2 rounded border border-studio-border p-2">
          <label className="flex items-center justify-between">
            <span className="text-xs font-medium">Fuzzy match keys</span>
            <Switch
              checked={params.fuzzyMatch ?? false}
              onCheckedChange={(v) => set({ fuzzyMatch: v })}
            />
          </label>
          {params.fuzzyMatch && (
            <>
              <Select
                value={fuzzyMethod}
                onValueChange={(v) =>
                  set({
                    fuzzyMethod: v as FuzzyMethod,
                    fuzzyThreshold: v === "jaro_winkler" ? 0.85 : 2,
                  })
                }
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Choose an option…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="levenshtein" className="text-xs">
                    Levenshtein (edit distance)
                  </SelectItem>
                  <SelectItem value="jaro_winkler" className="text-xs">
                    Jaro-Winkler (similarity)
                  </SelectItem>
                </SelectContent>
              </Select>
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-muted-foreground">
                  <span>
                    {fuzzyMethod === "jaro_winkler"
                      ? "Min similarity"
                      : "Max edit distance"}
                  </span>
                  <span>
                    {params.fuzzyThreshold ??
                      (fuzzyMethod === "jaro_winkler" ? 0.85 : 2)}
                  </span>
                </div>
                <Slider
                  min={0}
                  max={fuzzyMethod === "jaro_winkler" ? 1 : 10}
                  step={fuzzyMethod === "jaro_winkler" ? 0.01 : 1}
                  value={[
                    params.fuzzyThreshold ??
                      (fuzzyMethod === "jaro_winkler" ? 0.85 : 2),
                  ]}
                  onValueChange={([v]) => set({ fuzzyThreshold: v })}
                />
              </div>
            </>
          )}
        </div>
      )}

      <div className="space-y-2">
        <Label className="text-xs font-medium">
          When both tables have a column of the same name
        </Label>
        {collidingNames.length > 0 && (
          <p className="text-[11px] text-muted-foreground">
            {collidingNames.length} column
            {collidingNames.length === 1 ? "" : "s"} in both:{" "}
            {collidingNames.slice(0, 6).join(", ")}
            {collidingNames.length > 6
              ? `, and ${collidingNames.length - 6} more`
              : ""}
            .
          </p>
        )}
        <RadioGroup
          value={
            params.columnConflictResolution ??
            (explicitChoices ? "" : "suffix_both")
          }
          onValueChange={(v) =>
            set({ columnConflictResolution: v as ConflictStrategy })
          }
          className="space-y-1.5"
        >
          {CONFLICT_OPTIONS.map((opt) => (
            <label key={opt.value} className="flex items-start gap-2 text-xs">
              <RadioGroupItem value={opt.value} className="mt-0.5" />
              <span>
                <span className="font-medium">{opt.label}</span>
                <span className="ml-1 text-muted-foreground">
                  {opt.description}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>

        {params.columnConflictResolution === "manual" && (
          <div className="space-y-1 rounded border border-studio-border p-2">
            {collidingNames.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">
                No colliding column names between the two inputs.
              </p>
            ) : (
              collidingNames.map((name) => (
                <div key={name} className="grid grid-cols-2 gap-1.5">
                  {(["left", "right"] as const).map((side) => {
                    const key = `${name}_${side}`;
                    return (
                      <div key={key} className="flex items-center gap-1.5">
                        <span
                          className="w-16 flex-shrink-0 truncate text-[11px] text-muted-foreground"
                          title={key}
                        >
                          {key}
                        </span>
                        <Input
                          className="h-7 flex-1 text-xs"
                          placeholder={key}
                          value={params.manualRenames?.[key] ?? ""}
                          onChange={(e) =>
                            set({
                              manualRenames: {
                                ...params.manualRenames,
                                [key]: e.target.value,
                              },
                            })
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {previewDf && (leftDelta != null || rightDelta != null) && (
        <p
          className={`rounded border px-2 py-1.5 text-xs ${bigFanOut ? "border-warning/40 bg-warning/10 text-warning" : "border-studio-border bg-muted/40 text-muted-foreground"}`}
        >
          Estimated result:{" "}
          <span className="font-medium text-foreground">
            {previewDf.rowCount.toLocaleString()} rows
          </span>
          {leftDelta != null && (
            <>
              {" "}
              ({leftDelta >= 0 ? "+" : ""}
              {leftDelta}% vs left
            </>
          )}
          {rightDelta != null && (
            <>
              , {rightDelta >= 0 ? "+" : ""}
              {rightDelta}% vs right)
            </>
          )}
          {bigFanOut && ", large fan-out, check for duplicate keys."}
        </p>
      )}
    </div>
  );
}
