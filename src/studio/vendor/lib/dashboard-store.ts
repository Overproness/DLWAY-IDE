// Dashboard (visual report) persistence.
//
// Dashboard.tsx's full state (pages/widgets, global filters, bookmarks,
// parameters, calculated fields, field-type overrides) is otherwise entirely
// ephemeral — this module stores it as one "visualReport" project asset, the
// same way lib/project-store.ts stores every other asset, so it round-trips
// through the existing localStorage manifest for free. It's then ALSO
// mirrored to its own file at .dlway/visualizations/dashboard.json for
// disk-backed folders, the same way project-store.ts mirrors the whole
// manifest to .dlway/project.json — see CodeEditor.tsx's onWriteVisualization
// handler, which listens for the "studio:writeVisualization" event dispatched
// below.
import type { DashboardVersion } from "@/components/studio/dashboard/history";
import type { QaTerm } from "@/components/studio/dashboard/qa/types";
import type {
  DashboardPage,
  FilterCondition,
  DashboardBookmark,
  DashboardStory,
  DashboardParameter,
  CalculatedField,
} from "@/components/studio/dashboard/types";
import { createShelfState } from "@/components/studio/dashboard/types";
import { withCanvasSize } from "@/components/studio/dashboard/canvasView";
import { getActiveProjectId, getAsset, upsertAsset } from "@/lib/project-store";
import { recordActivity } from "@/lib/governance/activity";
import { mergeResearchWidget } from '@/lib/research/figures/widgetMerge';

// Dashboard.tsx models a single dashboard (multiple pages within it) per
// project today, so a fixed asset id keeps every save updating the same
// asset/file instead of accumulating duplicates.
export const DASHBOARD_ASSET_ID = "visual-report-main";
export const DASHBOARD_EXTERNAL = 'studio:dashboardExternal';
const drafts = new Map<string, DashboardDocument>();
export function publishDashboardDraft(projectId: string, document: DashboardDocument): void { drafts.set(projectId, document); }
export function clearDashboardDraft(projectId: string): void { drafts.delete(projectId); }
export function currentDashboardDocument(projectId: string): DashboardDocument | null { return drafts.get(projectId) ?? loadDashboardDocument(projectId); }
export function acceptExternalDashboard(projectId: string, document: DashboardDocument, baseline?: DashboardDocument | null): DashboardDocument {
  const latest = drafts.get(projectId);
  if (latest && latest !== baseline) {
    const introduced = document.pages.filter(page => !baseline?.pages.some(p => p.id === page.id));
    const pages = latest.pages.map(page => {
      const incoming = document.pages.find(item => item.id === page.id), original = baseline?.pages.find(item => item.id === page.id);
      if (!incoming || !original) return page;
      const widgets = page.widgets.map(widget => {
        const next = incoming.widgets.find(item => item.id === widget.id);
        return next?.research ? mergeResearchWidget(widget, next) : widget;
      });
      return { ...page, widgets: [...widgets, ...incoming.widgets.filter(widget => !original.widgets.some(item => item.id === widget.id) && !widgets.some(item => item.id === widget.id))] };
    });
    document = { ...latest, pages: [...pages, ...introduced.filter(page => !latest.pages.some(p => p.id === page.id))] };
  }
  drafts.set(projectId, document);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DASHBOARD_EXTERNAL, { detail: { projectId, document } }));
  return document;
}
const VISUALIZATION_FILE_NAME = "dashboard.json";
const diskWrites = new Map<string, Promise<void>>();
/** One ordered writer for UI autosave and Research publication; verify bytes before acknowledgement. */
export function writeDashboardToDisk(projectId: string): Promise<void> {
  const operation = (diskWrites.get(projectId) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const { getDiskHandle } = await import('@/lib/idb/diskHandles');
    const root = await getDiskHandle(projectId);
    if (!root) return;
    const document = currentDashboardDocument(projectId);
    if (!document) return;
    const folder = await (await root.getDirectoryHandle('.dlway', { create: true })).getDirectoryHandle('visualizations', { create: true });
    const file = await folder.getFileHandle(VISUALIZATION_FILE_NAME, { create: true });
    const content = JSON.stringify(document, null, 2), writer = await file.createWritable();
    await writer.write(content); await writer.close();
    if (await (await file.getFile()).text() !== content) throw new Error('Dashboard folder write failed verification. Reconnect the folder and retry figure publication.');
  });
  diskWrites.set(projectId, operation);
  return operation;
}

