"use client";
import { useState } from "react";

interface NumberListFieldProps {
  value: number[] | undefined;
  onChange: (next: number[] | undefined) => void;
  placeholder?: string;
}

/** Numbers written with commas or spaces between them (3, 7 · 0.25 0.75). A number that does not read as one is named beside the box, and nothing is saved until every one does.
 *  An empty box means "none given" (undefined), so a setting that has a default keeps using it. */
export function NumberListField({ value, onChange, placeholder }: NumberListFieldProps) {
  const [text, setText] = useState(() => (value ?? []).join(", "));
  const [problem, setProblem] = useState<string | null>(null);

  const edit = (next: string) => {
    setText(next);
    const parts = next.split(/[,\s]+/).filter((p) => p !== "");
    const bad = parts.find((p) => !Number.isFinite(Number(p)));
    if (bad !== undefined) {
      setProblem(`“${bad}” is not a number. Write numbers with a comma or a space between them, such as 3, 7.`);
      return;
    }
    setProblem(null);
    onChange(parts.length === 0 ? undefined : parts.map(Number));
  };

  return (
    <div className="flex flex-col gap-1">
      <input
        type="text"
        inputMode="decimal"
        value={text}
        placeholder={placeholder ?? "3, 7"}
        onChange={(e) => edit(e.target.value)}
        aria-invalid={problem !== null}
        className={`h-8 rounded-md border bg-background px-2 text-xs outline-none focus:border-primary/60 ${problem ? "border-destructive" : ""}`}
      />
      {problem && <p className="text-[11px] text-destructive">{problem}</p>}
    </div>
  );
}
