"use client";

import { useCallback, useState, type ReactNode } from "react";
import { UploadCloud } from "lucide-react";
import { readDroppedEntries, type DroppedFile } from "@/lib/dataHub/dropEntries";

interface DropZoneProps {
  onFiles: (files: DroppedFile[]) => void;
  children: ReactNode;
  className?: string;
}

export function DropZone({ onFiles, children, className }: DropZoneProps) {
  const [isDragging, setIsDragging] = useState(false);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setIsDragging(false);
      const dropped = await readDroppedEntries(e.dataTransfer);
      if (dropped.length) onFiles(dropped);
    },
    [onFiles],
  );

  return (
    <div
      className={`relative ${className ?? ""}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {children}
      {isDragging && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute inset-0 z-50 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-primary bg-primary/10 backdrop-blur-sm"
        >
          <UploadCloud className="h-8 w-8 text-primary" />
          <p className="text-sm font-medium text-primary">
            Drop files or folders to import
          </p>
        </div>
      )}
    </div>
  );
}
