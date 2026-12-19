import { DropZone } from "@/components/studio/datahub/DropZone";
import { useSearchReveal } from "./search/useSearchReveal";
import { FormatBadge } from "@/components/studio/datahub/FormatBadge";
import { FormatMatrix } from "@/components/studio/datahub/FormatMatrix";
import { PreviewRouter } from "@/components/studio/datahub/PreviewRouter";
import { EDAPanel } from "@/components/studio/datahub/EDAPanel";
import { useDuckDbProfileSource } from "@/components/studio/datahub/useDuckDbProfileSource";
import { TransformWindow } from "@/components/studio/datahub/transform/TransformWindow";
import { DataHubHome } from "@/components/studio/datahub/home/DataHubHome";
import { JobCentre } from "@/components/studio/jobs/JobCentre";
import { HubTopBar, Spacer } from "@/components/studio/datahub/ui/hub";
import { isProfileable, isStructureManaged } from "@/components/studio/datahub/ui/datasetMeta";
import { buildCocoShapesSample, buildRetailSample, fetchPublicSampleCsv, type SampleId } from "@/lib/dataHub/samples";
import { StructureManager } from "@/components/studio/datahub/structure/StructureManager";
import type { TemplateDetectionResult } from "@/lib/dataHub/structure/detectTemplate";
import { SchemaEditor } from "@/components/studio/datahub/SchemaEditor";
import { ERDCanvas } from "@/components/studio/datahub/erd/ERDCanvas";
import { ProfileView, type ProfileTab } from "@/components/studio/datahub/ProfileView";
import type { SplitMode } from "@/lib/dataHub/transform/rowSplit";
import { AddDataWizard, type AddDataSource } from "@/components/studio/datahub/AddDataWizard";
import { DRIVE_SOURCE_ID } from "@/components/studio/datahub/driveSourceIds";
import { DataHubCommandPalette } from "@/components/studio/datahub/DataHubCommandPalette";
import { ConnectionsScreen } from "@/components/studio/datahub/database/ConnectionsScreen";
import type { WriteLogRow } from "@/components/studio/datahub/database/WritePolicyDialog";
import type { WritePolicy } from "@/lib/database/write/policy";
import {
  DATABASE_ENGINE_LABEL,
  initialDatabaseForm,
  tableDisplayName,
  type DatabaseFormState,
} from "@/components/studio/datahub/database/connectionForm";
import { resolveImportMode, type DatabaseImportMode } from "@/lib/database/snapshotMode";
import { readDatabaseSnapshot } from "@/lib/database/readSnapshot";
import { rowsToCsv } from "@/lib/database/rowsToCsv";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { databaseTableKey, importedDatabaseTables } from "@/lib/dataHub/model/importedDatabaseTables";
import { engineResultToDataFrame, loadDatasetSource } from "@/lib/dataHub/transform/loadDatasetSource";
import type { StepSpec } from "@/lib/dataHub/transform/session";
import { createEngine } from "@/lib/dataHub/engine";
import { withScopedFiles } from "@/lib/dataHub/engine/scopedFiles";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DatasetVersion, DatasetAsset } from "@/lib/dataHub/model/types";
import { gcProject, putBlob, releaseBlob } from "@/lib/dataHub/storage/opfs";
import { ingestFolderAsDataset, type FolderIngestFile } from "@/lib/dataHub/ingestFolderDataset";
import type { HfImportJobInput } from "@/lib/huggingface/importJob";
import type { BucketImportJobInput } from "@/lib/objectStore/importJob";
import type { DriveImportJobInput } from "@/lib/cloudDrive/importJob";
import type { DrivePullInput } from "@/lib/cloudDrive/updates";
import type { PullInput } from "@/lib/objectStore/updates";
import { useJobStore } from "@/lib/jobs/jobStore";
import { registerJobHandler, cancelJob } from "@/lib/jobs/runner";
import { createByteReporter } from "@/lib/jobs/throughput";
import { OPEN_JOBS_EVENT, consumeOpenJobsRequest } from "@/lib/jobs/notify";
import { OPEN_VIEW_EVENT, consumeOpenViewRequest, requestOpenView } from "@/lib/studioNavigation";
import { findPipelinesUsing, type PipelineDependent } from "@/lib/pipelines/assets/dependents";
import { PipelineUsageNotice } from "@/components/studio/pipelines/PipelineUsageNotice";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { downloadKaggleDataset } from "@/lib/kaggle/downloadDataset";
import { WAITING_FOR_CONNECTION } from "@/lib/net/downloads/fetchFile";
import type { JobContext } from "@/lib/jobs/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { MediaMeta } from "@/hooks/use-format-parser";
import { useFormatParser } from "@/hooks/use-format-parser";
import { useToast } from "@/hooks/use-toast";
import { bumpCounter, logActivity, useAccountStore } from "@/lib/account-store";
import { askConfirm } from "@/lib/askDialogs";
import type {
  DatabaseConnectionPublic,
  DatabaseDatasetBinding,
  DatabaseRowsResult,
  SchemaSnapshot,
  TableMeta,
} from "@/lib/database/types";
import {
  archiveBaseName,
  joinFolderPath,
  splitEntryPath,
} from "@/lib/dataHub/archivePath";
import { openCursorForSource } from "@/lib/dataHub/cursor";
import type { DroppedFile } from "@/lib/dataHub/dropEntries";
import "@/lib/dataHub/formats";
import { detectFileFormat } from "@/lib/dataHub/formats/detectFile";
import { describeArchiveImport, nameList, sortArchiveEntries } from "@/lib/dataHub/archiveMedia";
import { createPacer, getImportPace } from "@/lib/net/importPace";
import {
  acceptInputAttribute,
  acceptPickerTypes,
  getFormat,
} from "@/lib/dataHub/formats/registry";
import {
  INLINE_SPILL_PREVIEW_ROWS,
  shouldSpillInline,
} from "@/lib/dataHub/inlineSpill";
import { dataRowIndex, delimiterForFormat } from "@/lib/dataHub/lineCursorFormat";
import {
  buildManifestTable,
  unionExtraHeaders,
  type ManifestRowInput,
} from "@/lib/dataHub/parse/manifestRows";
import { parseDatasetViaPyodide } from "@/lib/dataHub/pyodideBridge";
import { deleteBlob, getBlob, storeBlob } from "@/lib/dataHub/storage";
import type { DataRegistry, DataSource, LoadedFile } from "@/lib/dataHub/types";
import type { ParseTextOptions } from "@/lib/dataHub/workers/protocol";
import {
  CursorDataSource,
  INLINE_THRESHOLD_BYTES,
  RowIndex,
  type DataHubCell,
  type InlineDataSource,
} from "@/lib/dataHub/types";
import { dispatchTabularParse } from "@/lib/dataHub/workers/tabularDispatch";
import { linkDatasetSource } from "@/lib/dataHub/sourceLinks";
import {
  getActiveProject,
  removeAsset,
  setActiveAsset,
  subscribeProject,
  upsertAsset,
  type ProjectAsset,
} from "@/lib/project-store";
import {
  CloudDownload,
  Database,
  FileText,
  FileUp,
  Filter,
  FolderOpen,
  HardDrive,
  Link2,
  Rows3,
  Search,
  Server,
  Table,
  Upload,
  Wand2,
  Workflow,
  X,
  LayoutGrid,
  FolderPlus,
  Sparkles,
  Network,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rememberConnectionPrivacy } from "@/lib/governance/connectionPrivacy";
import type { SqlRequestBody, SqlResponse } from "@/components/studio/datahub/database/SqlPanel";
import { PRIVACY_INFO, type PrivacyLevel } from "@/lib/governance/privacy";

/** Storage is managed in Projects, where every module's space is listed; Data Hub's entries lead there. */
const openProjectStorage = () => requestOpenView({ view: "projects", tab: "storage" });

function parseJSONTable(text: string): {
  headers: string[];
  rows: (string | number)[][];
} {
  const parsed = JSON.parse(text);
  const source = Array.isArray(parsed)
    ? parsed
    : Object.values(parsed || {}).find((value) => Array.isArray(value)) || [
        parsed,
      ];
  const records = (source as unknown[]).filter(
    (value) => value && typeof value === "object" && !Array.isArray(value),
  ) as Record<string, unknown>[];
  const headers = Array.from(
    new Set(records.flatMap((record) => Object.keys(record))),
  );
  const rows = records.map((record) =>
    headers.map((header) => {
      const value = record[header];
      if (typeof value === "number") return value;
      if (typeof value === "string") {
        const n = Number(value);
        return Number.isNaN(n) || value.trim() === "" ? value : n;
      }
      if (typeof value === "boolean") return value ? "true" : "false";
      if (value == null) return "";
      return JSON.stringify(value);
    }),
  );
  return { headers, rows };
}

