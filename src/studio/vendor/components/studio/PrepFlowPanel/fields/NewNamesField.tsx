"use client";
import { useState } from "react";
import { X } from "lucide-react";

interface NewNamesFieldProps {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  /** Names to offer as one-click additions, such as "name.1" and "name.2" for a split. */
  suggestions?: string[];
}

/** A list of names the person types — the names of columns that don't exist yet. Enter or comma adds one; each can be removed. */
export function NewNamesField({ value, onChange, placeholder, suggestions }: NewNamesFieldProps) {
  const [draft, setDraft] = useState("");
  const add = (raw: string) => {
    const name = raw.trim();
    if (!name || value.includes(name)) return;
    onChange([...value, name]);
  };
  const commit = () => {
    add(draft);
    setDraft("");
  };
  const offered = (suggestions ?? []).filter((s) => !value.includes(s));

  return (
    <div className="flex flex-col gap-1.5 rounded-md border p-2">
      <div className="flex flex-wrap gap-1">
        {value.map((name) => (
          <span key={name} className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs">
            {name}
            <button type="button" aria-label={`Remove ${name}`} className="text-muted-foreground hover:text-foreground" onClick={() => onChange(value.filter((n) => n !== name))}>
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              commit();
            } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={commit}
          placeholder={value.length === 0 ? (placeholder ?? "Type a name, then press Enter") : "Add another…"}
          aria-label="New column name"
          className="h-6 min-w-[8rem] flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/60"
        />
      </div>
      {offered.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
          <span>Suggested:</span>
          {offered.map((s) => (
            <button key={s} type="button" className="rounded px-1.5 py-0.5 text-primary hover:bg-primary/10" onClick={() => add(s)}>
              + {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
