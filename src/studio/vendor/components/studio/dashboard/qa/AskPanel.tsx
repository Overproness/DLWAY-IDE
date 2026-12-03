// dashboard/qa/AskPanel.tsx
// The toolbar button that opens the question box over the data in use.
import { useState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import { ToolButton } from "../toolbar/ToolButton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { QaBox, type QaHost } from "./QaBox";

export function AskPanel({ host }: { host: QaHost }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ToolButton icon={MessageCircleQuestion} label="Ask" hint="Ask the data a question in words" showLabel />
      </PopoverTrigger>
      <PopoverContent className="w-[26rem] max-h-[70vh] overflow-auto p-3" align="end">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Ask the data</div>
        <QaBox host={host} compact={false} />
      </PopoverContent>
    </Popover>
  );
}
