// What the Projects storage manager knows: which module is using the space, and exactly which things in it.
//
// Two numbers per item. `bytes` is what the item holds, counting a file it shares with something else in full. `frees` is
// what deleting it gives back: its own records and the files nothing else in the project names. A module's total counts each
// file once, so the modules add up to the project's total.

import type { ProjectAssetModule } from "@/lib/project-store";

export type StorageModule =
  | "dataHub"
  | "prepFlow"
  | "modelBuilder"
  | "fineTune"
  | "pipelines"
  | "research"
  | "dashboard"
  | "deployment"
  | "code"
  | "other";

/** The order a file shared between modules is given to the first of (a file nobody names is "other"). */
export const STORAGE_MODULE_ORDER: StorageModule[] = ["dataHub", "prepFlow", "modelBuilder", "fineTune", "pipelines", "research", "dashboard", "deployment", "code", "other"];

export const STORAGE_MODULE_INFO: Record<StorageModule, { label: string; /** The Studio sidebar view that opens the module (lib/studio/views.ts). */ view: string }> = {
  dataHub: { label: "Data Hub", view: "data" },
  prepFlow: { label: "Prep Flow", view: "prepflow" },
  modelBuilder: { label: "Model Builder", view: "model" },
  fineTune: { label: "Fine-Tune", view: "finetune" },
  pipelines: { label: "Pipelines", view: "pipelines" },
  research: { label: "Research", view: "research" },
  dashboard: { label: "Dashboard", view: "dashboard" },
  deployment: { label: "Deployment", view: "deploy" },
  code: { label: "Code", view: "code" },
  other: { label: "Other", view: "projects" },
};

/** Where a project asset belongs in the manager. */
export function storageModuleOfAsset(module: ProjectAssetModule): StorageModule {
  switch (module) {
    case "dataHub": return "dataHub";
    case "prepFlow": return "prepFlow";
    case "modelBuilder": return "modelBuilder";
    case "fineTune": return "fineTune";
    case "research": return "research";
    case "visuals": return "dashboard";
    case "deployment": return "deployment";
    case "code":
    case "explorer": return "code";
    default: return "other";
  }
}

export type StorageItemKind =
  | "dataset"
  | "model"
  | "pipeline"
  | "researchSession"
  | "asset"
  | "files"
  | "records"
  | "unusedFiles"
  | (string & {});

/** What can be done with an item. "delete" removes it; the others are named in the screen. */
export type StorageActionId = "delete" | "removeOldVersions" | "pruneRuns";

export interface StorageTarget {
  /** A Studio view (see StorageModule's `view`), opened with the item chosen where the view takes one. */
  view: string;
  assetId?: string;
}

/** What a provider hands the manager: the item, the files it names and what it holds outside the blob store. The manager works
 *  out `bytes`, `frees` and who shares what. */
export interface ProvidedItem {
  /** Unique across providers, e.g. "dataset:<id>". */
  id: string;
  kind: StorageItemKind;
  title: string;
  subtitle?: string;
  createdAt?: number;
  updatedAt?: number;
  /** Content hashes (or `legacy-<key>`) of the project's files this item names. */
  hashes: Iterable<string>;
  /** Bytes held outside the blob store: the item's records (measured as JSON, so about), or other storage. */
  ownBytes: number;
  /** How many records make up `ownBytes`, for the screen ("3 records"). */
  records?: number;
  target?: StorageTarget;
  actions: StorageActionId[];
  /** Why nothing can be deleted here (the owner's own work, or storage the manager cannot free). */
  viewOnly?: string;
  /** Opaque to the manager: what the provider needs to delete the item again (an asset id, a definition id). */
  ref?: Record<string, unknown>;
  /** Overrides the module (the default is the provider's). */
  module?: StorageModule;
}

export interface StorageItem {
  id: string;
  providerId: string;
  module: StorageModule;
  kind: StorageItemKind;
  title: string;
  subtitle?: string;
  createdAt?: number;
  updatedAt?: number;
  /** What the item holds (a shared file counted in full). */
  bytes: number;
  /** What deleting it gives back. */
  frees: number;
  records: number;
  /** Other items that name the same files, which is why `frees` is less than `bytes`. */
  sharesWith: { id: string; title: string }[];
  /** The files the item names that are not in the project's blob store at all (moved to disk, or lost). */
  missingFiles: number;
  target?: StorageTarget;
  actions: StorageActionId[];
  viewOnly?: string;
  ref?: Record<string, unknown>;
  /** The files the item names, for what-would-break checks (kept out of the screen). */
  hashes: string[];
}

export interface ModuleUsage {
  module: StorageModule;
  label: string;
  /** Each file counted once across the modules, plus the records of the module's items. */
  bytes: number;
  items: number;
}

export interface BrowserUsage {
  usageBytes: number;
  quotaBytes: number;
  usagePercent: number;
  persisted: boolean;
}

export interface StorageReport {
  projectId: string;
  scannedAt: number;
  /** Largest first, empty modules left out. */
  modules: ModuleUsage[];
  /** Largest first. */
  items: StorageItem[];
  /** Files in the project's blob store: counted once, whoever names them. */
  fileBytes: number;
  /** Everything the modules add up to: files plus records. */
  totalBytes: number;
  /** The browser's own figure, when it reports one. The part this scan does not explain is "other, in this browser". */
  browser: BrowserUsage | null;
}

export interface DeletionPlan {
  item: StorageItem;
  /** Bytes it would give back, worked out again now. */
  frees: number;
  /** In words: what refers to it, so the person knows what a delete breaks. */
  usedBy: string[];
  /** A reason the delete cannot go ahead (a pipeline is running), or null. */
  refusal: string | null;
  /** What the delete leaves alone, when a person would wonder (a package already downloaded keeps working), or null. */
  note: string | null;
}

export interface DeletionResult {
  ok: boolean;
  /** Bytes given back, measured as the project's file bytes before and after. */
  freedBytes: number;
  message?: string;
}