export interface DashboardDocument {
  pages: DashboardPage[];
  activePageId: string;
  globalFilters: FilterCondition[];
  bookmarks: DashboardBookmark[];
  stories?: DashboardStory[];
  /** Named versions of the dashboard, newest first (components/studio/dashboard/history.ts). */
  versions?: DashboardVersion[];
  /** Words taught to the question box (qa/terms.ts), and the other names given to fields for questions. */
  qaTerms?: QaTerm[];
  qaSynonyms?: Record<string, string[]>;
  parameters: DashboardParameter[];
  calculatedFields: CalculatedField[];
  fieldTypeOverrides: Record<string, "dimension" | "measure">;
  /** One-time notices the person has dismissed ("d4": some numbers may have changed). A dashboard saved before a notice existed lacks it, so the notice shows once; a dashboard
   *  made since starts with it. */
  acknowledgedNotices?: string[];
}

const canUseStorage = () => typeof window !== "undefined";

function isDashboardDocument(value: unknown): value is DashboardDocument {
  return (
    !!value &&
    typeof value === "object" &&
    Array.isArray((value as DashboardDocument).pages) &&
    (value as DashboardDocument).pages.length > 0
  );
}

/** Merges a persisted widget's shelves over the current ShelfState shape. A document saved
 *  before a shelf role existed (e.g. playAxis, added for the animated-scatter feature) round-trips
 *  through JSON with that key simply absent — every renderer that reads widget.shelves.<role>[0]
 *  (Dashboard.tsx, ChartArea.tsx, chartGenerators/*) assumes the array is always there and throws
 *  "Cannot read properties of undefined" otherwise. Spreading the widget's own shelves last means
 *  any role it does have still wins; only genuinely missing roles fall back to []. */
function normalizeDashboardDocument(doc: DashboardDocument): DashboardDocument {
  return {
    ...doc,
    pages: doc.pages.map((page) =>
      withCanvasSize({
        ...page,
        widgets: page.widgets.map((widget) => ({
          ...widget,
          shelves: { ...createShelfState(), ...widget.shelves },
        })),
      }),
    ),
  };
}

/** Loads the persisted dashboard for a project, or null if none was ever saved. */
export function loadDashboardDocument(projectId?: string): DashboardDocument | null {
  const id = projectId || getActiveProjectId();
  if (!id) return null;
  const asset = getAsset(DASHBOARD_ASSET_ID, id);
  const doc = asset?.metadata?.document;
  return isDashboardDocument(doc) ? normalizeDashboardDocument(doc) : null;
}

/**
 * Persists the dashboard into the project's asset registry (localStorage,
 * mirrored to .dlway/project.json by CodeEditor) and additionally mirrors it
 * to its own file at .dlway/visualizations/dashboard.json.
 */
export function saveDashboardDocument(doc: DashboardDocument, projectId?: string) {
  if (!canUseStorage()) return;
  const id = projectId || getActiveProjectId();
  if (!id) return;

  const latest = loadDashboardDocument(id);
  const published = drafts.get(id);
  if (published && doc !== published) doc = published;
  const suppressed = new Set((getAsset(DASHBOARD_ASSET_ID, id)?.metadata?.researchSuppressedPages ?? []) as string[]);
  const suppressedWidgets = new Set((getAsset(DASHBOARD_ASSET_ID, id)?.metadata?.researchSuppressedWidgets ?? []) as string[]);
  for (const page of latest?.pages ?? []) if (page.id.startsWith('research-results-') && !doc.pages.some(p => p.id === page.id)) suppressed.add(page.id);
  for (const page of latest?.pages ?? []) for (const widget of page.widgets) if (widget.research && !doc.pages.some(next => next.widgets.some(item => item.id === widget.id))) suppressedWidgets.add(widget.id);

  const asset = upsertAsset(
    {
      id: DASHBOARD_ASSET_ID,
      type: "visualReport",
      name: "Dashboard",
      module: "visuals",
      status: "ready",
      metadata: { document: doc, researchSuppressedPages: [...suppressed], researchSuppressedWidgets: [...suppressedWidgets] },
    },
    id,
  );
  if (!asset) return;

  void writeDashboardToDisk(id).catch(() => { /* The durable browser asset remains available. Research publication reports folder failures. */ });
  logEdit(id);
}

