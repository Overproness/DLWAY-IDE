"use client";

// DataHub's ⌘K palette — design artboard 16c: "one palette for datasets, actions, steps and docs —
// keyboard-first". Groups: transform steps (only while the Transform window is open; picking one
// adds it to the current recipe via a window event TransformWindow listens for), actions (scoped
// to the dataset on screen when there is one), datasets, and screens. The design's "docs" group is
// omitted — this app ships no documentation pages to link to.
//
// ↑↓ navigate · ↵ run · ⇥ scopes the list to the current screen (its dataset's actions and, in
// Transform, its steps) and back. Kept separate from the editor's CommandPalette; components/studio/StudioShell.tsx
// routes the one ⌘K shortcut to whichever palette belongs to the active view.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Search } from "lucide-react";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { useJobStore } from "@/lib/jobs/jobStore";
import { useRecorder } from "@/lib/dataHub/streaming/recorderService";
import { SENSOR_DATASET_TAG } from "@/lib/dataHub/streaming/recordingFrame";
import { useLabs } from "@/lib/studio/labs";
import type { ProfileJobInput } from "@/lib/jobs/handlers/profile";
import { getDataHubRibbon, type DataHubGroup } from "@/lib/ml/preprocessing/surfaces";
import { cn } from "@/lib/utils";
import { Kbd, TypeBadge } from "./ui/hub";
import { MODALITY_BADGE, isProfileable, isStructureManaged, modalityOf } from "./ui/datasetMeta";
import type { ProfileTab } from "./ProfileView";

/** TransformWindow listens for this to append a step picked from the palette. */
export const ADD_TRANSFORM_STEP_EVENT = "datahub:add-transform-step";

export interface DataHubCommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The dataset shown on the active screen (profile, schema, structure, transform), if any. */
  currentDatasetId: string | null;
  transformOpen: boolean;
  onGoHome: () => void;
  onOpenDataset: (datasetId: string) => void;
  onOpenProfile: (datasetId: string, tab?: ProfileTab) => void;
  onOpenSchema: (datasetId: string) => void;
  onOpenStructure: (datasetId: string) => void;
  onOpenTransform: (datasetId: string) => void;
  onAddData: () => void;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onImportFromUrl: () => void;
  onImportFromKaggle: () => void;
  onImportFromCloud: () => void;
  onImportFromDrive: (provider: "google" | "microsoft" | "dropbox") => void;
  onOpenConnections: () => void;
  onOpenJobs: () => void;
  onOpenModel: () => void;
  onManageStorage: () => void;
}

type GroupId = "steps" | "actions" | "datasets" | "screens";

const GROUP_LABEL: Record<GroupId, string> = {
  steps: "transform steps",
  actions: "actions",
  datasets: "datasets",
  screens: "go to",
};

const GROUP_LIMIT: Record<GroupId, number> = { steps: 6, actions: 8, datasets: 8, screens: 8 };

interface PaletteItem {
  id: string;
  group: GroupId;
  label: string;
  icon: ReactNode;
  hint?: string;
  /** Extra words that match but aren't displayed (e.g. a transform's description). */
  keywords?: string;
  /** Shown when the palette is scoped to the current screen (⇥). */
  scoped?: boolean;
  run: () => void;
}

/** Subsequence match, preferring contiguous runs and word starts — returns matched indices. */
function fuzzyMatch(text: string, query: string): { score: number; indices: number[] } | null {
  if (!query) return { score: 0, indices: [] };
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  const direct = lower.indexOf(q);
  if (direct !== -1) {
    const wordStart = direct === 0 || /[\s\-_/.·]/.test(lower[direct - 1]);
    return { score: 100 - direct + (wordStart ? 40 : 0), indices: Array.from({ length: q.length }, (_, i) => direct + i) };
  }
  const indices: number[] = [];
  let ti = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const found = lower.indexOf(ch, ti);
    if (found === -1) return null;
    indices.push(found);
    ti = found + 1;
  }
  const spread = indices[indices.length - 1] - indices[0];
  return { score: 50 - spread, indices };
}

function Highlighted({ text, indices }: { text: string; indices: number[] }) {
  if (indices.length === 0) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {text.split("").map((ch, i) =>
        set.has(i) ? (
          <span key={i} className="text-primary">
            {ch}
          </span>
        ) : (
          <span key={i}>{ch}</span>
        ),
      )}
    </>
  );
}

