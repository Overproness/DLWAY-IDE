"use client";
import { Input } from "../../../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../ui/select";

interface SuggestedTextFieldProps {
  value: string;
  onChange: (next: string) => void;
  suggestions: { value: string; label: string }[];
  placeholder?: string;
}

const CUSTOM = "__custom__";

/** A text setting with common answers to pick from, that still takes anything typed: a list for the usual currency symbols or date
 *  patterns, and a box beside it for the one that isn't there. */
export function SuggestedTextField({ value, onChange, suggestions, placeholder }: SuggestedTextFieldProps) {
  const known = suggestions.some((s) => s.value === value);
  return (
    <div className="flex items-center gap-2">
      <Select value={known ? value : CUSTOM} onValueChange={(v) => v !== CUSTOM && onChange(v)}>
        <SelectTrigger className="h-8 min-w-0 flex-1 text-xs">
          <SelectValue placeholder="Pick one" />
        </SelectTrigger>
        <SelectContent>
          {suggestions.map((s) => (
            <SelectItem key={s.value} value={s.value} className="text-xs">
              {s.label}
            </SelectItem>
          ))}
          {!known && (
            <SelectItem value={CUSTOM} className="text-xs" disabled>
              Your own: {value || "(empty)"}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      <Input
        type="text"
        value={value}
        placeholder={placeholder ?? "or type your own"}
        aria-label="Type your own"
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-32 shrink-0 text-xs"
      />
    </div>
  );
}
