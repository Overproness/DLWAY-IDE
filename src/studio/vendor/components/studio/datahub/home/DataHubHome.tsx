"use client";
import { askStudioAgent } from "@/components/studio/ai/events";

// DataHub's home screen — design artboards 1a / 2a (the library at the chosen "compact" density,
// dark + light), 16a (bulk actions, nested + smart collections, trash) and 16b (first run).
//
// Collections are Dataset.tags (a "/" in a name nests it under that prefix); smart collections
// are saved filters re-evaluated live (lib/dataHub/store/smartCollections.ts); Trash is the
// reversible soft delete, with "Delete forever" only reachable from inside it. Quality is the
// cached profile's non-missing share; Re-profile enqueues real profile jobs.
//
// 16a's Share is "Export bundle" here: datasets live in this browser, so sharing means a portable
// .dlway file (lib/dataHub/bundle) that any DLWAY project can import.

import { useCallback, useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react";
import { Check, ChevronDown, LayoutGrid, List, Loader2, MoreHorizontal, PanelLeftOpen, Search, X } from "lucide-react";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { ignoreMissingFilesFor } from "@/lib/dataHub/sourceWatch";
import { useJobStore } from "@/lib/jobs/jobStore";
import type { ProfileJobInput } from "@/lib/jobs/handlers/profile";
import { getCachedProfile } from "@/lib/dataHub/profile/profileStore";
import { useProfileCacheRevision } from "../useProfileCacheRevision";
import { getStorageEstimate, type StorageEstimate } from "@/lib/dataHub/quota";
import { checkKaggleUpdate, type KaggleUpdateStatus } from "@/lib/dataHub/kaggleSync";
import { driveAvailability } from "@/lib/cloudDrive/config";
import { PROVIDER_NAME } from "@/lib/cloudDrive/types";
import { useAccountStore } from "@/lib/account-store";
import type { Dataset, DatasetVersion } from "@/lib/dataHub/model/types";
import { ExportBundleDialog } from "../bundle/ExportBundleDialog";
import { ExportToBucketDialog } from "../bundle/ExportToBucketDialog";
import { CHROMIUM_NOTICE, canUseFolderAccess, findFile, getProjectFolder } from "@/lib/dataHub/bundle/projectFolder";
import { enqueueArchiveJob } from "@/lib/jobs/handlers/archive";
import {
  listSmartCollections,
  saveSmartCollection,
  deleteSmartCollection,
  matchesSmartCollectionFilter,
  type SmartCollectionDef,
} from "@/lib/dataHub/store/smartCollections";
import { SAMPLES, type SampleId } from "@/lib/dataHub/samples";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { PipelineUsageNotice, usePipelinesUsing } from "@/components/studio/pipelines/PipelineUsageNotice";
import { describeDependents, findPipelinesUsing } from "@/lib/pipelines/assets/dependents";
import { Callout, Dot, HubButton, Kbd, Pill, Tag, TypeBadge, hubSelectClass } from "../ui/hub";
import { useElementWidth } from "../../shell/PriorityBar";
import { formatBytes, formatRelativeTime } from "../ui/format";
import {
  MODALITY_BADGE,
  MODALITY_FILTERS,
  MODALITY_LABEL,
  ORIGIN_LABEL,
  isProfileable,
  isStructureManaged,
  modalityOf,
  qualityFromProfiles,
  shapeLabel,
  sizeHint,
  type Modality,
} from "../ui/datasetMeta";
import type { ProfileTab } from "../ProfileView";

type LibraryView =
  | { kind: "all" }
  | { kind: "origin"; origin: Dataset["origin"] }
  | { kind: "tag"; name: string }
  | { kind: "smart"; id: string }
  | { kind: "archived" }
  | { kind: "trash" };

type SortKey = "recent" | "name" | "size" | "quality";

// The list's columns by the width of the list itself (a container query), not the window. The name always keeps room to be read;
// as the list narrows it leaves out the type and the source (the badge before the name says the type), then the quality bar, and
// last the shape and the size, keeping the name and the status.
const TABLE_COLUMNS =
  "grid-cols-[34px_minmax(7rem,1fr)_minmax(4.5rem,auto)_30px] @md:grid-cols-[34px_minmax(7rem,2fr)_minmax(6.25rem,1fr)_minmax(3.75rem,.7fr)_minmax(4.5rem,.95fr)_30px] @2xl:grid-cols-[34px_minmax(0,2fr)_1fr_.7fr_1fr_.95fr_30px] @3xl:grid-cols-[34px_minmax(0,2fr)_.8fr_1fr_.7fr_1fr_.8fr_.95fr_30px]";

export interface DataHubHomeProps {
  onAddData: () => void;
  onUploadFiles: () => void;
  onImportKaggle: () => void;
  onImportUrl: () => void;
  onImportCloud: () => void;
  /** Opens the wizard on Google Drive or OneDrive. */
  onImportDrive: (provider: "google" | "microsoft" | "dropbox") => void;
  onOpenConnections: () => void;
  onOpenJobs: () => void;
  onOpenModel: () => void;
  onOpenStorage: () => void;
  onOpenCommandPalette: () => void;
  onOpenDataset: (datasetId: string) => void;
  onOpenProfile: (datasetId: string, tab?: ProfileTab) => void;
  onOpenStructure: (datasetId: string) => void;
  onOpenSchema: (datasetId: string) => void;
  onOpenTransform: (datasetId: string) => void;
  onReimportKaggle: () => void;
  onLoadSample: (sampleId: SampleId) => Promise<void>;
  /** Saved database connections, once loaded — null hides the sidebar count. */
  connectionCount: number | null;
}

export function DataHubHome(props: DataHubHomeProps) {
  const {
    onAddData,
    onOpenConnections,
    onOpenJobs,
    onOpenModel,
    onOpenStorage,
    onOpenCommandPalette,
    onOpenDataset,
    onOpenProfile,
    onOpenStructure,
    onOpenSchema,
    onOpenTransform,
    onReimportKaggle,
    connectionCount,
  } = props;

  const ready = useDatasetStore((s) => s.ready);
  const datasets = useDatasetStore((s) => s.datasets);
  const datasetOrder = useDatasetStore((s) => s.datasetOrder);
  const versions = useDatasetStore((s) => s.versions);
  const projectId = useDatasetStore((s) => s.projectId);
  const trashDatasets = useDatasetStore((s) => s.trashDatasets);
  const restoreDatasets = useDatasetStore((s) => s.restoreDatasets);
  const removeDatasets = useDatasetStore((s) => s.removeDatasets);
  const addDatasetsToCollection = useDatasetStore((s) => s.addDatasetsToCollection);
  const removeDatasetFromCollection = useDatasetStore((s) => s.removeDatasetFromCollection);
  const jobs = useJobStore((s) => s.jobs);
  const enqueueJob = useJobStore((s) => s.enqueue);
  const getValidToken = useAccountStore((s) => s.getValidToken);

  const [view, setView] = useState<LibraryView>({ kind: "all" });
  // The views and collections sit beside the library when the library keeps room to be read (520 px), and otherwise open over it.
  const [shellRef, shellWidth] = useElementWidth<HTMLDivElement>();
  const navDocked = shellWidth === 0 || shellWidth >= 222 + 520;
  const [navOpen, setNavOpen] = useState(false);
  const [modality, setModality] = useState<Modality | "all">("all");
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("recent");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [quality, setQuality] = useState<Record<string, number | null>>({});
  const [columnNames, setColumnNames] = useState<Record<string, string[]>>({});
  const profileCacheRevision = useProfileCacheRevision();
  const [estimate, setEstimate] = useState<StorageEstimate | null>(null);
  const [smartCollections, setSmartCollections] = useState<SmartCollectionDef[]>([]);
  const [kaggleUpdate, setKaggleUpdate] = useState<Record<string, KaggleUpdateStatus | "checking">>({});
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  // The pipelines that use what is about to be permanently deleted (its versions too: a step can be pinned to one).
  const versionIdsByDataset = useDatasetStore((s) => s.versionIdsByDataset);
  const idsAtRisk = useMemo(() => [...selected].flatMap((id) => [id, ...(versionIdsByDataset[id] ?? [])]), [selected, versionIdsByDataset]);
  const pipelinesUsingSelected = usePipelinesUsing(projectId, idsAtRisk, confirmDeleteOpen);
  const [exportIds, setExportIds] = useState<string[] | null>(null);
  const [bucketExportIds, setBucketExportIds] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteProgress, setDeleteProgress] = useState<{ done: number; total: number } | null>(null);
  const [draggedIds, setDraggedIds] = useState<string[] | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // Collections are tag membership, so a brand-new one has no datasets yet — kept here for the
  // session so it can be a drop target until something is dragged into it.
  const [pendingCollections, setPendingCollections] = useState<string[]>([]);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [loadingSample, setLoadingSample] = useState<SampleId | null>(null);

  useEffect(() => {
    void getStorageEstimate().then(setEstimate);
  }, [datasetOrder.length]);

  const refreshSmartCollections = useCallback(() => {
    if (!projectId) return;
    void listSmartCollections(projectId).then(setSmartCollections);
  }, [projectId]);

  useEffect(() => {
    refreshSmartCollections();
  }, [refreshSmartCollections]);

  const activeJobCount = useMemo(
    () => Object.values(jobs).filter((j) => j.projectId === projectId && (j.state === "running" || j.state === "queued")).length,
    [jobs, projectId],
  );

  const profilingIds = useMemo(() => {
    const ids = new Set<string>();
    for (const job of Object.values(jobs)) {
      if (job.kind !== "profile" || (job.state !== "queued" && job.state !== "running")) continue;
      const id = (job.input as Partial<ProfileJobInput> | undefined)?.datasetId;
      if (id) ids.add(id);
    }
    return ids;
  }, [jobs]);

  const finishedProfileJobs = useMemo(
    () => Object.values(jobs).filter((j) => j.kind === "profile" && (j.state === "done" || j.state === "failed")).length,
    [jobs],
  );

  // No cached profile → no score ("—"), never a guessed number.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        datasetOrder.map(async (id) => {
          const version = datasets[id] && versions[datasets[id].currentVersionId];
          if (!version?.primaryAssetPath) return [id, null, []] as const;
          const cached = await getCachedProfile(version.id, version.primaryAssetPath).catch(() => null);
          const asset = await useDatasetStore.getState().getAsset(version.treeId, version.primaryAssetPath).catch(() => null);
          const names = version.schema?.columns.map(c => c.name) ?? asset?.headers ?? asset?.schema?.columns.map(c => c.name) ?? cached?.profiles.map(p => p.header) ?? [];
          return [id, cached ? qualityFromProfiles(cached.profiles) : null, names] as const;
        }),
      );
      if (!cancelled) {
        setQuality(Object.fromEntries(entries.map(([id, score]) => [id, score])));
        setColumnNames(Object.fromEntries(entries.map(([id, , names]) => [id, [...names]])));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [datasetOrder, datasets, versions, finishedProfileJobs, profileCacheRevision]);

  const activeIds = useMemo(() => datasetOrder.filter((id) => datasets[id] && !datasets[id].deletedAt && !datasets[id].archivedAt), [datasetOrder, datasets]);
  const archivedIds = useMemo(() => datasetOrder.filter((id) => datasets[id] && !datasets[id].deletedAt && datasets[id].archivedAt), [datasetOrder, datasets]);
  const trashedIds = useMemo(() => datasetOrder.filter((id) => datasets[id]?.deletedAt), [datasetOrder, datasets]);

  const tagNames = useMemo(() => {
    const names = new Set<string>(pendingCollections);
    for (const id of activeIds) for (const t of datasets[id].tags ?? []) names.add(t);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [activeIds, datasets, pendingCollections]);

  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const id of activeIds) for (const t of datasets[id].tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    return counts;
  }, [activeIds, datasets]);

  const smartMatches = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const sc of smartCollections) map.set(sc.id, activeIds.filter((id) => matchesSmartCollectionFilter(datasets[id], sc.filter)));
    return map;
  }, [smartCollections, activeIds, datasets]);

  const collectionTree = useMemo(() => {
    const top: string[] = [];
    const groups = new Map<string, string[]>();
    for (const name of tagNames) {
      const slash = name.indexOf("/");
      if (slash === -1) top.push(name);
      else {
        const prefix = name.slice(0, slash);
        groups.set(prefix, [...(groups.get(prefix) ?? []), name]);
      }
    }
    return { top: top.filter((t) => !groups.has(t)), groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)) };
  }, [tagNames]);

  const originCount = useCallback((origin: Dataset["origin"]) => activeIds.filter((id) => datasets[id].origin === origin).length, [activeIds, datasets]);

  const rows = useMemo(() => {
    let ids = view.kind === "trash" ? trashedIds : view.kind === "archived" ? archivedIds : activeIds;
    if (view.kind === "origin") ids = ids.filter((id) => datasets[id].origin === view.origin);
    if (view.kind === "tag") ids = ids.filter((id) => datasets[id].tags?.includes(view.name));
    if (view.kind === "smart") {
      const matches = new Set(smartMatches.get(view.id) ?? []);
      ids = ids.filter((id) => matches.has(id));
    }
    let list = ids.map((id) => datasets[id]);
    if (modality !== "all") list = list.filter((d) => modalityOf(d, versions[d.currentVersionId]) === modality);
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((d) => {
        const version = versions[d.currentVersionId];
        const columns = columnNames[d.id] ?? [];
        return (
          d.name.toLowerCase().includes(q) ||
          (d.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
          columns.some((c) => c.toLowerCase().includes(q)) ||
          (version?.primaryAssetPath ?? "").toLowerCase().includes(q)
        );
      });
    }
    const sorted = [...list];
    if (view.kind === "trash") sorted.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
    else if (sortKey === "name") sorted.sort((a, b) => a.name.localeCompare(b.name));
    else if (sortKey === "size") sorted.sort((a, b) => (versions[b.currentVersionId]?.stats.totalBytes ?? 0) - (versions[a.currentVersionId]?.stats.totalBytes ?? 0));
    else if (sortKey === "quality") sorted.sort((a, b) => (quality[b.id] ?? -1) - (quality[a.id] ?? -1));
    else sorted.sort((a, b) => b.updatedAt - a.updatedAt);
    return sorted;
  }, [view, trashedIds, archivedIds, activeIds, datasets, versions, modality, search, sortKey, quality, smartMatches, columnNames]);

  const modalityCounts = useMemo(() => {
    const counts = new Map<Modality, number>();
    for (const id of view.kind === "trash" ? trashedIds : view.kind === "archived" ? archivedIds : activeIds) {
      const m = modalityOf(datasets[id], versions[datasets[id].currentVersionId]);
      counts.set(m, (counts.get(m) ?? 0) + 1);
    }
    return counts;
  }, [view, trashedIds, archivedIds, activeIds, datasets, versions]);

  const totalBytes = useMemo(
    () => activeIds.reduce((sum, id) => sum + (versions[datasets[id].currentVersionId]?.stats.totalBytes ?? 0), 0),
    [activeIds, datasets, versions],
  );
  const selectedBytes = useMemo(
    () => [...selected].reduce((sum, id) => sum + (datasets[id] ? (versions[datasets[id].currentVersionId]?.stats.totalBytes ?? 0) : 0), 0),
    [selected, datasets, versions],
  );

  const switchView = useCallback((next: LibraryView) => {
    setView(next);
    setSelected(new Set());
    setNavOpen(false);
  }, []);

  useEffect(() => {
    if (selected.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected.size]);

  const toggleSelected = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const allVisibleSelected = rows.length > 0 && rows.every((d) => selected.has(d.id));
  const toggleSelectAll = () => setSelected(allVisibleSelected ? new Set() : new Set(rows.map((d) => d.id)));

  const addToCollection = useCallback(
    async (ids: string[], name: string, moveFrom?: string) => {
      const trimmed = name.trim();
      if (!trimmed || ids.length === 0) return;
      await addDatasetsToCollection(ids, trimmed);
      if (moveFrom && moveFrom !== trimmed) for (const id of ids) await removeDatasetFromCollection(id, moveFrom);
      setPendingCollections((prev) => prev.filter((p) => p !== trimmed));
    },
    [addDatasetsToCollection, removeDatasetFromCollection],
  );

  const reprofile = useCallback(
    (ids: string[]) => {
      if (!projectId) return;
      for (const id of ids) {
        const dataset = datasets[id];
        const version = dataset && versions[dataset.currentVersionId];
        if (!dataset || !version?.primaryAssetPath || !isProfileable(dataset, version) || profilingIds.has(id)) continue;
        enqueueJob({
          projectId,
          kind: "profile",
          title: `Profile ${dataset.name}`,
          input: { datasetId: id, versionId: version.id, treeId: version.treeId, assetPath: version.primaryAssetPath } satisfies ProfileJobInput,
        });
      }
    },
    [projectId, datasets, versions, profilingIds, enqueueJob],
  );

  const checkKaggle = useCallback(
    async (dataset: Dataset) => {
      const ref = versions[dataset.currentVersionId]?.kaggleRef;
      if (!ref) return;
      setKaggleUpdate((prev) => ({ ...prev, [dataset.id]: "checking" }));
      const token = await getValidToken();
      const status: KaggleUpdateStatus = token ? await checkKaggleUpdate(ref, token) : { state: "unknown", reason: "Sign in to check Kaggle for updates." };
      setKaggleUpdate((prev) => ({ ...prev, [dataset.id]: status }));
    },
    [versions, getValidToken],
  );

  const { toast } = useToast();
  const trashIds = useCallback(
    async (ids: string[]) => {
      // Trashing hides a dataset from every pipeline that uses it, so say which, once, rather than ask first.
      const versionsOf = useDatasetStore.getState().versionIdsByDataset;
      const used = projectId ? await findPipelinesUsing(projectId, ids.flatMap((id) => [id, ...(versionsOf[id] ?? [])])).catch(() => []) : [];
      // All at once: one write and one redraw, not one for each of hundreds.
      await trashDatasets(ids);
      const gone = new Set(ids);
      setSelected((prev) => new Set([...prev].filter((id) => !gone.has(id))));
      if (used.length > 0) toast({ title: "Pipelines use this dataset", description: describeDependents(used, { trashed: true }) });
    },
    [trashDatasets, projectId, toast],
  );

  const [archiveError, setArchiveError] = useState<string | null>(null);
  const setDatasetArchiveState = useDatasetStore((s) => s.setArchiveState);

  /** Hides datasets from the library — the cheap, all-browsers part of Archive. */
  const archiveIds = useCallback(
    async (ids: string[]) => {
      for (const id of ids) if (datasets[id] && !datasets[id].archivedAt) await setDatasetArchiveState(id, { archivedAt: Date.now() });
      setSelected((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
    },
    [datasets, setDatasetArchiveState],
  );

  const unarchiveIds = useCallback(
    async (ids: string[]) => {
      for (const id of ids) if (datasets[id] && !datasets[id].archive) await setDatasetArchiveState(id, null);
      setSelected((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
    },
    [datasets, setDatasetArchiveState],
  );

  // Both run inside the click: folder permission and file pickers need the user gesture.
  const moveFilesToDisk = async (ids: string[]) => {
    setArchiveError(null);
    if (!projectId) return;
    try {
      const folder = await getProjectFolder(projectId, { prompt: true });
      if (!folder) return setArchiveError("DLWAY needs access to the project folder to move files there.");
      for (const id of ids) {
        const d = datasets[id];
        if (!d || d.archive) continue;
        if (!d.archivedAt) await setDatasetArchiveState(id, { archivedAt: Date.now() });
        enqueueArchiveJob(projectId, { action: "offload", datasetId: id, datasetName: d.name }, folder);
      }
      setSelected(new Set());
      onOpenJobs();
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : String(err));
    }
  };

  const restoreFiles = async (ids: string[]) => {
    setArchiveError(null);
    if (!projectId) return;
    try {
      const folder = await getProjectFolder(projectId, { prompt: true });
      if (!folder) return setArchiveError("DLWAY needs access to the project folder to restore archived files.");
      for (const id of ids) {
        const d = datasets[id];
        if (!d?.archive) continue;
        let file: File | undefined;
        if (!(await findFile(folder, d.archive.bundlePath))) {
          const picker = (window as Window & { showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]> }).showOpenFilePicker;
          if (!picker) return setArchiveError(`${d.name}'s archive isn't at ${d.archive.bundlePath}.`);
          try {
            const [handle] = await picker({ types: [{ description: `Archive of ${d.name}`, accept: { "application/zip": [".dlway"] } }] });
            file = await handle.getFile();
          } catch {
            return setArchiveError(`${d.name}'s archive isn't at ${d.archive.bundlePath}. Pick the .dlway file to restore it.`);
          }
        }
        enqueueArchiveJob(projectId, { action: "restore", datasetId: id, datasetName: d.name }, folder, file);
      }
      setSelected(new Set());
      onOpenJobs();
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : String(err));
    }
  };

  const restoreIds = useCallback(
    async (ids: string[]) => {
      // Put back on purpose, so they aren't trashed again for the same missing file this session.
      for (const id of ids) ignoreMissingFilesFor(id);
      await restoreDatasets(ids);
      const back = new Set(ids);
      setSelected((prev) => new Set([...prev].filter((id) => !back.has(id))));
    },
    [restoreDatasets],
  );

  const deleteForever = useCallback(async () => {
    setDeleting(true);
    setDeleteProgress(null);
    let lastShown = 0;
    try {
      await removeDatasets([...selected], {
        // A count a few times a second is enough, and keeps the progress itself from being what redraws the page.
        onProgress: (done, total) => {
          const now = Date.now();
          if (now - lastShown < 250 && done < total) return;
          lastShown = now;
          setDeleteProgress({ done, total });
        },
      });
      setSelected(new Set());
    } finally {
      setDeleting(false);
      setDeleteProgress(null);
      setConfirmDeleteOpen(false);
    }
  }, [selected, removeDatasets]);

  // ── Drag rows onto a collection ──
  const startRowDrag = (id: string) => (e: DragEvent) => {
    const ids = selected.has(id) ? [...selected] : [id];
    setDraggedIds(ids);
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("text/plain", ids.join(","));
  };
  const collectionDropProps = (name: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!draggedIds) return;
      e.preventDefault();
      setDropTarget(name);
    },
    onDragLeave: () => setDropTarget((t) => (t === name ? null : t)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      if (draggedIds) void addToCollection(draggedIds, name);
      setDraggedIds(null);
      setDropTarget(null);
    },
  });

  const handleSample = async (id: SampleId) => {
    setLoadingSample(id);
    try {
      await props.onLoadSample(id);
    } finally {
      setLoadingSample(null);
    }
  };

  if (!ready) {
    return (
      <div className="hub-surface flex h-full flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading datasets…
      </div>
    );
  }

  if (activeIds.length === 0 && archivedIds.length === 0 && view.kind !== "trash") {
    return <FirstRun {...props} trashedCount={trashedIds.length} onViewTrash={() => switchView({ kind: "trash" })} loadingSample={loadingSample} onSample={handleSample} />;
  }

  const viewTitle =
    view.kind === "trash"
      ? "Trash"
      : view.kind === "tag"
        ? view.name
        : view.kind === "smart"
          ? (smartCollections.find((s) => s.id === view.id)?.name ?? "Smart collection")
          : view.kind === "archived"
            ? "Archived"
            : view.kind === "origin"
            ? view.origin === "kaggle_import"
              ? "Kaggle"
              : view.origin === "huggingface"
                ? "Hugging Face"
                : view.origin === "cloud_storage"
                  ? "Cloud buckets"
                  : view.origin === "cloud_drive"
                    ? "Cloud drives"
                    : "Uploads"
            : "DataHub";
  const inTrash = view.kind === "trash";
  const inArchived = view.kind === "archived";
  const folderAccess = canUseFolderAccess();
  const offloadedBytes = archivedIds.reduce((sum, id) => sum + (datasets[id].archive?.bytes ?? 0), 0);
  const selectedIds = [...selected];

  return (
    <div className="hub-surface flex h-full min-h-0 flex-1 flex-col text-foreground">
      {selected.size > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-primary/30 bg-gradient-to-r from-primary/10 to-accent/5 px-4 py-[9px]">
          <span className="font-mono text-[11.5px] font-semibold text-primary">{selected.size} selected</span>
          <span className="text-[11.5px] text-muted-foreground">· {formatBytes(selectedBytes)}</span>
          <span className="mx-1 h-4 w-px bg-primary/25" />
          {inTrash ? (
            <>
              <HubButton variant="outline" size="sm" onClick={() => void restoreIds(selectedIds)}>
                Restore
              </HubButton>
              <HubButton variant="danger" size="sm" onClick={() => setConfirmDeleteOpen(true)}>
                Delete forever
              </HubButton>
            </>
          ) : inArchived ? (
            <>
              <HubButton variant="outline" size="sm" disabled={!selectedIds.some((id) => datasets[id] && !datasets[id].archive)} title="Show in the library again" onClick={() => void unarchiveIds(selectedIds)}>
                Unarchive
              </HubButton>
              <HubButton
                variant="outline"
                size="sm"
                disabled={!folderAccess || !selectedIds.some((id) => datasets[id] && !datasets[id].archive)}
                title={folderAccess ? "Move their files from browser storage into the project folder" : CHROMIUM_NOTICE}
                onClick={() => void moveFilesToDisk(selectedIds)}
              >
                Move files to disk
              </HubButton>
              <HubButton
                variant="outline"
                size="sm"
                disabled={!folderAccess || !selectedIds.some((id) => datasets[id]?.archive)}
                title={folderAccess ? "Bring their files back into browser storage" : CHROMIUM_NOTICE}
                onClick={() => void restoreFiles(selectedIds)}
              >
                Restore files
              </HubButton>
            </>
          ) : (
            <>
              <CollectionMenu label="Tag" collections={tagNames} onPick={(name) => void addToCollection(selectedIds, name)} />
              <CollectionMenu
                label="Move to collection"
                collections={tagNames}
                onPick={(name) => void addToCollection(selectedIds, name, view.kind === "tag" ? view.name : undefined)}
              />
              <HubButton variant="outline" size="sm" title="Save the selected datasets as a .dlway file anyone can import" onClick={() => setExportIds(selectedIds)}>
                Export bundle
              </HubButton>
              <HubButton variant="outline" size="sm" title="Write the selected datasets to a folder of a cloud bucket, from this browser" onClick={() => setBucketExportIds(selectedIds)}>
                To a bucket…
              </HubButton>
              <HubButton
                variant="outline"
                size="sm"
                disabled={!selectedIds.some((id) => datasets[id] && isProfileable(datasets[id], versions[datasets[id].currentVersionId]))}
                title="Re-run profiling for the selected tabular datasets"
                onClick={() => reprofile(selectedIds)}
              >
                Re-profile
              </HubButton>
              <HubButton variant="outline" size="sm" title="Keep these, but out of the library. Their files can then move to disk." onClick={() => void archiveIds(selectedIds)}>
                Archive
              </HubButton>
              <HubButton variant="danger" size="sm" onClick={() => void trashIds(selectedIds)}>
                Delete
              </HubButton>
            </>
          )}
          <div className="flex-1" />
          <button type="button" onClick={() => setSelected(new Set())} className="text-[11.5px] text-muted-foreground hover:text-foreground">
            esc to clear ✕
          </button>
        </div>
      )}

      <div ref={shellRef} className="relative flex min-h-0 flex-1 items-stretch">
        {!navDocked && navOpen && <button type="button" aria-label="Close the views" onClick={() => setNavOpen(false)} className="absolute inset-0 z-20 cursor-default bg-background/40" />}
        {/* ── Sidebar ── */}
        <aside
          className={cn(
            "flex w-[222px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border/70 px-2.5 py-3",
            !navDocked && (navOpen ? "absolute inset-y-0 left-0 z-30 bg-background shadow-[12px_0_32px_-12px_rgba(0,0,0,0.45)]" : "hidden"),
          )}
        >
          <NavHeading>DataHub</NavHeading>
          <NavItem active={view.kind === "all"} count={activeIds.length} emphasized onClick={() => switchView({ kind: "all" })}>
            All datasets
          </NavItem>
          <NavItem active={view.kind === "origin" && view.origin === "data_hub"} count={originCount("data_hub")} onClick={() => switchView({ kind: "origin", origin: "data_hub" })}>
            Uploads
          </NavItem>
          <NavItem
            active={view.kind === "origin" && view.origin === "kaggle_import"}
            count={originCount("kaggle_import")}
            onClick={() => switchView({ kind: "origin", origin: "kaggle_import" })}
          >
            Kaggle
          </NavItem>
          {originCount("huggingface") > 0 && (
            <NavItem
              active={view.kind === "origin" && view.origin === "huggingface"}
              count={originCount("huggingface")}
              onClick={() => switchView({ kind: "origin", origin: "huggingface" })}
            >
              Hugging Face
            </NavItem>
          )}
          {originCount("cloud_storage") > 0 && (
            <NavItem
              active={view.kind === "origin" && view.origin === "cloud_storage"}
              count={originCount("cloud_storage")}
              onClick={() => switchView({ kind: "origin", origin: "cloud_storage" })}
            >
              Cloud buckets
            </NavItem>
          )}
          {originCount("cloud_drive") > 0 && (
            <NavItem
              active={view.kind === "origin" && view.origin === "cloud_drive"}
              count={originCount("cloud_drive")}
              onClick={() => switchView({ kind: "origin", origin: "cloud_drive" })}
            >
              Cloud drives
            </NavItem>
          )}
          <NavItem count={connectionCount ?? undefined} onClick={onOpenConnections}>
            Connections
          </NavItem>
          <NavItem count={activeJobCount || undefined} onClick={onOpenJobs}>
            Jobs
          </NavItem>

          <NavHeading right="drag rows in">Collections</NavHeading>
          {collectionTree.groups.map(([prefix, children]) => {
            const collapsed = collapsedGroups.has(prefix);
            return (
              <div key={prefix} className="flex flex-col gap-0.5">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGroups((prev) => {
                      const next = new Set(prev);
                      if (next.has(prefix)) next.delete(prefix);
                      else next.add(prefix);
                      return next;
                    })
                  }
                  className="rounded-[7px] px-2.5 py-[5px] text-left text-[12.5px] text-muted-foreground hover:text-foreground"
                >
                  {collapsed ? "▸" : "▾"} {prefix}
                </button>
                {!collapsed &&
                  children.map((name) => (
                    <NavItem
                      key={name}
                      indent
                      active={view.kind === "tag" && view.name === name}
                      count={tagCounts.get(name) ?? 0}
                      dropActive={dropTarget === name}
                      onClick={() => switchView({ kind: "tag", name })}
                      {...collectionDropProps(name)}
                    >
                      {name.slice(prefix.length + 1)}
                    </NavItem>
                  ))}
              </div>
            );
          })}
          {collectionTree.top.map((name) => (
            <NavItem
              key={name}
              active={view.kind === "tag" && view.name === name}
              count={tagCounts.get(name) ?? 0}
              dropActive={dropTarget === name}
              onClick={() => switchView({ kind: "tag", name })}
              {...collectionDropProps(name)}
            >
              {name}
            </NavItem>
          ))}
          <NewCollectionButton
            selectedCount={selected.size}
            onCreate={(name) => {
              if (selected.size > 0) void addToCollection(selectedIds, name);
              else setPendingCollections((prev) => (prev.includes(name) || tagNames.includes(name) ? prev : [...prev, name]));
            }}
          />

          <NavHeading>Smart collections</NavHeading>
          {smartCollections.map((sc) => (
            <NavItem
              key={sc.id}
              active={view.kind === "smart" && view.id === sc.id}
              count={smartMatches.get(sc.id)?.length ?? 0}
              icon={<span className="text-[11px] text-hub-warn">◆</span>}
              onClick={() => switchView({ kind: "smart", id: sc.id })}
              onRemove={() => {
                if (!projectId) return;
                void deleteSmartCollection(projectId, sc.id).then(() => {
                  refreshSmartCollections();
                  if (view.kind === "smart" && view.id === sc.id) switchView({ kind: "all" });
                });
              }}
            >
              {sc.name}
            </NavItem>
          ))}
          <NewSmartCollectionButton
            onCreate={(def) => {
              if (!projectId) return;
              void saveSmartCollection(projectId, { id: crypto.randomUUID(), createdAt: Date.now(), ...def }).then(refreshSmartCollections);
            }}
          />

          <div className="flex-1" />
          {archivedIds.length > 0 && (
            <button
              type="button"
              onClick={() => switchView({ kind: "archived" })}
              className={cn("mt-3 flex items-center gap-2 border-t border-border/60 px-2.5 pb-1 pt-2.5 text-[12.5px]", inArchived ? "font-semibold text-primary" : "text-muted-foreground hover:text-foreground")}
            >
              ⌂ Archived
              <span className="flex-1" />
              <span className="font-mono text-[10px] text-muted-foreground">{archivedIds.length}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => switchView({ kind: "trash" })}
            className={cn(
              "mt-3 flex items-center gap-2 border-t border-border/60 px-2.5 pb-1 pt-2.5 text-[12.5px]",
              inTrash ? "font-semibold text-primary" : "text-muted-foreground hover:text-foreground",
            )}
          >
           Trash
            <span className="flex-1" />
            {trashedIds.length > 0 && <span className="font-mono text-[10px] text-muted-foreground">{trashedIds.length}</span>}
          </button>
          <button type="button" onClick={onOpenStorage} className="flex flex-col gap-1.5 rounded-lg px-2.5 pb-1 pt-2.5 text-left hover:bg-foreground/[0.03]" title="Manage local storage">
            <span className="flex justify-between font-mono text-[10px] text-muted-foreground">
              <span>storage</span>
              <span>{estimate ? `${formatBytes(estimate.usageBytes)} / ${formatBytes(estimate.quotaBytes)}` : "-"}</span>
            </span>
            <span className="h-1 overflow-hidden rounded-full bg-foreground/[0.08]">
              <span className="hub-gradient block h-full rounded-full" style={{ width: `${Math.min(100, estimate?.usagePercent ?? 0)}%` }} />
            </span>
          </button>
        </aside>

        {/* ── Library ── */}
        <main className="flex min-w-0 flex-1 flex-col gap-3 px-[18px] py-4">
          <div className="flex flex-wrap items-center gap-3">
            {!navDocked && (
              <button
                type="button"
                onClick={() => setNavOpen((open) => !open)}
                aria-expanded={navOpen}
                aria-label="Views and collections"
                title="Views and collections"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-border bg-foreground/[0.04] text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
              >
                <PanelLeftOpen aria-hidden className="h-4 w-4" />
              </button>
            )}
            <span className="font-display text-xl font-semibold">{viewTitle}</span>
            <span className="text-xs text-muted-foreground">
              {inTrash
                ? `${trashedIds.length} dataset${trashedIds.length === 1 ? "" : "s"} · restore or delete forever`
                : inArchived
                  ? `${archivedIds.length} dataset${archivedIds.length === 1 ? "" : "s"}${offloadedBytes > 0 ? ` · ${formatBytes(offloadedBytes)} on disk` : ""}`
                : `${rows.length === activeIds.length ? activeIds.length : `${rows.length} of ${activeIds.length}`} dataset${activeIds.length === 1 ? "" : "s"} · ${formatBytes(totalBytes)}`}
            </span>
            <div className="flex-1" />
            <label className="flex w-[min(280px,100%)] items-center gap-2 rounded-lg border border-border bg-foreground/[0.04] px-2.5 py-[5px]">
              <Search className="h-3 w-3 shrink-0 text-muted-foreground" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search names, tags, columns…"
                className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
              />
              <button type="button" onClick={onOpenCommandPalette} title="Command palette">
                <Kbd>⌘K</Kbd>
              </button>
            </label>
            {activeJobCount > 0 && (
              <button type="button" onClick={onOpenJobs} className="flex items-center gap-1.5 rounded-lg border border-border bg-foreground/[0.04] px-2.5 py-1 font-mono text-[11px] text-muted-foreground hover:text-foreground">
                <Dot tone="warn" /> {activeJobCount} job{activeJobCount === 1 ? "" : "s"}
              </button>
            )}
            <HubButton variant="ghost" size="md" onClick={onOpenModel} className="px-[13px] py-1.5 text-[12.5px]" title="Model relationships across your datasets">
              ⧉ Model
            </HubButton>
            <HubButton variant="gradient" size="md" onClick={onAddData} className="px-3.5 py-1.5 text-[12.5px]">
              ＋ Add data
            </HubButton>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Pill active={modality === "all"} onClick={() => setModality("all")}>
              All
            </Pill>
            {MODALITY_FILTERS.map((m) => (
              <Pill key={m.id} active={modality === m.id} onClick={() => setModality(m.id)} className={cn(!modalityCounts.get(m.id) && modality !== m.id && "opacity-60")}>
                {m.label}
              </Pill>
            ))}
            {view.kind !== "all" && !inTrash && !inArchived && (
              <Pill active onClick={() => switchView({ kind: "all" })} title="Clear this filter">
                {view.kind === "tag" ? `collection: ${view.name}` : view.kind === "smart" ? `smart: ${viewTitle}` : `source: ${viewTitle.toLowerCase()}`} ✕
              </Pill>
            )}
            <div className="flex-1" />
            <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
              view:
              <button type="button" onClick={() => setLayout("list")} className={cn("flex items-center gap-1 px-1", layout === "list" ? "font-semibold text-foreground" : "hover:text-foreground")}>
                <List className="h-3 w-3" /> list
              </button>
              |
              <button type="button" onClick={() => setLayout("grid")} className={cn("flex items-center gap-1 px-1", layout === "grid" ? "font-semibold text-foreground" : "hover:text-foreground")}>
                <LayoutGrid className="h-3 w-3" /> grid
              </button>
            </span>
            {!inTrash && (
              <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)} className={cn(hubSelectClass, "bg-transparent text-[11px] text-muted-foreground")}>
                <option value="recent">sort: recent</option>
                <option value="name">sort: name</option>
                <option value="size">sort: size</option>
                <option value="quality">sort: quality</option>
              </select>
            )}
          </div>

          {inArchived && !folderAccess && <Callout tone="warn">{CHROMIUM_NOTICE} To use every DataHub feature, open DLWAY in a Chromium-based browser.</Callout>}
          {archiveError && (
            <Callout
              tone="danger"
              actions={
                <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => setArchiveError(null)}>
                  dismiss
                </HubButton>
              }
            >
              {archiveError}
            </Callout>
          )}
          {rows.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-[11px] border border-dashed border-border text-xs text-muted-foreground">
              {inTrash ? (trashedIds.length === 0 ? "Trash is empty." : "No trashed datasets match.") : inArchived ? "No archived datasets match." : "No datasets match these filters."}
            </div>
          ) : layout === "grid" ? (
            <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(236px,1fr))] gap-3 overflow-y-auto pb-2">
              {rows.map((d) => (
                <DatasetCard
                  key={d.id}
                  dataset={d}
                  version={versions[d.currentVersionId]}
                  quality={quality[d.id]}
                  selected={selected.has(d.id)}
                  onToggle={() => toggleSelected(d.id)}
                  onOpen={() => !inTrash && onOpenDataset(d.id)}
                  onDragStart={startRowDrag(d.id)}
                  onDragEnd={() => setDraggedIds(null)}
                />
              ))}
            </div>
          ) : (
            <div className="@container min-h-0 flex-1 overflow-auto rounded-[11px] border border-border bg-card/55">
              <div className={cn("sticky top-0 z-10 grid items-center gap-2.5 border-b border-border bg-card px-3 py-[7px] font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground", TABLE_COLUMNS)}>
                <Checkbox checked={allVisibleSelected} onChange={toggleSelectAll} label="Select all" />
                <span>name</span>
                <span className="hidden @3xl:block">type</span>
                <span className="hidden truncate @md:block">rows / files</span>
                <span className="hidden @md:block">size</span>
                <span className="hidden @2xl:block">quality</span>
                <span className="hidden @3xl:block">source</span>
                <span>status</span>
                <span />
              </div>
              {rows.map((d) => {
                const version = versions[d.currentVersionId];
                const m = modalityOf(d, version);
                const q = quality[d.id];
                const isSelected = selected.has(d.id);
                const kaggle = kaggleUpdate[d.id];
                return (
                  <div
                    key={d.id}
                    draggable={!inTrash}
                    onDragStart={startRowDrag(d.id)}
                    onDragEnd={() => setDraggedIds(null)}
                    onClick={() => (d.archive ? toggleSelected(d.id) : !inTrash && onOpenDataset(d.id))}
                    className={cn(
                      "grid items-center gap-2.5 border-b border-border/55 px-3 py-1.5 text-[12.5px] last:border-b-0",
                      TABLE_COLUMNS,
                      !inTrash && "cursor-pointer",
                      isSelected ? "bg-primary/[0.07]" : "hover:bg-foreground/[0.03]",
                    )}
                  >
                    <Checkbox checked={isSelected} onChange={() => toggleSelected(d.id)} label={`Select ${d.name}`} />
                    <span className="flex min-w-0 items-center gap-2">
                      <TypeBadge label={MODALITY_BADGE[m]} tone={m === "images" || m === "audio" ? "magenta" : "accent"} />
                      <span className="truncate font-semibold" title={d.name}>
                        {d.name}
                      </span>
                      {(d.tags ?? []).slice(0, 2).map((t) => (
                        <span key={t} className="hidden shrink-0 rounded-full bg-foreground/[0.05] px-1.5 text-[9.5px] text-muted-foreground xl:inline">
                          {t}
                        </span>
                      ))}
                    </span>
                    <span className="hidden text-xs text-muted-foreground @3xl:block">{MODALITY_LABEL[m]}</span>
                    <span className="hidden truncate whitespace-nowrap font-mono text-[11.5px] text-foreground/75 @md:block" title={shapeLabel(version)}>{shapeLabel(version)}</span>
                    <span className="hidden truncate whitespace-nowrap font-mono text-[11.5px] text-foreground/75 @md:block" title={sizeHint(version)}>{formatBytes(version?.stats.totalBytes ?? 0)}</span>
                    <span className="hidden items-center gap-[7px] @2xl:flex" onClick={(e) => e.stopPropagation()}>
                      {q != null ? (
                        <button type="button" onClick={() => onOpenProfile(d.id)} className="flex items-center gap-[7px] hover:opacity-80" title="Open profile">
                          <span className="inline-block h-1 w-[42px] overflow-hidden rounded-full bg-foreground/[0.08]">
                            <span className={cn("block h-full rounded-full", q >= 70 ? "bg-hub-success" : "bg-hub-warn")} style={{ width: `${q}%` }} />
                          </span>
                          <span className="font-mono text-[11px] text-foreground/75">{q}</span>
                        </button>
                      ) : profilingIds.has(d.id) ? (
                        <span className="font-mono text-[11px] text-muted-foreground">profiling…</span>
                      ) : isProfileable(d, version) && !inTrash ? (
                        <button type="button" onClick={() => reprofile([d.id])} className="text-[11px] text-primary/80 hover:text-primary hover:underline">
                          Profile
                        </button>
                      ) : (
                        <span className="font-mono text-[11px] text-muted-foreground/60">-</span>
                      )}
                    </span>
                    <span className="hidden min-w-0 items-center gap-1 @3xl:flex">
                      <Tag tone={d.origin === "kaggle_import" ? "magenta" : "neutral"}>{ORIGIN_LABEL[d.origin]}</Tag>
                      {kaggle && kaggle !== "checking" && kaggle.state === "update-available" && (
                        <Tag tone="warn" title={kaggle.reason}>
                          Update
                        </Tag>
                      )}
                    </span>
                    <span className="flex min-w-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                      {inTrash ? (
                        d.deletedReason ? (
                          // Put here by Studio, not the person: say why, in a tag that fits the column.
                          <Tag tone="warn" title={`${DELETED_REASON_HINT[d.deletedReason]} (trashed ${formatRelativeTime(d.deletedAt)})`}>
                            {DELETED_REASON_LABEL[d.deletedReason]}
                          </Tag>
                        ) : (
                          <span className="text-[11.5px] text-muted-foreground">trashed {formatRelativeTime(d.deletedAt)}</span>
                        )
                      ) : d.archive ? (
                        <span className="truncate text-[11.5px] text-muted-foreground" title={`${d.archive.bundlePath} · freed ${formatBytes(d.archive.freedBytes)} of browser storage`}>
                          on disk · {formatBytes(d.archive.bytes)}
                        </span>
                      ) : d.archivedAt ? (
                        <span className="text-[11.5px] text-muted-foreground">archived {formatRelativeTime(d.archivedAt)}</span>
                      ) : (
                        <DatasetStatus version={version} profiling={profilingIds.has(d.id)} onRetry={onOpenJobs} />
                      )}
                    </span>
                    <span onClick={(e) => e.stopPropagation()} className="flex justify-center">
                      <RowMenu
                        dataset={d}
                        version={version}
                        inTrash={inTrash}
                        collections={tagNames}
                        kaggleStatus={kaggle}
                        onOpen={() => onOpenDataset(d.id)}
                        onProfile={(tab) => onOpenProfile(d.id, tab)}
                        onStructure={() => onOpenStructure(d.id)}
                        onSchema={() => onOpenSchema(d.id)}
                        onTransform={() => onOpenTransform(d.id)}
                        onAddToCollection={(name) => void addToCollection([d.id], name)}
                        onRemoveFromCollection={(name) => void removeDatasetFromCollection(d.id, name)}
                        onCheckKaggle={() => void checkKaggle(d)}
                        onReimportKaggle={onReimportKaggle}
                        onTrash={() => void trashIds([d.id])}
                        onRestore={() => void restoreIds([d.id])}
                        onDeleteForever={() => {
                          setSelected(new Set([d.id]));
                          setConfirmDeleteOpen(true);
                        }}
                      />
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <span className="flex items-center gap-2 text-[11.5px] text-muted-foreground/80">
            <span className="text-primary">◈</span>
            {inTrash
              ? "Trashed datasets keep every version until deleted forever."
              : inArchived
                ? "Archived datasets stay listed and searchable. Moving their files to disk frees browser storage; restoring brings them back."
              : "Search matches dataset names, tags, file names and column names. Drag rows onto a collection to file them."}
          </span>
        </main>
      </div>

      {projectId && exportIds && <ExportBundleDialog projectId={projectId} datasetIds={exportIds} open onClose={() => setExportIds(null)} onStarted={onOpenJobs} />}
      {projectId && bucketExportIds && <ExportToBucketDialog projectId={projectId} datasetIds={bucketExportIds} open onClose={() => setBucketExportIds(null)} onStarted={onOpenJobs} />}
      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Permanently delete {selected.size} dataset{selected.size === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Every version is removed and there is no undo. Anything still referencing {selected.size === 1 ? "it" : "them"} (PrepFlow, models) will break.
              <PipelineUsageNotice dependents={pipelinesUsingSelected} />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} onClick={() => void deleteForever()} className={buttonVariants({ variant: "destructive" })}>
              {deleting ? (deleteProgress && deleteProgress.total > 1 ? `Deleting ${deleteProgress.done.toLocaleString()} of ${deleteProgress.total.toLocaleString()}…` : "Deleting…") : "Delete permanently"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ─── First run (16b) ────────────────────────────────────────────────────────

function FirstRun({
  onUploadFiles,
  onImportKaggle,
  onImportUrl,
  onImportCloud,
  onImportDrive,
  onOpenConnections,
  onAddData,
  trashedCount,
  onViewTrash,
  loadingSample,
  onSample,
}: DataHubHomeProps & { trashedCount: number; onViewTrash: () => void; loadingSample: SampleId | null; onSample: (id: SampleId) => void }) {
  return (
    <div className="hub-spotlight flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-10 py-8 text-foreground">
      <div className="grid h-16 w-16 place-items-center rounded-[18px] border border-primary/35 bg-gradient-to-br from-primary/20 to-accent/10 text-[26px] shadow-[0_0_50px_hsl(var(--primary)/0.25)]">
        ⬡
      </div>
      <h1 className="mt-[22px] font-display text-[30px] font-bold tracking-[-0.01em]">Attach your first dataset</h1>
      <p className="mt-2 text-[13.5px] text-muted-foreground">Drop files or folders anywhere on this page, zip and tar unpack themselves.</p>
      <div className="mt-[26px] flex flex-wrap justify-center gap-2">
        <HubButton variant="gradient" size="lg" onClick={onUploadFiles} className="px-[18px] shadow-[0_8px_26px_hsl(var(--primary)/0.35)]">
          ⌁ Upload files
        </HubButton>
        <HubButton variant="ghost" size="lg" onClick={onImportKaggle}>
          Kaggle
        </HubButton>
        <HubButton variant="ghost" size="lg" onClick={onAddData} title="Import through the Add data wizard">
          Hugging Face
        </HubButton>
        <HubButton variant="ghost" size="lg" onClick={onImportUrl}>
          From URL
        </HubButton>
        <HubButton variant="ghost" size="lg" onClick={onImportCloud} title="Amazon S3 or any S3-compatible bucket: your browser reads it directly">
          Cloud bucket
        </HubButton>
        {(["google", "microsoft", "dropbox"] as const).map((provider) => {
          const availability = driveAvailability(provider);
          return (
            <HubButton key={provider} variant="ghost" size="lg" disabled={!availability.ok} onClick={() => onImportDrive(provider)} title={availability.ok ? `Choose files from your ${PROVIDER_NAME[provider]}: your browser reads them directly` : availability.reason}>
              {PROVIDER_NAME[provider]}
            </HubButton>
          );
        })}
        <HubButton variant="ghost" size="lg" onClick={onOpenConnections}>
          Database
        </HubButton>
      </div>
      <button type="button" onClick={onAddData} className="mt-3 text-[11.5px] text-primary hover:underline">
        or open the guided Add data wizard →
      </button>

      <div className="mt-11 flex w-full max-w-[660px] items-center gap-3.5">
        <span className="h-px flex-1 bg-border" />
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground/80">or try a sample</span>
        <span className="h-px flex-1 bg-border" />
      </div>
      <div className="mt-5 grid w-full max-w-[860px] grid-cols-2 gap-3 md:grid-cols-4">
        {SAMPLES.map((sample) => (
          <button
            key={sample.id}
            type="button"
            disabled={loadingSample !== null}
            onClick={() => onSample(sample.id)}
            className="flex flex-col gap-[5px] rounded-xl border border-border bg-card/50 px-[15px] py-3.5 text-left transition-colors hover:border-primary/45 disabled:cursor-wait"
          >
            <span className={cn("flex items-center gap-1.5 font-mono text-[10px]", sample.tone === "accent" ? "text-primary" : "text-accent")}>
              {sample.tag}
              {loadingSample === sample.id && <Loader2 className="h-3 w-3 animate-spin" />}
            </span>
            <span className="text-[13.5px] font-semibold">{sample.name}</span>
            <span className="text-[11.5px] leading-[1.45] text-muted-foreground">{sample.description}</span>
          </button>
        ))}
      </div>
      <span className="mt-[30px] text-[11.5px] text-muted-foreground/70">Each sample opens ready to explore one feature, profiling, cleaning, structure, or modelling.</span>
      {trashedCount > 0 && (
        <button type="button" onClick={onViewTrash} className="mt-2 text-[11.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
         {trashedCount} dataset{trashedCount === 1 ? "" : "s"} in Trash
        </button>
      )}
    </div>
  );
}

// ─── Pieces ─────────────────────────────────────────────────────────────────

function NavHeading({ children, right }: { children: ReactNode; right?: string }) {
  return (
    <div className="flex items-center px-2.5 pb-1.5 pt-3.5 first:pt-1">
      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground/80">{children}</span>
      {right && <span className="ml-auto font-mono text-[9.5px] text-muted-foreground/60">{right}</span>}
    </div>
  );
}

function NavItem({
  children,
  active,
  emphasized,
  count,
  indent,
  icon,
  dropActive,
  onClick,
  onRemove,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  children: ReactNode;
  active?: boolean;
  emphasized?: boolean;
  count?: number;
  indent?: boolean;
  icon?: ReactNode;
  dropActive?: boolean;
  onClick: () => void;
  onRemove?: () => void;
  onDragOver?: (e: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (e: DragEvent) => void;
}) {
  return (
    <div
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        "group flex items-center gap-[7px] rounded-[7px] text-[12.5px] transition-colors",
        indent ? "py-[5px] pl-[26px] pr-2.5" : "px-2.5 py-[5px]",
        active
          ? emphasized
            ? "bg-foreground/[0.06] font-semibold text-foreground"
            : "bg-primary/[0.12] font-semibold text-primary"
          : "text-muted-foreground hover:bg-foreground/[0.03] hover:text-foreground",
        dropActive && "bg-primary/10 ring-1 ring-primary/40",
      )}
    >
      <button type="button" onClick={onClick} className="flex min-w-0 flex-1 items-center gap-[7px] text-left">
        {icon}
        <span className="truncate">{children}</span>
      </button>
      {onRemove && (
        <button type="button" onClick={onRemove} title="Delete smart collection" className="hidden text-muted-foreground/60 hover:text-hub-danger group-hover:block">
          <X className="h-3 w-3" />
        </button>
      )}
      {count !== undefined && (
        <span className={cn("font-mono text-[10px]", active ? "rounded-full bg-foreground/[0.06] px-[7px] py-px text-muted-foreground" : "text-muted-foreground/70")}>{count}</span>
      )}
    </div>
  );
}

function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange();
      }}
      className={cn(
        "grid h-[14px] w-[14px] place-items-center rounded-[4px] border text-primary-foreground",
        checked ? "border-primary/70 bg-primary" : "border-foreground/25 hover:border-primary/60",
      )}
    >
      {checked && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
    </button>
  );
}

