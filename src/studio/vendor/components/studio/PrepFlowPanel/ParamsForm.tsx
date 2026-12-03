"use client";
import { ColumnSinglePicker } from "./fields/ColumnSinglePicker";
import { visibleField } from "@/lib/ml/preprocessing/nodeConfiguration";
import type { NodePresentation } from "@/lib/ml/preprocessing/nodePresentation";
import {
  StructuredSettingField,
  supportsStructuredSetting,
} from "./fields/StructuredSettingField";
import { Input } from "../../ui/input";
import { Switch } from "../../ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../ui/select";
import { Label } from "../../ui/label";
import { useSchemaContext, useConfirmExpensive } from "../schema/SchemaContext";
import type {
  Transform,
  PipelineStep,
  ParamsFieldSchema,
  RecipeParameter,
  RecipeParameterType,
} from "../../../lib/ml/preprocessing/types";
import {
  referenceFor,
  wholeReferenceName,
} from "../../../lib/dataHub/transform/parameters";
import { ColumnMultiPicker } from "./fields/ColumnMultiPicker";
import { NewNamesField } from "./fields/NewNamesField";
import { SuggestedTextField } from "./fields/SuggestedTextField";
import { KeyPairsField } from "./fields/KeyPairsField";
import { SortKeysField } from "./fields/SortKeysField";
import { ConditionsField } from "./fields/ConditionsField";
import { MappingsField } from "./fields/MappingsField";
import { RenamesField } from "./fields/RenamesField";
import { FormulaInput } from "./fields/FormulaInput";
import { CodeEditorField } from "./fields/CodeEditorField";
import { AggregationsField } from "./fields/AggregationsField";
import { NumberListField } from "./fields/NumberListField";
import { ColumnPairsField } from "./fields/ColumnPairsField";
import { OrderedColumnsField } from "./fields/OrderedColumnsField";
import { RecipeField } from "./fields/RecipeField";
import { LARGE_DATASET_THRESHOLD } from "../../../lib/ml/preprocessing/constants";
import {
  fieldControl,
  shownChoices,
} from "../../../lib/ml/preprocessing/formFields";

interface ParamsFormProps {
  presentation?: NodePresentation;
  fieldErrors?: Record<string, string>;
  explicitChoices?: boolean;
  includeFields?: string[];
  step: PipelineStep;
  transform: Transform;
  /** Called with the next full params object on every field edit — NodeConfigPanel owns the
   *  local draft state and only commits it to the node on Apply. */
  onParamsChange: (params: Record<string, unknown>) => void;
  /** The recipe's parameters. When given (DataHub's Transform window), simple fields get a { }
   *  toggle that binds them to a parameter instead of a typed value. PrepFlow omits it. */
  parameters?: RecipeParameter[];
  /** Current resolved value per parameter, shown beside a bound field. */
  parameterValues?: Record<string, unknown>;
}

/** Which parameter types can stand in for each simple field type. */
const BINDABLE_PARAM_TYPES: Partial<
  Record<ParamsFieldSchema["type"], RecipeParameterType[]>
> = {
  number: ["number"],
  boolean: ["boolean"],
  string: ["string", "column", "enum"],
  formula: ["string"],
  columns: ["column", "string"],
  select: ["enum", "string"],
};

const PARAM_TYPE_LABEL: Record<RecipeParameterType, string> = {
  number: "number",
  boolean: "true/false",
  string: "text",
  column: "column",
  enum: "choice",
};

// Fuzzy matching (join's fuzzyMatch, deduplicate-rows' fuzzy) is O(n·m) — warn before enabling
// it against a large dataset rather than letting the user discover the slowdown at Run time.
// Transforms run partly inside a Web Worker with no DOM access, so this confirm has to live
// here in the UI layer, at the point the param is actually toggled on.
const FUZZY_PARAM_KEYS = new Set(["fuzzy", "fuzzyMatch"]);

