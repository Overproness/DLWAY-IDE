// dashboard/GroupMembersButton.tsx
// "Group" on a text field: tick the members to put together (or to keep in a set), name them, and get a field whose values are the groups, or "In"/"Out" of the set. It is an
// ordinary calculated field, so it can be edited in the field list afterwards.
import { useMemo, useState } from "react";
import { Combine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Field } from "./types";
import { distinctMembers, groupExpression, setExpression, type Member } from "./groups";

interface GroupMembersButtonProps {
  field: Field;
  sampleRows: Record<string, unknown>[];
  onCreate: (name: string, expression: string) => void;
}

const keyOf = (m: Member): string => (m === null ? "\u0000" : `${typeof m}:${m}`);

export function GroupMembersButton({ field, sampleRows, onCreate }: GroupMembersButtonProps) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"group" | "set">("group");
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Map<string, Member>>(new Map());
  const [rest, setRest] = useState<"keep" | "other">("keep");

  const members = useMemo(() => distinctMembers(sampleRows, field.id), [sampleRows, field.id]);
  const chosen = [...picked.values()];
  const ready = chosen.length > 0 && (kind === "set" || name.trim() !== "");

  const create = () => {
    if (!ready) return;
    const label = name.trim();
    if (kind === "group") onCreate(`${field.name} (group)`, groupExpression(field.name, [{ name: label, members: chosen }], rest === "other" ? "Other" : undefined));
    else onCreate(label ? `${label} set` : `${field.name} set`, setExpression(field.name, chosen));
    setOpen(false);
    setPicked(new Map());
    setName("");
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity shrink-0" aria-label={`Group or set members of ${field.name}`} onClick={(e) => e.stopPropagation()}>
              <Combine className="h-3 w-3" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="right" className="text-[10px]">
          Group or set
        </TooltipContent>
      </Tooltip>
      <PopoverContent className="w-72 space-y-2.5 p-3" align="start" onClick={(e) => e.stopPropagation()}>
        <div className="text-xs font-semibold">Group {field.name}</div>
        <div className="flex gap-1">
          {(["group", "set"] as const).map((k) => (
            <Button key={k} size="sm" variant={kind === k ? "default" : "outline"} className="h-6 flex-1 px-1 text-[10px]" onClick={() => setKind(k)}>
              {k === "group" ? "Group" : "Set (in / out)"}
            </Button>
          ))}
        </div>
        <div className="max-h-44 space-y-0.5 overflow-y-auto rounded border border-studio-border p-1.5" role="group" aria-label="Members">
          {members.map(({ member, count }) => (
            <label key={keyOf(member)} className="flex items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={picked.has(keyOf(member))}
                onChange={(e) => setPicked((prev) => { const next = new Map(prev); if (e.target.checked) next.set(keyOf(member), member); else next.delete(keyOf(member)); return next; })}
              />
              <span className="flex-1 truncate">{member === null ? "(empty)" : String(member)}</span>
              <span className="text-muted-foreground/60">{count}</span>
            </label>
          ))}
          {members.length === 0 && <div className="p-1 text-[10px] text-muted-foreground/60">No values to pick yet.</div>}
        </div>
        <label className="block text-[11px] text-muted-foreground">
          {kind === "group" ? "Group name" : "Set name"}
          <Input className="mt-1 h-7 text-xs" value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
        </label>
        {kind === "group" && (
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <input type="checkbox" checked={rest === "other"} onChange={(e) => setRest(e.target.checked ? "other" : "keep")} />
            Call every other value “Other”
          </label>
        )}
        <Button size="sm" className="h-7 w-full text-xs" disabled={!ready} onClick={create}>
          {kind === "group" ? `Group ${chosen.length} selected` : `Make a set of ${chosen.length}`}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