function DatasetStatus({ version, profiling, onRetry }: { version: DatasetVersion | undefined; profiling: boolean; onRetry: () => void }) {
  if (!version) return <span className="text-[11.5px] text-muted-foreground">-</span>;
  if (version.status === "failed") {
    return (
      <>
        <Dot tone="danger" />
        <span className="truncate text-[11.5px] text-hub-danger" title={version.error}>
          failed
        </span>
        <HubButton variant="outline" size="xs" onClick={onRetry}>
          Retry
        </HubButton>
      </>
    );
  }
  if (version.status === "building" || profiling) {
    return (
      <>
        <Dot tone="warn" />
        <span className="text-[11.5px] text-muted-foreground">{version.status === "building" ? "building…" : "profiling…"}</span>
      </>
    );
  }
  return (
    <>
      <Dot tone="success" />
      <span className="text-[11.5px] text-muted-foreground">ready</span>
    </>
  );
}

function DatasetCard({
  dataset,
  version,
  quality,
  selected,
  onToggle,
  onOpen,
  onDragStart,
  onDragEnd,
}: {
  dataset: Dataset;
  version: DatasetVersion | undefined;
  quality: number | null | undefined;
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const m = modalityOf(dataset, version);
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      className={cn(
        "flex cursor-pointer flex-col gap-2.5 rounded-xl border p-3.5 transition-colors",
        selected ? "border-primary/50 bg-primary/[0.07]" : "border-border bg-card/55 hover:border-primary/35",
      )}
    >
      <div className="flex items-center gap-2.5">
        <TypeBadge label={MODALITY_BADGE[m]} size={30} tone={m === "images" || m === "audio" ? "magenta" : "accent"} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-semibold">{dataset.name}</span>
          <span className="font-mono text-[10.5px] text-muted-foreground">
            {MODALITY_LABEL[m]} · {shapeLabel(version)}
          </span>
        </span>
        <Checkbox checked={selected} onChange={onToggle} label={`Select ${dataset.name}`} />
      </div>
      <div className="flex items-center gap-2">
        <span className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/[0.08]">
          {quality != null && <span className={cn("block h-full rounded-full", quality >= 70 ? "bg-hub-success" : "bg-hub-warn")} style={{ width: `${quality}%` }} />}
        </span>
        <span className="font-mono text-[10.5px] text-muted-foreground">{quality != null ? `Q ${quality}` : "-"}</span>
      </div>
      <div className="flex items-center gap-2">
        <Tag tone={dataset.origin === "kaggle_import" ? "magenta" : "neutral"}>{ORIGIN_LABEL[dataset.origin]}</Tag>
        <span className="font-mono text-[10.5px] text-muted-foreground" title={sizeHint(version)}>{formatBytes(version?.stats.totalBytes ?? 0)}</span>
        <span className="flex-1" />
        <span className="font-mono text-[10px] text-muted-foreground/70">{formatRelativeTime(dataset.updatedAt)}</span>
      </div>
    </div>
  );
}

