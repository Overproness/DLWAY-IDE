// Refreshes the project's dashboard from a pipeline: the data this step receives becomes the next
// version of the dataset the dashboard reads, once every column the dashboard needs is confirmed to be
// there — and the refresh is recorded as a `reportSnapshot` (which dataset version fed the report,
// which fields were checked, and the layout it was refreshed under). Nothing is published when the
// check fails, so the dashboard is never refreshed onto data it cannot draw.
//
// By default the dashboard goes on drawing the dataset's newest version. With "keep the dashboard on this
// version" the step also PINS the dashboard to the version it just fed (see lib/dashboard-store.ts), so a
// later version — an upload, a transform, another pipeline — doesn't change what it shows until the next
// refresh or until someone follows the newest again.
//
// The snapshot also keeps the table behind each chart that reads the dataset, computed from the data just
// published with the dashboard's own chart computation (see report/chartResults.ts) — so a later look at the
// refresh shows what the charts were drawn from then, and the dashboard can be compared against it. A
// failure to compute or keep them doesn't undo the refresh (the data is already checked and published); the
// snapshot records why nothing was kept.

import { DASHBOARD_ASSET_ID, loadDashboardDocument, loadDatasetPins, loadPinOwner, saveDatasetPin } from "@/lib/dashboard-store";
import { getAsset } from "@/lib/project-store";
import { upsertStepAsset } from "../assets/commitProvenance";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { frameToRecords, loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { computeResultsForDataset, MAX_RESULT_ROWS, storeChartResults, summarizeResults } from "../report/chartResults";
import { computeDatabaseResults, databaseAggregateFor, liveDatabaseSources, mergeResults, type DatabaseAggregate } from "../report/databaseResults";
import { checkDashboardFields, collectDashboardFieldRefs, dashboardLayoutHash, describeFieldProblems } from "../report/dashboardBindings";
import { refreshDashboardAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface RefreshDashboardAdapterConfig {
  projectId: string;
  datasetId: string;
  /** Also pin the dashboard to the version this refresh fed, so newer versions don't change what it shows. */
  pinDashboard?: boolean;
  /** Also keep the table behind each chart that reads a table kept in a database. On unless false. */
  includeDatabaseCharts?: boolean;
}

export const SNAPSHOT_NOTE = "Records which dataset version fed the dashboard, that its fields were checked, and the table behind each chart as computed from that version. The dashboard draws the dataset's newest version.";
export const PINNED_SNAPSHOT_NOTE = "Records which dataset version fed the dashboard, that its fields were checked, and the table behind each chart as computed from that version. The dashboard is pinned to that version until the next refresh.";

export const HELD_BACK_SNAPSHOT_NOTE = "Records which dataset version fed the dashboard, that its fields were checked, and the table behind each chart as computed from that version. The dashboard is still pinned to an earlier version, so it keeps drawing that one until it follows the newest.";

/** What the snapshot says about the stored chart tables: where they are, or why there are none. */
export type StoredResultsSummary = { hash: string; widgets: number; skipped: number; rows: number; truncated: number; computedAt: number; fromDatabase?: number; databaseNotes?: string[] } | { error: string };

async function defaultToken(): Promise<string | null> {
  const { useAccountStore } = await import("@/lib/account-store");
  return useAccountStore.getState().getValidToken();
}

export const refreshDashboardAdapter: OperationAdapter<RefreshDashboardAdapterConfig> = {
  operationId: "report.refreshDashboard",
  operationVersion: 1,
  owningModule: "visuals",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "snapshot", kind: "ReportSnapshot", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: RefreshDashboardAdapterConfig): Promise<ValidateResult> {
    const parsed = refreshDashboardAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const doc = loadDashboardDocument(config.projectId);
    if (!doc) return { ok: false, issues: [{ severity: "error", message: "This project has no saved dashboard to refresh, build one in the Dashboard view first." }] };
    if (collectDashboardFieldRefs(doc, config.datasetId).widgetCount === 0) {
      const name = getAsset(config.datasetId, config.projectId)?.name ?? config.datasetId;
      return { ok: false, issues: [{ severity: "error", message: `No widget of the dashboard reads "${name}".` }] };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RefreshDashboardAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("refreshDashboardAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const doc = loadDashboardDocument(config.projectId);
    if (!doc) return fail("This project has no saved dashboard to refresh, build one in the Dashboard view first.");
    const slot = await getDatasetRow(config.projectId, config.datasetId);
    if (!slot) return fail("The dataset the dashboard reads no longer exists.");
    const refs = collectDashboardFieldRefs(doc, config.datasetId);
    if (refs.widgetCount === 0) return fail(`No widget of the dashboard reads "${slot.name}".`);
    const layoutBefore = await dashboardLayoutHash(doc);

    const loaded = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-report-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
    });
    if (!loaded.ok) return fail(loaded.message);
    const { df, version: inputVersion } = loaded;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; refreshing a dashboard from it is limited to ${ML_MAX_ROWS.toLocaleString()}.`);

    // Every column the dashboard reads must be there, before anything is published.
    const check = checkDashboardFields(refs, df.columns.map((c) => ({ name: c.name, type: c.type })));
    if (!check.ok) return fail(`This data doesn't fit the dashboard, so it was not refreshed: ${describeFieldProblems(check)}.`);

    // The data becomes the dataset's next version — unless the upstream step already wrote it there.
    let versionId = inputVersion.id;
    if (ctx.inputs.data.assetId !== config.datasetId) {
      try {
        await resolveOutputDataset({
          projectId: config.projectId,
          definitionId: ctx.definitionId,
          nodeId: ctx.nodeId,
          policy: { mode: "existing", datasetId: config.datasetId },
          origin: "transform",
          defaultName: slot.name,
          inputDatasetIds: [ctx.inputs.data.assetId!],
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      const published = await publishDataFrameAsVersion({
        projectId: config.projectId,
        commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
        engine,
        datasetId: config.datasetId,
        df,
        createdBy: "transform",
        label: "dashboard refresh",
        inputVersionIds: [inputVersion.id],
      });
      versionId = published.id;
    }

    // Held on this version, so what the dashboard shows only changes with the next refresh (pinning the same version again changes nothing).
    const owner = { definitionId: ctx.definitionId, nodeId: ctx.nodeId };
    const pinned = config.pinDashboard === true && saveDatasetPin(config.datasetId, versionId, config.projectId, owner);
    if (config.pinDashboard === true && !pinned) return fail("The data was checked and published, but the dashboard couldn't be pinned to it.");

    // The table behind every chart that reads this dataset, from the rows just published and the layout this run started with.
    let storedResults: StoredResultsSummary;
    try {
      const shared = { name: slot.name, headers: df.columns.map((c) => c.name), rows: [], records: frameToRecords(df) };
      let results = computeResultsForDataset(doc, config.datasetId, shared);
      // Charts that read a table kept in a database: the database is asked the dashboard's own questions, as the person whose run this is. Nothing here can undo the refresh.
      const databaseNotes: string[] = [];
      let fromDatabase = 0;
      if (config.includeDatabaseCharts !== false) {
        const getToken = (ctx.runtimeServices?.getAccountToken as (() => Promise<string | null>) | undefined) ?? defaultToken;
        const aggregate = (ctx.runtimeServices?.databaseAggregate as DatabaseAggregate | undefined) ?? databaseAggregateFor(getToken);
        const live = await liveDatabaseSources(config.projectId, doc, getToken);
        for (const problem of live.problems) databaseNotes.push(`"${problem.name}": ${problem.reason}`);
        for (const source of live.sources) {
          if (source.id === config.datasetId) continue;
          const more = await computeDatabaseResults(doc, source, aggregate, { signal: ctx.cancellationSignal });
          fromDatabase += more.widgets.length;
          results = mergeResults(results, more);
        }
      }
      const hash = await storeChartResults(config.projectId, DASHBOARD_ASSET_ID, results);
      storedResults = { hash, ...summarizeResults(results), computedAt: Date.now(), ...(fromDatabase > 0 ? { fromDatabase } : {}), ...(databaseNotes.length > 0 ? { databaseNotes } : {}) };
    } catch (err) {
      storedResults = { error: err instanceof Error ? err.message : String(err) };
    }

    // Not pinning: this step lets go of a pin IT set on an earlier run (the option has been switched off), so the dashboard follows the newest again. A pin a person set by hand, or another pipeline step set, is left alone.
    const versionNumberOf = (id: string | undefined) => {
      const n = id ? getAsset(id, config.projectId)?.metadata?.versionNumber : undefined;
      return typeof n === "number" ? n : undefined;
    };
    let releasedPin: { versionId: string; versionNumber?: number } | undefined;
    if (!pinned) {
      const held = loadDatasetPins(config.projectId)[config.datasetId];
      const heldBy = loadPinOwner(config.datasetId, config.projectId);
      if (held && heldBy && heldBy.definitionId === owner.definitionId && heldBy.nodeId === owner.nodeId && saveDatasetPin(config.datasetId, null, config.projectId)) {
        releasedPin = { versionId: held, versionNumber: versionNumberOf(held) };
      }
    }
    // Any pin still in place stays until someone follows the newest again — so a refresh that doesn't pin can leave the dashboard on an older version. Say so (and whose it is) rather than claim it draws this one.
    const heldVersionId = pinned ? undefined : loadDatasetPins(config.projectId)[config.datasetId];
    const stillPinnedTo =
      heldVersionId && heldVersionId !== versionId
        ? { versionId: heldVersionId, versionNumber: versionNumberOf(heldVersionId), heldBy: loadPinOwner(config.datasetId, config.projectId) ? ("pipeline" as const) : ("person" as const) }
        : undefined;

    const docAfter = loadDashboardDocument(config.projectId);
    const layoutAfter = docAfter ? await dashboardLayoutHash(docAfter) : layoutBefore;
    const layoutChanged = layoutAfter !== layoutBefore;
    const versionAsset = getAsset(versionId, config.projectId);
    const versionNumber = typeof versionAsset?.metadata?.versionNumber === "number" ? (versionAsset.metadata.versionNumber as number) : undefined;

    const snapshot = upsertStepAsset(
      {
        type: "reportSnapshot",
        name: `Dashboard refresh: ${slot.name}${versionNumber ? ` v${versionNumber}` : ""}`,
        status: "ready",
        module: "visuals",
        inputs: [versionId, getAsset(DASHBOARD_ASSET_ID, config.projectId) ? DASHBOARD_ASSET_ID : undefined].filter((id): id is string => !!id && !!getAsset(id, config.projectId)),
        metadata: {
          source: "pipeline",
          pipelineRunId: ctx.runId,
          definitionId: ctx.definitionId,
          nodeId: ctx.nodeId,
          dashboardAssetId: DASHBOARD_ASSET_ID,
          layoutHash: layoutBefore,
          layoutChangedDuringRun: layoutChanged,
          bindings: [{ slotDatasetId: config.datasetId, datasetName: slot.name, versionId, versionNumber, rows: df.rowCount, columns: df.columns.map((c) => c.name), publishedFromDatasetId: ctx.inputs.data.assetId }],
          fieldCheck: { checked: check.checked, missing: [], notNumeric: [] },
          widgetCount: refs.widgetCount,
          computedResults: storedResults,
          pinnedDashboard: pinned,
          stillPinnedTo,
          releasedPin,
          note: pinned ? PINNED_SNAPSHOT_NOTE : stillPinnedTo ? HELD_BACK_SNAPSHOT_NOTE : SNAPSHOT_NOTE,
          generatedAt: Date.now(),
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    );
    if (!snapshot) return fail("The refresh could not be recorded in the project.");

    const output: ArtifactReference = {
      kind: "ReportSnapshot",
      projectId: config.projectId,
      assetId: snapshot.id,
      versionId,
      producedByOperationId: "report.refreshDashboard",
      completeness: "full",
      label: `${slot.name}${versionNumber ? ` v${versionNumber}` : ""} · ${refs.widgetCount} widget${refs.widgetCount === 1 ? "" : "s"} checked`,
    };
    return {
      ok: true,
      outputs: { snapshot: output },
      diagnostics: [
        `Dashboard refreshed from ${slot.name}${versionNumber ? ` v${versionNumber}` : ""}: ${check.checked} field(s) across ${refs.widgetCount} widget(s) checked${pinned ? " and the dashboard pinned to that version" : ""}.`,
        "error" in storedResults
          ? `The data was published, but the charts' results could not be kept: ${storedResults.error}`
          : `Kept the table behind ${storedResults.widgets} chart${storedResults.widgets === 1 ? "" : "s"} (${storedResults.rows.toLocaleString()} rows)${storedResults.skipped > 0 ? `; ${storedResults.skipped} chart${storedResults.skipped === 1 ? " has" : "s have"} nothing to keep` : ""}${storedResults.truncated > 0 ? `; ${storedResults.truncated} cut to the first ${MAX_RESULT_ROWS.toLocaleString()} rows` : ""}.`,
        ...(!("error" in storedResults) && storedResults.fromDatabase ? [`${storedResults.fromDatabase} of those chart${storedResults.fromDatabase === 1 ? " was" : "s were"} asked of the database, as it answers now.`] : []),
        ...(!("error" in storedResults) && storedResults.databaseNotes ? storedResults.databaseNotes : []),
        ...(releasedPin ? [`The dashboard had been pinned to ${releasedPin.versionNumber ? `v${releasedPin.versionNumber}` : "an earlier version"} of ${slot.name} by this step; pinning is switched off, so it now follows the newest version.`] : []),
        ...(stillPinnedTo ? [`The dashboard is still pinned to ${stillPinnedTo.versionNumber ? `v${stillPinnedTo.versionNumber}` : "an earlier version"} of ${slot.name}${stillPinnedTo.heldBy === "person" ? " (set by hand on the dashboard)" : " (set by another pipeline step)"}, so it isn't drawing this refresh until it follows the newest version.`] : []),
        ...(layoutChanged ? ["The dashboard's layout was edited while this ran; the snapshot records the layout it started with."] : []),
      ],
    };
  },
};
