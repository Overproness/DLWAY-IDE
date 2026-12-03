"use client";

// Left-rail "Parameters" block of the Transform window (artboard 11a). Declares the recipe's named
// values; step fields bind to them through ParamsForm's { } toggle. Each parameter has a default
// (saved with the template) and a value for this run (saved on the version it produces).

import { useState } from "react";
import { X } from "lucide-react";
import type { RecipeParameter, RecipeParameterType } from "@/lib/ml/preprocessing/types";
import { PARAMETER_NAME_PATTERN, nextParameterName, type ParameterValues } from "@/lib/dataHub/transform/parameters";
import { cn } from "@/lib/utils";
import { HubButton, hubSelectClass } from "../ui/hub";

const TYPE_OPTIONS: { value: RecipeParameterType; label: string }[] = [
  { value: "number", label: "number" },
  { value: "string", label: "text" },
  { value: "column", label: "column" },
  { value: "boolean", label: "true/false" },
  { value: "enum", label: "choice" },
];

const smallInput =
  "w-full min-w-0 rounded-md border border-border bg-background px-1.5 py-[3px] font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-primary/60";

function defaultFor(type: RecipeParameterType): unknown {
  return type === "number" ? 0 : type === "boolean" ? false : "";
}

function ValueInput({
  id,
  param,
  value,
  columns,
  placeholder,
  onChange,
}: {
  id: string;
  param: RecipeParameter;
  value: unknown;
  columns: string[];
  placeholder?: string;
  onChange: (value: unknown) => void;
}) {
  if (param.type === "boolean") {
    return (
      <select id={id} className={cn(hubSelectClass, "w-full")} value={value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value === "true")}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  }
  if (param.type === "enum" || (param.type === "column" && columns.length > 0)) {
    const options = param.type === "enum" ? (param.options ?? []) : columns;
    return (
      <select id={id} className={cn(hubSelectClass, "w-full")} value={value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}>
        <option value="">{placeholder ?? "-"}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      id={id}
      className={smallInput}
      type={param.type === "number" ? "number" : "text"}
      value={value === undefined || value === null ? "" : String(value)}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value === "" ? undefined : param.type === "number" ? Number(e.target.value) : e.target.value)}
    />
  );
}

function NameInput({ param, taken, onRename }: { param: RecipeParameter; taken: Set<string>; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState(param.name);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    const next = draft.trim();
    if (next === param.name) return setError(null);
    if (!PARAMETER_NAME_PATTERN.test(next)) return setError("Use lower-case letters, digits and _ (not starting with a digit).");
    if (taken.has(next)) return setError(`${next} is already a parameter.`);
    setError(null);
    onRename(next);
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <input
        id={`recipe-param-name-${param.name}`}
        aria-label="Parameter name"
        className={cn(smallInput, "border-transparent bg-transparent px-1 font-semibold text-foreground", error && "border-hub-danger/60")}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraft(param.name);
            setError(null);
          }
        }}
      />
      {error && <span className="px-1 text-[10.5px] leading-snug text-hub-danger">{error}</span>}
    </div>
  );
}

export function ParametersPanel({
  parameters,
  values,
  sessionValues,
  usage,
  columns,
  onChange,
  onValueChange,
}: {
  parameters: RecipeParameter[];
  /** Resolved values (defaults applied) — shown as the run value's placeholder. */
  values: ParameterValues;
  /** Values explicitly set in this session; unset means "use the default". */
  sessionValues: ParameterValues;
  /** parameter name → labels of the steps that reference it. */
  usage: Record<string, string[]>;
  /** Source columns, offered for column parameters. */
  columns: string[];
  onChange: (parameters: RecipeParameter[], renames?: Record<string, string>) => void;
  onValueChange: (name: string, value: unknown) => void;
}) {
  const taken = new Set(parameters.map((p) => p.name));
  const update = (name: string, patch: Partial<RecipeParameter>) => onChange(parameters.map((p) => (p.name === name ? { ...p, ...patch } : p)));
  const undeclared = Object.keys(usage).filter((name) => !taken.has(name));

  return (
    <div className="flex flex-col gap-1.5">
      {parameters.length === 0 && (
        <span className="text-[11px] leading-normal text-muted-foreground">
          None yet. Add one, then use the <span className="font-mono">{"{ }"}</span> button on a step setting to bind it. Save as a template to reuse it with other values.
        </span>
      )}
      {parameters.map((param) => {
        const usedBy = usage[param.name] ?? [];
        return (
          <div key={param.name} className="flex flex-col gap-1 rounded-lg border border-border px-1.5 py-1.5">
            <div className="flex items-start gap-1">
              <NameInput key={param.name} param={param} taken={taken} onRename={(name) => onChange(parameters.map((p) => (p.name === param.name ? { ...p, name } : p)), { [param.name]: name })} />
              <select
                id={`recipe-param-type-${param.name}`}
                aria-label="Parameter type"
                className={cn(hubSelectClass, "shrink-0")}
                value={param.type}
                onChange={(e) => {
                  const type = e.target.value as RecipeParameterType;
                  update(param.name, { type, default: defaultFor(type), options: type === "enum" ? (param.options ?? []) : undefined });
                  onValueChange(param.name, undefined);
                }}
              >
                {TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={usedBy.length > 0}
                onClick={() => onChange(parameters.filter((p) => p.name !== param.name))}
                title={usedBy.length > 0 ? `Used by ${usedBy.join(", ")}. Unbind those settings first.` : `Delete ${param.name}`}
                className="mt-[3px] shrink-0 text-muted-foreground hover:text-hub-danger disabled:opacity-30"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {param.type === "enum" && (
              <input
                id={`recipe-param-options-${param.name}`}
                aria-label="Choices, comma separated"
                className={smallInput}
                placeholder="choices: a, b, c"
                defaultValue={(param.options ?? []).join(", ")}
                onBlur={(e) =>
                  update(param.name, {
                    options: e.target.value
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            )}
            <div className="grid grid-cols-2 gap-1">
              <label className="flex min-w-0 flex-col gap-0.5">
                <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">default</span>
                <ValueInput id={`recipe-param-default-${param.name}`} param={param} value={param.default} columns={columns} onChange={(v) => update(param.name, { default: v })} />
              </label>
              <label className="flex min-w-0 flex-col gap-0.5">
                <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">this run</span>
                <ValueInput
                  id={`recipe-param-value-${param.name}`}
                  param={param}
                  value={sessionValues[param.name]}
                  columns={columns}
                  placeholder={values[param.name] !== undefined && values[param.name] !== "" ? `${String(values[param.name])}` : "default"}
                  onChange={(v) => onValueChange(param.name, v)}
                />
              </label>
            </div>
            <span className="px-0.5 text-[10.5px] text-muted-foreground" title={usedBy.join(", ")}>
              {usedBy.length === 0 ? "not used yet" : `used by ${usedBy.length} step${usedBy.length === 1 ? "" : "s"}`}
            </span>
          </div>
        );
      })}
      {undeclared.map((name) => (
        <span key={name} className="text-[11px] leading-snug text-hub-danger">
          {`{{${name}}}`} is used by {usage[name].join(", ")} but isn&apos;t defined.{" "}
          <button type="button" className="underline" onClick={() => onChange([...parameters, { name, type: "string", default: "" }])}>
            Define it
          </button>
        </span>
      ))}
      <HubButton variant="outline" size="xs" className="self-start" onClick={() => onChange([...parameters, { name: nextParameterName(parameters), type: "number", default: 0 }])}>
        ＋ Parameter
      </HubButton>
    </div>
  );
}
