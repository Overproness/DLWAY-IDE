// dashboard/AnnotationsEditor.tsx
// Tableau/Power BI-style point annotation editor for the MarksPanel — pin a marker + text
// callout to one specific category's value (e.g. "highest sales month"), distinct from
// ReferenceMarksEditor's whole-chart threshold lines/bands.
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Plus, X } from "lucide-react";
import type { AnnotationSpec } from "./chartGenerators/shared/annotations";

interface AnnotationsEditorProps {
  annotations: AnnotationSpec[];
  onChange: (annotations: AnnotationSpec[]) => void;
  /** Distinct category (Columns-shelf dimension) values, for the picker. */
  categoryValues: (string | number)[];
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `anno-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function AnnotationEditor({
  spec,
  categoryValues,
  onSave,
}: {
  spec: AnnotationSpec;
  categoryValues: (string | number)[];
  onSave: (s: AnnotationSpec) => void;
}) {
  const [local, setLocal] = useState(spec);
  const set = (patch: Partial<AnnotationSpec>) => {
    const next = { ...local, ...patch };
    setLocal(next);
    onSave(next);
  };
  return (
    <div className="space-y-2 w-56">
      <select
        className="h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-1"
        value={local.categoryValue}
        onChange={(e) => set({ categoryValue: e.target.value })}
      >
        <option value="" disabled>Pick a category…</option>
        {categoryValues.map((v) => (
          <option key={String(v)} value={String(v)}>{String(v)}</option>
        ))}
      </select>
      <Input
        className="h-7 text-xs"
        placeholder='Annotation text, e.g. "Highest month"'
        value={local.text ?? ""}
        onChange={(e) => set({ text: e.target.value })}
      />
      <Input
        className="h-7 text-xs font-mono"
        placeholder="#hex color (optional)"
        value={local.color ?? ""}
        onChange={(e) => set({ color: e.target.value || undefined })}
      />
    </div>
  );
}

export function AnnotationsEditor({ annotations, onChange, categoryValues }: AnnotationsEditorProps) {
  const [openId, setOpenId] = useState<string | null>(null);

  const update = (id: string, updater: (s: AnnotationSpec) => AnnotationSpec) => {
    onChange(annotations.map((a) => (a.id === id ? updater(a) : a)));
  };

  return (
    <div className="space-y-1.5">
      {annotations.map((a) => (
        <Popover key={a.id} open={openId === a.id} onOpenChange={(o) => setOpenId(o ? a.id : null)}>
          <PopoverTrigger asChild>
            <Badge
              variant="outline"
              className="text-[10px] h-6 gap-1 cursor-pointer bg-accent/10 border-accent/30 text-accent w-full justify-start"
            >
              <span className="truncate">{a.categoryValue || "(pick category)"}: {a.text || "(no text)"}</span>
              <X
                className="h-2.5 w-2.5 ml-auto shrink-0 cursor-pointer hover:text-destructive transition-colors"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(annotations.filter((x) => x.id !== a.id));
                }}
              />
            </Badge>
          </PopoverTrigger>
          <PopoverContent className="p-2" align="start">
            <AnnotationEditor spec={a} categoryValues={categoryValues} onSave={(s) => update(a.id, () => s)} />
          </PopoverContent>
        </Popover>
      ))}
      <Button
        size="sm"
        variant="outline"
        className="h-6 text-[10px] w-full gap-1"
        onClick={() => onChange([...annotations, { id: newId(), categoryValue: String(categoryValues[0] ?? ""), text: "" }])}
        disabled={categoryValues.length === 0}
      >
        <Plus className="h-3 w-3" /> Add annotation
      </Button>
    </div>
  );
}