function CollectionPickerItems({ collections, onPick }: { collections: string[]; onPick: (name: string) => void }) {
  const [draft, setDraft] = useState("");
  return (
    <>
      {collections.length > 0 && <DropdownMenuLabel className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">Collections</DropdownMenuLabel>}
      {collections.map((name) => (
        <DropdownMenuItem key={name} onSelect={() => onPick(name)} className="text-xs">
          {name}
        </DropdownMenuItem>
      ))}
      {collections.length > 0 && <DropdownMenuSeparator />}
      <div className="p-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && draft.trim()) {
              onPick(draft.trim());
              setDraft("");
            }
          }}
          placeholder="New collection… (↵)"
          className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary/60"
        />
      </div>
    </>
  );
}

function CollectionMenu({ label, collections, onPick }: { label: string; collections: string[]; onPick: (name: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <HubButton variant="outline" size="sm">
          {label} <ChevronDown className="h-3 w-3" />
        </HubButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <CollectionPickerItems collections={collections} onPick={onPick} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NewCollectionButton({ selectedCount, onCreate }: { selectedCount: number; onCreate: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)} className="rounded-[7px] px-2.5 py-[5px] text-left text-[12.5px] text-muted-foreground/70 hover:text-foreground">
        ＋ new collection
      </button>
    );
  }
  const submit = () => {
    if (name.trim()) onCreate(name.trim());
    setName("");
    setEditing(false);
  };
  return (
    <div className="flex flex-col gap-1 px-1.5 py-1">
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") setEditing(false);
        }}
        onBlur={submit}
        placeholder="name, e.g. vision/detection"
        className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary/60"
      />
      <span className="px-0.5 text-[10px] text-muted-foreground">{selectedCount > 0 ? `adds the ${selectedCount} selected` : "then drag rows in"}</span>
    </div>
  );
}

