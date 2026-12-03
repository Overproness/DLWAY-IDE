"use client";

import { useMemo } from "react";
import { CheckCircle2, Circle, ListTree, X } from "lucide-react";
import { allFormats } from "@/lib/dataHub/formats/registry";
import "@/lib/dataHub/formats";
import type { FormatCategory } from "@/lib/dataHub/formats/types";
import type { DatasetKind } from "@/lib/dataHub/types";

const DATASET_KIND_LABELS: Record<DatasetKind, string> = {
  tabular: "Tabular",
  document: "Document",
  manifest: "Manifest",
  tensor: "Tensor",
  geo: "Geospatial",
};

const CATEGORY_LABELS: Record<FormatCategory, string> = {
  tabular: "Tabular",
  document: "Documents",
  image: "Images",
  audio: "Audio",
  video: "Video",
  annotation: "CV Annotations",
  tensor: "Tensors / ML",
  geo: "Geospatial",
  scientific: "Scientific",
  archive: "Archives",
  model: "Models",
  unsupported: "Stored, not parsed",
};

const CATEGORY_ORDER: FormatCategory[] = [
  "tabular",
  "document",
  "image",
  "annotation",
  "audio",
  "video",
  "geo",
  "scientific",
  "tensor",
  "model",
  "archive",
  "unsupported",
];

function Capability({ enabled, label }: { enabled: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1" title={label}>
      {enabled ? (
        <CheckCircle2 className="h-3.5 w-3.5 text-success" />
      ) : (
        <Circle className="h-3.5 w-3.5 text-muted-foreground/30" />
      )}
    </span>
  );
}

export function FormatMatrix({ open, onClose }: { open: boolean; onClose: () => void }) {
  const grouped = useMemo(() => {
    const byCategory = new Map<FormatCategory, ReturnType<typeof allFormats>>();
    for (const format of allFormats()) {
      const list = byCategory.get(format.category) ?? [];
      list.push(format);
      byCategory.set(format.category, list);
    }
    for (const list of byCategory.values()) {
      list.sort((a, b) => a.label.localeCompare(b.label));
    }
    return CATEGORY_ORDER.filter((c) => byCategory.has(c)).map((category) => ({
      category,
      formats: byCategory.get(category)!,
    }));
  }, []);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-5">
      <div className="flex h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-studio-border bg-studio-panel shadow-2xl">
        <div className="flex h-12 items-center justify-between border-b border-studio-border px-4">
          <div className="flex items-center gap-2">
            <ListTree className="h-4 w-4 text-primary" />
            <span className="text-sm font-semibold">Supported Formats</span>
            <span className="text-[11px] text-muted-foreground">({allFormats().length} formats)</span>
          </div>
          <button onClick={onClose} className="flex h-7 w-7 items-center justify-center rounded hover:bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-4 border-b border-studio-border px-4 py-2 text-[10px] text-muted-foreground">
          <span className="flex items-center gap-1">
            <CheckCircle2 className="h-3 w-3 text-success" /> Preview
          </span>
          <span className="flex items-center gap-1">
            <CheckCircle2 className="h-3 w-3 text-success" /> Full import
          </span>
          <span className="flex items-center gap-1">
            <CheckCircle2 className="h-3 w-3 text-success" /> Streams large files
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {grouped.map(({ category, formats }) => (
            <div key={category} className="mb-5">
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {CATEGORY_LABELS[category]}
              </h3>
              <div className="overflow-hidden rounded border border-studio-border">
                <table className="w-full text-xs">
                  <tbody>
                    {formats.map((format, i) => (
                      <tr
                        key={format.id}
                        className={i > 0 ? "border-t border-studio-border" : undefined}
                      >
                        <td className="w-40 px-2.5 py-1.5 font-medium">{format.label}</td>
                        <td className="px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                          {format.extensions.join(", ")}
                        </td>
                        <td className="w-24 px-2.5 py-1.5 text-muted-foreground">
                          {DATASET_KIND_LABELS[format.datasetKind]}
                        </td>
                        <td className="w-20 px-2.5 py-1.5">
                          <div className="flex items-center gap-1.5">
                            <Capability enabled={format.capabilities.preview} label="Preview" />
                            <Capability enabled={format.capabilities.fullParse} label="Full import" />
                            <Capability enabled={format.capabilities.streaming} label="Streams large files" />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {formats.some((f) => f.securityNotes) && (
                <div className="mt-1.5 space-y-0.5">
                  {formats
                    .filter((f) => f.securityNotes)
                    .map((f) => (
                      <p key={f.id} className="text-[10px] text-muted-foreground">
                        <span className="font-medium">{f.label}:</span> {f.securityNotes}
                      </p>
                    ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
