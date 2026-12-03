"use client";
// The strip of tools above the dashboard canvas. It is part of the page, not a layer over it: nothing is hidden behind it and it never runs off the screen — the groups wrap onto a second line when the window is narrow. The tools are
// grouped by what they are for, with a thin rule between groups; the export actions sit at the right end in one menu.
import type { ReactNode } from "react";
import { Download, FileText, Image as ImageIcon, Presentation } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ToolButton } from "./ToolButton";

/** A group of tools; `label` is read by a screen reader, not drawn. */
export function ToolGroup({ label, children, end }: { label: string; children?: ReactNode; /** Pushed to the right end of the strip. */ end?: boolean }) {
  return (
    <div role="group" aria-label={label} className={`flex items-center gap-0.5 ${end ? "ml-auto" : ""}`}>
      {children}
    </div>
  );
}

export function ToolDivider() {
  return <div aria-hidden className="mx-1 h-5 w-px shrink-0 bg-studio-border" />;
}

export function DashboardToolbar({ children, notice }: { children?: ReactNode; /** A line under the strip: an export that failed. */ notice?: ReactNode }) {
  return (
    <TooltipProvider delayDuration={350}>
      <div role="toolbar" aria-label="Dashboard tools" className="shrink-0 border-b border-studio-border bg-studio-sidebar px-2 py-1">
        <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1">{children}</div>
        {notice}
      </div>
    </TooltipProvider>
  );
}

export interface ExportMenuProps {
  disabled: boolean;
  busy: boolean;
  pageCount: number;
  onPng: () => void;
  onPdf: (scope: "current" | "all") => void;
  onPptx: () => void;
}

/** PNG, PDF and PowerPoint in one menu rather than four buttons. */
export function ExportMenu({ disabled, busy, pageCount, onPng, onPdf, onPptx }: ExportMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ToolButton icon={Download} label={busy ? "Exporting…" : "Export"} hint="Save this dashboard as a picture, a PDF or slides" showLabel primary disabled={disabled || busy} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">This page</DropdownMenuLabel>
        <DropdownMenuItem onSelect={onPng}><ImageIcon className="mr-2 h-4 w-4" /> Picture (PNG)</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onPdf("current")}><FileText className="mr-2 h-4 w-4" /> PDF</DropdownMenuItem>
        {pageCount > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">Every page that is not hidden</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => onPdf("all")}><FileText className="mr-2 h-4 w-4" /> One PDF</DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem onSelect={onPptx}><Presentation className="mr-2 h-4 w-4" /> {pageCount > 1 ? "Slides (PowerPoint)" : "Slide (PowerPoint)"}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