function detectDtype(col: DataHubCell[]): string {
  // null is "missing," not a value with its own type — excluded from the tally entirely rather
  // than counted toward either bucket, matching how profiling elsewhere (eda.ts/engine/profile.ts)
  // tracks missing separately from a column's type. Booleans get their own bucket: Number(true)
  // is 1 and Number(false) is 0, so without excluding them explicitly here first, a genuinely
  // boolean column would have silently misclassified as "float64".
  const nonNull = col.filter((v) => v !== null);
  if (nonNull.length === 0) return "object";
  const hasBoolean = nonNull.some((v) => typeof v === "boolean");
  const nums = nonNull.filter((v) => typeof v === "number" || (typeof v !== "boolean" && !isNaN(Number(v))));
  if (hasBoolean && nums.length === 0) return "bool";
  if (nums.length === nonNull.length && !hasBoolean) return "float64";
  if (nums.length === 0) return "object";
  return "mixed";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const MAX_READ_BYTES = 50 * 1024 * 1024; // 50 MB guard to avoid reading huge files into memory.
const MAX_ARCHIVE_DEPTH = 3; // caps zip-in-zip-in-zip recursion
const MEDIA_READ_PARALLEL = 4; // pictures of an archive stored and read at once (one at a time in the gentle pace)

/** A picture, sound or scan to be read into a row of a media table. `read` makes its File when its turn comes; `done` runs once its bytes are stored. */
interface MediaSource {
  formatId: string;
  folder?: string;
  read: () => File;
  done?: () => void;
}

/**
 * Lets go of the stored copies of files whose rows will not be kept (the import was cancelled or failed part-way), so nothing is left in the project's store. Letting go only marks a
 * file as wanted by nothing; the sweep that follows is what deletes it, so it is run here, once, rather than leaving the files in the browser until some later delete happens to.
 */
async function releaseMediaItems(items: { row: { media_ref?: unknown } }[]): Promise<void> {
  const projectId = getActiveProject()?.id;
  // A few hundred at a time: a set of 25,000 files should not queue 25,000 writes at once.
  for (let at = 0; at < items.length; at += 200) {
    await Promise.all(
      items.slice(at, at + 200).map((it) => {
        const key = String(it.row.media_ref);
        deleteBlob(key).catch(() => {});
        return projectId ? releaseBlob(projectId, key).catch(() => {}) : Promise.resolve();
      }),
    );
  }
  if (projectId) await gcProject(projectId).catch(() => {});
}

interface DataHubViewProps {
  dataRegistry: DataRegistry;
  onDataRegistryChange: React.Dispatch<React.SetStateAction<DataRegistry>>;
  /** From Settings > Data Analysis. "off" disables the Overview tab entirely. */
  edaMode?: "off" | "quick" | "complete";
  /** Owned by components/studio/StudioShell.tsx, not local state — the global ⌘K shortcut has exactly one
   *  handler that branches on the active view, so this and the editor's own CommandPalette never
   *  both try to open on the same keypress. See that file's "palette.open" case. */
  commandPaletteOpen: boolean;
  onCommandPaletteOpenChange: (open: boolean) => void;
  /** True when components/studio/StudioShell.tsx's "Connections" sidebar view is active — the Database panel
   *  renders as the whole view (15b), and its close button navigates back via onExitConnections. */
  connectionsView?: boolean;
  onExitConnections?: () => void;
  /** Switches components/studio/StudioShell.tsx's own top-level view — used by the Add Data wizard's Confirm
   *  step to answer "where do I use this dataset now" with real, working links instead of leaving
   *  a newly-added dataset with no signposted next step. */
  onNavigateToView?: (view: "dashboard" | "prepflow" | "model") => void;
}

interface PickedFileHandle {
  getFile(): Promise<File>;
}

interface PickedFileEntry extends PickedFileHandle {
  kind: "file";
  name: string;
}

interface PickedDirectoryHandle {
  kind: "directory";
  name: string;
  entries(): AsyncIterableIterator<
    [string, PickedFileEntry | PickedDirectoryHandle]
  >;
}

type FilePickerWindow = Window & {
  showOpenFilePicker?: (options: {
    multiple?: boolean;
    types?: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<PickedFileHandle[]>;
  showDirectoryPicker?: () => Promise<PickedDirectoryHandle>;
};
// ─── Main Component ───────────────────────────────────────────────────────────
// Memoized: Studio keeps every tab mounted simultaneously as siblings under
// one top-level page component, so without this, unrelated state changes
// elsewhere (e.g. cursor position in the Code tab) re-render this whole view
// — including the full-dataset scans below — even while Data Hub isn't the
// active tab. `dataRegistry`/`onDataRegistryChange` are stable across those
// unrelated re-renders (state + setState from page.tsx), so memo bails out.
export const DataHubView = memo(function DataHubView({
  dataRegistry,
  onDataRegistryChange,
  edaMode = "quick",
  commandPaletteOpen,
  onCommandPaletteOpenChange,
  connectionsView = false,
  onExitConnections,
  onNavigateToView,
}: DataHubViewProps) {
  // Internal file list keeps full LoadedFile shape (with file/text/parsed)
  const [internalFiles, setInternalFiles] = useState<LoadedFile[]>([]);
  const [selectedInternalFile, setSelectedInternalFile] =
    useState<LoadedFile | null>(null);
  const [, setIsLoading] = useState(false);
  const [selectedOps, setSelectedOps] = useState<string[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [appliedOps, setAppliedOps] = useState<string[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<DataHubCell[][]>([]);
  const [previewTab, setPreviewTab] = useState<"table" | "overview">(
    edaMode === "off" ? "table" : "overview",
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  const {
    parseText: workerParseText,
    parseBinary: workerParseBinary,
    parseMediaMeta: workerParseMediaMeta,
    indexFile,
    extractArchive,
  } = useFormatParser();
  const hydratedSpillKeysRef = useRef<Set<string>>(new Set());
  const getValidToken = useAccountStore((state) => state.getValidToken);
  const [databasePanelOpen, setDatabasePanelOpen] = useState(false);
  /** The "New connection" form — a toggleable sheet (15b) rather than always cluttering the list. */
  const [newConnectionOpen, setNewConnectionOpen] = useState(false);
  /** live = stream the full table via the token; snapshot = copy up to SNAPSHOT_MAX_ROWS, static (15b). */
  const [databaseImportMode, setDatabaseImportMode] = useState<DatabaseImportMode>("live");
  const [transformWindowOpen, setTransformWindowOpen] = useState(false);
  // Opens straight to the job centre when a clicked desktop alert switched to this view.
  const [jobsOpen, setJobsOpen] = useState(() => typeof window !== "undefined" && consumeOpenJobsRequest());
  useEffect(() => {
    const onOpenJobs = () => {
      consumeOpenJobsRequest();
      setJobsOpen(true);
    };
    window.addEventListener(OPEN_JOBS_EVENT, onOpenJobs);
    return () => window.removeEventListener(OPEN_JOBS_EVENT, onOpenJobs);
  }, []);
  /** The legacy file preview workspace — only reached for datasets no dedicated screen can open. */
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [structureManagerDatasetId, setStructureManagerDatasetId] = useState<string | null>(null);
  const [structureManagerDetection, setStructureManagerDetection] = useState<TemplateDetectionResult | undefined>();
  const [structureManagerSplit, setStructureManagerSplit] = useState<{ mode: SplitMode; column?: string; identicalOn?: string[] } | undefined>();
  const openStructureManager = useCallback((datasetId: string | null, detection?: TemplateDetectionResult, split?: { mode: SplitMode; column?: string; identicalOn?: string[] }) => {
    setStructureManagerDatasetId(datasetId);
    setStructureManagerDetection(detection);
    setStructureManagerSplit(split);
  }, []);
  const [schemaEditorDatasetId, setSchemaEditorDatasetId] = useState<string | null>(null);
  const [erdCanvasOpen, setErdCanvasOpen] = useState(false);
  const [profileViewDatasetId, setProfileViewDatasetId] = useState<string | null>(null);
  const [profileViewTab, setProfileViewTab] = useState<ProfileTab>("preview");
  const [addDataWizardOpen, setAddDataWizardOpen] = useState(false);
  /** Which source the Add-data wizard opens on — set by the library's Kaggle / From URL entry points. */
  const [addDataSource, setAddDataSource] = useState<AddDataSource | null>(null);
  const [formatMatrixOpen, setFormatMatrixOpen] = useState(false);
  const [databaseConnections, setDatabaseConnections] = useState<
    DatabaseConnectionPublic[]
  >([]);
  const [selectedConnectionId, setSelectedConnectionId] = useState<
    string | null
  >(null);
  const [databaseSchema, setDatabaseSchema] = useState<SchemaSnapshot | null>(
    null,
  );
  const [selectedTable, setSelectedTable] = useState<TableMeta | null>(null);
  const [databasePreview, setDatabasePreview] =
    useState<DatabaseRowsResult | null>(null);
  const [databaseForm, setDatabaseForm] = useState<DatabaseFormState>(() =>
    initialDatabaseForm(),
  );
  const [databaseBusy, setDatabaseBusy] = useState(false);
  const [databaseStatus, setDatabaseStatus] = useState<string>("");
  const [projectAssets, setProjectAssets] = useState<ProjectAsset[]>([]);

  const activeProjectId = getActiveProject()?.id ?? null;
  const datasetsInStore = useDatasetStore((s) => s.datasets);
  const versionsInStore = useDatasetStore((s) => s.versions);
  const importedTableKeys = useMemo(
    () => importedDatabaseTables(activeProjectId, datasetsInStore, versionsInStore, projectAssets),
    [activeProjectId, datasetsInStore, versionsInStore, projectAssets],
  );

  useEffect(() => {
    const syncAssets = () => {
      setProjectAssets(Object.values(getActiveProject()?.assets ?? {}));
    };
    syncAssets();
    return subscribeProject(() => syncAssets());
  }, []);

  const databaseApi = useCallback(
    async <T,>(url: string, init?: RequestInit): Promise<T> => {
      const token = await getValidToken();
      if (!token) throw new Error("Sign in is required to connect databases.");
      const res = await fetch(url, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(init?.headers || {}),
        },
      });
      const contentType = res.headers.get("content-type") || "";
      const body = contentType.includes("application/json")
        ? await res.json()
        : null;
      if (!res.ok)
        throw new Error(body?.error || `Request failed with ${res.status}`);
      return body as T;
    },
    [getValidToken],
  );

  const loadDatabaseConnections = useCallback(async (preferredConnectionId?: string) => {
    setDatabaseBusy(true);
    try {
      const data = await databaseApi<{
        connections: DatabaseConnectionPublic[];
      }>("/api/studio/database/connections");
      setDatabaseConnections(data.connections);
      // Nothing saved yet → open straight to the "New connection" sheet (15b).
      if (data.connections.length === 0) setNewConnectionOpen(true);
      const requestedId = preferredConnectionId ?? selectedConnectionId;
      const nextId =
        requestedId &&
        data.connections.some((c) => c.id === requestedId)
          ? requestedId
          : (data.connections[0]?.id ?? null);
      setSelectedConnectionId(nextId);
      const selected = data.connections.find((c) => c.id === nextId);
      setDatabaseSchema(selected?.schemaCache ?? null);
    } catch (err) {
      toast({
        title: "Could not load database connections",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDatabaseBusy(false);
    }
  }, [databaseApi, selectedConnectionId, toast]);

  const openDatabasePanel = useCallback(() => {
    setDatabasePanelOpen(true);
    void loadDatabaseConnections();
  }, [loadDatabaseConnections]);

  // The "Connections" top-level view (page.tsx) renders the panel via the connectionsView prop
  // rather than openDatabasePanel(), so load the connection list on entry here. Deferred out of
  // the effect body (setTimeout) so loadDatabaseConnections's synchronous setDatabaseBusy(true)
  // isn't a setState-in-effect — the same pattern the Transform Window preview loop uses.
  useEffect(() => {
    if (!connectionsView) return;
    const id = setTimeout(() => void loadDatabaseConnections(), 0);
    return () => clearTimeout(id);
  }, [connectionsView, loadDatabaseConnections]);

  const saveDatabaseConnection = useCallback(async () => {
    setDatabaseBusy(true);
    setDatabaseStatus("Saving connection...");
    try {
      const config = {
        host: databaseForm.host || undefined,
        port: databaseForm.port ? Number(databaseForm.port) : undefined,
        database: databaseForm.database || undefined,
        schema: databaseForm.schema || undefined,
        username: databaseForm.username || undefined,
        ssl: databaseForm.ssl,
        privacy: databaseForm.privacy,
        connectionString: databaseForm.connectionString || undefined,
        account: databaseForm.account || undefined,
        warehouse: databaseForm.warehouse || undefined,
        role: databaseForm.role || undefined,
        projectId: databaseForm.projectId || undefined,
        dataset: databaseForm.dataset || undefined,
        location: databaseForm.location || undefined,
        baseUrl: databaseForm.baseUrl || undefined,
        recordsPath: databaseForm.recordsPath || undefined,
        paginationStrategy:
          databaseForm.engine === "http"
            ? databaseForm.paginationStrategy
            : undefined,
        pageParam: databaseForm.pageParam || undefined,
        limitParam: databaseForm.limitParam || undefined,
        authMode:
          databaseForm.engine === "http" ? databaseForm.authMode : undefined,
        headerName: databaseForm.headerName || undefined,
        vectorProvider:
          databaseForm.engine === "vector"
            ? databaseForm.vectorProvider
            : undefined,
        collection: databaseForm.collection || undefined,
        namespace: databaseForm.namespace || undefined,
      };
      const secrets = {
        password: databaseForm.password || undefined,
        connectionString: databaseForm.connectionString || undefined,
        serviceAccountJson: databaseForm.serviceAccountJson || undefined,
        privateKey: databaseForm.privateKey || undefined,
        token: databaseForm.token || undefined,
      };
      const name =
        databaseForm.name.trim() ||
        `${DATABASE_ENGINE_LABEL[databaseForm.engine] ?? databaseForm.engine} connection`;
      const data = await databaseApi<{ connection: DatabaseConnectionPublic }>(
        "/api/studio/database/connections",
        {
          method: "POST",
          body: JSON.stringify({
            name,
            engine: databaseForm.engine,
            adminMode: databaseForm.adminMode,
            config,
            secrets,
          }),
        },
      );
      setDatabaseConnections((prev) => [
        data.connection,
        ...prev.filter((c) => c.id !== data.connection.id),
      ]);
      setSelectedConnectionId(data.connection.id);
      setDatabaseForm(initialDatabaseForm(databaseForm.engine));
      setNewConnectionOpen(false);
      setDatabaseStatus("Connection saved.");
      toast({
        title: "Database connection saved",
        description: `${data.connection.name} is ready for schema discovery.`,
      });
      return data.connection;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setDatabaseStatus(message);
      toast({ title: "Could not save connection", description: message });
      return null;
    } finally {
      setDatabaseBusy(false);
    }
  }, [databaseApi, databaseForm, toast]);

  const testDatabaseConnection = useCallback(
    async (connectionId: string) => {
      setDatabaseBusy(true);
      setDatabaseStatus("Testing connection...");
      try {
        const data = await databaseApi<{
          ok: boolean;
          message?: string;
          error?: string;
        }>(`/api/studio/database/connections/${connectionId}/test`, {
          method: "POST",
          body: "{}",
        });
        setDatabaseStatus(data.message || "Connection succeeded.");
        toast({
          title: "Connection test passed",
          description: data.message || "The database responded successfully.",
        });
        await loadDatabaseConnections(connectionId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setDatabaseStatus(message);
        toast({ title: "Connection test failed", description: message });
      } finally {
        setDatabaseBusy(false);
      }
    },
    [databaseApi, loadDatabaseConnections, toast],
  );

  const loadDatabaseSchema = useCallback(
    async (connectionId: string, refresh = false) => {
      setDatabaseBusy(true);
      setDatabaseStatus(refresh ? "Refreshing schema..." : "Loading schema...");
      try {
        const data = await databaseApi<{ schema: SchemaSnapshot }>(
          `/api/studio/database/connections/${connectionId}/schema${refresh ? "?refresh=true" : ""}`,
        );
        setDatabaseSchema(data.schema);
        setSelectedTable(null);
        setDatabasePreview(null);
        setDatabaseConnections((prev) =>
          prev.map((conn) =>
            conn.id === connectionId
              ? { ...conn, schemaCache: data.schema }
              : conn,
          ),
        );
        setDatabaseStatus("Schema loaded.");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setDatabaseStatus(message);
        toast({ title: "Could not load schema", description: message });
      } finally {
        setDatabaseBusy(false);
      }
    },
    [databaseApi, toast],
  );

  const previewDatabaseTable = useCallback(
    async (connectionId: string, table: TableMeta) => {
      setDatabaseBusy(true);
      setSelectedTable(table);
      setDatabaseStatus("Loading preview...");
      try {
        const result = await databaseApi<DatabaseRowsResult>(
          `/api/studio/database/connections/${connectionId}/preview`,
          {
            method: "POST",
            body: JSON.stringify({
              tableRef: table.ref,
              limit: 200,
              format: "json",
            }),
          },
        );
        setDatabasePreview(result);
        setDatabaseStatus(`${result.rows.length} preview rows loaded.`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setDatabaseStatus(message);
        toast({ title: "Could not preview table", description: message });
      } finally {
        setDatabaseBusy(false);
      }
    },
    [databaseApi, toast],
  );

  // ─── New generalized import function ──────────────────────────────────────
  const importDatabaseTable = useCallback(
    async (connectionId: string, table: TableMeta, mode: DatabaseImportMode = "live") => {
      const { previewLimit, queryBacked } = resolveImportMode(mode);
      const key = databaseTableKey(connectionId, table.ref, mode);
      if (importedTableKeys.has(key)) {
        toast({
          title: "Already imported",
          description: `${tableDisplayName(table.ref)} is already in your files.`,
        });
        return null;
      }

      setDatabaseBusy(true);
      setDatabaseStatus(`Importing ${tableDisplayName(table.ref)}...`);
      try {
        // Fetch preview if not already cached for this table
        let preview = await databaseApi<DatabaseRowsResult>(
          `/api/studio/database/connections/${connectionId}/preview`,
          {
            method: "POST",
            body: JSON.stringify({
              tableRef: table.ref,
              limit: previewLimit,
              format: "json",
            }),
          },
        );

        const tokenResult = await databaseApi<{
          binding: DatabaseDatasetBinding;
          token: string;
        }>("/api/studio/database/datasets/token", {
          method: "POST",
          body: JSON.stringify({
            connectionId,
            tableRef: table.ref,
            rowCountEstimate:
              preview.rowCountEstimate ?? table.rowCountEstimate ?? null,
            previewLimit: preview.rows.length,
          }),
        });

        let snapshotTruncated = false;
        let snapshotConsistency: "key" | "offset" | undefined;
        if (mode === "snapshot") {
          setDatabaseStatus(`Copying ${tableDisplayName(table.ref)}...`);
          const copy = await readDatabaseSnapshot(options => databaseApi<DatabaseRowsResult>("/api/studio/database/datasets/batch", {
            method: "POST", body: JSON.stringify({ token: tokenResult.token, format: "json", ...options }),
          }));
          preview = copy;
          snapshotTruncated = copy.truncated;
          snapshotConsistency = copy.consistency;
        }

        // Each import owns its saved preview/snapshot. The server's binding ID
        // identifies a table, so reusing it would overwrite an earlier version's blob.
        const id = `${tokenResult.binding.serverDatasetId}-${mode}-${genId()}`;
        const name = `${tableDisplayName(table.ref)}${mode === "snapshot" ? " (snapshot)" : ""}`;
        const blobKey = `dataset-${id}`;
        await persistDatasetBlob(blobKey, preview.headers, preview.rows);
        const source: DataSource = {
          access: "inline",
          id,
          name,
          headers: preview.headers,
          rows: preview.rows,
          records: preview.records,
          parsed: { headers: preview.headers, rows: preview.rows },
          format: "database",
          size: new Blob([JSON.stringify({ headers: preview.headers, rows: preview.rows })]).size,
          addedAt: Date.now(),
          sourceKind: "databaseQuery",
          connectionId,
          serverDatasetId: tokenResult.binding.serverDatasetId,
          tableRef: table.ref,
          queryBacked,
          rowCountEstimate:
            preview.rowCountEstimate ?? table.rowCountEstimate ?? null,
          databaseToken: tokenResult.token,
          blobKey,
        };

        const asset = upsertAsset({
          id,
          type: "dataSource",
          name,
          status: "ready",
          module: "dataHub",
          metadata: {
            format: "database",
            size: source.size,
            rowCount: source.rows.length,
            columnCount: source.headers.length,
            blobKey,
            schema: { headers: source.headers },
            // Provenance for the library — read by migrate.ts into DatasetVersion.databaseRef.
            // Not consumed for behavior (the live query-backed path uses `source` above directly).
            connectionId,
            dbEngine: table.ref.engine,
            dbTable: tableDisplayName(table.ref),
            dbTableRef: table.ref,
            dbImportMode: mode,
            dbRowCountEstimate: source.rowCountEstimate,
            dbSnapshotTruncated: snapshotTruncated,
            dbSnapshotConsistency: snapshotConsistency,
          },
        });
        const assetId = asset?.id || id;

        const loaded: LoadedFile = {
          id: source.id || genId(),
          name,
          file: new File([], `${name}.database`),
          size: source.size ?? 0,
          parsed: { headers: source.headers, rows: source.rows },
          type: "database",
          databaseBinding: tokenResult.binding,
          databaseToken: tokenResult.token,
          blobKey,
        };

        setInternalFiles((prev) => [
          loaded,
          ...prev.filter(
            (file) => !(file.name === name && file.type === "database"),
          ),
        ]);

        onDataRegistryChange((prev) => ({
          sources: [
            source,
            ...prev.sources.filter((item) => item.id !== assetId),
          ],
          activeId: assetId,
        }));

        bumpCounter("datasetsLoaded");
        logActivity(`Imported database table ${name} (${mode})`);
        toast({
          title: mode === "snapshot" ? "Table snapshotted" : "Table imported (live)",
          description:
            mode === "snapshot"
              ? `${name}, copied ${preview.rows.length.toLocaleString()} rows${snapshotTruncated ? " (truncated at 25,000 rows)" : ""}.${snapshotConsistency === "offset" ? " Read by position; changes at the source during import can affect the copy." : ""}`
              : `${name} added to your files, streams live from the source.`,
        });
        return assetId;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        toast({
          title: `Could not import ${tableDisplayName(table.ref)}`,
          description: message,
        });
        return null;
      } finally {
        setDatabaseBusy(false);
      }
    },
    [databaseApi, onDataRegistryChange, toast, importedTableKeys],
  );

  // ─── Pipeline writes (how pipelines may write to a connection; off by default) ───
  const saveWritePolicy = useCallback(
    async (connectionId: string, policy: WritePolicy) => {
      const data = await databaseApi<{ connection: DatabaseConnectionPublic }>(`/api/studio/database/connections/${connectionId}`, {
        method: "PATCH",
        body: JSON.stringify({ writePolicy: policy }),
      });
      setDatabaseConnections((prev) => prev.map((c) => (c.id === connectionId ? { ...data.connection, schemaCache: c.schemaCache ?? data.connection.schemaCache } : c)));
      toast({ title: "Pipeline writes updated", description: policy.mode === "off" ? "Pipelines can read from this connection but not write to it." : `Pipelines may write to it: ${policy.mode}.` });
    },
    [databaseApi, toast],
  );
  // ─── Privacy level of a connection (where its data may go) ───
  useEffect(() => rememberConnectionPrivacy(databaseConnections), [databaseConnections]);
  const saveConnectionPrivacy = useCallback(
    async (connectionId: string, privacy: PrivacyLevel) => {
      const data = await databaseApi<{ connection: DatabaseConnectionPublic }>(`/api/studio/database/connections/${connectionId}`, {
        method: "PATCH",
        body: JSON.stringify({ config: { privacy } }),
      });
      setDatabaseConnections((prev) => prev.map((c) => (c.id === connectionId ? { ...data.connection, schemaCache: c.schemaCache ?? data.connection.schemaCache } : c)));
      toast({ title: "Privacy level updated", description: `${PRIVACY_INFO[privacy].label}: ${PRIVACY_INFO[privacy].description}` });
    },
    [databaseApi, toast],
  );
  // ─── Native SQL on a connection ───
  const runNativeSql = useCallback(
    (connectionId: string, body: SqlRequestBody) => databaseApi<SqlResponse>(`/api/studio/database/connections/${connectionId}/query`, { method: "POST", body: JSON.stringify(body) }),
    [databaseApi],
  );
  const loadConnectionWrites = useCallback(
    async (connectionId: string): Promise<WriteLogRow[]> => {
      const data = await databaseApi<{ writes: WriteLogRow[] }>(`/api/studio/database/connections/${connectionId}/writes`);
      return data.writes;
    },
    [databaseApi],
  );

  // ─── Delete connection ─────────────────────────────────────────────────────
  const deleteConnection = useCallback(
    async (connectionId: string) => {
      if (!(await askConfirm("Delete this connection? The saved details for it are removed; the database itself is not touched.", { title: "Delete this connection?", kind: "danger", okLabel: "Delete" })))
        return;
      setDatabaseBusy(true);
      try {
        await databaseApi(`/api/studio/database/connections/${connectionId}`, {
          method: "DELETE",
        });
        setDatabaseConnections((prev) =>
          prev.filter((c) => c.id !== connectionId),
        );
        if (selectedConnectionId === connectionId) {
          setSelectedConnectionId(null);
          setDatabaseSchema(null);
          setSelectedTable(null);
          setDatabasePreview(null);
        }
        toast({
          title: "Connection deleted",
          description: "The connection has been removed.",
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        toast({ title: "Could not delete connection", description: message });
      } finally {
        setDatabaseBusy(false);
      }
    },
    [databaseApi, selectedConnectionId, toast],
  );

  // Restore lightweight dataset previews from the project manifest. The raw
  // File handle intentionally stays out of the manifest; the saved preview is
  // enough to reconnect Data Hub, dashboard, and Model Builder after reload.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Data Hub mirrors project registry updates into its local file preview list.
    setInternalFiles((previous) => {
      const existingKeys = new Set(
        previous.map((f) => `${f.name}::${f.folder ?? ""}`),
      );
      const restored = dataRegistry.sources
        .filter(
          (source) =>
            !previous.some(
              (file) =>
                file.name === source.name && file.folder === source.folderPath,
            ),
        )
        .map((source): LoadedFile => {
          const validTypes: LoadedFile["type"][] = [
            "csv",
            "tsv",
            "psv",
            "jsonl",
            "xml",
            "json",
            "txt",
            "xlsx",
            "parquet",
            "arrow",
            "avro",
            "sqlite",
            "pdf",
            "docx",
            "rtf",
            "srt",
            "vtt",
            "markdown",
            "html",
            "epub",
            "image",
            "tiff",
            "heic",
            "coco",
            "voc",
            "yolo",
            "labelme",
            "audio",
            "video",
            "geojson",
            "topojson",
            "kml",
            "kmz",
            "hdf5",
            "netcdf",
            "stata",
            "sas",
            "spss",
            "mat",
            "orc",
            "npy",
            "npz",
            "safetensors",
            "onnx",
            "tfrecord",
            "ply",
            "obj",
            "stl",
            "gltf",
            "glb",
            "nifti",
            "dicom",
            "binary",
            "database",
          ];
          const type = validTypes.includes(source.format as LoadedFile["type"])
            ? (source.format as LoadedFile["type"])
            : "csv";

          return {
            id: source.id || genId(),
            name: source.name,
            file: new File([], source.name),
            folder: source.folderPath,
            size: source.size ?? 0,
            parsed:
              source.access === "inline"
                ? { headers: source.headers, rows: source.rows }
                : { headers: source.headers, rows: [] },
            type,
            cursorBacked: source.access === "cursor",
            blobKey: source.access === "cursor" ? source.blobKey : undefined,
            rowIndex: source.access === "cursor" ? source.rowIndex : undefined,
          };
        });
      return restored.length ? [...previous, ...restored] : previous;
    });
  }, [dataRegistry.sources]);

  useEffect(() => {
    const needsHydration = internalFiles.filter(
      (f) => f.cursorBacked && f.blobKey && (f.parsed?.rows.length ?? 0) === 0,
    );
    if (!needsHydration.length) return;

    needsHydration.forEach(async (f) => {
      try {
        const source = dataRegistry.sources.find(
          (s) => s.access === "cursor" && s.id === f.id,
        );
        if (!source || source.access !== "cursor") return;
        const cursor = await openCursorForSource(source);
        const sampleRows = await cursor.getSampleRows(200);
        setInternalFiles((prev) =>
          prev.map((file) =>
            file.id === f.id
              ? {
                  ...file,
                  parsed: { headers: cursor.headers, rows: sampleRows },
                }
              : file,
          ),
        );
        // also refresh headers/rows table state if this file is currently selected
        setSelectedInternalFile((sel) =>
          sel?.id === f.id
            ? { ...sel, parsed: { headers: cursor.headers, rows: sampleRows } }
            : sel,
        );
      } catch {
        /* leave empty on failure */
      }
    });
  }, [internalFiles, dataRegistry.sources]);

  // Rehydrate inline datasets that were too large to persist in full and were
  // spilled to OPFS (see emitToRegistry / INLINE_MANIFEST_CAP_BYTES). Runs once
  // per spill key per session — the key is only ever set on sources restored
  // from a saved project, never on a freshly emitted in-memory source.
  useEffect(() => {
    const needsSpillHydration = dataRegistry.sources.filter(
      (s): s is InlineDataSource =>
        s.access === "inline" &&
        !!s.inlineSpillKey &&
        !hydratedSpillKeysRef.current.has(s.inlineSpillKey),
    );
    if (!needsSpillHydration.length) return;

    needsSpillHydration.forEach(async (source) => {
      const key = source.inlineSpillKey!;
      hydratedSpillKeysRef.current.add(key);
      try {
        const blob = await getBlob(key);
        if (!blob) return;
        const full = JSON.parse(await blob.text()) as {
          headers: string[];
          rows: DataHubCell[][];
          records: Record<string, DataHubCell>[];
        };
        onDataRegistryChange((prev) => ({
          ...prev,
          sources: prev.sources.map((s) =>
            s.id === source.id
              ? {
                  ...s,
                  headers: full.headers,
                  rows: full.rows,
                  records: full.records,
                  parsed: { headers: full.headers, rows: full.rows },
                }
              : s,
          ),
        }));
      } catch {
        hydratedSpillKeysRef.current.delete(key); // allow retry on next change
      }
    });
  }, [dataRegistry.sources, onDataRegistryChange]);

  // Expose stable aliases for the rest of the component
  const loadedFiles = internalFiles;
  const selectedFile = selectedInternalFile;

  // Live-wires chunk 5's DuckDB engine into the EDA overview: LoadedFile always retains the
  // original File object, so this registers it directly with the engine (no OPFS/ingest changes
  // needed) and upgrades EDAPanel from the loaded preview sample to a real full-dataset profile
  // for the ~7 formats DuckDB can read (csv/tsv/psv/json/jsonl/parquet/arrow). Null for every
  // other format — EDAPanel's existing preview-sample profiling stays the permanent fallback.
  const duckdbProfileSource = useDuckDbProfileSource(workspaceOpen && previewTab === "overview" && edaMode === "complete" ? selectedFile?.file ?? null : null, selectedFile?.formatId ?? selectedFile?.type);

  // Real "Open Transform Window" entry point — the whole feature (folding, session, dual-path
  // execution, join/union) existed but had no way for a user to actually reach it; nothing
  // mounted TransformWindow anywhere. Reuses duckdbProfileSource's own already-registered engine
  // + tableSql (no second file registration) rather than loading the primary dataset through
  // loadDatasetSource.ts a second time — that helper is used for the *secondary* (join/union)
  // side instead, where no such live registration already exists.
  const [transformWindowSource, setTransformWindowSource] = useState<{
    datasetId: string;
    baseSampleDf: DataFrame;
    baseTableSql: string;
    baseVersionId: string;
    engine: EngineHandle;
    ownsEngine: boolean;
    /** Set only when opened from ProfileView's "Fix in Transform" — pre-seeds the fixing step. */
    initialSteps?: StepSpec[];
  } | null>(null);

  useEffect(() => {
    if (!transformWindowSource?.ownsEngine) return;
    const engine = transformWindowSource.engine;
    return () => { void engine.close().catch(() => {}); };
  }, [transformWindowSource]);

  // A second, dataset-id-keyed way to open the same TransformWindow — for a caller (ProfileView)
  // that already has a real Dataset id and no LoadedFile at all (e.g. a dataset from a prior
  // session that was never loaded into this browser tab's legacy file list). Resolves its own
  // fresh engine/source via loadDatasetSource.ts rather than depending on
  // duckdbProfileSource/selectedFile — the exact resolution TransformWindow itself already needs,
  // and the same one join/union's secondary-dataset picker already uses.
  const handleOpenTransformForDataset = useCallback(
    async (datasetId: string, seedSteps?: StepSpec[]) => {
      const projectId = getActiveProject()?.id;
      const dataset = useDatasetStore.getState().datasets[datasetId];
      if (!projectId || !dataset) {
        toast({ title: "Dataset isn't ready yet", description: "Give it a moment and try again." });
        return;
      }
      let engine: EngineHandle | null = null;
      try {
        engine = withScopedFiles(await createEngine());
        const resolved = await loadDatasetSource(projectId, datasetId, engine, 10000);
        if (getActiveProject()?.id !== projectId) { await engine.close().catch(() => {}); return; }
        if (!resolved) {
          engine.close().catch(() => {});
          toast({ title: "Can't open in Transform", description: "This file's format isn't one DuckDB can read directly." });
          return;
        }
        setTransformWindowSource({
          datasetId,
          baseSampleDf: resolved.sampleDf,
          baseTableSql: resolved.tableSql,
          baseVersionId: dataset.currentVersionId,
          engine,
          ownsEngine: true,
          initialSteps: seedSteps && seedSteps.length > 0 ? seedSteps : undefined,
        });
        setTransformWindowOpen(true);
      } catch (error) {
        await engine?.close().catch(() => {});
        toast({ title: "Can't open in Transform", description: error instanceof Error ? error.message : String(error) });
      }
    },
    [toast],
  );

  const openingTransformFeature = useRef<Promise<void> | null>(null);
  useSearchReveal("data", async destination => {
    if (destination.surface !== "transform") return true;
    if (transformWindowOpen) return false; // The mounted ribbon reveals its matching tab.
    const datasetId = dataRegistry.activeId;
    if (!datasetId) {
      toast({ title: "Choose a dataset to open Transform", description: "Select a dataset in Data Hub, then open its Transform window." });
      return true;
    }
    if (!openingTransformFeature.current) openingTransformFeature.current = handleOpenTransformForDataset(datasetId);
    await openingTransformFeature.current;
    openingTransformFeature.current = null;
    return false; // Leave the request for the ribbon after the window mounts.
  });

  // The file workspace's "Open Transform Window" button. It used to read the workspace's own copy of the file (the one registered for
  // profiling) while labelling the session with the dataset's current version: after a restore, or a Transform that made a new version,
  // the two differ, and the new version would have been computed from rows other than the version it names as its parent. It now opens
  // the same way every other entry point does, from the current version's stored file.
  const handleOpenTransformWindow = useCallback(async () => {
    if (!selectedFile) return;
    await handleOpenTransformForDataset(selectedFile.id);
  }, [selectedFile, handleOpenTransformForDataset]);

  // Helper to generate short IDs
  const genId = () =>
    Date.now().toString(36) + Math.random().toString(36).slice(2);

  async function persistDatasetBlob(
    blobKey: string,
    headers: string[],
    rows: DataHubCell[][],
  ) {
    await storeBlob(
      blobKey,
      new Blob([JSON.stringify({ headers, rows })], {
        type: "application/json",
      }),
    );
  }

  async function persistRowIndexBlob(blobKey: string, rowIndex: RowIndex) {
    await storeBlob(
      blobKey,
      new Blob([JSON.stringify(rowIndex)], {
        type: "application/json",
      }),
    );
  }

  // ─── Emit a LoadedFile (if it has parsed data) to the registry ───────────
  //
  // Storage/model write path — chunk 3/5 wiring (2026-09-08). Prefers a real, per-project
  // content-addressed blob (putBlob) and a native datasetStore.addDataset/addVersion write over
  // the old flat storeBlob + ProjectAsset.metadata.dataset legacy shape. Falls back to that
  // legacy path unchanged whenever there's no active project yet or the new path throws for any
  // reason — ingest must never hard-fail because of this, the same best-effort discipline
  // recipe/profile persistence already established elsewhere this session. addDataset's `id`
  // override keeps LoadedFile.id/DataSource.id/ProjectAsset.id/Dataset.id identical, preserving
  // the "one file, one id, everywhere" invariant chunk 2's own fix already established.
  const emitToRegistry = useCallback(
    async (f: LoadedFile, id: string) => {
      if (!f.parsed) return;

      let nativeDatasetId: string | null = null;
      if (!f.blobKey) {
        const nativeProjectId = getActiveProject()?.id;
        if (nativeProjectId) {
          try {
            const stored = await putBlob(nativeProjectId, f.file);
            // Preserve the actual parsed table. Re-reading raw bytes alone loses
            // delimiter/encoding/header overrides and a selected workbook sheet.
            const parsed = await putBlob(nativeProjectId, new Blob([JSON.stringify(f.parsed)], { type: "application/json" }));
            const primaryAsset: DatasetAsset = {
              treeId: "",
              path: f.name,
              parentPath: "",
              name: f.name,
              nameLower: f.name.toLowerCase(),
              kind: "file",
              role: "primary",
              formatId: f.formatId ?? f.type,
              blob: { hash: stored.hash, size: stored.size, contentType: f.file.type || undefined },
              parsedTable: { hash: parsed.hash, size: parsed.size, contentType: "application/json" },
              headers: f.parsed.headers,
              rowCount: f.parsed.rows.length,
              addedAt: Date.now(),
            };
            const dataset = await useDatasetStore.getState().addDataset({
              id,
              name: f.name,
              kind: "tabular",
              origin: "data_hub",
              folderPath: f.folder,
              initialVersion: {
                createdBy: "import",
                assets: [primaryAsset],
                primaryAssetPath: f.name,
                stats: {
                  fileCount: 1,
                  totalBytes: stored.size,
                  rowCount: f.parsed.rows.length,
                  columnCount: f.parsed.headers.length,
              },
              },
            });
            f.blobKey = stored.hash;
            nativeDatasetId = dataset.id;
          } catch {
            // Falls through to the legacy path below — f.blobKey is still unset, so the next
            // block runs exactly as it did before this native path existed.
          }
        }
      }

      const blobKey = f.blobKey || `dataset-${id}`;
      if (!f.blobKey) {
        await persistDatasetBlob(blobKey, f.parsed.headers, f.parsed.rows);
        f.blobKey = blobKey;
      }
      const records = f.parsed.rows.map((row) => {
        const rec: Record<string, DataHubCell> = {};
        f.parsed!.headers.forEach((h, i) => {
          rec[h] = row[i];
        });
        return rec;
      });
      const source: DataSource = {
        access: "inline",
        id,
        name: f.name,
        folderPath: f.folder,
        formatId: f.type,
        headers: f.parsed.headers,
        rows: f.parsed.rows,
        records,
        parsed: { headers: f.parsed.headers, rows: f.parsed.rows },
        format: f.type,
        size: f.size ?? f.file.size,
        blobKey,
        addedAt: Date.now(),
      };

      // Keep the live in-memory registry populated with the FULL dataset —
      // the manifest cap below only affects what gets persisted to localStorage.
      onDataRegistryChange((prev) => {
        const existingIdx = prev.sources.findIndex((s) => s.id === id);
        const sources =
          existingIdx >= 0
            ? prev.sources.map((s, i) => (i === existingIdx ? source : s))
            : [...prev.sources, source];
        return { sources, activeId: id };
      });

      if (nativeDatasetId) {
        // datasetStore.addDataset/addVersion above already created and populated the
        // ProjectAsset, with the new pointer-only metadata shape chunk 2 introduced specifically
        // to not need the spill-to-OPFS cap below (that cap exists only to keep the *legacy*
        // localStorage-backed metadata.dataset small) — writing the legacy upsertAsset on top of
        // it here would silently overwrite that correct shape back into the old nested one.
        setActiveAsset("datasetId", nativeDatasetId);
        onDataRegistryChange((prev) => ({ ...prev, activeId: nativeDatasetId! }));
        return;
      }

      const shouldSpill = shouldSpillInline(source.headers, source.rows);
      const inlineSpillKey = shouldSpill ? `inline-spill-${id}` : undefined;
      const persistedDataset: DataSource = shouldSpill
        ? {
            ...source,
            rows: source.rows.slice(0, INLINE_SPILL_PREVIEW_ROWS),
            records: source.records.slice(0, INLINE_SPILL_PREVIEW_ROWS),
            parsed: {
              headers: source.headers,
              rows: source.rows.slice(0, INLINE_SPILL_PREVIEW_ROWS),
            },
            inlineSpillKey,
          }
        : source;

      const asset = upsertAsset({
        id,
        type: "dataSource",
        name: f.name,
        status: "ready",
        module: "dataHub",
        metadata: {
          format: f.type,
          folderPath: f.folder,
          size: f.size ?? f.file.size,
          rowCount: source.rows.length,
          columnCount: source.headers.length,
          dataset: persistedDataset,
          blobKey,
          schema: { headers: f.parsed.headers },
        },
      });
      const assetId = asset?.id || id;
      setActiveAsset("datasetId", assetId);
      onDataRegistryChange((prev) => ({ ...prev, activeId: assetId }));

      if (shouldSpill && inlineSpillKey) {
        hydratedSpillKeysRef.current.add(inlineSpillKey);
        const payload = JSON.stringify({
          headers: source.headers,
          rows: source.rows,
          records: source.records,
        });
        storeBlob(
          inlineSpillKey,
          new Blob([payload], { type: "application/json" }),
        ).catch((err) => {
          toast({
            title: "Could not save full dataset offline",
            description: err instanceof Error ? err.message : String(err),
          });
        });
      }
    },
    [onDataRegistryChange, toast],
  );

  // ─── Media manifest rows (images/audio/video) ─────────────────────────────
  // Shared by addFile's per-file path and the folder-batch merge paths in
  // handleOpenFolder/handleDroppedFiles below — extracted so a whole folder of
  // labeled images can be merged into ONE manifest table instead of one
  // one-row dataset per file, without changing addFile's per-file contract.

  interface MediaBatchItem {
    row: ManifestRowInput;
    extraHeaders: string[];
    loaded: LoadedFile;
  }

  const buildMediaManifestRow = useCallback(
    async (
      file: File,
      folder: string | undefined,
      formatId: string,
      // The caller's own job context — importFileJob's single-media-file branch passes its own
      // ctx directly (this file already IS the job); readMediaBatch passes one whose progress
      // lines are muted, since it reports the whole set (many files become ONE manifest dataset
      // afterward instead of one registered dataset each).
      ctx: JobContext,
      // `quiet`: a batch of thousands (an archive's pictures) reports its failures once at the end, not one toast per file.
      options?: { quiet?: boolean },
    ): Promise<MediaBatchItem | null> => {
      const id = genId();
      let mediaKey = `media-${id}`;
      const nativeProjectId = getActiveProject()?.id;
      let usedNativeStorage = false;
      try {
        // Stage 4 of the ingest rewire (chunk 3/5, 2026-09-09): prefer putBlob's real
        // per-project content hash for each media file, falling back to the exact original flat
        // storeBlob path on any failure or missing project — same discipline as Stages 1-3. This
        // manifest row's own dataset (the table itself, registered by emitToRegistry via
        // registerMediaResult below) already went through this wiring in Stage 1; only the
        // per-row media blob was still on the old flat path until now. mediaStore.ts's
        // resolveMediaRef and public/tfjs-worker.js's dlwayResolveMediaBlob both know how to
        // read either shape — see their own comments for why the worker needed a separate,
        // deliberately minimal vanilla-JS port of the same resolution logic (it can't import
        // this app's TS modules).
        if (nativeProjectId) {
          try {
            const stored = await putBlob(nativeProjectId, file, {
              signal: ctx.signal,
              onProgress: createByteReporter(ctx.report, { total: file.size, stage: "Storing…" }),
            });
            mediaKey = stored.hash;
            usedNativeStorage = true;
          } catch (err) {
            // Same reasoning as the other ingest stages: a real cancellation must propagate, not
            // silently retry via the legacy (unabortable) storeBlob path.
            if (ctx.signal.aborted) throw err;
            // Any other failure falls through to the legacy path below.
          }
        }
        if (!usedNativeStorage) {
          await storeBlob(mediaKey, file);
        }
        ctx.report({ stage: "Parsing…" });
        const meta = await workerParseMediaMeta(file, formatId).catch(
          () => ({}) as MediaMeta,
        );
        const isImageFile =
          formatId === "image" || formatId === "tiff" || formatId === "heic";
        const isVolumeFile = formatId === "nifti" || formatId === "dicom";
        const manifestRow: ManifestRowInput = {
          sample_id: id,
          media_ref: mediaKey,
          file_name: file.name,
          folder: folder ?? "",
          size_bytes: file.size,
          label: folder ? folder.split("/").pop() || "" : "",
        };
        let extraHeaders: string[];
        if (isImageFile) {
          manifestRow.width = meta.width ?? "";
          manifestRow.height = meta.height ?? "";
          extraHeaders = ["width", "height", "label"];
          if (meta.georeferenced) {
            manifestRow.bbox = meta.bbox ? JSON.stringify(meta.bbox) : "";
            manifestRow.epsg_code = meta.epsgCode ?? "";
            extraHeaders = ["width", "height", "bbox", "epsg_code", "label"];
          }
        } else if (isVolumeFile) {
          if (formatId === "nifti") {
            manifestRow.width = meta.width ?? "";
            manifestRow.height = meta.height ?? "";
            manifestRow.depth = meta.depth ?? "";
            manifestRow.timepoints = meta.timepoints ?? "";
            manifestRow.voxel_dtype = meta.voxelDtype ?? "";
            manifestRow.pixel_dims = meta.pixelDims ? JSON.stringify(meta.pixelDims) : "";
            extraHeaders = [
              "width",
              "height",
              "depth",
              "timepoints",
              "voxel_dtype",
              "pixel_dims",
              "label",
            ];
          } else {
            manifestRow.rows = meta.rows ?? "";
            manifestRow.columns = meta.columns ?? "";
            manifestRow.modality = meta.modality ?? "";
            manifestRow.bits_allocated = meta.bitsAllocated ?? "";
            extraHeaders = ["rows", "columns", "modality", "bits_allocated", "label"];
          }
        } else {
          manifestRow.duration_s = meta.durationSec ?? "";
          manifestRow.sample_rate = meta.sampleRate ?? "";
          manifestRow.channels = meta.channels ?? "";
          manifestRow.codec = meta.codec ?? "";
          manifestRow.title = meta.title ?? "";
          manifestRow.artist = meta.artist ?? "";
          extraHeaders = [
            "duration_s",
            "sample_rate",
            "channels",
            "codec",
            "title",
            "artist",
            "label",
          ];
        }
        const { headers, rows } = buildManifestTable([manifestRow], extraHeaders);
        const loaded: LoadedFile = {
          id,
          name: file.name,
          file,
          folder,
          size: file.size,
          type: formatId as LoadedFile["type"],
          parsed: { headers, rows },
        };
        return { row: manifestRow, extraHeaders, loaded };
      } catch (err) {
        if (!ctx.signal.aborted && !options?.quiet) {
          const message = err instanceof Error ? err.message : String(err);
          toast({ title: "Failed to load media file", description: message });
        }
        // deleteBlob is a harmless no-op for a real hash (it only ever matches the old flat
        // namespace) — releaseBlob is the real cleanup for the native path, dropping the
        // refCount putBlob just set so gcProject's zero-ref sweep reclaims it instead of leaking
        // a tracked-but-orphaned blob forever.
        deleteBlob(mediaKey).catch(() => {});
        if (usedNativeStorage && nativeProjectId) {
          releaseBlob(nativeProjectId, mediaKey).catch(() => {});
        }
        return null;
      }
    },
    [workerParseMediaMeta, toast],
  );

  // The pictures, sounds and scans of a dropped or picked folder, read as ONE background job into ONE table (see readMediaBatch), not a job and a dataset for each file. Resolves with
  // the dataset's table once it is registered, or null when it was cancelled or failed (the Jobs screen has the details).
  const runMediaBatchJob = useCallback(
    (name: string, sources: MediaSource[], onJob?: (jobId: string) => void): Promise<LoadedFile | null> => {
      const jobId = genId();
      onJob?.(jobId);
      const projectId = getActiveProject()?.id ?? "";
      return new Promise((resolve) => {
        const unsubscribe = useJobStore.subscribe((state) => {
          const job = state.jobs[jobId];
          if (!job) return;
          if (job.state === "done") {
            unsubscribe();
            resolve((job.resultRefs as { loaded?: LoadedFile } | undefined)?.loaded ?? null);
          } else if (job.state === "failed" || job.state === "cancelled") {
            unsubscribe();
            resolve(null);
          }
        });
        useJobStore.getState().enqueue({
          id: jobId,
          projectId,
          kind: "import",
          title: `${name} (${sources.length.toLocaleString()} files)`,
          input: { mediaBatch: true, name, sources },
        });
      });
    },
    [],
  );

  // Registers a (possibly merged) media manifest LoadedFile into the file
  // browser + project registry — the tail end shared by a single media file
  // and a merged folder-batch dataset alike.
  const registerMediaResult = useCallback(
    (loaded: LoadedFile) => {
      setInternalFiles((prev) => {
        const idx = prev.findIndex(
          (f) => f.name === loaded.name && f.folder === loaded.folder,
        );
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = loaded;
          return next;
        }
        return [...prev, loaded];
      });
      emitToRegistry(loaded, loaded.id);
      bumpCounter("datasetsLoaded");
      logActivity(`Loaded dataset ${loaded.name}`);
    },
    [emitToRegistry],
  );

  // Merges N per-file media manifest rows (gathered while walking a folder)
  // into ONE manifest table/dataset, so a folder of class-labeled images
  // (train/cats/*.jpg, train/dogs/*.jpg) becomes one trainable N-row dataset
  // instead of N one-row datasets.
  const buildMergedMediaLoaded = useCallback(
    (items: MediaBatchItem[], batchName: string): LoadedFile => {
      const headersUnion = unionExtraHeaders(items.map((it) => it.extraHeaders));
      const { headers, rows } = buildManifestTable(items.map((it) => it.row), headersUnion);
      const size = items.reduce(
        (sum, it) => sum + (typeof it.row.size_bytes === "number" ? it.row.size_bytes : 0),
        0,
      );
      return {
        id: genId(),
        name: batchName,
        file: new File([], batchName),
        folder: undefined,
        size,
        type: items[0].loaded.type,
        parsed: { headers, rows },
      };
    },
    [],
  );

  // Reads a set of pictures, sounds or scans into manifest rows inside ONE job: the rows of one table, not one job and one dataset a file. Used for the media of an archive and for
  // a dropped or picked folder. A few files are stored and read at once (one at a time when the pace is gentle), the page is handed back every few files, and the job reports the
  // whole set. Cancelling, or a failure part-way, lets go of the stored copies of the files read so far, so nothing is left behind.
  const readMediaBatch = useCallback(
    async (ctx: JobContext, sources: MediaSource[]): Promise<{ items: MediaBatchItem[]; unreadable: number; unreadableNames: string[] }> => {
      const items: MediaBatchItem[] = [];
      const total = sources.length;
      let unreadable = 0;
      const unreadableNames: string[] = [];
      const pacer = createPacer(getImportPace, ctx.signal);
      // Each file's own progress lines are left out: this job reports the whole set.
      const rowCtx: JobContext = { ...ctx, report: () => {} };
      const emptyFile = new File([], "");
      try {
        for (let i = 0; i < total; ) {
          ctx.signal.throwIfAborted();
          const batch = sources.slice(i, i + (getImportPace() === "gentle" ? 1 : MEDIA_READ_PARALLEL));
          const built = await Promise.all(
            batch.map(async (source) => {
              const file = source.read();
              const item = await buildMediaManifestRow(file, source.folder, source.formatId, rowCtx, { quiet: true });
              source.done?.();
              return { item, name: file.name };
            }),
          );
          for (const { item, name } of built) {
            // Only the first row keeps its file and table: the rest are rows, and the files are in the project's store.
            if (item) items.push(items.length === 0 ? item : { ...item, loaded: { ...item.loaded, file: emptyFile, parsed: undefined } });
            else {
              unreadable++;
              unreadableNames.push(name);
            }
          }
          const before = i;
          i += batch.length;
          if (Math.floor(i / 10) !== Math.floor(before / 10) || i === total) {
            ctx.report({ stage: "Reading files…", unit: "files", done: i, total, pct: (i / total) * 100 });
          }
          for (let n = 0; n < batch.length; n++) await pacer.tick();
        }
      } catch (err) {
        await releaseMediaItems(items);
        throw err;
      }
      return { items, unreadable, unreadableNames };
    },
    [buildMediaManifestRow],
  );

  // Picks a dataset name for a merged batch: the shared top-level folder
  // segment if every item came from the same root, otherwise a generic
  // fallback (drag-and-drop has no single canonical root the way a directory
  // picker's dirHandle.name does — a user can drag multiple sibling folders
  // or loose files together in one drop).
  function resolveBatchName(folders: (string | undefined)[], count: number): string {
    const roots = new Set(
      folders.map((f) => (f ? f.split("/")[0] : "")).filter(Boolean),
    );
    if (roots.size === 1) return [...roots][0]!;
    return `Imported media (${count} files)`;
  }

  // ─── Load file content ────────────────────────────────────────────────────
  // addFile enqueues a real job (kind "import") and resolves once it reaches a terminal state —
  // its external contract (a directly-awaited Promise<{loaded, id}>) is unchanged from before the
  // job-system swap, since every one of its ~6 callers below needs the result synchronously in an
  // await chain (setting selection state, patching Kaggle provenance) — turning them into
  // fire-and-subscribe callers would only add code for no behavioral gain. The actual import work
  // now runs inside importFileJob, a real scheduler-driven JobHandler registered further down, so
  // JobToasts/JobCentre show live progress instead of the old locally-managed ImportQueue state,
  // and DataHub.tsx no longer bypasses the job runner the way that queue did. Has no reactive
  // dependencies (only module-level getActiveProject/useJobStore), so it's a stable identity
  // across renders — unlike the old addFile, whose huge dependency array cascaded fresh identities
  // into handleImportFromUrl/handleImportFromKaggle's own `[addFile]` deps on every change.
  // `signal`, when given, cascades a PARENT operation's own cancellation into this freshly-enqueued
  // CHILD job — needed for real archive-extraction cancellation: an archive's own entries loop
  // awaits addFile() per entry, and without this, a cancel arriving while the last entry's addFile
  // call is already in flight would leave the outer job correctly reporting "cancelled" while that
  // one entry's own job (and the dataset it creates) runs to completion anyway, unaffected — a
  // real, found-by-live-verification gap, not a hypothetical one. Handles both a still-queued
  // child (no AbortController exists for it yet in runner.ts's own controllers Map — cancelJob()
  // would silently no-op — so this flips it straight to "cancelled" via updateJob, the same direct
  // pattern retryJob() itself already uses) and an already-running one (a real controller exists;
  // cancelJob() aborts it for real, letting importFileJob's own signal-checking do the rest).
  const addFile = useCallback(
    (
      file: File,
      folder?: string,
      archiveDepth = 0,
      signal?: AbortSignal,
      // Real overrides for a csv/tsv/psv file, threaded from the Add Data wizard's own
      // parse-options step (design artboard 6a) all the way into the actual ingest parse —
      // previously preview-only (see previewDelimited.ts's own now-stale disclosure comment).
      // Ignored entirely for any other format, and for the recursive archive-entries path (which
      // never passes this) — the wizard's panel only ever shows for a single, non-archive file.
      parseOverrides?: ParseTextOptions,
      // Told the id of the import job as soon as it exists, so a caller can show its progress and cancel it.
      onJob?: (jobId: string) => void,
    ): Promise<{ loaded: LoadedFile; id: string; datasetIds?: string[] }> => {
      const jobId = genId();
      onJob?.(jobId);
      const projectId = getActiveProject()?.id ?? "";
      return new Promise((resolve) => {
        if (signal?.aborted) {
          resolve({ loaded: null as unknown as LoadedFile, id: "" });
          return;
        }
        const onAbort = () => {
          const current = useJobStore.getState().jobs[jobId];
          if (!current) return;
          if (current.state === "queued") {
            useJobStore.getState().updateJob(jobId, { state: "cancelled" });
          } else if (current.state === "running") {
            cancelJob(jobId);
          }
        };
        const unsubscribe = useJobStore.subscribe((state) => {
          const job = state.jobs[jobId];
          if (!job) return;
          if (job.state === "done") {
            unsubscribe();
            signal?.removeEventListener("abort", onAbort);
            resolve(
              (job.resultRefs as { loaded: LoadedFile; id: string; datasetIds?: string[] } | undefined) ??
                { loaded: null as unknown as LoadedFile, id: "" },
            );
          } else if (job.state === "failed" || job.state === "cancelled") {
            unsubscribe();
            signal?.removeEventListener("abort", onAbort);
            resolve({ loaded: null as unknown as LoadedFile, id: "" });
          }
        });
        signal?.addEventListener("abort", onAbort);
        useJobStore.getState().enqueue({
          id: jobId,
          projectId,
          kind: "import",
          title: file.name,
          input: { file, folder, archiveDepth, parseOverrides },
        });
      });
    },
    [],
  );

  const saveQueryAsDataset = useCallback(
    async (_connectionId: string, name: string, headers: string[], rows: (string | number)[][]): Promise<string | null> => {
      const csv = rowsToCsv(headers, rows);
      const base = name.replace(/\.csv$/i, "").replace(/[\\/:*?"<>|]+/g, "_") || "query result";
      const result = await addFile(new File([csv], `${base}.csv`, { type: "text/csv" }));
      if (!result.id) {
        toast({ title: "Could not keep the rows", description: "The import failed. The Jobs screen has the details." });
        return null;
      }
      toast({ title: "Dataset created", description: `${rows.length.toLocaleString()} rows from the query.` });
      return result.id;
    },
    [addFile, toast],
  );

  // AddDataWizard's own addFile prop is deliberately narrower (file, folder?, parseOverrides?, options?) —
  // it never needs archiveDepth (a recursive-extraction-only concept) — this just re-orders onto the
  // real function's own positional params. `options.signal` is the wizard's Cancel for that file;
  // `options.onJob` hands it the job's id so it can show the job's progress.
  const addFileFromWizard = useCallback(
    (file: File, folder?: string, parseOverrides?: ParseTextOptions, options?: { signal?: AbortSignal; onJob?: (jobId: string) => void }) =>
      addFile(file, folder, 0, options?.signal, parseOverrides, options?.onJob),
    [addFile],
  );

  const importFileJob = useCallback(
    async (ctx: JobContext): Promise<Record<string, unknown> | void> => {
      const rawInput = ctx.job.input as
        | { file: File; folder?: string; archiveDepth: number; parseOverrides?: ParseTextOptions }
        | { mediaBatch: true; name: string; sources: MediaSource[] }
        | { folderDataset: true; datasetName: string; files: FolderIngestFile[] }
        | { kaggleImport: true; ownerSlug: string; datasetSlug: string }
        | HfImportJobInput
        | BucketImportJobInput
        | PullInput
        | DriveImportJobInput
        | DrivePullInput
        | { bundleImport: true; file: File };
      if ("bundleImport" in rawInput) {
        const projectId = getActiveProject()?.id;
        if (!projectId) throw new Error("No active project, open a project before importing a bundle.");
        const { importBundle } = await import("@/lib/dataHub/bundle/importBundle");
        let report: ((bytes: number) => void) | null = null;
        const result = await importBundle(projectId, rawInput.file, {
          mode: "copy",
          signal: ctx.signal,
          onProgress: (done, total) => {
            report ??= createByteReporter(ctx.report, { total, stage: "Importing bundle…" });
            report(done);
          },
        });
        ctx.log("info", `Imported ${result.names.join(", ")}.`);
        return { bundleResult: result, folderResult: { datasetId: result.datasetIds[0] } };
      }
      if ("hfImport" in rawInput) {
        const projectId = getActiveProject()?.id;
        if (!projectId) throw new Error("No active project, open a project before importing from Hugging Face.");
        const { runHuggingFaceImport } = await import("@/lib/huggingface/importJob");
        const result = await runHuggingFaceImport(ctx, rawInput, {
          projectId,
          addFile: async (file, signal) => ({ id: (await addFile(file, undefined, 0, signal)).id || null }),
          ingestFolder: ingestFolderAsDataset,
        });
        return { folderResult: { datasetId: result.datasetId } };
      }
      if ("driveImport" in rawInput) {
        const projectId = getActiveProject()?.id;
        if (!projectId) throw new Error("No active project, open a project before importing from a drive.");
        const { runDriveImport } = await import("@/lib/cloudDrive/importJob");
        const result = await runDriveImport(ctx, rawInput, {
          projectId,
          addFile: async (file, signal) => {
            const added = await addFile(file, undefined, 0, signal);
            return { id: added.id || null, datasetIds: added.datasetIds };
          },
          ingestFolder: ingestFolderAsDataset,
        });
        return { folderResult: { datasetId: result.datasetId } };
      }
      if ("drivePull" in rawInput) {
        const projectId = getActiveProject()?.id;
        if (!projectId) throw new Error("No active project, open a project before pulling from a drive.");
        const { runDrivePull } = await import("@/lib/cloudDrive/updates");
        const result = await runDrivePull(ctx, rawInput, { projectId });
        return { folderResult: { datasetId: result.datasetId } };
      }
      if ("bucketPull" in rawInput) {
        const projectId = getActiveProject()?.id;
        if (!projectId) throw new Error("No active project, open a project before pulling from a cloud bucket.");
        const { runBucketPull } = await import("@/lib/objectStore/updates");
        const result = await runBucketPull(ctx, rawInput, { projectId });
        return { folderResult: { datasetId: result.datasetId } };
      }
      if ("bucketImport" in rawInput) {
        const projectId = getActiveProject()?.id;
        if (!projectId) throw new Error("No active project, open a project before importing from a cloud bucket.");
        if (rawInput.mode === "live") {
          // Query in place: nothing is copied; the rows are counted from the files' footers when the engine can reach them.
          const [{ runBucketLink }, { registerRemote }] = await Promise.all([import("@/lib/objectStore/linkJob"), import("@/lib/dataHub/engine/registerRemote")]);
          const result = await runBucketLink(ctx, rawInput, {
            countRows: async (remote) => {
              // a scoped engine drops the files it registered when it closes
              const engine = withScopedFiles(await createEngine());
              try {
                const sql = await registerRemote(engine, remote, `bucket-count-${Date.now()}`, { signal: ctx.signal });
                const counted = await engine.query(`SELECT count(*) AS n FROM ${sql}`);
                return Number(counted.rows[0]?.[0] ?? 0);
              } finally {
                await engine.close().catch(() => {});
              }
            },
          });
          return { folderResult: { datasetId: result.datasetId } };
        }
        const { runBucketImport } = await import("@/lib/objectStore/importJob");
        const result = await runBucketImport(ctx, rawInput, {
          projectId,
          addFile: async (file, signal) => ({ id: (await addFile(file, undefined, 0, signal)).id || null }),
          ingestFolder: ingestFolderAsDataset,
        });
        return { folderResult: { datasetId: result.datasetId } };
      }
      if ("kaggleImport" in rawInput) {
        // The whole Kaggle flow — download (previously a blocking fetch inside
        // KaggleImportPanel's own modal, closing only once fully done) — now runs as one real
        // background job from the moment "Import" is clicked, so the modal can close immediately
        // and the user can keep working while a large dataset downloads. Nests a real child
        // "import" job via addFile() for the actual parse/store step, the same recursive-job
        // pattern archive extraction already uses for its own entries.
        ctx.report({ stage: "Downloading from Kaggle…" });
        // Created on the first chunk, once Content-Length (when the server sends one) is known.
        let reportDownload: ((bytes: number) => void) | null = null;
        const { file, versionNumber, upstreamLastUpdated, licenseName, release } = await downloadKaggleDataset(
          rawInput.ownerSlug,
          rawInput.datasetSlug,
          () => useAccountStore.getState().getValidToken(),
          ctx.signal,
          (bytes, total) => {
            reportDownload ??= createByteReporter(ctx.report, { total, stage: "Downloading from Kaggle…" });
            reportDownload(bytes);
          },
          () => ctx.report({ stage: WAITING_FOR_CONNECTION, bytesPerSec: undefined, etaSec: undefined }),
        );

        ctx.report({ stage: "Importing…" });
        const { loaded, id, datasetIds } = await addFile(file, undefined, 0, ctx.signal);
        // The archive has been read into the library; the partial files it was fetched into are not needed any more. (When it was not, they stay, so running the import again does not download it again.)
        if (loaded) await release?.().catch(() => {});
        if (loaded && id) {
          const kaggleRef = { ownerSlug: rawInput.ownerSlug, datasetSlug: rawInput.datasetSlug, versionNumber, upstreamLastUpdated, licenseName, fileName: file.name, importedAt: Date.now() };
          // emitToRegistry has no extra-metadata hook, so the Kaggle provenance tag is applied as
          // a follow-up patch to the just-created source/asset rather than threaded through the
          // whole ingestion path.
          const importedIds = datasetIds ?? [id];
          onDataRegistryChange((prev) => ({
            ...prev,
            sources: prev.sources.map((s) =>
              importedIds.includes(s.id) ? { ...s, origin: "kaggle_import" as const, kaggleRef } : s,
            ),
          }));
          for (const importedId of importedIds) {
            if (useDatasetStore.getState().datasets[importedId]) {
              // emitToRegistry's native path (chunk 3/5) created this one — it has no nested
              // metadata.dataset to patch, so the provenance patch goes through datasetStore
              // directly instead.
              await useDatasetStore.getState().setDatasetKaggleOrigin(importedId, kaggleRef);
            } else {
              const existingAsset = getActiveProject()?.assets[importedId];
              if (existingAsset?.metadata?.dataset) {
                upsertAsset({
                  id: importedId,
                  type: "dataSource",
                  name: existingAsset.name,
                  status: existingAsset.status,
                  module: "dataHub",
                  metadata: {
                    dataset: { ...(existingAsset.metadata.dataset as object), origin: "kaggle_import", kaggleRef },
                  },
                });
              }
            }
          }
        }
        return { loaded, id, datasetIds };
      }
      if ("mediaBatch" in rawInput) {
        // The media files of a dropped or picked folder (see runMediaBatchJob): read into rows, merged into ONE table and registered once.
        const { items, unreadable, unreadableNames } = await readMediaBatch(ctx, rawInput.sources);
        if (unreadable > 0) {
          toast({ title: `${unreadable.toLocaleString()} of ${rawInput.sources.length.toLocaleString()} files could not be read`, description: `${nameList(unreadableNames)} ${unreadable === 1 ? "is" : "are"} not in the dataset. The ${unreadable === 1 ? "file is" : "files are"} still where you picked ${unreadable === 1 ? "it" : "them"} from.` });
        }
        if (items.length === 0) throw new Error("None of the files could be read.");
        const merged = items.length === 1 ? items[0].loaded : buildMergedMediaLoaded(items, rawInput.name);
        registerMediaResult(merged);
        return { loaded: merged, id: merged.id };
      }
      if ("folderDataset" in rawInput) {
        // "This whole folder is one structured ML dataset" (see addFolderDataset below) — a
        // different shape entirely from the single-file addFile path above: every file becomes
        // one row of a real multi-asset tree under ONE Dataset, not N separate Datasets.
        const projectId = getActiveProject()?.id;
        if (!projectId) throw new Error("No active project, open a project before adding a dataset folder.");
        const result = await ingestFolderAsDataset(
          projectId,
          rawInput.datasetName,
          rawInput.files,
          (p) =>
            ctx.report({
              stage: `Uploading ${p.currentPath}…`,
              unit: "files",
              done: p.done,
              total: p.total,
              bytesDone: p.bytesDone,
              bytesTotal: p.bytesTotal,
              pct: p.bytesTotal > 0 ? Math.min(100, (p.bytesDone / p.bytesTotal) * 100) : undefined,
            }),
          ctx.signal,
        );
        return { folderResult: result };
      }
      const { file, folder, archiveDepth, parseOverrides } = rawInput;
      const detection = await detectFileFormat(file);
      if (detection.mismatchWarning) {
        toast({
          title: "Format looks different than its extension",
          description: detection.mismatchWarning,
        });
      }
      const formatId = detection.formatId;
      const descriptor = getFormat(formatId);
      const isCsv = formatId === "csv";
      const isTsv = formatId === "tsv";
      const isPsv = formatId === "psv";
      const isJsonl = formatId === "jsonl";
      const isXml = formatId === "xml";
      const isJson = formatId === "json";
      const isTxt = formatId === "txt";
      const isArchive =
        formatId === "zip" || formatId === "gzip" || formatId === "tar" || formatId === "sevenzip";
      const isBinaryTabular =
        formatId === "xlsx" ||
        formatId === "parquet" ||
        formatId === "arrow" ||
        formatId === "avro" ||
        formatId === "sqlite" ||
        formatId === "pdf" ||
        formatId === "docx" ||
        formatId === "hdf5" ||
        formatId === "spss" ||
        formatId === "netcdf" ||
        formatId === "npy" ||
        formatId === "npz" ||
        formatId === "safetensors" ||
        formatId === "onnx" ||
        formatId === "ply" ||
        formatId === "obj" ||
        formatId === "stl" ||
        formatId === "gltf" ||
        formatId === "glb";
      const isPyodideBridge =
        formatId === "stata" ||
        formatId === "sas" ||
        formatId === "mat" ||
        formatId === "orc" ||
        formatId === "tfrecord";
      const isDocText =
        formatId === "rtf" ||
        formatId === "srt" ||
        formatId === "vtt" ||
        formatId === "markdown";
      const isAnnotation =
        formatId === "coco" ||
        formatId === "voc" ||
        formatId === "yolo" ||
        formatId === "labelme";
      const isGeoText = formatId === "geojson" || formatId === "topojson";
      const isMainThreadDoc =
        formatId === "html" ||
        formatId === "epub" ||
        formatId === "kml" ||
        formatId === "kmz";
      const isImage =
        formatId === "image" || formatId === "tiff" || formatId === "heic";
      const isAudioVideo = formatId === "audio" || formatId === "video";
      // NIfTI/DICOM scans routinely exceed MAX_READ_BYTES (a 4D fMRI series can be
      // hundreds of MB to multi-GB) — readNiftiMeta/readDicomMeta only ever read a
      // small bounded header prefix, never the whole file, so — like isAudioVideo —
      // this must stay exempt from the size guard below or large scans silently fall
      // into the opaque-blob bucket and never reach the manifest branch at all.
      const isVolume = formatId === "nifti" || formatId === "dicom";
      // Plain raster images only — tiff/heic metadata readers still read the
      // whole file into memory (see mediaDispatch.ts), so they stay behind
      // the size guard below until those readers do header-only reads.
      const isSafeRasterImage = formatId === "image";
      const canCursor = descriptor?.sizeStrategy === "line-cursor";

      if (isArchive) {
        if (archiveDepth >= MAX_ARCHIVE_DEPTH) {
          throw new Error(`Archive nesting too deep (max ${MAX_ARCHIVE_DEPTH} levels).`);
        }
        try {
          ctx.report({ stage: "Extracting…" });
          const entries = await extractArchive(file, formatId, undefined, ctx.signal);
          ctx.report({ stage: "Parsing…" });
          const baseName = archiveBaseName(file.name);
          // Pictures, sound and scans become the rows of ONE table, the way a dropped folder of them does: a zip of 25,000 photos is one dataset with 25,000 rows, not 25,000
          // datasets (and 25,000 jobs, each redrawing the screen). Everything else in the archive is imported file by file as before.
          const sorted = sortArchiveEntries(entries, splitEntryPath);
          const pacer = createPacer(getImportPace, ctx.signal);
          let firstLoaded: LoadedFile | null = null;
          let firstId = "";
          const datasetIds: string[] = [];

          // The pictures come first, as rows only: nothing is shown in the library until the whole set is read, so cancelling during the long part adds nothing.
          const { items, unreadableNames } = await readMediaBatch(
            ctx,
            sorted.media.map(({ entry, dir, base, formatId: entryFormat }) => ({
              formatId: entryFormat,
              folder: joinFolderPath(folder, baseName, dir),
              read: () => new File([entry.data as BlobPart], base),
              // The bytes are in the project's store now: let go of this copy so a big set does not sit in memory twice.
              done: () => void (entry.data = new Uint8Array(0)),
            })),
          );
          // The other files, each a dataset of its own: named afterwards, so the person decides what to keep (nothing in the archive is dropped without a word).
          const separate: string[] = [];
          try {
            // Then the rest of the archive, file by file as before.
            for (const { entry, dir, base } of sorted.others) {
              // Checked once per entry, the same granularity ingestFolderAsDataset's own per-file
              // signal check already uses — a cancel arriving between entries stops the remaining
              // recursive addFile calls immediately rather than working through every entry first.
              ctx.signal.throwIfAborted();
              const entryFolder = joinFolderPath(folder, baseName, dir);
              const entryFile = new File([entry.data as BlobPart], base);
              const result = await addFile(entryFile, entryFolder, archiveDepth + 1, ctx.signal);
              if (result.loaded) separate.push(dir ? `${dir}/${base}` : base);
              if (result.loaded && !firstLoaded) {
                firstLoaded = result.loaded;
                firstId = result.id;
              }
              datasetIds.push(...(result.datasetIds ?? (result.id ? [result.id] : [])));
              await pacer.tick();
            }
            ctx.signal.throwIfAborted();
          } catch (err) {
            await releaseMediaItems(items);
            throw err;
          }

          const notice = describeArchiveImport({ archive: file.name, mediaRows: items.length, unreadable: unreadableNames, separate, skipped: sorted.skipped });
          if (notice) toast(notice);
          if (items.length > 0) {
            const merged = buildMergedMediaLoaded(items, baseName);
            registerMediaResult(merged);
            // The picture table leads: it is what the archive is, and what the person opens first.
            firstLoaded = merged;
            firstId = merged.id;
            datasetIds.unshift(merged.id);
          }
          return {
            loaded: firstLoaded ?? (null as unknown as LoadedFile),
            id: firstId,
            datasetIds,
          };
        } catch (err) {
          if (ctx.signal.aborted) throw err; // expected — no "failed" toast for a deliberate cancel
          const message = err instanceof Error ? err.message : String(err);
          toast({ title: "Failed to extract archive", description: message });
          throw err;
        }
      }

      if (
        file.size > MAX_READ_BYTES &&
        !canCursor &&
        !isBinaryTabular &&
        !isMainThreadDoc &&
        !isPyodideBridge &&
        !isSafeRasterImage &&
        !isAudioVideo &&
        !isVolume
      ) {
        const id = genId();
        let blobKey = `dataset-${id}`;
        try {
          // Stage 3 of the ingest rewire (chunk 3/5, 2026-09-09): prefer putBlob's real
          // per-project content hash and a native datasetStore entry, falling back to the exact
          // original flat storeBlob path on any failure or missing project — same best-effort
          // discipline as Stages 1/2 (the inline and cursor-mode paths). Unlike those, there's no
          // existing *alternate* registration to skip here: today this branch never creates a
          // DataSource/ProjectAsset at all (nothing can preview or analyze an opaque binary), so
          // the native write is purely additive — a real Dataset entry (visible in
          // DatasetLibrary, trashable, content-deduped) that simply didn't exist before in any
          // form, not a replacement for one.
          const nativeProjectId = getActiveProject()?.id;
          let nativeDatasetId: string | null = null;
          if (nativeProjectId) {
            try {
              const stored = await putBlob(nativeProjectId, file, {
              signal: ctx.signal,
              onProgress: createByteReporter(ctx.report, { total: file.size, stage: "Storing…" }),
            });
              const primaryAsset: DatasetAsset = {
                treeId: "",
                path: file.name,
                parentPath: "",
                name: file.name,
                nameLower: file.name.toLowerCase(),
                kind: "file",
                role: "primary",
                formatId,
                blob: { hash: stored.hash, size: stored.size, contentType: file.type || undefined },
                addedAt: Date.now(),
              };
              const dataset = await useDatasetStore.getState().addDataset({
                id,
                name: file.name,
                kind: "tabular",
                origin: "data_hub",
                folderPath: folder,
                initialVersion: {
                  createdBy: "import",
                  assets: [primaryAsset],
                  primaryAssetPath: file.name,
                  stats: { fileCount: 1, totalBytes: stored.size, rowCount: null, columnCount: null },
                },
              });
              blobKey = stored.hash;
              nativeDatasetId = dataset.id;
            } catch (err) {
              // A real cancellation must propagate, not silently retry via the legacy path below
              // (which has no signal support at all — falling through would make "cancel" a no-op
              // that just switches storage backends underneath the user instead of stopping).
              if (ctx.signal.aborted) throw err;
              // Any other failure falls through to the legacy path below.
            }
          }
          if (nativeDatasetId) {
            setActiveAsset("datasetId", nativeDatasetId);
          } else {
            await storeBlob(blobKey, file);
          }
        } catch (err) {
          if (ctx.signal.aborted) throw err; // expected — no "failed" toast for a deliberate cancel
          const message = err instanceof Error ? err.message : String(err);
          toast({ title: "Failed to store large file", description: message });
          throw err;
        }
        const loaded: LoadedFile = {
          id,
          name: file.name,
          file,
          folder,
          size: file.size,
          type: "binary",
          formatId,
          blobKey,
        };
        setInternalFiles((prev) => {
          const idx = prev.findIndex(
            (f) => f.name === file.name && f.folder === folder,
          );
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = loaded;
            return next;
          }
          return [...prev, loaded];
        });
        toast({
          title: "Large file stored without preview",
          description: `${file.name} is ${formatBytes(file.size)}, above the ${formatBytes(MAX_READ_BYTES)} preview limit for this format.`,
        });
        return { loaded, id };
      }

      // Determine if we should use cursor for CSV/TSV
      const useCursor = canCursor && file.size > INLINE_THRESHOLD_BYTES;

      if (useCursor) {
        const id = genId();
        let blobKey = `dataset-${id}`;
        let rowIndexKey = `${blobKey}.rowIndex`;
        try {
          // 1. Build row index via worker
          ctx.report({ stage: "Indexing…", unit: "rows", done: 0 });
          const physicalIndex = await indexFile(file, (doneRows) =>
            ctx.report({ unit: "rows", done: doneRows }),
            formatId,
          );
          const index = dataRowIndex(physicalIndex, formatId, parseOverrides?.delimiter);

          // 2. Extract first 200 rows for preview
          ctx.report({ stage: "Parsing…" });
          const byteEnd = index.offsets[200] ?? file.size;
          const slice = file.slice(0, byteEnd);
          const previewText = await slice.text();
          // Only the delimiter override applies to cursor mode — hasHeaderRow/inferTypes would
          // also need threading into indexFile's own row-indexing and cursor.ts's per-row reads
          // (which always treat every indexed row as headerless data, a structurally different
          // assumption from the inline path's own single parseDelimited call), a real, separately-
          // scoped extension not attempted this pass. Disclosed narrower than the inline path,
          // not silently dropped — cursor mode only ever applies to files above
          // INLINE_THRESHOLD_BYTES anyway, a smaller slice of the wizard's own real usage.
          const cursorDelimiter = parseOverrides?.delimiter ?? delimiterForFormat(formatId);
          const cursorParseOptions = cursorDelimiter
            ? { delimiter: cursorDelimiter }
            : undefined;
          const previewData = await workerParseText(
            previewText,
            formatId,
            cursorParseOptions,
          ).catch(() =>
            dispatchTabularParse(formatId, previewText, cursorParseOptions),
          );

          // 3. Store the file + row index — chunk 3/5 wiring (Stage 2, 2026-09-08): prefer real,
          // per-project content hashes via putBlob for both blobs and a native
          // datasetStore.addDataset/addVersion write (DatasetAsset.rowIndex carries the second
          // hash), falling back to the exact original flat storeBlob path on any failure or when
          // there's no active project — same best-effort discipline as Stage 1 (the inline path).
          // cursor.ts's openCursor() already tries a per-project hash lookup before falling back
          // to the old flat one, so blobKey/rowIndexKey work either way from here on.
          let nativeDatasetId: string | null = null;
          const nativeProjectId = getActiveProject()?.id;
          if (nativeProjectId) {
            try {
              const storedFile = await putBlob(nativeProjectId, file, {
                signal: ctx.signal,
                onProgress: createByteReporter(ctx.report, { total: file.size, stage: "Storing…" }),
              });
              const storedIndex = await putBlob(
                nativeProjectId,
                new Blob([JSON.stringify(index)], { type: "application/json" }),
                { signal: ctx.signal },
              );
              const primaryAsset: DatasetAsset = {
                treeId: "",
                path: file.name,
                parentPath: "",
                name: file.name,
                nameLower: file.name.toLowerCase(),
                kind: "file",
                role: "primary",
                formatId,
                blob: { hash: storedFile.hash, size: storedFile.size, contentType: file.type || undefined },
                rowIndex: { hash: storedIndex.hash, size: storedIndex.size },
                headers: previewData.headers,
                rowCount: index.totalRows,
                addedAt: Date.now(),
              };
              const dataset = await useDatasetStore.getState().addDataset({
                id,
                name: file.name,
                kind: "tabular",
                origin: "data_hub",
                folderPath: folder,
                initialVersion: {
                  createdBy: "import",
                  assets: [primaryAsset],
                  primaryAssetPath: file.name,
                  stats: {
                    fileCount: 1,
                    totalBytes: storedFile.size,
                    rowCount: index.totalRows,
                    columnCount: previewData.headers.length,
                },
                },
              });
              blobKey = storedFile.hash;
              rowIndexKey = storedIndex.hash;
              nativeDatasetId = dataset.id;
            } catch (err) {
              // Same reasoning as the binary-passthrough branch above: a real cancellation must
              // propagate, not silently retry via the legacy (unabortable) storeBlob path.
              if (ctx.signal.aborted) throw err;
              // Any other failure falls through to the legacy path below.
            }
          }
          if (!nativeDatasetId) {
            await storeBlob(blobKey, file);
            await persistRowIndexBlob(rowIndexKey, index);
          }

          // 4. Create CursorDataSource and emit to registry
          const source: CursorDataSource = {
            access: "cursor",
            id,
            name: file.name,
            folderPath: folder,
            formatId,
            headers: previewData.headers,
            blobKey,
            rowIndexKey,
            rowIndex: index,
            totalRows: index.totalRows,
            format: formatId,
            size: file.size,
            addedAt: Date.now(),
          };
          onDataRegistryChange((prev) => {
            const newState = {
              sources: [...prev.sources, source],
              activeId: id,
            };
            return newState;
          });
          if (nativeDatasetId) {
            // datasetStore.addDataset/addVersion above already created and populated the
            // ProjectAsset — writing the legacy flat-metadata upsertAsset below on top of it
            // would silently overwrite that shape, the same reasoning as emitToRegistry's own
            // native-path skip (Stage 1) just above it in this file.
            setActiveAsset("datasetId", nativeDatasetId);
          } else {
            const asset = upsertAsset({
              id,
              type: "dataSource",
              name: source.name,
              status: "ready",
              module: "dataHub",
              metadata: {
                format: source.format,
                folderPath: folder,
                size: file.size,
                rowCount: source.totalRows,
                columnCount: source.headers.length,
                blobKey,
                rowIndexKey,
                schema: { headers: source.headers },
              },
            });
            setActiveAsset("datasetId", asset?.id || id);
          }

          // 5. Create LoadedFile for UI (preview only)
          const loaded: LoadedFile = {
            id,
            name: file.name,
            file, // keep reference; size from file.size
            folder,
            size: file.size,
            type: formatId as LoadedFile["type"],
            parsed: previewData, // only first 200 rows
            cursorBacked: true,
            blobKey,
            rowIndexKey,
            rowIndex: index,
          };
          setInternalFiles((prev) => {
            const idx = prev.findIndex(
              (f) => f.name === file.name && f.folder === folder,
            );
            if (idx >= 0) {
              // Replace placeholder with the real loaded file (has actual preview rows)
              const next = [...prev];
              next[idx] = loaded;
              return next;
            }
            return [...prev, loaded];
          });
          setSelectedInternalFile(loaded);
          setHeaders(previewData.headers);
          setRows(previewData.rows); // preview rows for table
          bumpCounter("datasetsLoaded");
          logActivity(`Loaded dataset ${file.name} (cursor mode)`);
          return { loaded, id };
        } catch (err) {
          if (!ctx.signal.aborted) {
            const message = err instanceof Error ? err.message : String(err);
            toast({
              title: "Failed to load file in cursor mode",
              description: message,
            });
          }
          // Cleanup OPFS if failed (or cancelled) — a harmless no-op if blobKey never advanced
          // past its placeholder value (putBlob's own catch already removes its own partial file).
          deleteBlob(blobKey).catch(() => {});
          throw err;
        }
      }

      // ---------- Media path: stores the file as a blob, then builds a one-row
      // manifest dataset from its metadata (image dimensions/EXIF, or audio/video
      // duration/codec/tags). Folder-batch imports (handleOpenFolder/
      // handleDroppedFiles) call buildMediaManifestRow directly instead, so they
      // can merge many files into one dataset — see registerMediaResult. ----------
      if (isImage || isAudioVideo || isVolume) {
        const result = await buildMediaManifestRow(file, folder, formatId, ctx);
        if (!result) {
          return { loaded: null as unknown as LoadedFile, id: "" };
        }
        registerMediaResult(result.loaded);
        return { loaded: result.loaded, id: result.loaded.id };
      }

      // ---------- Inline path (existing) ----------
      try {
        const isTabularText =
          isCsv ||
          isTsv ||
          isPsv ||
          isJsonl ||
          isXml ||
          isJson ||
          isDocText ||
          isAnnotation ||
          isGeoText;
        const loaded: LoadedFile = {
          id: genId(),
          name: file.name,
          file,
          folder,
          size: file.size,
          type:
            isTabularText ||
            isBinaryTabular ||
            isMainThreadDoc ||
            isPyodideBridge
              ? (formatId as LoadedFile["type"])
              : isTxt
                ? "txt"
                : "binary",
          formatId,
        };

        if (isTabularText || isTxt) {
          ctx.report({ stage: "Parsing…" });
          // A real encoding override reads the raw bytes and decodes them itself instead of
          // File.text()'s always-UTF-8 default — TextDecoder("utf-8") for an unset override is the
          // exact same decoding File.text() does internally, so this is a behavior-preserving
          // replacement, not just an additive one, for every file parseOverrides.encoding is unset
          // for (every file this wizard's panel never reviewed, i.e. almost all of them).
          const text = parseOverrides?.encoding
            ? new TextDecoder(parseOverrides.encoding).decode(await file.arrayBuffer())
            : await file.text();
          loaded.text = text;
          if (isTabularText) {
            const delimiter = parseOverrides?.delimiter ?? delimiterForFormat(formatId);
            const parseOptions = {
              delimiter,
              fileName: file.name,
              hasHeaderRow: parseOverrides?.hasHeaderRow,
              inferTypes: parseOverrides?.inferTypes,
              quoteChar: parseOverrides?.quoteChar,
            };
            try {
              loaded.parsed = await workerParseText(
                text,
                formatId,
                parseOptions,
              );
            } catch {
              try {
                loaded.parsed = dispatchTabularParse(
                  formatId,
                  text,
                  parseOptions,
                );
              } catch {}
            }
          } else {
            // Plain .txt has no tabular shape, but still needs a `parsed` value —
            // it's what gates persistence to the project registry below. Without
            // it the file previews fine this session but silently isn't saved.
            loaded.parsed = {
              headers: ["file_name", "size_bytes", "char_count", "line_count"],
              rows: [[file.name, file.size, text.length, text.split("\n").length]],
            };
          }
        }

        if (isBinaryTabular) {
          ctx.report({ stage: "Parsing…" });
          try {
            const result = await workerParseBinary(
              file,
              formatId,
              { fileName: file.name },
              (doneRows) =>
                ctx.report({ unit: "rows", done: doneRows }),
            );
            loaded.parsed = { headers: result.headers, rows: result.rows };
            if (result.truncated) {
              toast({
                title: "Large file, showing a partial import",
                description: `${file.name} was too large to read in full; only the first rows were imported.`,
              });
            }
          } catch (err) {
            toast({
              title: "Failed to parse file",
              description: err instanceof Error ? err.message : String(err),
            });
          }
        }

        if (isMainThreadDoc) {
          ctx.report({ stage: "Parsing…" });
          try {
            const { dispatchMainThreadParse } =
              await import("@/lib/dataHub/parse/mainThreadDispatch");
            const result = await dispatchMainThreadParse(formatId, file);
            loaded.parsed = { headers: result.headers, rows: result.rows };
          } catch (err) {
            toast({
              title: "Failed to parse file",
              description: err instanceof Error ? err.message : String(err),
            });
          }
        }

        if (isPyodideBridge) {
          ctx.report({ stage: "Parsing…" });
          try {
            const buffer = await file.arrayBuffer();
            const result = await parseDatasetViaPyodide(
              formatId as "stata" | "sas" | "mat" | "orc" | "tfrecord",
              buffer,
              file.name,
            );
            loaded.parsed = { headers: result.headers, rows: result.rows };
          } catch (err) {
            toast({
              title: "Failed to parse file",
              description: err instanceof Error ? err.message : String(err),
            });
          }
        }

        // Reuses loaded.id (set above) instead of generating a second, different id here —
        // emitToRegistry below uses this same `id` for the resulting DataSource/ProjectAsset,
        // so LoadedFile.id and its registry entry's id must match, not just happen to both
        // exist. A prior mismatched-id bug here is why DataHub.tsx used to match
        // dataRegistry.sources by (name, folderPath) instead of id.
        const id = loaded.id;
        setInternalFiles((prev) => {
          const idx = prev.findIndex(
            (f) => f.name === file.name && f.folder === folder,
          );
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = loaded;
            return next;
          }
          return [...prev, loaded];
        });
        if (loaded.parsed) {
          // emitToRegistry persists the blob itself (see its own `if (!f.blobKey)`
          // branch) — a second explicit persist + emit here just repeated the
          // same work and double-counted the stat/activity-log entry below.
          await emitToRegistry(loaded, id);
          bumpCounter("datasetsLoaded");
          logActivity(`Loaded dataset ${file.name}`);
        }
        return { loaded, id };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        toast({ title: "Failed to load file", description: message });
        throw err;
      }
    },
    [
      addFile,
      emitToRegistry,
      toast,
      workerParseText,
      workerParseBinary,
      indexFile,
      extractArchive,
      onDataRegistryChange,
      buildMediaManifestRow,
      buildMergedMediaLoaded,
      readMediaBatch,
      registerMediaResult,
    ],
  );

  useEffect(() => {
    registerJobHandler("import", importFileJob);
  }, [importFileJob]);

  // Enqueues a real "import" job for a whole folder (see ingestFolderDataset.ts's own header on
  // why this is a new, separate entry point rather than a change to addFile/handleOpenFolder
  // above) and resolves once it reaches a terminal state — the same enqueue-and-await shape as
  // addFile itself, kept as its own function since the job's input/result shape is unrelated.
  /** Imports a .dlway bundle as a background job; resolves with what it added (null on failure). */
  const importBundleFile = useCallback((file: File): Promise<{ datasetIds: string[]; names: string[] } | null> => {
    const jobId = genId();
    const projectId = getActiveProject()?.id ?? "";
    return new Promise((resolve) => {
      const unsubscribe = useJobStore.subscribe((state) => {
        const job = state.jobs[jobId];
        if (!job) return;
        if (job.state === "done") {
          unsubscribe();
          const bundleResult = (job.resultRefs as { bundleResult?: { datasetIds: string[]; names: string[] } } | undefined)?.bundleResult;
          resolve(bundleResult ?? null);
        } else if (job.state === "failed" || job.state === "cancelled") {
          unsubscribe();
          if (job.state === "failed") toast({ title: "Bundle import failed", description: job.error?.message ?? "The Jobs screen has the details." });
          resolve(null);
        }
      });
      useJobStore.getState().enqueue({ id: jobId, projectId, kind: "import", title: file.name, input: { bundleImport: true, file } });
    });
  }, [toast]);

  /** Enqueues an "hfImport" job and resolves with the dataset it created (null on failure). */
  const addHuggingFaceDataset = useCallback((input: HfImportJobInput, onJob?: (jobId: string) => void): Promise<{ datasetId: string } | null> => {
    const jobId = genId();
    onJob?.(jobId);
    const projectId = getActiveProject()?.id ?? "";
    return new Promise((resolve) => {
      const unsubscribe = useJobStore.subscribe((state) => {
        const job = state.jobs[jobId];
        if (!job) return;
        if (job.state === "done") {
          unsubscribe();
          const folderResult = (job.resultRefs as { folderResult?: { datasetId: string } } | undefined)?.folderResult;
          resolve(folderResult ? { datasetId: folderResult.datasetId } : null);
        } else if (job.state === "failed" || job.state === "cancelled") {
          unsubscribe();
          resolve(null);
        }
      });
      useJobStore.getState().enqueue({
        id: jobId,
        projectId,
        kind: "import",
        title: `${input.repo}${input.config !== "default" ? ` · ${input.config}` : ""}`,
        input,
      });
    });
  }, []);

  /** Enqueues a "driveImport" job and resolves with the dataset it created (null on failure). The input names the account; the token is read when the job runs. */
  const addDriveDataset = useCallback((input: DriveImportJobInput, onJob?: (jobId: string) => void): Promise<{ datasetId: string } | null> => {
    const jobId = genId();
    onJob?.(jobId);
    const projectId = getActiveProject()?.id ?? "";
    return new Promise((resolve) => {
      const unsubscribe = useJobStore.subscribe((state) => {
        const job = state.jobs[jobId];
        if (!job) return;
        if (job.state === "done") {
          unsubscribe();
          const folderResult = (job.resultRefs as { folderResult?: { datasetId: string } } | undefined)?.folderResult;
          resolve(folderResult ? { datasetId: folderResult.datasetId } : null);
        } else if (job.state === "failed" || job.state === "cancelled") {
          unsubscribe();
          resolve(null);
        }
      });
      useJobStore.getState().enqueue({ id: jobId, projectId, kind: "import", title: input.layout === "single" ? input.items[0].path : input.datasetName, input });
    });
  }, []);

  /** Enqueues a "bucketImport" job and resolves with the dataset it created (null on failure). The input names the connection; the key is read when the job runs. */
  const addBucketDataset = useCallback((input: BucketImportJobInput, onJob?: (jobId: string) => void): Promise<{ datasetId: string } | null> => {
    const jobId = genId();
    onJob?.(jobId);
    const projectId = getActiveProject()?.id ?? "";
    return new Promise((resolve) => {
      const unsubscribe = useJobStore.subscribe((state) => {
        const job = state.jobs[jobId];
        if (!job) return;
        if (job.state === "done") {
          unsubscribe();
          const folderResult = (job.resultRefs as { folderResult?: { datasetId: string } } | undefined)?.folderResult;
          resolve(folderResult ? { datasetId: folderResult.datasetId } : null);
        } else if (job.state === "failed" || job.state === "cancelled") {
          unsubscribe();
          resolve(null);
        }
      });
      useJobStore.getState().enqueue({ id: jobId, projectId, kind: "import", title: input.datasetName, input });
    });
  }, []);

  const addFolderDataset = useCallback(
    (datasetName: string, files: FolderIngestFile[], onJob?: (jobId: string) => void): Promise<{ datasetId: string } | null> => {
      const jobId = genId();
      onJob?.(jobId);
      const projectId = getActiveProject()?.id ?? "";
      return new Promise((resolve) => {
        const unsubscribe = useJobStore.subscribe((state) => {
          const job = state.jobs[jobId];
          if (!job) return;
          if (job.state === "done") {
            unsubscribe();
            const folderResult = (job.resultRefs as { folderResult?: { datasetId: string } } | undefined)?.folderResult;
            resolve(folderResult ? { datasetId: folderResult.datasetId } : null);
          } else if (job.state === "failed" || job.state === "cancelled") {
            unsubscribe();
            resolve(null);
          }
        });
        useJobStore.getState().enqueue({
          id: jobId,
          projectId,
          kind: "import",
          title: datasetName,
          input: { folderDataset: true, datasetName, files },
        });
      });
    },
    [],
  );

  // ─── Add a whole folder as one structured dataset (Structure Manager prerequisite) ─────────
  const folderDatasetInputRef = useRef<HTMLInputElement>(null);
  const handleAddDatasetFolderFiles = useCallback(
    async (fileList: FileList) => {
      const rawFiles = Array.from(fileList);
      if (rawFiles.length === 0) return;
      const files: FolderIngestFile[] = rawFiles.map((file) => ({
        file,
        relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
      }));
      const root = files[0].relativePath.split("/")[0];
      const datasetName = root && files.every((f) => f.relativePath.startsWith(`${root}/`)) ? root : "Untitled dataset";
      const result = await addFolderDataset(datasetName, files);
      if (!result) {
        toast({ title: "Failed to add dataset folder", description: "See the job history for details." });
        return;
      }
      toast({ title: "Dataset folder added", description: `${datasetName}: ${files.length} files, browsable in the dataset library.` });
    },
    [addFolderDataset, toast],
  );

  // ─── Open files picker ────────────────────────────────────────────────────
  const handleOpenFiles = async () => {
    setIsLoading(true);
    try {
      const pickerWindow = window as FilePickerWindow;
      if (pickerWindow.showOpenFilePicker) {
        const handles = await pickerWindow.showOpenFilePicker({
          multiple: true,
          types: acceptPickerTypes(),
        });
        for (const handle of handles) {
          const file = await handle.getFile();
          const { loaded, id, datasetIds } = await addFile(file);
          if (!loaded) continue;
          // Remember where the file came from, so Studio can tell when it is deleted from disk
          // (lib/dataHub/sourceWatch.ts). The dataset is a copy either way; this only lets it notice.
          const linkedProject = getActiveProject()?.id;
          if (linkedProject) {
            for (const datasetId of datasetIds?.length ? datasetIds : [id]) {
              if (datasetId) void linkDatasetSource(linkedProject, datasetId, handle as unknown as FileSystemFileHandle).catch(() => {});
            }
          }
          setSelectedInternalFile(loaded);
          if (loaded.parsed) {
            setHeaders(loaded.parsed.headers);
            setRows(loaded.parsed.rows);
          }
        }
      } else {
        fileInputRef.current?.click();
      }
    } catch {
      /* user cancelled */
    }
    setIsLoading(false);
  };

  // ─── Open folder picker (recursive) ─────────────────────────────────────
  const handleOpenFolder = async () => {
    setIsLoading(true);
    try {
      const pickerWindow = window as FilePickerWindow;
      if (pickerWindow.showDirectoryPicker) {
        const dirHandle = await pickerWindow.showDirectoryPicker();
        const loadedResults: LoadedFile[] = [];
        // Images/audio/video encountered while walking this folder are
        // collected here instead of registered one-by-one, so a folder of
        // class-labeled images (train/cats/*.jpg, train/dogs/*.jpg) becomes
        // ONE trainable N-row dataset instead of N one-row datasets — see
        // buildMergedMediaLoaded.
        const mediaSources: MediaSource[] = [];
        // Matches dropEntries.ts's DataTransfer-drop walker: generous enough that no realistic
        // extracted-zip/Kaggle folder structure hits the depth cap, with a total-file safety
        // valve (independent of depth) so a pathologically wide tree can't run away either.
        const FOLDER_MAX_DEPTH = 12;
        const FOLDER_MAX_FILES = 20000;
        let filesSeen = 0;
        let truncated = false;

        const scanDir = async (
          handle: PickedDirectoryHandle,
          folderPath: string,
          depth: number,
        ) => {
          if (depth > FOLDER_MAX_DEPTH || truncated) return;
          for await (const [name, entry] of handle.entries()) {
            if (truncated) return;
            if (entry.kind === "file") {
              if (filesSeen >= FOLDER_MAX_FILES) {
                truncated = true;
                return;
              }
              filesSeen++;
              const file = await entry.getFile();
              const detection = await detectFileFormat(file);
              const fid = detection.formatId;
              const isMediaFile =
                fid === "image" ||
                fid === "tiff" ||
                fid === "heic" ||
                fid === "audio" ||
                fid === "video" ||
                fid === "nifti" ||
                fid === "dicom";
              if (isMediaFile) {
                mediaSources.push({ formatId: fid, folder: folderPath, read: () => file });
              } else {
                const { loaded } = await addFile(file, folderPath);
                if (loaded) loadedResults.push(loaded);
              }
            } else if (entry.kind === "directory" && depth < FOLDER_MAX_DEPTH) {
              await scanDir(entry, `${folderPath}/${name}`, depth + 1);
            }
          }
        };

        await scanDir(dirHandle, dirHandle.name, 0);
        if (truncated) {
          toast({
            title: `Stopped after ${FOLDER_MAX_FILES.toLocaleString()} files`,
            description: "This folder contained more files than that. Only the first batch was imported.",
          });
        }

        // The pictures of the folder are one dataset, read by one job (cancellable and pausable as one).
        if (mediaSources.length > 0) {
          const merged = await runMediaBatchJob(dirHandle.name, mediaSources);
          if (merged) loadedResults.unshift(merged);
        }

        const firstLoaded = loadedResults[0];
        if (firstLoaded) {
          setSelectedInternalFile(firstLoaded);
          if (firstLoaded.parsed) {
            setHeaders(firstLoaded.parsed.headers);
            setRows(firstLoaded.parsed.rows);
          }
        }
      } else {
        fileInputRef.current?.click();
      }
    } catch {
      /* user cancelled */
    }
    setIsLoading(false);
  };

  function formatFileName(name: string, maxBaseChars = 5): string {
    const dotIndex = name.lastIndexOf(".");
    if (dotIndex === -1) {
      // No extension, just truncate to maxBaseChars + '…'
      return name.length > maxBaseChars
        ? name.slice(0, maxBaseChars) + "…"
        : name;
    }
    const base = name.slice(0, dotIndex);
    const ext = name.slice(dotIndex); // includes dot
    if (base.length <= maxBaseChars) return name; // no truncation needed
    return base.slice(0, maxBaseChars) + "…" + ext;
  }

  // ─── Fallback input handler ───────────────────────────────────────────────
  const handleInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    setIsLoading(true);
    const loadedResults: LoadedFile[] = [];
    for (const file of files) {
      const { loaded } = await addFile(file);
      if (loaded) loadedResults.push(loaded);
    }
    const firstLoaded = loadedResults[0];
    if (firstLoaded) {
      setSelectedInternalFile(firstLoaded);
      if (firstLoaded.parsed) {
        setHeaders(firstLoaded.parsed.headers);
        setRows(firstLoaded.parsed.rows);
      }
    }
    setIsLoading(false);
    e.target.value = "";
  };

  // ─── Import from URL — fetches client-side, then reuses addFile's normal
  // format-detection/ingest pipeline (same code path as a manual upload).
  // First-run samples (artboard 16b) — each lands on the screen that shows off its feature.
  const handleLoadSample = useCallback(
    async (sampleId: SampleId) => {
      try {
        if (sampleId === "iris" || sampleId === "titanic") {
          const { id } = await addFile(await fetchPublicSampleCsv(sampleId));
          if (!id) throw new Error("The import failed, see Jobs for details.");
          setProfileViewTab("preview");
          setProfileViewDatasetId(id);
        } else if (sampleId === "retail") {
          for (const file of buildRetailSample()) {
            const { id } = await addFile(file);
            if (!id) throw new Error(`Importing ${file.name} failed, see Jobs for details.`);
          }
          setErdCanvasOpen(true);
        } else {
          const { datasetName, files } = await buildCocoShapesSample();
          const result = await addFolderDataset(datasetName, files);
          if (!result) throw new Error("The import failed, see Jobs for details.");
          openStructureManager(result.datasetId);
        }
      } catch (err) {
        toast({ title: "Couldn't load the sample", description: err instanceof Error ? err.message : String(err) });
      }
    },
    [addFile, addFolderDataset, openStructureManager, toast],
  );

  const handleDroppedFiles = useCallback(
    async (dropped: DroppedFile[]) => {
      setIsLoading(true);
      const loadedResults: LoadedFile[] = [];
      const mediaSources: MediaSource[] = [];
      for (const { file, folderPath, handle } of dropped) {
        if (file.name.toLowerCase().endsWith(".dlway")) {
          const imported = await importBundleFile(file);
          if (imported) toast({ title: `Imported ${imported.names.length === 1 ? imported.names[0] : `${imported.names.length} datasets`}`, description: "From the .dlway bundle, with all its versions." });
          continue;
        }
        const detection = await detectFileFormat(file);
        const fid = detection.formatId;
        const isMediaFile =
          fid === "image" ||
          fid === "tiff" ||
          fid === "heic" ||
          fid === "audio" ||
          fid === "video";
        if (isMediaFile) {
          mediaSources.push({ formatId: fid, folder: folderPath, read: () => file });
        } else {
          const { loaded, id, datasetIds } = await addFile(file, folderPath);
          if (loaded) loadedResults.push(loaded);
          // Remember where a dropped file came from, so deleting it from disk can be noticed (lib/dataHub/sourceWatch.ts).
          const linkedProject = getActiveProject()?.id;
          if (loaded && handle && linkedProject) {
            for (const datasetId of datasetIds?.length ? datasetIds : [id]) {
              if (datasetId) void linkDatasetSource(linkedProject, datasetId, handle).catch(() => {});
            }
          }
        }
      }
      if (mediaSources.length > 0) {
        // Drag-and-drop has no single canonical root the way a directory picker's dirHandle.name does: resolve a sensible batch name.
        const batchName = resolveBatchName(mediaSources.map((source) => source.folder), mediaSources.length);
        const merged = await runMediaBatchJob(batchName, mediaSources);
        if (merged) loadedResults.unshift(merged);
      }
      const firstLoaded = loadedResults[0];
      if (firstLoaded) {
        setSelectedInternalFile(firstLoaded);
        if (firstLoaded.parsed) {
          setHeaders(firstLoaded.parsed.headers);
          setRows(firstLoaded.parsed.rows);
        }
      }
      setIsLoading(false);
    },
    [addFile, importBundleFile, toast, runMediaBatchJob],
  );

  const selectFile = (f: LoadedFile) => {
    setSelectedInternalFile(f);
    if (f.parsed) {
      setHeaders(f.parsed.headers);
      setRows(f.parsed.rows);
      if (f.cursorBacked) {
        // The cursor source is already in the registry, just switch activeId
        onDataRegistryChange((prev) => ({ ...prev, activeId: f.id }));
        setActiveAsset("datasetId", f.id);
        return;
      }
      const existing = dataRegistry.sources.find(
        (s) => s.name === f.name && s.folderPath === f.folder,
      );
      if (f.type === "database" && existing) {
        setActiveAsset("datasetId", existing.id);
        onDataRegistryChange((prev) => ({ ...prev, activeId: existing.id }));
        return;
      }

      if (existing) {
        setActiveAsset("datasetId", existing.id);
        onDataRegistryChange((prev) => ({ ...prev, activeId: existing.id }));
        return;
      }
      // Reuse f.id (not a fresh genId()) for the same reason as addFile's inline path above —
      // keeps this LoadedFile's id and its newly-created registry entry's id in sync.
      const id = f.id;
      emitToRegistry(f, id);
      setActiveAsset("datasetId", id);
    } else {
      onDataRegistryChange((prev) => ({ ...prev, activeId: null }));
    }
  };

  // Shared by the library, command palette, wizard and job centre "open dataset" actions. Routes to
  // the screen that understands the dataset: a multi-file tree → Structure, a single tabular file →
  // Profile, anything else (an image, PDF, media file) → the legacy file workspace, which can only
  // show files loaded in this browser session — otherwise an honest toast.
  const handleOpenDatasetById = (datasetId: string) => {
    const { datasets, versions } = useDatasetStore.getState();
    const dataset = datasets[datasetId];
    if (dataset?.archive) {
      toast({ title: `${dataset.name} is archived to disk`, description: "Restore its files from Archived in the library to open it." });
      return;
    }
    const version = dataset ? versions[dataset.currentVersionId] : undefined;
    if (dataset && isStructureManaged(version)) {
      openStructureManager(datasetId);
      return;
    }
    if (dataset && isProfileable(dataset, version)) {
      setProfileViewTab("preview");
      setProfileViewDatasetId(datasetId);
      return;
    }
    const file = loadedFiles.find((f) => f.id === datasetId);
    if (file) {
      selectFile(file);
      setWorkspaceOpen(true);
    } else {
      toast({
        title: "Not loaded in this session yet",
        description: "Re-add the file to preview it. This format has no profile or structure view.",
      });
    }
  };

  // Another view can ask for one dataset to be shown (a pipeline's output, from its run details). The request is kept until the
  // library has that dataset, then opened the way a click in the library would.
  const [initialRequest] = useState(() => (typeof window === "undefined" ? null : consumeOpenViewRequest("data")));
  const initialOpenRequest = initialRequest?.target?.datasetId ?? null;
  // "Get this dataset" from Research: the Add data wizard on Hugging Face, with the dataset open.
  const [hfRepo, setHfRepo] = useState<string | undefined>(() => (initialRequest?.payload as { huggingFace?: string } | undefined)?.huggingFace);
  const askForHuggingFace = useCallback((repo: string) => {
    setHfRepo(repo);
    setAddDataSource("huggingface");
    setAddDataWizardOpen(true);
  }, []);
  const initialHf = (initialRequest?.payload as { huggingFace?: string } | undefined)?.huggingFace;
  useEffect(() => {
    if (initialHf) queueMicrotask(() => askForHuggingFace(initialHf));
  }, [initialHf, askForHuggingFace]);
  const openRequestRef = useRef<string | null>(initialOpenRequest);
  const [openRequestTick, setOpenRequestTick] = useState(0);
  const openByIdRef = useRef(handleOpenDatasetById);
  useEffect(() => {
    openByIdRef.current = handleOpenDatasetById;
  });
  useEffect(() => {
    const onOpenView = () => {
      const request = consumeOpenViewRequest("data");
      const repo = (request?.payload as { huggingFace?: string } | undefined)?.huggingFace;
      if (repo) askForHuggingFace(repo);
      const datasetId = request?.target?.datasetId;
      if (!datasetId) return;
      openRequestRef.current = datasetId;
      setOpenRequestTick((tick) => tick + 1);
    };
    window.addEventListener(OPEN_VIEW_EVENT, onOpenView);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, onOpenView);
  }, [askForHuggingFace]);
  useEffect(() => {
    const datasetId = openRequestRef.current;
    if (!datasetId || !datasetsInStore[datasetId]) return;
    openRequestRef.current = null;
    openByIdRef.current(datasetId);
  }, [datasetsInStore, openRequestTick]);

  useEffect(() => {
    if (selectedInternalFile) {
      const h = selectedInternalFile.parsed?.headers ?? [];
      const r = selectedInternalFile.parsed?.rows ?? [];
      setHeaders(h);
      setRows(r);
    }
  }, [selectedInternalFile]);

  // The × on a file removes it at once — unless a pipeline uses it, in which case that is said first and asked about.
  const [fileRemovalWarning, setFileRemovalWarning] = useState<{ name: string; folder?: string; dependents: PipelineDependent[] } | null>(null);
  const requestRemoveFile = async (file: { id: string; name: string; folder?: string }) => {
    const versionIds = useDatasetStore.getState().versionIdsByDataset[file.id] ?? [];
    const used = activeProjectId ? await findPipelinesUsing(activeProjectId, [file.id, ...versionIds]).catch(() => []) : [];
    if (used.length === 0) removeFile(file.name, file.folder);
    else setFileRemovalWarning({ name: file.name, folder: file.folder, dependents: used });
  };

  const removeFile = (name: string, folder?: string) => {
    const fileToRemove = internalFiles.find(
      (f) => f.name === name && f.folder === folder,
    );
    // Remove from registry and the matching project asset.
    const asset = dataRegistry.sources.find(
      (source) => source.name === name && source.folderPath === folder,
    );
    // Collect every OPFS blob key this dataset could have created. fileToRemove.blobKey is
    // unreliable once a project has been reloaded — the internalFiles restore mapping zeroes
    // blobKey/rowIndexKey out for inline sources — so also fall back to the authoritative
    // DataSource fields (asset.blobKey/rowIndexKey/inlineSpillKey), which is what was actually
    // persisted at ingest time. Without this, deleting a dataset after a reload silently leaked
    // its "dataset-<id>" blob in OPFS forever.
    // Manifest datasets (images/audio/video — single-file or a merged folder
    // batch, see buildMergedMediaLoaded) carry one extra OPFS blob PER ROW via
    // a "media_ref" column, none of which match the dataset's own top-level
    // blobKey (that key only holds the manifest table itself). Without this,
    // every media_ref blob leaks in OPFS forever on delete.
    const mediaRefBlobKeys: string[] = [];
    if (asset?.access === "inline") {
      const mediaRefIdx = asset.headers.indexOf("media_ref");
      if (mediaRefIdx >= 0) {
        for (const row of asset.rows) {
          const key = row[mediaRefIdx];
          if (typeof key === "string" && key) mediaRefBlobKeys.push(key);
        }
      }
    }
    const blobKeysToDelete = new Set(
      [
        fileToRemove?.blobKey,
        fileToRemove?.rowIndexKey,
        asset?.blobKey,
        asset?.rowIndexKey,
        asset?.access === "inline" ? asset.inlineSpillKey : undefined,
        ...mediaRefBlobKeys,
      ].filter((key): key is string => !!key),
    );
    blobKeysToDelete.forEach((key) => {
      deleteBlob(key).catch(() => {});
    });
    // Large PrepFlow materializations are also mirrored to .dlway/datasets/<projectId>/ on disk
    // (see lib/dataHub/materialize.ts) — clean that copy up too, or it's left behind forever.
    // Only the authoritative DataSource (asset) carries diskPath; LoadedFile doesn't.
    const diskPath = asset?.diskPath;
    if (diskPath) {
      const projectId = getActiveProject()?.id;
      const fileName = diskPath.split("/").pop();
      if (projectId && fileName) {
        window.dispatchEvent(
          new CustomEvent("studio:deleteDataset", { detail: { projectId, fileName } }),
        );
      }
    }
    setInternalFiles((prev) =>
      prev.filter((f) => !(f.name === name && f.folder === folder)),
    );
    if (selectedFile?.name === name && selectedFile?.folder === folder) {
      setSelectedInternalFile(null);
      setHeaders([]);
      setRows([]);
    }
    // PrepFlow pipelines saved against this dataset (see PrepFlowPanel's handleSave) are their
    // own "prepFlow" project assets, linked only via metadata.artifact.inputDatasetId — not
    // through the normal inputs/outputs lineage edges removeAsset() already scrubs. Left alone
    // they'd sit in the project manifest (localStorage) forever, pointing at a dataset id that no
    // longer exists and can never run again. Same UI already surfaces these as "Linked Pipelines"
    // (see linkedPipelines/linkedPipelineCountForFile above) — deleting the dataset now deletes
    // them too instead of leaking orphaned entries.
    if (asset) {
      projectAssets
        .filter((candidate) => {
          if (candidate.type !== "prepFlow") return false;
          const artifact = candidate.metadata?.artifact as
            | { inputDatasetId?: string }
            | undefined;
          return artifact?.inputDatasetId === asset.id;
        })
        .forEach((pipeline) => removeAsset(pipeline.id));
      removeAsset(asset.id);
      // Cleans up the Dataset/DatasetVersion/tree rows datasetStore.load()'s migration bridge
      // (or emitToRegistry's native path above) creates — removeAsset() only ever touched the
      // ProjectAsset itself, never these. A safe no-op via removeDataset's own `if
      // (!datasets[id]) return` guard when this id was never tracked there at all (e.g. a
      // cursor/media asset this pass didn't migrate to the native path).
      void useDatasetStore.getState().removeDataset(asset.id);
    }
    onDataRegistryChange((prev) => {
      const sources = prev.sources.filter(
        (s) => !(s.name === name && s.folderPath === folder),
      );
      const activeId =
        prev.activeId && sources.find((s) => s.id === prev.activeId)
          ? prev.activeId
          : (sources[0]?.id ?? null);
      return { sources, activeId };
    });
  };

  const activeHeaders = headers.length
    ? headers
    : (selectedFile?.parsed?.headers ?? []);
  const activeRows = rows.length ? rows : (selectedFile?.parsed?.rows ?? []);
  // Matches by id first (correct now that addFile/selectFile above keep LoadedFile.id and its
  // registry entry's id consistent) — the (name, folderPath) match remains only as a fallback
  // for any ingestion path that doesn't reuse the id this way (e.g. cursor-backed/media flows
  // not audited here), so a real mismatch degrades to the old best-effort behavior instead of
  // silently showing no source at all.
  const selectedSource = selectedFile
    ? (dataRegistry.sources.find((source) => source.id === selectedFile.id) ??
      dataRegistry.sources.find(
        (source) =>
          source.name === selectedFile.name &&
          source.folderPath === selectedFile.folder,
      ))
    : null;
  const linkedPipelines = selectedSource
    ? projectAssets.filter((asset) => {
        const artifact = asset.metadata?.artifact as
          | { inputDatasetId?: string }
          | undefined;
        return (
          asset.type === "prepFlow" &&
          artifact?.inputDatasetId === selectedSource.id
        );
      })
    : [];
  // One pass over projectAssets building id -> count, instead of re-scanning
  // all assets (and re-finding the source) for every file row on every
  // render — this list is rendered once per loaded file, so that was
  // O(files * assets) work repeated on every unrelated re-render too.
  const linkedPipelineCountBySourceId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const asset of projectAssets) {
      if (asset.type !== "prepFlow") continue;
      const artifact = asset.metadata?.artifact as { inputDatasetId?: string } | undefined;
      const id = artifact?.inputDatasetId;
      if (!id) continue;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [projectAssets]);
  const linkedPipelineCountForFile = (file: LoadedFile) => {
    const source = dataRegistry.sources.find(
      (item) => item.name === file.name && item.folderPath === file.folder,
    );
    return source ? (linkedPipelineCountBySourceId.get(source.id) ?? 0) : 0;
  };

  // ─── Dataset Info ──────────────────────────────────────────────────────────
  // Scans every row for every column (O(rows * cols)) — memoized so it only
  // re-runs when the active dataset actually changes, not on every render
  // triggered by unrelated state elsewhere in the Studio shell.
  const dtypes = useMemo(() => {
    if (!activeHeaders.length) return "-";
    return [
      ...new Set(
        activeHeaders.map((_, colIdx) => detectDtype(activeRows.map((r) => r[colIdx]))),
      ),
    ].join(", ");
  }, [activeHeaders, activeRows]);

  // Per-column name/dtype/min/max for the Columns panel table — single pass
  // per column instead of the two (dtype + numeric filter) the inline JSX
  // used to redo on every render, and a manual min/max loop instead of
  // `Math.min(...arr)`, which can blow the call stack on a large column.
  const columnStats = useMemo(
    () =>
      activeHeaders.map((col, ci) => {
        const colData = activeRows.map((r) => r[ci]);
        const dtype = detectDtype(colData);
        let min = Infinity;
        let max = -Infinity;
        let hasNumeric = false;
        for (const v of colData) {
          if (v === null || v === undefined || isNaN(Number(v))) continue;
          const n = Number(v);
          hasNumeric = true;
          if (n < min) min = n;
          if (n > max) max = n;
        }
        return { col, dtype, min: hasNumeric ? min : null, max: hasNumeric ? max : null };
      }),
    [activeHeaders, activeRows],
  );

  // Connections (design artboard 15b) — both DataHub's own entry point and components/studio/StudioShell.tsx's
  // top-level "Connections" view render this screen; the state and handlers above stay here.
  const renderDatabasePanel = () => {
    if (!databasePanelOpen && !connectionsView) return null;
    return (
      <ConnectionsScreen
        connections={databaseConnections}
        busy={databaseBusy}
        status={databaseStatus}
        form={databaseForm}
        setForm={setDatabaseForm}
        newConnectionOpen={newConnectionOpen}
        setNewConnectionOpen={setNewConnectionOpen}
        importMode={databaseImportMode}
        setImportMode={setDatabaseImportMode}
        selectedConnectionId={selectedConnectionId}
        schema={databaseSchema}
        selectedTable={selectedTable}
        preview={databasePreview}
        isImported={(connectionId, table, mode) => importedTableKeys.has(databaseTableKey(connectionId, table.ref, mode))}
        importedCount={(connectionId) => [...importedTableKeys].filter((key) => key.startsWith(`${connectionId}::`)).length}
        onClose={() => (connectionsView ? onExitConnections?.() : setDatabasePanelOpen(false))}
        onRefresh={() => void loadDatabaseConnections()}
        onSave={saveDatabaseConnection}
        onTest={testDatabaseConnection}
        onDelete={(connectionId) => void deleteConnection(connectionId)}
        onSaveWritePolicy={saveWritePolicy}
        onSaveConnectionPrivacy={saveConnectionPrivacy}
        onRunSql={runNativeSql}
        onSaveQueryAsDataset={saveQueryAsDataset}
        onLoadWrites={loadConnectionWrites}
        onAddCloudBucket={() => openAddData("cloud")}
        onAddCloudDrive={(provider) => openAddData(DRIVE_SOURCE_ID[provider])}
        onSelectConnection={(connection) => {
          setSelectedConnectionId(connection.id);
          setDatabaseSchema(connection.schemaCache ?? null);
          setSelectedTable(null);
          setDatabasePreview(null);
          if (!connection.schemaCache) void loadDatabaseSchema(connection.id);
        }}
        onRefreshSchema={(connectionId) => void loadDatabaseSchema(connectionId, true)}
        onPreviewTable={(connectionId, table) => void previewDatabaseTable(connectionId, table)}
        onImportTable={importDatabaseTable}
        onOpenDataset={(datasetId) => {
          if (connectionsView) onExitConnections?.();
          else setDatabasePanelOpen(false);
          handleOpenDatasetById(datasetId);
        }}
      />
    );
  };
  // ─── Legacy file workspace ────────────────────────────────────────────────
  // The raw preview + EDA for a file loaded in this browser session. DataHub opens on the dataset
  // library; this workspace is only reached for datasets no dedicated screen can open (a single
  // image, PDF or media file), via the library row itself.
  const renderWorkspace = () => (
    <div className="hub-surface absolute inset-0 z-20 flex flex-col text-foreground">
      <HubTopBar
        crumbs={[
          { label: "DataHub", onClick: () => setWorkspaceOpen(false) },
          { label: selectedFile?.name ?? "File", strong: true },
          { label: "Preview" },
        ]}
        onClose={() => setWorkspaceOpen(false)}
      >
        <Spacer />
      </HubTopBar>
      <div className="min-h-0 flex-1">
      <ResizablePanelGroup direction="horizontal" className="h-full">
      {/* File list sidebar */}
      <ResizablePanel id="datahub-files" order={1} defaultSize={18} minSize={12} maxSize={30}>
      <aside className="w-full h-full bg-studio-sidebar flex flex-col">
        <div className="px-3 py-2 text-[11px] font-semibold uppercase text-muted-foreground tracking-wider border-b border-studio-border flex items-center justify-between">
          Files
          <div className="flex gap-1">
            <button
              onClick={() => onCommandPaletteOpenChange(true)}
              title="Search datasets (⌘K)"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setAddDataWizardOpen(true)}
              title="Add data…"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <Sparkles className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setWorkspaceOpen(false)}
              title="Back to the dataset library"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={handleOpenFiles}
              title="Add files"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <FileUp className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={handleOpenFolder}
              title="Add folder"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={openDatabasePanel}
              title="Connect database"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <Server className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setErdCanvasOpen(true)}
              title="Model relationships across your datasets"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <Network className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => openAddData("url")}
              title="Import from URL"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <Link2 className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => openAddData("kaggle")}
              title="Import from Kaggle"
              className="h-5 w-5 flex items-center justify-center hover:bg-muted rounded"
            >
              <CloudDownload className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <ScrollArea className="flex-1 p-1">
          {loadedFiles.map((f) => {
            const linkedPipelineCount = linkedPipelineCountForFile(f);
            return (
              <div
                key={f.id}
                className="group flex items-center gap-1.5 py-1 px-2 rounded-sm hover:bg-muted/50"
              >
                <button
                  onClick={() => selectFile(f)}
                  className={`flex items-center gap-1.5 flex-1 text-left text-xs min-w-0 ${selectedFile?.name === f.name ? "text-primary" : "text-muted-foreground"}`}
                >
                  {f.type === "database" ? (
                    <Database className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="truncate" title={f.name}>
                    {formatFileName(f.name)}
                  </span>

                  {f.folder && (
                    <span className="text-[9px] text-muted-foreground/40 shrink-0 truncate max-w-[40px]">
                      {f.folder}/
                    </span>
                  )}
                  {linkedPipelineCount > 0 && (
                    <Workflow
                      className="h-3 w-3 shrink-0 text-primary"
                      aria-label={`${linkedPipelineCount} linked pipeline(s)`}
                    />
                  )}
                </button>
                {f.type !== "database" && (
                  <FormatBadge formatId={f.formatId ?? f.type} />
                )}
                <span className="text-[10px] text-muted-foreground/50 shrink-0">
                  {f.type === "database"
                    ? "DB"
                    : formatBytes(f.size ?? f.file.size)}
                </span>
                <button
                  onClick={() => void requestRemoveFile(f)}
                  className="h-4 w-4 flex items-center justify-center rounded opacity-0 group-hover:opacity-100 hover:text-destructive"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          <button
            onClick={handleOpenFiles}
            className="flex items-center gap-1.5 w-full text-left py-2 px-2 text-xs text-muted-foreground/50 hover:text-muted-foreground hover:bg-muted/30 rounded-sm mt-1 border border-dashed border-muted"
          >
            <Upload className="h-3 w-3" /> Add more files…
          </button>
          <button
            onClick={() => folderDatasetInputRef.current?.click()}
            className="flex items-center gap-1.5 w-full text-left py-2 px-2 text-xs text-muted-foreground/50 hover:text-muted-foreground hover:bg-muted/30 rounded-sm mt-1 border border-dashed border-muted"
            title="Upload a whole folder (COCO/YOLO/ImageFolder, etc.) as one structured dataset"
          >
            <FolderPlus className="h-3 w-3" /> Add dataset folder…
          </button>
          <button
            onClick={openDatabasePanel}
            className="flex items-center gap-1.5 w-full text-left py-2 px-2 text-xs text-muted-foreground/50 hover:text-muted-foreground hover:bg-muted/30 rounded-sm mt-1 border border-dashed border-muted"
          >
            <Server className="h-3 w-3" /> Connect database…
          </button>
          <button
            onClick={() => setErdCanvasOpen(true)}
            className="flex items-center gap-1.5 w-full text-left py-2 px-2 text-xs text-muted-foreground/50 hover:text-muted-foreground hover:bg-muted/30 rounded-sm mt-1 border border-dashed border-muted"
            title="Model relationships across your datasets"
          >
            <Network className="h-3 w-3" /> Data model…
          </button>
          <button
            onClick={openProjectStorage}
            className="flex items-center gap-1.5 w-full text-left py-2 px-2 text-xs text-muted-foreground/50 hover:text-muted-foreground hover:bg-muted/30 rounded-sm mt-1 border border-dashed border-muted"
          >
            <HardDrive className="h-3 w-3" /> Manage local storage…
          </button>
          <button
            onClick={() => setFormatMatrixOpen(true)}
            className="flex items-center gap-1.5 w-full text-left py-2 px-2 text-xs text-muted-foreground/50 hover:text-muted-foreground hover:bg-muted/30 rounded-sm mt-1 border border-dashed border-muted"
          >
            <Table className="h-3 w-3" /> Supported formats…
          </button>
        </ScrollArea>
      </aside>
      </ResizablePanel>
      <ResizableHandle withHandle />

      {/* Preview area */}
      <ResizablePanel id="datahub-preview" order={2} minSize={30}>
      <div className="h-full flex flex-col overflow-hidden">
        <div className="h-10 border-b border-studio-border bg-studio-panel flex items-center justify-between gap-3 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <Table className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="text-xs font-medium truncate" title={selectedFile?.name}>
              {selectedFile?.name ?? "No file selected"}
            </span>
            {activeHeaders.length > 0 && (
              <Badge variant="outline" className="text-[10px] h-5 shrink-0">
                {selectedSource?.access === "cursor"
                  ? selectedSource.totalRows.toLocaleString()
                  : activeRows.length}{" "}
                rows × {activeHeaders.length} cols
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {edaMode !== "off" && headers.length > 0 && (
              <div className="flex items-center rounded-md border border-studio-border p-0.5 text-xs">
                {(["overview", "table"] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setPreviewTab(tab)}
                    className={`px-2.5 py-1 rounded capitalize transition-colors ${
                      previewTab === tab
                        ? "bg-primary/10 text-primary font-medium"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            )}
            <Button variant="ghost" size="sm" className="h-7 text-xs gap-1.5">
              <Filter className="h-3 w-3" /> Filter
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs gap-1.5"
              disabled={!selectedFile || !getFormat(selectedFile.formatId ?? selectedFile.type)?.duckdbReader}
              title="Open the Transform Window"
              onClick={() => void handleOpenTransformWindow()}
            >
              <Wand2 className="h-3 w-3" /> Transform
            </Button>
          </div>
        </div>

        {selectedFile ? (
          previewTab === "overview" && edaMode !== "off" && headers.length > 0 ? (
            <ScrollArea className="flex-1">
              <EDAPanel headers={headers} rows={rows} mode={edaMode} duckdbSource={duckdbProfileSource} />
            </ScrollArea>
          ) : (
            // DataGrid owns its own virtualized scroll container — nesting it inside Radix's
            // ScrollArea (which sizes its viewport to content, not the other way around) would
            // leave the grid's body unbounded and defeat virtualization entirely.
            <div className="flex-1 min-h-0">
              <PreviewRouter
                file={selectedFile}
                headers={headers}
                rows={rows}
                formatBytes={formatBytes}
              />
            </div>
          )
        ) : (
          <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">
            Select a file from the sidebar to preview it
          </div>
        )}
      </div>
      </ResizablePanel>

      {/* Right info panel */}
      <ResizableHandle withHandle />
      <ResizablePanel id="datahub-info" order={3} defaultSize={20} minSize={14} maxSize={32}>
      <aside className="w-full h-full bg-studio-sidebar flex flex-col">
        <div className="px-3 py-2 text-[11px] font-semibold uppercase text-muted-foreground tracking-wider border-b border-studio-border">
          Dataset Info
        </div>
        {selectedFile ? (
          <div className="p-3 space-y-3 border-b border-studio-border">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground flex items-center gap-1.5">
                <Rows3 className="h-3 w-3" /> Shape
              </span>
              <span className="font-mono">
                {selectedSource?.access === "cursor"
                  ? selectedSource.totalRows.toLocaleString()
                  : activeRows.length}{" "}
                × {activeHeaders.length || "-"}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground flex items-center gap-1.5">
                <Database className="h-3 w-3" /> Dtypes
              </span>
              <span className="font-mono text-[10px]">{dtypes}</span>
            </div>
            {selectedFile.type !== "database" && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground flex items-center gap-1.5">
                  <HardDrive className="h-3 w-3" /> Size
                </span>
                <span className="font-mono">
                  {formatBytes(selectedFile.size ?? selectedFile.file.size)}
                </span>
              </div>
            )}
            {linkedPipelines.length > 0 && (
              <div className="space-y-1 pt-1">
                <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Linked Pipelines
                </p>
                {linkedPipelines.map((asset) => {
                  const artifact = asset.metadata.artifact as {
                    pipeline?: { name?: string; steps?: unknown[] };
                  };
                  return (
                    <div
                      key={asset.id}
                      className="flex items-center gap-2 text-xs"
                    >
                      <Workflow className="h-3 w-3 text-primary" />
                      <span className="min-w-0 flex-1 truncate">
                        {artifact.pipeline?.name || asset.name}
                      </span>
                      <span className="text-muted-foreground">
                        {artifact.pipeline?.steps?.length ?? 0} steps
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="p-3 text-xs text-muted-foreground">
            No file selected
          </div>
        )}
        {activeHeaders.length > 0 && selectedFile && (
          <div className="flex-1 flex flex-col min-h-0 border-t border-studio-border">
            <div className="px-3 py-2 text-[11px] font-semibold uppercase text-muted-foreground tracking-wider">
              Columns
            </div>
            <ScrollArea className="flex-1 p-2">
              <table className="w-full text-[10px]">
                <thead>
                  <tr className="text-muted-foreground border-b border-studio-border">
                    <th className="text-left font-medium py-1">Name</th>
                    <th className="text-left font-medium py-1">Type</th>
                    <th className="text-right font-medium py-1">Min</th>
                    <th className="text-right font-medium py-1">Max</th>
                  </tr>
                </thead>
                <tbody>
                  {columnStats.map(({ col, dtype, min, max }) => (
                    <tr key={col} className="border-b border-studio-border/30">
                      <td className="py-1 max-w-[90px] truncate">{col}</td>
                      <td className="py-1 text-muted-foreground">{dtype}</td>
                      <td className="py-1 text-right">
                        {min !== null ? min.toLocaleString() : "-"}
                      </td>
                      <td className="py-1 text-right">
                        {max !== null ? max.toLocaleString() : "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollArea>
          </div>
        )}
      </aside>
      </ResizablePanel>
      </ResizablePanelGroup>
      </div>
    </div>
  );

  // ─── Screens ──────────────────────────────────────────────────────────────
  // DataHub opens on the dataset library (design artboards 1a/2a, 16a, 16b). Every other screen —
  // profile, schema, structure, ERD, transform, connections, jobs — is a full-bleed layer over it,
  // stacked in the order rendered below, so e.g. "Fix in Transform" from a profile lands back on
  // that profile when the Transform window closes.
  const openProfile = (datasetId: string, tab: ProfileTab = "preview") => {
    setProfileViewTab(tab);
    setProfileViewDatasetId(datasetId);
  };
  const closeAllScreens = () => {
    setProfileViewDatasetId(null);
    setSchemaEditorDatasetId(null);
    openStructureManager(null);
    setErdCanvasOpen(false);
    setTransformWindowOpen(false);
    setTransformWindowSource(null);
    setJobsOpen(false);
    setWorkspaceOpen(false);
    setDatabasePanelOpen(false);
    if (connectionsView) onExitConnections?.();
  };
  const activeScreenDatasetId =
    profileViewDatasetId ??
    schemaEditorDatasetId ??
    structureManagerDatasetId ??
    (transformWindowOpen ? (transformWindowSource?.datasetId ?? null) : null);
  const openAddData = (source?: AddDataSource) => {
    setAddDataSource(source ?? null);
    setAddDataWizardOpen(true);
  };

  return (
    <>
      {/* Kept as the fragment's first child so React preserves the wizard's in-progress state
          (current step, per-row upload status) when its own first import populates the library. */}
      {addDataWizardOpen && (
        <AddDataWizard
          initialSource={addDataSource ?? undefined}
          initialHfRepo={addDataSource === "huggingface" ? hfRepo : undefined}
          onClose={() => setAddDataWizardOpen(false)}
          addFile={addFileFromWizard}
          addFolderDataset={addFolderDataset}
          addHuggingFaceDataset={addHuggingFaceDataset}
          addBucketDataset={addBucketDataset}
          addDriveDataset={addDriveDataset}
          importBundleFile={importBundleFile}
          onOpenDatabasePanel={openDatabasePanel}
          onOpenStructureManager={openStructureManager}
          onOpenDataset={(datasetId) => {
            setAddDataWizardOpen(false);
            handleOpenDatasetById(datasetId);
          }}
          onNavigateToView={onNavigateToView}
        />
      )}
      <DropZone onFiles={handleDroppedFiles} className="relative flex flex-1 flex-col overflow-hidden">
        {workspaceOpen && selectedFile ? (
          renderWorkspace()
        ) : (
          <DataHubHome
            onAddData={() => openAddData()}
            onUploadFiles={() => void handleOpenFiles()}
            onImportKaggle={() => openAddData("kaggle")}
            onImportUrl={() => openAddData("url")}
            onImportCloud={() => openAddData("cloud")}
            onImportDrive={(provider) => openAddData(DRIVE_SOURCE_ID[provider])}
            onOpenConnections={openDatabasePanel}
            onOpenJobs={() => setJobsOpen(true)}
            onOpenModel={() => setErdCanvasOpen(true)}
            onOpenStorage={openProjectStorage}
            onOpenCommandPalette={() => onCommandPaletteOpenChange(true)}
            onOpenDataset={handleOpenDatasetById}
            onOpenProfile={openProfile}
            onOpenStructure={openStructureManager}
            onOpenSchema={setSchemaEditorDatasetId}
            onOpenTransform={(datasetId) => void handleOpenTransformForDataset(datasetId)}
            onReimportKaggle={() => openAddData("kaggle")}
            onLoadSample={handleLoadSample}
            connectionCount={databaseConnections.length > 0 ? databaseConnections.length : null}
          />
        )}
        {profileViewDatasetId && (
          <ProfileView
            key={profileViewDatasetId}
            datasetId={profileViewDatasetId}
            initialTab={profileViewTab}
            onClose={() => setProfileViewDatasetId(null)}
            onOpenTransform={(datasetId, seedSteps) => void handleOpenTransformForDataset(datasetId, seedSteps)}
            onOpenSchema={setSchemaEditorDatasetId}
            onOpenStructure={openStructureManager}
            onOpenSplit={(datasetId, split) => openStructureManager(datasetId, undefined, split)}
          />
        )}
        {schemaEditorDatasetId && (
          <SchemaEditor
            datasetId={schemaEditorDatasetId}
            onClose={() => setSchemaEditorDatasetId(null)}
            onOpenTransform={(datasetId, seedSteps) => void handleOpenTransformForDataset(datasetId, seedSteps)}
          />
        )}
        {structureManagerDatasetId && (
          <StructureManager datasetId={structureManagerDatasetId} initialDetection={structureManagerDetection} initialSplit={structureManagerSplit} onClose={() => openStructureManager(null)} />
        )}
        {erdCanvasOpen && <ERDCanvas onClose={() => setErdCanvasOpen(false)} />}
        {transformWindowOpen && transformWindowSource && (
          <TransformWindow
            recipeId={`recipe-${transformWindowSource.datasetId}-${transformWindowSource.baseVersionId}`}
            projectId={activeProjectId ?? ""}
            datasetId={transformWindowSource.datasetId}
            baseVersionId={transformWindowSource.baseVersionId}
            baseSampleDf={transformWindowSource.baseSampleDf}
            baseTableSql={transformWindowSource.baseTableSql}
            engine={transformWindowSource.engine}
            initialSteps={transformWindowSource.initialSteps}
            loadFullDataFrame={async () => {
              const full = await transformWindowSource.engine.query(`SELECT * FROM ${transformWindowSource.baseTableSql}`);
              return engineResultToDataFrame(full);
            }}
            onClose={() => { setTransformWindowOpen(false); setTransformWindowSource(null); }}
            onApplied={(version: DatasetVersion) => {
              setTransformWindowOpen(false);
              setTransformWindowSource(null);
              toast({ title: "Transform applied", description: `Saved as version ${version.versionNumber}.` });
            }}
          />
        )}
        {renderDatabasePanel()}
        <AlertDialog open={!!fileRemovalWarning} onOpenChange={(open) => !open && setFileRemovalWarning(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {fileRemovalWarning?.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                This removes the dataset and all of its versions.
                <PipelineUsageNotice dependents={fileRemovalWarning?.dependents ?? []} />
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction
                className={buttonVariants({ variant: "destructive" })}
                onClick={() => {
                  if (fileRemovalWarning) removeFile(fileRemovalWarning.name, fileRemovalWarning.folder);
                  setFileRemovalWarning(null);
                }}
              >
                Remove anyway
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        {jobsOpen && activeProjectId && (
          <JobCentre
            projectId={activeProjectId}
            onClose={() => setJobsOpen(false)}
            onOpenDataset={(datasetId) => {
              setJobsOpen(false);
              handleOpenDatasetById(datasetId);
            }}
            onOpenAddData={() => {
              setJobsOpen(false);
              setAddDataWizardOpen(true);
            }}
          />
        )}
        <DataHubCommandPalette
          open={commandPaletteOpen}
          onOpenChange={onCommandPaletteOpenChange}
          currentDatasetId={activeScreenDatasetId}
          transformOpen={transformWindowOpen}
          onGoHome={closeAllScreens}
          onOpenDataset={handleOpenDatasetById}
          onOpenProfile={openProfile}
          onOpenSchema={setSchemaEditorDatasetId}
          onOpenStructure={openStructureManager}
          onOpenTransform={(datasetId) => void handleOpenTransformForDataset(datasetId)}
          onAddData={() => openAddData()}
          onAddFiles={() => void handleOpenFiles()}
          onAddFolder={() => folderDatasetInputRef.current?.click()}
          onImportFromUrl={() => openAddData("url")}
          onImportFromKaggle={() => openAddData("kaggle")}
          onImportFromCloud={() => openAddData("cloud")}
          onImportFromDrive={(provider) => openAddData(DRIVE_SOURCE_ID[provider])}
          onOpenConnections={openDatabasePanel}
          onOpenJobs={() => setJobsOpen(true)}
          onOpenModel={() => setErdCanvasOpen(true)}
          onManageStorage={openProjectStorage}
        />
        <FormatMatrix open={formatMatrixOpen} onClose={() => setFormatMatrixOpen(false)} />
        <input ref={fileInputRef} type="file" multiple className="hidden" accept={acceptInputAttribute()} onChange={handleInputChange} />
        <input
          ref={folderDatasetInputRef}
          type="file"
          multiple
          // webkitdirectory isn't in React's JSX typings but is a real, widely-supported attribute
          // that turns this into a folder picker, populating each File's webkitRelativePath.
          {...({ webkitdirectory: "" } as Record<string, string>)}
          className="hidden"
          onChange={(e) => {
            const { files } = e.target;
            if (files) void handleAddDatasetFolderFiles(files);
            e.target.value = "";
          }}
        />
      </DropZone>
    </>
  );
});