export function ParamsForm({
  step,
  transform,
  onParamsChange,
  parameters,
  parameterValues,
  presentation,
  fieldErrors,
  explicitChoices = false,
  includeFields,
}: ParamsFormProps) {
  const { inputSchema, inputSchemaRight } = useSchemaContext();
  const confirmExpensive = useConfirmExpensive();
  const availableColumns = inputSchema?.columns ?? [];

  const setParam = async (key: string, value: unknown) => {
    if (
      FUZZY_PARAM_KEYS.has(key) &&
      value === true &&
      (inputSchema?.rowCount ?? 0) > LARGE_DATASET_THRESHOLD
    ) {
      const proceed = await confirmExpensive(
        `Fuzzy matching is slow on large datasets (this one has ${inputSchema!.rowCount.toLocaleString()} rows, ` +
          `above the ${LARGE_DATASET_THRESHOLD.toLocaleString()}-row guardrail). Enable anyway?`,
      );
      if (!proceed) return;
    }
    onParamsChange({ ...step.params, [key]: value });
  };

  // A setting that only matters under another one's choice (the currency symbol when the format is Currency) is not shown
  // otherwise. A controlling setting bound to a recipe parameter has no value to test yet, so its dependents stay visible.
  const isVisible = (schema: ParamsFieldSchema) => {
    const rule = schema.visibleWhen;
    if (!rule) return true;
    const current =
      step.params[rule.field] ??
      transform.paramsSchema.properties[rule.field]?.default;
    if (typeof current === "string" && /^\{\{.+\}\}$/.test(current))
      return true;
    return rule.in.includes(current as string | number | boolean);
  };

  const renderField = ([key, schema]: [string, ParamsFieldSchema]) => {
    const value = Object.hasOwn(step.params, key)
      ? step.params[key]
      : explicitChoices &&
          ["select", "multiselect", "columns"].includes(schema.type)
        ? undefined
        : schema.default;
    const guide = presentation?.fields[key];
    const labelText = guide?.label ?? schema.label ?? key;
    const isRequired =
      schema.required || transform.paramsSchema.required?.includes(key);
    const control = guide?.inputColumn ? "column" : fieldControl(schema);
    const columnsForField =
      schema.columnSource === "right"
        ? (inputSchemaRight?.columns ?? [])
        : availableColumns;
    const bindableTypes = parameters
      ? BINDABLE_PARAM_TYPES[schema.type]
      : undefined;
    const boundName = bindableTypes
      ? wholeReferenceName(step.params[key])
      : null;
    const compatibleParams = bindableTypes
      ? (parameters ?? []).filter((p) => bindableTypes.includes(p.type))
      : [];

    return (
      <div
        key={key}
        className="flex flex-col gap-1.5"
        data-setting={key}
        role="group"
        aria-labelledby={`label-${step.id}-${key}`}
        aria-describedby={`hint-${step.id}-${key}`}
      >
        <div className="flex items-center justify-between gap-2">
          <Label
            id={`label-${step.id}-${key}`}
            htmlFor={`setting-${step.id}-${key}`}
            className="text-xs font-medium"
          >
            {labelText}
            {isRequired && <span className="text-red-500 ml-0.5">*</span>}
          </Label>
          {bindableTypes && (
            <button
              type="button"
              aria-pressed={boundName !== null}
              disabled={boundName === null && compatibleParams.length === 0}
              onClick={() =>
                onParamsChange({
                  ...step.params,
                  [key]:
                    boundName !== null
                      ? schema.default
                      : referenceFor(compatibleParams[0].name),
                })
              }
              title={
                boundName !== null
                  ? "Use a typed value instead of a parameter"
                  : compatibleParams.length > 0
                    ? "Use a recipe parameter for this setting"
                    : `Add a ${bindableTypes.map((t) => PARAM_TYPE_LABEL[t]).join(" or ")} parameter to use one here`
              }
              className={`rounded px-1.5 font-mono text-[10.5px] leading-[18px] disabled:opacity-35 ${boundName !== null ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"}`}
            >
              {"{ }"}
            </button>
          )}
        </div>
        {(guide?.help || schema.description) && (
          <p
            id={`hint-${step.id}-${key}`}
            className="text-[11px] leading-relaxed text-muted-foreground"
          >
            {guide?.help || schema.description}
          </p>
        )}
        {guide?.example && (
          <p className="text-[13px] text-muted-foreground">
            Example: {guide.example}
          </p>
        )}
        {boundName !== null ? (
          <div className="flex items-center gap-2">
            <Select
              value={boundName}
              onValueChange={(name) => setParam(key, referenceFor(name))}
            >
              <SelectTrigger
                id={`setting-${step.id}-${key}`}
                aria-label={labelText}
                aria-describedby={`hint-${step.id}-${key}`}
                className="h-8 flex-1 font-mono text-xs"
              >
                <SelectValue placeholder="Choose an option…" />
              </SelectTrigger>
              <SelectContent>
                {!compatibleParams.some((p) => p.name === boundName) && (
                  <SelectItem
                    value={boundName}
                    className="font-mono text-xs text-destructive"
                  >
                    {boundName} (missing)
                  </SelectItem>
                )}
                {compatibleParams.map((p) => (
                  <SelectItem
                    key={p.name}
                    value={p.name}
                    className="font-mono text-xs"
                  >
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span
              className="max-w-[45%] truncate font-mono text-[11px] text-muted-foreground"
              title="Value used for this run"
            >
              ={" "}
              {parameterValues && parameterValues[boundName] !== undefined
                ? String(parameterValues[boundName])
                : "no value"}
            </span>
          </div>
        ) : supportsStructuredSetting(transform.id, key) ? (
          <StructuredSettingField
            key={`${step.id}-${key}`}
            transformId={transform.id}
            fieldKey={key}
            value={value}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "switch" ? (
          <Switch
            id={`setting-${step.id}-${key}`}
            aria-label={labelText}
            aria-describedby={`hint-${step.id}-${key}`}
            checked={Boolean(value)}
            onCheckedChange={(v) => setParam(key, v)}
          />
        ) : control === "select" ? (
          <>
            <Select
              value={String(value ?? "")}
              onValueChange={(v) => setParam(key, v)}
            >
              <SelectTrigger
                id={`setting-${step.id}-${key}`}
                aria-label={labelText}
                aria-describedby={`hint-${step.id}-${key}`}
                aria-invalid={!!fieldErrors?.[key]}
                className="h-8 text-xs"
              >
                <SelectValue placeholder="Choose an option…" />
              </SelectTrigger>
              <SelectContent>
                {(
                  schema.options ??
                  schema.enum!.map((opt) => ({
                    value: opt,
                    label: String(opt),
                    hint: undefined,
                  }))
                ).map((opt) => (
                  <SelectItem
                    key={String(opt.value)}
                    value={String(opt.value)}
                    className="text-xs"
                  >
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* The chosen option's example, so a list of plain names still says what each one does. */}
            {schema.options?.find(
              (opt) => String(opt.value) === String(value ?? ""),
            )?.hint && (
              <p className="text-[11px] text-muted-foreground">
                {
                  schema.options.find(
                    (opt) => String(opt.value) === String(value ?? ""),
                  )?.hint
                }
              </p>
            )}
          </>
        ) : control === "number" ? (
          <Input
            type="number"
            value={String(value ?? "")}
            min={schema.minimum}
            max={schema.maximum}
            id={`setting-${step.id}-${key}`}
            aria-label={labelText}
            aria-describedby={`hint-${step.id}-${key}`}
            aria-invalid={!!fieldErrors?.[key]}
            onChange={(e) =>
              setParam(
                key,
                e.target.value === "" ? undefined : Number(e.target.value),
              )
            }
            className="h-8 text-xs"
          />
        ) : control === "column" ? (
          <ColumnSinglePicker
            value={String(value ?? "")}
            onChange={(v) => setParam(key, v)}
            label={labelText}
            columns={columnsForField}
            className="w-full"
          />
        ) : control === "choice-chips" ? (
          <div className="flex flex-col gap-1.5 rounded-md border p-2">
            {shownChoices(schema).length > 3 && (
              <div className="flex items-center gap-1 text-[11px]">
                <button
                  type="button"
                  className="rounded px-1.5 py-0.5 text-primary hover:bg-primary/10"
                  onClick={() => setParam(key, schema.enum!.map(String))}
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="rounded px-1.5 py-0.5 text-primary hover:bg-primary/10"
                  onClick={() => setParam(key, [])}
                >
                  Clear
                </button>
              </div>
            )}
            <div className="flex min-h-[24px] flex-wrap gap-1">
              {shownChoices(schema).map(({ value: opt, label }) => {
                const optValue = String(opt);
                const selected = Array.isArray(value)
                  ? (value as unknown[]).map(String).includes(optValue)
                  : false;
                return (
                  <button
                    key={optValue}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      const current = Array.isArray(value)
                        ? (value as unknown[]).map(String)
                        : [];
                      setParam(
                        key,
                        selected
                          ? current.filter((item) => item !== optValue)
                          : [...current, optValue],
                      );
                    }}
                    className={`rounded border px-2 py-0.5 text-xs ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : control === "new-names" ? (
          <NewNamesField
            value={Array.isArray(value) ? (value as string[]) : []}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "column-picker" ? (
          <ColumnMultiPicker
            columns={availableColumns}
            value={Array.isArray(value) ? (value as string[]) : []}
            onChange={(v) => setParam(key, v)}
            acceptedTypes={schema.acceptedColumnTypes}
            emptyMeans={
              presentation
                ? "Select columns explicitly. All compatible columns lists the columns currently available; it does not silently target future columns."
                : undefined
            }
            explicit={!!presentation}
          />
        ) : control === "key-pairs" ? (
          <KeyPairsField
            value={(value as never) ?? []}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "sort-keys" ? (
          <SortKeysField
            value={(value as never) ?? []}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "conditions" ? (
          <ConditionsField
            value={(value as never) ?? []}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "mappings" ? (
          <MappingsField
            value={(value as never) ?? []}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "renames" ? (
          <RenamesField
            value={(value as never) ?? []}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "formula" ? (
          <FormulaInput
            value={String(value ?? "")}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "code" ? (
          <CodeEditorField
            value={String(value ?? "")}
            onChange={(v) => setParam(key, v)}
            placeholder={schema.placeholder}
          />
        ) : control === "aggregations" ? (
          <AggregationsField
            value={(value as never) ?? []}
            onChange={(v) => setParam(key, v)}
            source={schema.columnSource}
          />
        ) : control === "number-list" ? (
          <NumberListField
            value={Array.isArray(value) ? (value as number[]) : undefined}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "column-pairs" ? (
          <ColumnPairsField
            value={
              value && typeof value === "object" && !Array.isArray(value)
                ? (value as Record<string, string>)
                : undefined
            }
            onChange={(v) => setParam(key, v)}
            choices={schema.options}
            valueLabel={schema.label}
          />
        ) : control === "ordered-columns" ? (
          <OrderedColumnsField
            value={Array.isArray(value) ? (value as string[]) : undefined}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "recipe" ? (
          <RecipeField
            value={value && typeof value === "object" ? (value as never) : null}
            onChange={(v) => setParam(key, v)}
          />
        ) : control === "suggested-text" ? (
          <SuggestedTextField
            value={String(value ?? "")}
            onChange={(v) => setParam(key, v)}
            suggestions={schema.suggestions ?? []}
          />
        ) : (
          <Input
            type="text"
            id={`setting-${step.id}-${key}`}
            aria-label={labelText}
            aria-invalid={!!fieldErrors?.[key]}
            value={String(value ?? "")}
            onChange={(e) => setParam(key, e.target.value)}
            className="h-8 text-xs"
          />
        )}
        {fieldErrors?.[key] && (
          <p role="alert" className="text-[13px] text-destructive">
            {fieldErrors[key]}
          </p>
        )}
      </div>
    );
  };

  const entries = Object.entries(transform.paramsSchema.properties).filter(
    ([key, schema]) =>
      (!includeFields || includeFields.includes(key)) &&
      isVisible(schema) &&
      visibleField(schema, step.params, transform, key),
  );
  const main = entries.filter(([, schema]) => !schema.advanced);
  const advanced = entries.filter(([, schema]) => schema.advanced);
  return (
    <div className="space-y-6">
      {presentation
        ? ["Columns", "What to do"].map((section) => {
            const fields = main.filter(
              ([key]) => presentation.fields[key]?.section === section,
            );
            return fields.length ? (
              <section key={section} className="space-y-4">
                <h3 className="text-sm font-semibold">{section}</h3>
                {fields.map(renderField)}
              </section>
            ) : null;
          })
        : main.map(renderField)}
      {advanced.length > 0 && (
        <details className="rounded-md border">
          <summary className="cursor-pointer select-none px-2 py-1.5 text-xs font-medium text-muted-foreground">
            More options
            {presentation &&
            advanced.some(([key]) => step.params[key] !== undefined)
              ? ` · ${advanced.filter(([key]) => step.params[key] !== undefined).length} set`
              : ""}
          </summary>
          <div className="space-y-3 border-t p-2">
            {advanced.map(renderField)}
          </div>
        </details>
      )}
    </div>
  );
}
