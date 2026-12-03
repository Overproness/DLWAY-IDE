"use client";
import { Plus, X } from "lucide-react";
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../ui/select";
import { useSchemaColumnNames } from "./useSchemaColumns";
import type { ColumnRename } from "../../../../lib/ml/preprocessing/types";

interface RenamesFieldProps {
  value: ColumnRename[];
  onChange: (value: ColumnRename[]) => void;
}

export function RenamesField({ value, onChange }: RenamesFieldProps) {
  const columns = useSchemaColumnNames();
  const renames = value ?? [];

  const update = (index: number, patch: Partial<ColumnRename>) => {
    onChange(renames.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  return (
    <div className="space-y-2">
      {renames.map((r, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <Select value={r.oldName} onValueChange={(v) => update(i, { oldName: v })}>
            <SelectTrigger className="h-8 text-xs flex-1"><SelectValue placeholder="Column…" /></SelectTrigger>
            <SelectContent>
              {columns.map((c) => <SelectItem key={c} value={c} className="text-xs">{c}</SelectItem>)}
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">→</span>
          <Input
            className="h-8 flex-1 text-xs"
            value={r.newName}
            placeholder="New name"
            onChange={(e) => update(i, { newName: e.target.value })}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            onClick={() => onChange(renames.filter((_, idx) => idx !== i))}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={() => onChange([...renames, { oldName: "", newName: "" }])}
      >
        <Plus className="h-3.5 w-3.5" />
        Add rename
      </Button>
    </div>
  );
}