// An edit of the dashboard goes in the activity log, once in a while rather than at every keystroke.
const lastEditLogged = new Map<string, number>();
function logEdit(projectId: string): void {
  const now = Date.now();
  if (now - (lastEditLogged.get(projectId) ?? 0) < 10 * 60_000) return;
  lastEditLogged.set(projectId, now);
  void recordActivity(projectId, { kind: "edit", action: "Edited the dashboard", target: DASHBOARD_ASSET_ID });
}

/** The dashboard's autosave: a save that waits out `delayMs` after the last edit, and can be made early.
 *
 *  Leaving the dashboard (switching project, closing the Studio) must not drop an edit that is still
 *  waiting out its delay, so `flush` writes it now — to the project it was made in, which may no longer
 *  be the open one. `save` is injectable for tests. */
export function createDashboardSaver(delayMs = 800, save: (document: DashboardDocument, projectId: string) => void = saveDashboardDocument) {
  let pending: { document: DashboardDocument; projectId: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const waiting = pending;
    pending = null;
    if (waiting) save(waiting.document, waiting.projectId);
  };
  return {
    /** The latest edit replaces any earlier one still waiting. */
    schedule(document: DashboardDocument, projectId: string) {
      pending = { document, projectId };
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
    },
    flush,
    /** Whether an edit is waiting to be saved. */
    get waiting() {
      return pending !== null;
    },
  };
}

// ── Dataset version pins ─────────────────────────────────────────────────────────────────────────
// A dashboard normally draws each dataset's newest version. A pin keeps it on one version: "pinned to
// v5" means a later version (an upload, a transform, another pipeline) doesn't change what the
// dashboard shows until it is followed again. Pins live beside the document in the same asset's
// metadata rather than inside it, so the dashboard's own autosave — which rewrites the document —
// can never overwrite a pin a pipeline set while it was open.
//
// A pin also remembers WHO set it: a person, with the version picker on the dashboard, or one pipeline
// step. A later refresh that doesn't pin lets go of the pin only if its own step set it — a person's
// choice, or another pipeline's, stays until that one changes it.

export type DatasetPins = Record<string, string>;

/** The pipeline step that set a pin. A pin without one was set by a person. */
export interface PinOwner {
  definitionId: string;
  nodeId: string;
}

const EMPTY_PINS: DatasetPins = {};

export function loadDatasetPins(projectId?: string): DatasetPins {
  const id = projectId || getActiveProjectId();
  if (!id) return EMPTY_PINS;
  const pins = getAsset(DASHBOARD_ASSET_ID, id)?.metadata?.datasetPins;
  if (!pins || typeof pins !== "object" || Array.isArray(pins)) return EMPTY_PINS;
  return Object.fromEntries(Object.entries(pins as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
}

/** Who set the pin on a dataset: the pipeline step, or undefined for a person (or when there is no pin). */
export function loadPinOwner(datasetId: string, projectId?: string): PinOwner | undefined {
  const id = projectId || getActiveProjectId();
  if (!id) return undefined;
  const owners = getAsset(DASHBOARD_ASSET_ID, id)?.metadata?.datasetPinOwners;
  const owner = owners && typeof owners === "object" && !Array.isArray(owners) ? (owners as Record<string, unknown>)[datasetId] : undefined;
  if (!owner || typeof owner !== "object") return undefined;
  const { definitionId, nodeId } = owner as Partial<PinOwner>;
  return typeof definitionId === "string" && typeof nodeId === "string" ? { definitionId, nodeId } : undefined;
}

/**
 * Pins a dataset to a version, or follows its newest again when `versionId` is null. Returns false when nothing could be
 * saved. `owner` is the pipeline step doing the pinning; leave it out when a person pins (which also takes the pin over from a step).
 */
export function saveDatasetPin(datasetId: string, versionId: string | null, projectId?: string, owner?: PinOwner): boolean {
  if (!canUseStorage()) return false;
  const id = projectId || getActiveProjectId();
  if (!id || !datasetId) return false;
  const next: DatasetPins = { ...loadDatasetPins(id) };
  const owners: Record<string, PinOwner> = {};
  for (const dataset of Object.keys(next)) {
    const held = loadPinOwner(dataset, id);
    if (held) owners[dataset] = held;
  }
  if (versionId) {
    next[datasetId] = versionId;
    if (owner) owners[datasetId] = owner;
    else delete owners[datasetId];
  } else {
    delete next[datasetId];
    delete owners[datasetId];
  }
  return !!upsertAsset({ id: DASHBOARD_ASSET_ID, type: "visualReport", name: "Dashboard", module: "visuals", status: "ready", metadata: { datasetPins: next, datasetPinOwners: owners } }, id);
}