function Glyph({ children, accent }: { children: ReactNode; accent?: boolean }) {
  return (
    <span
      className={cn(
        "grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] text-xs",
        accent ? "bg-primary/15 text-primary" : "bg-foreground/[0.05] text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

const STEP_GLYPH: Record<DataHubGroup, string> = { column: "⇆", row: "≡", reduce: "⊖", combine: "⊕", quality: "⚗" };

export function DataHubCommandPalette(props: DataHubCommandPaletteProps) {
  const { open, onOpenChange, currentDatasetId, transformOpen } = props;
  const [query, setQuery] = useState("");
  const [scoped, setScoped] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const datasets = useDatasetStore((s) => s.datasets);
  const datasetOrder = useDatasetStore((s) => s.datasetOrder);
  const versions = useDatasetStore((s) => s.versions);
  const projectId = useDatasetStore((s) => s.projectId);
  const enqueueJob = useJobStore((s) => s.enqueue);

  const close = () => {
    onOpenChange(false);
    setQuery("");
    setScoped(false);
    setActiveIndex(0);
  };

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];
    const current = currentDatasetId ? datasets[currentDatasetId] : undefined;
    const currentVersion = current ? versions[current.currentVersionId] : undefined;

    if (transformOpen) {
      const ribbon = getDataHubRibbon();
      for (const group of Object.keys(ribbon) as DataHubGroup[]) {
        for (const transform of ribbon[group]) {
          list.push({
            id: `step:${transform.id}`,
            group: "steps",
            label: transform.name,
            keywords: `${group} ${transform.description ?? ""}`,
            icon: <Glyph accent>{STEP_GLYPH[group]}</Glyph>,
            hint: "↵ add to current recipe",
            scoped: true,
            run: () => window.dispatchEvent(new CustomEvent(ADD_TRANSFORM_STEP_EVENT, { detail: { transformId: transform.id } })),
          });
        }
      }
    }

    if (current && currentVersion) {
      const name = current.name;
      if (isProfileable(current, currentVersion)) {
        list.push(
          {
            id: "action:reprofile",
            group: "actions",
            label: "Re-profile current dataset",
            icon: <Glyph>↻</Glyph>,
            hint: name,
            scoped: true,
            run: () => {
              if (!projectId || !currentVersion.primaryAssetPath) return;
              enqueueJob({
                projectId,
                kind: "profile",
                title: `Profile ${name}`,
                input: { datasetId: current.id, versionId: currentVersion.id, treeId: currentVersion.treeId, assetPath: currentVersion.primaryAssetPath } satisfies ProfileJobInput,
              });
            },
          },
          { id: "action:profile", group: "actions", label: "Open profile", icon: <Glyph>▤</Glyph>, hint: name, scoped: true, run: () => props.onOpenProfile(current.id, "columns") },
          { id: "action:schema", group: "actions", label: "Edit schema & ML roles", icon: <Glyph>⌗</Glyph>, hint: name, scoped: true, run: () => props.onOpenSchema(current.id) },
          { id: "action:transform", group: "actions", label: "Open in Transform", icon: <Glyph>⇄</Glyph>, hint: name, scoped: true, run: () => props.onOpenTransform(current.id) },
          { id: "action:versions", group: "actions", label: "Versions & diff", icon: <Glyph>⑂</Glyph>, hint: name, scoped: true, run: () => props.onOpenProfile(current.id, "versions") },
          { id: "action:lineage", group: "actions", label: "Lineage & impact", icon: <Glyph>⤳</Glyph>, hint: name, scoped: true, run: () => props.onOpenProfile(current.id, "lineage") },
        );
      }
      if (isStructureManaged(currentVersion)) {
        list.push({ id: "action:structure", group: "actions", label: "Open structure manager", icon: <Glyph>⊞</Glyph>, hint: name, scoped: true, run: () => props.onOpenStructure(current.id) });
      }
    }

    list.push(
      { id: "action:add", group: "actions", label: "Add data…", icon: <Glyph accent>＋</Glyph>, hint: "wizard", run: props.onAddData },
      { id: "action:files", group: "actions", label: "Upload files", icon: <Glyph>⌁</Glyph>, run: props.onAddFiles },
      { id: "action:folder", group: "actions", label: "Upload a folder as one dataset", icon: <Glyph>▣</Glyph>, keywords: "coco yolo imagefolder structure", run: props.onAddFolder },
      { id: "action:url", group: "actions", label: "Import from URL", icon: <Glyph>⌗</Glyph>, run: props.onImportFromUrl },
      { id: "action:kaggle", group: "actions", label: "Import from Kaggle", icon: <Glyph>K</Glyph>, run: props.onImportFromKaggle },
      { id: "action:cloud", group: "actions", label: "Import from a cloud bucket", icon: <Glyph>☁</Glyph>, keywords: "s3 gcs azure r2 minio wasabi backblaze object storage", run: props.onImportFromCloud },
      { id: "action:gdrive", group: "actions", label: "Import from Google Drive", icon: <Glyph>GD</Glyph>, keywords: "google sheets docs drive spreadsheet", run: () => props.onImportFromDrive("google") },
      { id: "action:onedrive", group: "actions", label: "Import from OneDrive", icon: <Glyph>OD</Glyph>, keywords: "microsoft office 365 sharepoint excel onedrive", run: () => props.onImportFromDrive("microsoft") },
      { id: "action:dropbox", group: "actions", label: "Import from Dropbox", icon: <Glyph>DX</Glyph>, keywords: "dropbox files folders", run: () => props.onImportFromDrive("dropbox") },
      { id: "action:record", group: "actions", label: "Record from a sensor…", icon: <Glyph accent>●</Glyph>, hint: "USB, Bluetooth, MQTT or simulator", keywords: "arduino esp32 serial usb iot sensor stream device record live bluetooth ble mqtt broker websocket binary", run: () => useRecorder.getState().openSetup() },
      { id: "action:imagelab", group: "actions", label: "Open Image Lab", icon: <Glyph>◩</Glyph>, hint: "edges, thresholds, camera", keywords: "opencv canny sobel edge detection camera webcam threshold blur", run: () => useLabs.getState().openImage() },
      { id: "screen:library", group: "screens", label: "Dataset library", icon: <Glyph>☰</Glyph>, hint: "home", run: props.onGoHome },
      { id: "screen:connections", group: "screens", label: "Connections", icon: <Glyph>⛁</Glyph>, keywords: "database postgres snowflake bigquery", run: props.onOpenConnections },
      { id: "screen:jobs", group: "screens", label: "Jobs", icon: <Glyph>⧗</Glyph>, keywords: "queue uploads progress", run: props.onOpenJobs },
      { id: "screen:model", group: "screens", label: "Data model (ERD)", icon: <Glyph>⧉</Glyph>, keywords: "relationships measures erd", run: props.onOpenModel },
      { id: "screen:storage", group: "screens", label: "Manage local storage", icon: <Glyph>◔</Glyph>, run: props.onManageStorage },
    );

    for (const id of datasetOrder) {
      const d = datasets[id];
      if (!d || d.deletedAt) continue;
      const version = versions[d.currentVersionId];
      if (d.tags?.includes(SENSOR_DATASET_TAG)) {
        list.push({ id: `signal:${id}`, group: "actions", label: `Open in Signal Lab: ${d.name}`, icon: <Glyph>∿</Glyph>, hint: "filter, spectrum, peaks", keywords: "fft filter spectrum sensor signal processing", scoped: id === currentDatasetId, run: () => useLabs.getState().openSignal(id) });
      }
      list.push({
        id: `dataset:${id}`,
        group: "datasets",
        label: d.name,
        keywords: (d.tags ?? []).join(" "),
        icon: <TypeBadge label={MODALITY_BADGE[modalityOf(d, version)]} size={26} tone="neutral" />,
        hint: isStructureManaged(version) ? "open structure" : isProfileable(d, version) ? "open profile" : "open",
        scoped: id === currentDatasetId,
        run: () => props.onOpenDataset(id),
      });
    }
    return list;
    // props callbacks are recreated by the parent on each render; the list only needs to follow data changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasets, datasetOrder, versions, currentDatasetId, transformOpen, projectId, enqueueJob, props.onOpenDataset]);

  const hasScope = items.some((i) => i.scoped);

  const groups = useMemo(() => {
    const q = query.trim();
    const matched: { item: PaletteItem; indices: number[]; score: number }[] = [];
    for (const item of items) {
      if (scoped && !item.scoped) continue;
      const byLabel = fuzzyMatch(item.label, q);
      const byKeyword = !byLabel && item.keywords ? fuzzyMatch(item.keywords, q) : null;
      if (!byLabel && !byKeyword) continue;
      matched.push({ item, indices: byLabel?.indices ?? [], score: byLabel ? byLabel.score : (byKeyword?.score ?? 0) - 30 });
    }
    const order: GroupId[] = transformOpen ? ["steps", "actions", "datasets", "screens"] : ["actions", "datasets", "screens", "steps"];
    return order
      .map((group) => {
        const inGroup = matched.filter((m) => m.item.group === group);
        if (q) inGroup.sort((a, b) => b.score - a.score);
        return { group, entries: inGroup.slice(0, GROUP_LIMIT[group]) };
      })
      .filter((g) => g.entries.length > 0);
  }, [items, query, scoped, transformOpen]);

  const flat = useMemo(() => groups.flatMap((g) => g.entries), [groups]);
  const safeIndex = flat.length === 0 ? 0 : Math.min(activeIndex, flat.length - 1);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${safeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [safeIndex]);

  const runEntry = (index: number) => {
    const entry = flat[index];
    if (!entry) return;
    close();
    entry.item.run();
  };

  let runningIndex = -1;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-background/50 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((i) => (flat.length === 0 ? 0 : (Math.min(i, flat.length - 1) + 1) % flat.length));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((i) => (flat.length === 0 ? 0 : (Math.min(i, flat.length - 1) - 1 + flat.length) % flat.length));
            } else if (e.key === "Enter") {
              e.preventDefault();
              runEntry(safeIndex);
            } else if (e.key === "Tab") {
              e.preventDefault();
              if (hasScope) {
                setScoped((s) => !s);
                setActiveIndex(0);
              }
            }
          }}
          className="fixed left-1/2 top-[max(64px,12vh)] z-50 w-[min(640px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-2xl border border-primary/30 bg-popover text-popover-foreground shadow-[0_40px_100px_hsl(0_0%_0%/0.5),0_0_60px_hsl(var(--primary)/0.12)] outline-none"
          style={{ backgroundImage: "linear-gradient(180deg, hsl(var(--primary) / 0.07), transparent 45%)" }}
        >
          <DialogPrimitive.Title className="sr-only">DataHub command palette</DialogPrimitive.Title>
          <div className="flex items-center gap-[11px] border-b border-border px-[18px] py-[15px]">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              placeholder={transformOpen ? "Add a step, open a dataset, run an action…" : "Search datasets, actions, screens…"}
              className="min-w-0 flex-1 bg-transparent font-mono text-sm text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground"
            />
            {scoped && <span className="rounded-full border border-primary/40 bg-primary/10 px-2 py-px font-mono text-[10px] text-primary">this screen</span>}
            <Kbd>esc</Kbd>
          </div>

          <div ref={listRef} className="flex max-h-[min(460px,60vh)] flex-col gap-px overflow-y-auto px-2 py-2.5">
            {flat.length === 0 && <div className="px-3 py-8 text-center text-[12.5px] text-muted-foreground">Nothing matches “{query}”.</div>}
            {groups.map(({ group, entries }) => (
              <div key={group} className="flex flex-col gap-px">
                <span className="px-3 pb-1 pt-2.5 font-mono text-[9.5px] uppercase tracking-[0.12em] text-muted-foreground/70 first:pt-1">{GROUP_LABEL[group]}</span>
                {entries.map(({ item, indices }) => {
                  runningIndex += 1;
                  const index = runningIndex;
                  const active = index === safeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-index={index}
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => runEntry(index)}
                      className={cn(
                        "flex items-center gap-[11px] rounded-[9px] border px-3 py-[9px] text-left",
                        active ? "border-primary/35 bg-primary/[0.12]" : "border-transparent",
                      )}
                    >
                      {item.icon}
                      <span className={cn("min-w-0 truncate text-[13.5px]", active ? "font-semibold text-foreground" : "text-foreground/85")}>
                        <Highlighted text={item.label} indices={indices} />
                      </span>
                      <span className="flex-1" />
                      {item.hint && <span className={cn("max-w-[45%] truncate font-mono text-[10.5px]", active ? "text-primary" : "text-muted-foreground/70")}>{active && item.group !== "steps" ? `↵ ${item.hint}` : item.hint}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="flex items-center gap-4 border-t border-border px-[18px] py-2.5 font-mono text-[10.5px] text-muted-foreground/70">
            <span>↑↓ navigate</span>
            <span>↵ run</span>
            <span className={cn(!hasScope && "opacity-40")}>⇥ {scoped ? "show everything" : "scope to current screen"}</span>
            <span className="flex-1" />
            <span>works on every DataHub screen · ⌘K</span>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
