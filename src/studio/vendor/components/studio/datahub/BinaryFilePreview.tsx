"use client";

import { FileText } from "lucide-react";
import { getFormat } from "@/lib/dataHub/formats/registry";

export function BinaryFilePreview({
  name,
  sizeLabel,
  formatId,
}: {
  name: string;
  sizeLabel: string;
  formatId?: string;
}) {
  const descriptor = formatId ? getFormat(formatId) : undefined;
  const label = descriptor?.label ?? "Binary file";
  const note =
    descriptor?.securityNotes ??
    "This file type isn't previewed in-browser. It's stored as-is and available to downstream steps.";

  return (
    <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8 gap-3">
      <FileText className="h-12 w-12 text-muted-foreground/30" />
      <p className="text-sm font-medium">{name}</p>
      <p className="text-xs">
        {sizeLabel}: {label}
      </p>
      <p className="text-xs text-center max-w-sm">{note}</p>
    </div>
  );
}
