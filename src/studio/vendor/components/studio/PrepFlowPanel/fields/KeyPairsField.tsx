"use client";
import { Plus, X } from "lucide-react";
import { Button } from "../../../ui/button";
import { ColumnSinglePicker } from "./ColumnSinglePicker";
import {
  useSchemaColumnNames,
  useSchemaRightColumnNames,
} from "./useSchemaColumns";

export interface KeyPair {
  left: string;
  right: string;
}

interface KeyPairsFieldProps {
  value: KeyPair[];
  onChange: (value: KeyPair[]) => void;
}

export function KeyPairsField({ value, onChange }: KeyPairsFieldProps) {
  const leftColumns = useSchemaColumnNames();
  const rightColumns = useSchemaRightColumnNames();
  const pairs = value ?? [];

  const update = (index: number, patch: Partial<KeyPair>) => {
    const next = pairs.map((p, i) => (i === index ? { ...p, ...patch } : p));
    onChange(next);
  };

  return (
    <div className="space-y-2">
      {pairs.map((pair, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <ColumnSinglePicker
            value={pair.left}
            onChange={(v) => update(i, { left: v })}
            label={`Left key ${i + 1}`}
            names={leftColumns}
            className="flex-1"
          />
          <span className="text-xs text-muted-foreground">=</span>
          <ColumnSinglePicker
            value={pair.right}
            onChange={(v) => update(i, { right: v })}
            label={`Right key ${i + 1}`}
            names={rightColumns}
            source="right"
            className="flex-1"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            onClick={() => onChange(pairs.filter((_, idx) => idx !== i))}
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
        onClick={() => onChange([...pairs, { left: "", right: "" }])}
      >
        <Plus className="h-3.5 w-3.5" />
        Add key pair
      </Button>
    </div>
  );
}
