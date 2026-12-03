"use client";

import { FileText } from "lucide-react";

export function RawTextPreview({ text }: { text?: string }) {
  if (!text) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8 gap-3">
        <FileText className="h-12 w-12 text-muted-foreground/30" />
        <p className="text-sm font-medium">No content to preview</p>
        <p className="text-xs text-center max-w-sm">
          This file&apos;s text wasn&apos;t loaded, reopen it from Data Hub to preview it again.
        </p>
      </div>
    );
  }
  return (
    <pre className="p-4 text-xs font-mono text-muted-foreground whitespace-pre-wrap break-words">
      {text.slice(0, 5000)}
      {text.length > 5000 && "\n\n... (truncated)"}
    </pre>
  );
}