function NewSmartCollectionButton({ onCreate }: { onCreate: (def: Pick<SmartCollectionDef, "name" | "filter">) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Dataset["kind"] | "">("");
  const [origin, setOrigin] = useState<Dataset["origin"] | "">("");
  const [contains, setContains] = useState("");
  const filter = { ...(kind ? { kind } : {}), ...(origin ? { origin } : {}), ...(contains.trim() ? { nameContains: contains.trim() } : {}) };
  const valid = name.trim() && Object.keys(filter).length > 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="rounded-[7px] px-2.5 py-[5px] text-left text-[12.5px] text-muted-foreground/70 hover:text-foreground">
          ＋ new smart collection
        </button>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="flex w-64 flex-col gap-2 p-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Smart collection</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary/60" />
        <div className="flex gap-1.5">
          <select value={kind} onChange={(e) => setKind(e.target.value as Dataset["kind"] | "")} className={cn(hubSelectClass, "min-w-0 flex-1")}>
            <option value="">any kind</option>
            {(["tabular", "document", "manifest", "tensor", "geo"] as const).map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <select value={origin} onChange={(e) => setOrigin(e.target.value as Dataset["origin"] | "")} className={cn(hubSelectClass, "min-w-0 flex-1")}>
            <option value="">any source</option>
            {(Object.keys(ORIGIN_LABEL) as Dataset["origin"][]).map((o) => (
              <option key={o} value={o}>
                {ORIGIN_LABEL[o]}
              </option>
            ))}
          </select>
        </div>
        <input value={contains} onChange={(e) => setContains(e.target.value)} placeholder="name contains… (optional)" className="rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary/60" />
        <span className="text-[10.5px] text-muted-foreground">Re-evaluated live, datasets added later join automatically.</span>
        <HubButton
          variant="solid"
          size="sm"
          disabled={!valid}
          onClick={() => {
            onCreate({ name: name.trim(), filter });
            setName("");
            setKind("");
            setOrigin("");
            setContains("");
            setOpen(false);
          }}
        >
          Create
        </HubButton>
      </PopoverContent>
    </Popover>
  );
}

const DELETED_REASON_LABEL = {
  "source-missing": "file deleted",
  "archive-missing": "archive deleted",
} as const;

const DELETED_REASON_HINT = {
  "source-missing": "The file this dataset was imported from was deleted from your computer, so Studio moved it here. Restore it to keep the copy in this browser.",
  "archive-missing": "This dataset's archive file was deleted from the project folder. Without it the data is gone; delete the dataset or restore the file and try again.",
} as const;

function RowMenu({
  dataset,
  version,
  inTrash,
  collections,
  kaggleStatus,
  onOpen,
  onProfile,
  onStructure,
  onSchema,
  onTransform,
  onAddToCollection,
  onRemoveFromCollection,
  onCheckKaggle,
  onReimportKaggle,
  onTrash,
  onRestore,
  onDeleteForever,
}: {
  dataset: Dataset;
  version: DatasetVersion | undefined;
  inTrash: boolean;
  collections: string[];
  kaggleStatus: KaggleUpdateStatus | "checking" | undefined;
  onOpen: () => void;
  onProfile: (tab?: ProfileTab) => void;
  onStructure: () => void;
  onSchema: () => void;
  onTransform: () => void;
  onAddToCollection: (name: string) => void;
  onRemoveFromCollection: (name: string) => void;
  onCheckKaggle: () => void;
  onReimportKaggle: () => void;
  onTrash: () => void;
  onRestore: () => void;
  onDeleteForever: () => void;
}) {
  const profileable = isProfileable(dataset, version);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground" aria-label={`Actions for ${dataset.name}`}>
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56 text-xs">
        {inTrash ? (
          <>
            <DropdownMenuItem onSelect={onRestore}>Restore</DropdownMenuItem>
            <DropdownMenuItem onSelect={onDeleteForever} className="text-hub-danger focus:text-hub-danger">
              Delete forever…
            </DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem onSelect={onOpen}>Open</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => askStudioAgent({ assetId: dataset.id, prompt: `Help me analyze the attached dataset. Inspect its schema and profile before suggesting work.` })}>Ask AI about this</DropdownMenuItem>
            {profileable && <DropdownMenuItem onSelect={() => onProfile("columns")}>Profile · columns</DropdownMenuItem>}
            {profileable && <DropdownMenuItem onSelect={onSchema}>Schema editor</DropdownMenuItem>}
            {profileable && <DropdownMenuItem onSelect={onTransform}>Open in Transform</DropdownMenuItem>}
            {isStructureManaged(version) && <DropdownMenuItem onSelect={onStructure}>Structure</DropdownMenuItem>}
            {profileable && <DropdownMenuItem onSelect={() => onProfile("versions")}>Versions &amp; diff</DropdownMenuItem>}
            {profileable && <DropdownMenuItem onSelect={() => onProfile("lineage")}>Lineage &amp; impact</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">Add to collection</DropdownMenuLabel>
            <CollectionPickerItems collections={collections.filter((c) => !(dataset.tags ?? []).includes(c))} onPick={onAddToCollection} />
            {(dataset.tags ?? []).map((t) => (
              <DropdownMenuItem key={t} onSelect={() => onRemoveFromCollection(t)}>
                Remove from “{t}”
              </DropdownMenuItem>
            ))}
            {dataset.origin === "kaggle_import" && (
              <>
                <DropdownMenuSeparator />
                {kaggleStatus && kaggleStatus !== "checking" && kaggleStatus.state === "update-available" ? (
                  <DropdownMenuItem onSelect={onReimportKaggle}>Import latest from Kaggle</DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={onCheckKaggle} disabled={kaggleStatus === "checking"}>
                    {kaggleStatus === "checking"
                      ? "Checking Kaggle…"
                      : kaggleStatus?.state === "up-to-date"
                        ? "✓ Up to date, check again"
                        : "Check Kaggle for updates"}
                  </DropdownMenuItem>
                )}
              </>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onTrash} className="text-hub-danger focus:text-hub-danger">
              Move to Trash
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
