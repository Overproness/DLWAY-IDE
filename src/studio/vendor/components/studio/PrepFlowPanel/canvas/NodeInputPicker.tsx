"use client";
import { Plus, X } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { nodeInputOptions } from "@/lib/ml/preprocessing/nodeInputs";

export function NodeInputPicker({
  value,
  onChange,
  options,
  multi,
  join,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  options: ReturnType<typeof nodeInputOptions>;
  multi: boolean;
  join: boolean;
}) {
  const shown = Array.from(
    { length: Math.max(value.length, multi ? 2 : 1) },
    (_, i) => value[i] ?? "",
  );
  return (
    <section
      className="space-y-3 rounded-lg border p-4"
      aria-label="Step inputs"
    >
      <div>
        <h3 className="text-sm font-semibold">Choose input data</h3>
        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
          Choose a dataset or the result of another step. Your chosen
          connections are saved with Apply settings.
        </p>
      </div>
      {shown.map((id, index) => (
        <div key={index} className="flex items-center gap-2">
          {multi && (
            <span className="w-14 shrink-0 text-[13px] text-muted-foreground">
              {join ? (index === 0 ? "Left" : "Right") : `Input ${index + 1}`}
            </span>
          )}
          <Select
            value={id}
            onValueChange={(next) => {
              const updated = [...shown];
              updated[index] = next;
              onChange(updated);
            }}
          >
            <SelectTrigger
              className="min-w-0 flex-1"
              aria-label={
                multi
                  ? join
                    ? `${index === 0 ? "Left" : "Right"} input dataset or step`
                    : `Input ${index + 1} dataset or step`
                  : "Input dataset or step"
              }
            >
              <SelectValue placeholder="Choose input data…" />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
              {id && !options.some((o) => o.id === id) && (
                <SelectItem value={id} disabled>
                  Unavailable input · {id}
                </SelectItem>
              )}
            </SelectContent>
          </Select>
          {multi && !join && shown.length > 2 && (
            <button
              type="button"
              className="rounded p-2 hover:bg-muted"
              aria-label={`Remove input ${index + 1}`}
              onClick={() => onChange(shown.filter((_, i) => i !== index))}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ))}
      {multi && !join && (
        <button
          type="button"
          className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-[13px] hover:bg-muted"
          onClick={() => onChange([...shown, ""])}
        >
          <Plus className="h-4 w-4" />
          Add another input
        </button>
      )}
      {!options.length && (
        <p className="text-[13px] text-muted-foreground">
          Load a dataset in Data Hub to get started.
        </p>
      )}
    </section>
  );
}
