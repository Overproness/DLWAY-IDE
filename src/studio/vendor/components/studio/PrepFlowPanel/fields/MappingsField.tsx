"use client";
import { X } from "lucide-react";
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import { Badge } from "../../../ui/badge";
import type { ValueMapping } from "../../../../lib/ml/preprocessing/types";

export type { ValueMapping };

interface MappingsFieldProps {
  value: ValueMapping[];
  onChange: (value: ValueMapping[]) => void;
}

/** Read/edit view for standardize-values mapping groups — built either from the grid header's
 *  Standardize dropdown (ColumnHeaderDropdown.tsx) or the bespoke Standardize node panel
 *  (StandardizeNodeForm.tsx); this component just lets a user tweak the target value or remove a
 *  group after the fact. */
export function MappingsField({ value, onChange }: MappingsFieldProps) {
  const mappings = value ?? [];

  const updateToValue = (index: number, toValue: string) => {
    onChange(mappings.map((m, i) => (i === index ? { ...m, toValue } : m)));
  };

  if (mappings.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">No mapping groups yet.</p>
    );
  }

  return (
    <div className="space-y-2">
      {mappings.map((m, i) => (
        <div key={i} className="flex items-center gap-1.5 rounded border p-1.5">
          <div className="flex flex-1 flex-wrap gap-1">
            {m.fromValues.map((v) => (
              <Badge key={v} variant="secondary" className="text-xs">{v}</Badge>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">→</span>
          <Input
            className="h-8 w-[140px] text-xs"
            value={m.toValue}
            onChange={(e) => updateToValue(i, e.target.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            onClick={() => onChange(mappings.filter((_, idx) => idx !== i))}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
    </div>
  );
}
