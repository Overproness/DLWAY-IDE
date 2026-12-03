"use client";
// Which saved recipe a step runs: picked from the project's saved recipes, kept as it is or following the newest saved copy, with a box for each argument the recipe takes.
import { useEffect, useState } from "react";
import { Input } from "../../../ui/input";
import { Label } from "../../../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../ui/select";
import { useSchemaContext } from "../../schema/SchemaContext";
import type { RecipeRef } from "../../../../lib/ml/preprocessing/subRecipe";

interface RecipeFieldProps {
  value: RecipeRef | null | undefined;
  onChange: (value: RecipeRef | null) => void;
}

export function RecipeField({ value, onChange }: RecipeFieldProps) {
  const { savedRecipes } = useSchemaContext();
  const [recipes, setRecipes] = useState<RecipeRef[] | null>(null);
  useEffect(() => {
    if (!savedRecipes) return;
    let cancelled = false;
    void savedRecipes().then((list) => { if (!cancelled) setRecipes(list); }).catch(() => { if (!cancelled) setRecipes([]); });
    return () => { cancelled = true; };
  }, [savedRecipes]);

  const loading = !!savedRecipes && recipes === null;
  const choices = savedRecipes ? (recipes ?? []) : [];
  // The recipe in the step stays on the list even when it has since been deleted
  const options = value && !choices.some((r) => r.id === value.id) ? [value, ...choices] : choices;
  const params = value?.parameters ?? [];
  const setValue = (name: string, v: unknown) => value && onChange({ ...value, values: { ...(value.values ?? {}), [name]: v } });
  return (
    <div className="space-y-2" data-recipe-field>
      <Select
        value={value?.id ?? ""}
        onValueChange={(id) => {
          const picked = options.find((r) => r.id === id);
          if (picked) onChange({ ...picked, follow: value?.follow ?? "snapshot" });
        }}
      >
        <SelectTrigger className="h-8 text-xs" aria-label="Recipe"><SelectValue placeholder={loading ? "Loading…" : options.length === 0 ? "No saved recipes yet: save one as a template" : "Pick a saved recipe"} /></SelectTrigger>
        <SelectContent>
          {options.map((r) => <SelectItem key={r.id} value={r.id}>{r.name} · {r.steps.length} step{r.steps.length === 1 ? "" : "s"}</SelectItem>)}
        </SelectContent>
      </Select>
      {value && (
        <>
          <Select value={value.follow ?? "snapshot"} onValueChange={(follow) => onChange({ ...value, follow: follow as RecipeRef["follow"] })}>
            <SelectTrigger className="h-8 text-xs" aria-label="Which copy of the recipe"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="snapshot">Keep the steps as they are now</SelectItem>
              <SelectItem value="latest">Follow the newest saved copy</SelectItem>
            </SelectContent>
          </Select>
          {params.map((p) => {
            const current = value.values?.[p.name] ?? p.default;
            return (
              <div key={p.name} className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">{p.label ?? p.name}</Label>
                {p.type === "enum" && p.options ? (
                  <Select value={String(current ?? "")} onValueChange={(v) => setValue(p.name, v)}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>{p.options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
                  </Select>
                ) : p.type === "boolean" ? (
                  <Select value={String(current ?? false)} onValueChange={(v) => setValue(p.name, v === "true")}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="true">Yes</SelectItem><SelectItem value="false">No</SelectItem></SelectContent>
                  </Select>
                ) : (
                  <Input
                    className="h-8 text-xs"
                    type={p.type === "number" ? "number" : "text"}
                    value={current === undefined || current === null ? "" : String(current)}
                    onChange={(e) => setValue(p.name, p.type === "number" ? (e.target.value === "" ? undefined : Number(e.target.value)) : e.target.value)}
                  />
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
