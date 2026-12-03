"use client";
// A button on the dashboard that runs a workflow (lib/pipelines/dataApp.ts): the controls of the dashboard are its widgets, a file the viewer picks goes in as a dataset, and the line under the button says how the run is going.
import { useState } from "react";
import { Loader2, Play, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DashboardWidget } from "./types";

export interface WorkflowStatus {
  state: "running" | "done" | "failed";
  text: string;
}

interface WorkflowButtonProps {
  widget: DashboardWidget;
  status?: WorkflowStatus;
  onRun?: (widget: DashboardWidget, files: Record<string, File | undefined>) => void;
}

export function WorkflowButton({ widget, status, onRun }: WorkflowButtonProps) {
  const binding = widget.marks.buttonWorkflow;
  const [files, setFiles] = useState<Record<string, File | undefined>>({});
  const uploads = binding?.uploads ?? [];
  const waiting = uploads.filter((u) => !files[u.parameter]);
  const running = status?.state === "running";
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 p-2" data-workflow-button>
      {uploads.map((u) => (
        <label key={u.parameter} className="flex max-w-full cursor-pointer items-center gap-1.5 truncate rounded border border-dashed border-studio-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted/40" onClick={(e) => e.stopPropagation()}>
          <Upload className="h-3 w-3 shrink-0" />
          <span className="truncate">{files[u.parameter]?.name ?? u.label ?? u.parameter}</span>
          <input type="file" accept=".csv,.tsv,.txt,.json" aria-label={u.label ?? u.parameter} className="sr-only" onChange={(e) => setFiles((prev) => ({ ...prev, [u.parameter]: e.target.files?.[0] }))} />
        </label>
      ))}
      <Button
        size="sm"
        className="gap-1.5"
        disabled={!binding || running || waiting.length > 0}
        title={waiting.length > 0 ? `Pick a file for ${waiting.map((u) => u.label ?? u.parameter).join(", ")} first` : undefined}
        onClick={(e) => {
          e.stopPropagation();
          onRun?.(widget, files);
        }}
      >
        {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
        {widget.marks.title || (binding ? "Run" : "Pick a pipeline →")}
      </Button>
      {status && (
        <p role="status" className={`max-w-full truncate text-[10px] ${status.state === "failed" ? "text-destructive" : "text-muted-foreground"}`} title={status.text}>
          {status.text}
        </p>
      )}
    </div>
  );
}
