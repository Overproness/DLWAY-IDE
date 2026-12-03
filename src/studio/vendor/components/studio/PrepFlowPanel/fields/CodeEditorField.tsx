"use client";
import { Textarea } from "../../../ui/textarea";

interface CodeEditorFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}

/** Plain-text code box for the custom_code step — no LLM call, no autocomplete beyond the
 *  browser's own; kept intentionally simple rather than embedding a second Monaco instance. */
export function CodeEditorField({ value, onChange, placeholder }: CodeEditorFieldProps) {
  return (
    <Textarea
      className="min-h-[160px] font-mono text-xs"
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder ?? "# df is a list of row dicts\n# reassign df to the transformed rows\n"}
      spellCheck={false}
    />
  );
}
