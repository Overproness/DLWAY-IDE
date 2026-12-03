"use client";

import { Badge } from "@/components/ui/badge";
import { getFormat } from "@/lib/dataHub/formats/registry";

export function FormatBadge({ formatId }: { formatId?: string }) {
  if (!formatId) return null;
  const descriptor = getFormat(formatId);
  return (
    <Badge variant="outline" className="text-[10px] h-5">
      {descriptor?.label ?? formatId}
    </Badge>
  );
}
