// dashboard/InspectPanel.tsx
// The toolbar button that inspects the dashboard (inspect.ts): what it holds that its author may not see, and what makes it hard to use without sight, each with what to do about it and a button that goes to it.
import { useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import type { InspectionIssue, InspectionReport } from "./inspect";

interface InspectPanelProps {
  /** Worked out when the panel opens. */
  inspect: () => InspectionReport;
  onGo: (issue: InspectionIssue) => void;
}

const MARK = { error: "text-destructive", warning: "text-amber-500", tip: "text-muted-foreground" } as const;
const GROUPS: { category: InspectionIssue["category"]; title: string }[] = [
  { category: "broken", title: "Broken" },
  { category: "accessibility", title: "Accessibility" },
  { category: "personal", title: "Personal data" },
  { category: "hidden", title: "Hidden" },
  { category: "unused", title: "Unused" },
];

export function InspectPanel({ inspect, onGo }: InspectPanelProps) {
  const [report, setReport] = useState<InspectionReport | null>(null);
  return (
    <Popover onOpenChange={(open) => open && setReport(inspect())}>
      <PopoverTrigger asChild>
        <ToolButton icon={ClipboardCheck} label="Inspect" hint="Check the dashboard: accessibility, reading order, empty visuals" />
      </PopoverTrigger>
      <PopoverContent className="w-[28rem] max-h-[70vh] overflow-auto p-3" align="end">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Inspect dashboard</div>
        {report && (
          <>
            <p className="mb-2 text-[11px] text-muted-foreground">
              {report.summary.pages} page{report.summary.pages === 1 ? "" : "s"}, {report.summary.visuals} visual{report.summary.visuals === 1 ? "" : "s"}
              {report.summary.hiddenVisuals > 0 ? ` (${report.summary.hiddenVisuals} hidden)` : ""}, {report.summary.filters} filter{report.summary.filters === 1 ? "" : "s"}, {report.summary.parameters} parameter{report.summary.parameters === 1 ? "" : "s"}.
            </p>
            {report.issues.length === 0 && <p className="text-xs text-green-600">Nothing found: every visual is described, nothing is hidden or unused, and nothing points at data that is gone.</p>}
            {GROUPS.map((group) => {
              const items = report.issues.filter((i) => i.category === group.category);
              if (items.length === 0) return null;
              return (
                <section key={group.category} className="mb-3">
                  <h4 className="mb-1 text-[11px] font-semibold">
                    {group.title} ({items.length})
                  </h4>
                  <ul className="space-y-1.5">
                    {items.map((issue) => (
                      <li key={issue.id} className="rounded border border-border/60 p-1.5 text-[11px]">
                        <p>
                          <span className={`font-semibold ${MARK[issue.severity]}`}>{issue.severity === "error" ? "Fix" : issue.severity === "warning" ? "Check" : "Tip"}:</span> {issue.message}
                        </p>
                        {issue.fix && <p className="text-muted-foreground">{issue.fix}</p>}
                        {(issue.pageId || issue.widgetId) && (
                          <Button size="sm" variant="ghost" className="mt-1 h-5 px-1.5 text-[10px]" onClick={() => onGo(issue)}>
                            Go to it
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
