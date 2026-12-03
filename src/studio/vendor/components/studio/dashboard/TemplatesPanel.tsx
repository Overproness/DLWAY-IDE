// dashboard/TemplatesPanel.tsx
// Dashboard templates: pick one and a new page is built from it with the fields of the dataset in use.
import { useState } from "react";
import { LayoutTemplate } from "lucide-react";
import { ToolButton } from "./toolbar/ToolButton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DASHBOARD_TEMPLATES } from "./templates";

interface TemplatesPanelProps {
  /** Whether there is a dataset to build from. */
  ready: boolean;
  datasetName?: string;
  onUse: (templateId: string) => void;
}

export function TemplatesPanel({ ready, datasetName, onUse }: TemplatesPanelProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ToolButton icon={LayoutTemplate} label="Templates" hint="Start a new page from a template" showLabel />
      </PopoverTrigger>
      <PopoverContent className="w-72 space-y-2 p-3" align="end">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Start from a template</div>
        <p className="text-[10px] text-muted-foreground/70">{ready ? `A new page is built from ${datasetName ?? "the dataset in use"}: its dates, categories and numbers fill the places.` : "Add a dataset to the dashboard first."}</p>
        {DASHBOARD_TEMPLATES.map((t) => (
          <button
            key={t.id}
            disabled={!ready}
            className="w-full rounded border border-studio-border p-2 text-left transition-colors hover:bg-primary/10 disabled:opacity-50"
            onClick={() => { onUse(t.id); setOpen(false); }}
          >
            <div className="text-xs font-medium">{t.label}</div>
            <div className="text-[10px] text-muted-foreground">{t.description}</div>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
