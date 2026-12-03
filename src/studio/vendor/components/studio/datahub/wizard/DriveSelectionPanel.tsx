"use client";

// The right column of the Google Drive and OneDrive sources: what was picked, what it comes to, how the files become datasets, and the button that starts the import.

import { useMemo } from "react";
import { X } from "lucide-react";
import { detectTemplates } from "@/lib/dataHub/structure/detectTemplate";
import { choiceFor, exportChoices, isGoogleNative } from "@/lib/cloudDrive/google/exportFormats";
import { fitsInStorage, suggestDriveName, summarizeDrive, type Layout, type PickedItem } from "@/lib/cloudDrive/selection";
import { useDataSaver } from "@/hooks/use-data-saver";
import { extensionOf } from "@/lib/objectStore/selection";
import { Callout, CenterMessage, FieldLabel, HubButton, IconButton, Segmented, Tag, TypeBadge, hubInputClass, hubSelectClass } from "../ui/hub";
import { formatBytes } from "../ui/format";

export interface DriveSelectionPanelProps {
  providerName: string;
  picked: PickedItem[];
  onRemove: (id: string) => void;
  onExportChange: (id: string, exportAs: string) => void;
  layout: Layout;
  onLayoutChange: (layout: Layout) => void;
  /** A folder was ticked whole: "all together" then means a folder dataset even for one file. */
  keepFolder?: boolean;
  datasetName: string;
  onNameChange: (name: string) => void;
  freeBytes: number | null;
  /** Items already in the library, by id (found by their checksum before anything is downloaded). */
  alreadyHave: Record<string, string>;
  importing: boolean;
  error: string | null;
  onImport: () => void;
  emptyText: string;
}

const badgeFor = (path: string) => extensionOf(path).replace(".", "").slice(0, 3).toUpperCase() || "··";

export function DriveSelectionPanel(props: DriveSelectionPanelProps) {
  const { picked, providerName, layout, freeBytes } = props;
  const summary = useMemo(() => summarizeDrive(picked), [picked]);
  const dataSaver = useDataSaver();
  const together = layout === "folder" && (summary.items.length > 1 || (!!props.keepFolder && summary.items.length === 1));
  const structure = useMemo(() => (together && summary.paths.length > 1 ? detectTemplates(summary.paths)[0] : undefined), [together, summary.paths]);
  const name = props.datasetName || suggestDriveName(summary.items, providerName);
  const count = summary.items.length;
  const tooBig = !fitsInStorage(summary.bytes, freeBytes);
  const sizeText = summary.unknownSizes ? `${formatBytes(summary.bytes)} plus ${summary.unknownSizes} Google file${summary.unknownSizes === 1 ? "" : "s"}` : formatBytes(summary.bytes);

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-[11px] overflow-y-auto rounded-xl border border-border bg-card/55 p-4">
      {picked.length === 0 ? (
        <CenterMessage>{props.emptyText}</CenterMessage>
      ) : (
        <>
          <span className="font-display text-base font-semibold">
            {count.toLocaleString()} file{count === 1 ? "" : "s"} · {sizeText}
          </span>

          <div className="flex max-h-[240px] min-h-0 flex-col gap-1 overflow-y-auto pr-1">
            {picked.slice(0, 200).map((item) => {
              const blocked = summary.blocked.find((b) => b.item.id === item.id);
              const choices = exportChoices(item.mimeType);
              return (
                <div key={item.id} className="flex items-center gap-2 rounded-lg border border-border px-2 py-1.5 text-xs">
                  <TypeBadge label={badgeFor(item.path)} size={20} tone="neutral" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate" title={item.path}>
                      {item.path}
                    </span>
                    {blocked ? (
                      <span className="block text-[11px] leading-snug text-hub-warn">{blocked.reason}</span>
                    ) : props.alreadyHave[item.id] ? (
                      <span className="block text-[11px] leading-snug text-muted-foreground">Already in your library as {props.alreadyHave[item.id]}.</span>
                    ) : null}
                  </span>
                  {!blocked && choices.length > 1 ? (
                    <select aria-label={`Format for ${item.name}`} className={hubSelectClass} value={item.exportAs ?? choices[0].mimeType} onChange={(e) => props.onExportChange(item.id, e.target.value)}>
                      {choices.map((choice) => (
                        <option key={choice.mimeType} value={choice.mimeType}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  ) : !blocked && isGoogleNative(item.mimeType) ? (
                    <Tag title="Google files are saved in this format">{choiceFor(item.mimeType, item.exportAs)?.extension ?? choices[0]?.extension}</Tag>
                  ) : (
                    !blocked && <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{formatBytes(item.size)}</span>
                  )}
                  <IconButton aria-label={`Remove ${item.name}`} title="Remove" className="h-5 w-5 rounded-md" onClick={() => props.onRemove(item.id)}>
                    <X className="h-3 w-3" />
                  </IconButton>
                </div>
              );
            })}
            {picked.length > 200 && <span className="px-1 text-[11px] text-muted-foreground">and {(picked.length - 200).toLocaleString()} more</span>}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {summary.formats.slice(0, 6).map((f) => (
              <Tag key={f.extension}>
                {f.extension} × {f.count.toLocaleString()}
              </Tag>
            ))}
            {structure && (
              <Tag tone="accent" title="Detected from the folder layout; the Structure step opens on it">
                {structure.templateName} · {Math.round(structure.confidence * 100)}%
              </Tag>
            )}
          </div>

          {count > 1 && (
            <div className="flex flex-wrap items-center gap-2.5">
              <FieldLabel>datasets</FieldLabel>
              <Segmented<Layout>
                size="sm"
                value={layout}
                onChange={props.onLayoutChange}
                options={[
                  { value: "each", label: "One per file" },
                  { value: "folder", label: "All together" },
                ]}
              />
            </div>
          )}
          {together ? (
            <label className="flex flex-col gap-1">
              <FieldLabel>dataset name</FieldLabel>
              <input id="drive-dataset-name" className={hubInputClass} value={name} onChange={(e) => props.onNameChange(e.target.value)} />
            </label>
          ) : (
            <span className="text-[11px] leading-snug text-muted-foreground">
              {count === 1 ? "One file is imported as a file dropped from your computer would be, and named for itself." : "Each file becomes a dataset of its own, named for itself."}
            </span>
          )}

          <div className="mt-auto flex flex-col gap-2">
            {tooBig && (
              <Callout tone="warn">
                {formatBytes(summary.bytes)} is close to or over the {formatBytes(freeBytes)} of browser storage left. Pick fewer files.
              </Callout>
            )}
            {dataSaver.active && summary.bytes > 50 * 1024 * 1024 && <Callout tone="warn">Data saver is on, and this downloads {formatBytes(summary.bytes)}.</Callout>}
            {props.error && <Callout tone="danger">{props.error}</Callout>}
            <HubButton variant="gradient" size="lg" className="w-full shadow-[0_8px_24px_hsl(var(--primary)/0.35)]" busy={props.importing} disabled={props.importing || count === 0 || (together && !name.trim())} onClick={props.onImport}>
              {count === 0 ? "Nothing here can be imported" : `Import ${count.toLocaleString()} file${count === 1 ? "" : "s"} →`}
            </HubButton>
            <span className="text-center text-[11px] leading-snug text-muted-foreground">
              Copied into this browser as a background job. Your browser reads {providerName} directly, nothing passes through DLWAY.
            </span>
          </div>
        </>
      )}
    </div>
  );
}
