"use client";

// Data modelling (ERD) — design artboard 10a ("drag field-to-field to join · dashed = auto-detect
// suggestion · measures feed notebooks & BI"). Project-scoped rather than dataset-scoped: it models
// relationships across datasets, persisted via lib/dataHub/erd/semanticModel.ts.
//
// Real behavior:
//  - Tables are real datasets resolved through resolveTableSchema.ts (DuckDB-authoritative types).
//  - Dragging field → field creates a relationship; cardinality is editable; a live referential
//    integrity query runs for the selected relationship (skipped for many-to-many, which has no
//    single FK direction; one-to-one checks both directions).
//  - Tables are arranged by dragging their headers. With the select tool (components/studio/canvas)
//    a box drawn on empty canvas selects several, which then move together.
//  - "Auto-detect relations" is a disclosed heuristic (name pattern + real value containment,
//    lib/dataHub/erd/detectRelations.ts) — suggestions are dashed until accepted.
//  - Field display formats (fieldFormat.ts) are set per column from the side panel.
//  - Measures are the DAX-like formula language in lib/dataHub/measures/, validated against these
//    tables' real schemas, compiled to DuckDB SQL and previewable live. No nested measure references,
//    iterators or IF/SWITCH; CALCULATE's filter only applies to aggregates over the table it names.
//    A formula that language cannot read is tried as full DAX (lib/model/): filter context across the
//    relationships drawn here, iterators, VAR, time intelligence. Its preview is worked out in the data
//    engine where the formula lowers to SQL (lib/model/dax/onEngine.ts), by the JavaScript evaluator
//    where it does not, over the first DAX_PREVIEW_ROW_LIMIT rows of each table.
//  - "Export model" produces JSON / SQL DDL / Pandera / Pydantic (lib/dataHub/erd/modelExport.ts).
//  - The Data tab previews up to DATA_TAB_ROW_LIMIT raw rows of one table on the canvas.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, ReactFlowProvider, applyNodeChanges, type NodeChange, type NodeTypes, type Node as RFNode, type Edge as RFEdge, type Connection } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { canvasToolProps, useCanvasTool, useNarrowSelectionOnClick } from "@/components/studio/canvas/canvasTool";
import { CanvasToolPanel } from "@/components/studio/canvas/CanvasToolSwitch";
import { Check, Copy, Loader2, Play, X } from "lucide-react";
import { getActiveProject } from "@/lib/project-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { createEngine } from "@/lib/dataHub/engine";
import { withScopedFiles } from "@/lib/dataHub/engine/scopedFiles";
import { resolveTableSchema } from "@/lib/dataHub/schema/resolveTableSchema";
import {
  loadSemanticModel,
  saveSemanticModel,
  addTableToModel,
  removeTableFromModel,
  addRelationship,
  removeRelationship,
  updateRelationshipCardinality,
  updateTablePosition,
  acceptSuggestedRelationship,
  newRelationshipId,
  addMeasure,
  removeMeasure,
  newMeasureId,
  setFieldFormat,
  type SemanticModel,
  type Relationship,
  type RelationshipCardinality,
  type Measure,
} from "@/lib/dataHub/erd/semanticModel";
import { checkReferentialIntegrity } from "@/lib/dataHub/erd/referentialIntegrity";
import { detectRelationshipSuggestions, looksLikeKeyName, type TableColumns } from "@/lib/dataHub/erd/detectRelations";
import { generateJsonExport, generateSqlDdl, generatePanderaSchema, generatePydanticModels, type ModelExportConfig, type ExportTable } from "@/lib/dataHub/erd/modelExport";
import { formatFieldValue, FIELD_FORMAT_KINDS, FIELD_FORMAT_LABEL, fieldFormatToSpec, specToFieldFormat, type FieldFormatKind } from "@/lib/dataHub/erd/fieldFormat";
import { parseFormula } from "@/lib/dataHub/measures/parseFormula";
import { validateFormula, type MeasureTable } from "@/lib/dataHub/measures/validateFormula";
import { compileFormula, type MeasureTableSql } from "@/lib/dataHub/measures/compileFormula";
import { SemanticModel as DaxModel } from "@/lib/model/semantic";
import { DaxOnEngine } from "@/lib/model/dax/onEngine";
import { validateDax } from "@/lib/model/validate";
import { modelFromErd } from "@/lib/model/erdBridge";
import type { ModelDefinition } from "@/lib/model/types";
import { TableNode, type TableNodeData, type TableNodeColumn } from "./TableNode";
import { missingFor } from "@/lib/formula/datasetMeasures";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { ColumnType, DataFrame } from "@/lib/ml/preprocessing/types";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import { dataFrameSource } from "@/components/studio/grid/adapters/dataFrameSource";
import { DataGrid } from "@/components/studio/grid/DataGrid";
import { cn } from "@/lib/utils";
import {
  CenterMessage,
  Hint,
  HubButton,
  HubScreen,
  HubTopBar,
  LoadingMessage,
  Panel,
  Pill,
  SectionLabel,
  Segmented,
  Spacer,
  hubInputClass,
  hubSelectClass,
} from "../ui/hub";
import { ZoomPill } from "../ui/ZoomPill";
import { ModelPivotPanel, type PivotAnswer } from "./ModelPivotPanel";
import { columnReference, modelPivotOnEngine, type ModelPivotSpec } from "@/components/studio/dashboard/modelPivot";

const DATA_TAB_ROW_LIMIT = 1000;
/** Rows read from each table when a DAX measure is previewed (the engine works in memory). */
const DAX_PREVIEW_ROW_LIMIT = 200_000;

type DataTabState = { status: "idle" } | { status: "ready"; df: DataFrame } | { status: "error"; message: string };

interface ResolvedTable {
  columns: TableNodeColumn[];
  tableSql: string;
  loading: boolean;
  error: string | null;
}

const nodeTypes: NodeTypes = { table: TableNode };

const CARDINALITY_LABEL: Record<RelationshipCardinality, string> = {
  "one-to-many": "1 : many",
  "one-to-one": "1 : 1",
  "many-to-many": "many : many",
};

const CARDINALITY_EDGE_LABEL: Record<RelationshipCardinality, string> = {
  "one-to-many": "1 ⟶ *",
  "one-to-one": "1 ⟶ 1",
  "many-to-many": "* ⟶ *",
};

const FORMULA_FUNCTION = /(\b(?:SUM|AVG|AVERAGE|MIN|MAX|COUNT|DISTINCTCOUNT|CALCULATE)\b)/i;

function FormulaText({ formula }: { formula: string }) {
  return (
    <>
      {formula.split(FORMULA_FUNCTION).map((part, i) =>
        FORMULA_FUNCTION.test(part) ? (
          <span key={i} className="text-primary">
            {part}
          </span>
        ) : (
          <span key={i} className="text-foreground/70">
            {part}
          </span>
        ),
      )}
    </>
  );
}

function ERDCanvasInner({ onClose }: { onClose: () => void }) {
  const projectId = getActiveProject()?.id ?? null;
  const datasets = useDatasetStore((s) => s.datasets);
  const versions = useDatasetStore((s) => s.versions);
  const datasetOrder = useDatasetStore((s) => s.datasetOrder);

  const [model, setModel] = useState<SemanticModel | null>(null);
  const [tables, setTables] = useState<Record<string, ResolvedTable>>({});
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(false);
  const [addTableOpen, setAddTableOpen] = useState(false);
  const [selectedRelationshipId, setSelectedRelationshipId] = useState<string | null>(null);
  const [selectedField, setSelectedField] = useState<{ datasetId: string; column: string } | null>(null);
  const [integrityByRelationship, setIntegrityByRelationship] = useState<
    Record<string, { orphanCount: number | null; reverseOrphanCount: number | null; checking: boolean }>
  >({});
  const [detecting, setDetecting] = useState(false);
  const [detectMessage, setDetectMessage] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<"json" | "sql" | "pandera" | "pydantic">("json");
  const [exportCopied, setExportCopied] = useState(false);
  const [measuresOpen, setMeasuresOpen] = useState(false);
  const [newMeasureName, setNewMeasureName] = useState("");
  const [newMeasureFormula, setNewMeasureFormula] = useState("");
  const [newMeasureFormat, setNewMeasureFormat] = useState<FieldFormatKind>("none");
  const [measurePreview, setMeasurePreview] = useState<
    Record<string, { status: "loading" } | { status: "value"; value: unknown; note?: string } | { status: "error"; message: string }>
  >({});

  const [tab, setTab] = useState<"model" | "data">("model");
  const [dataTabDatasetId, setDataTabDatasetId] = useState<string | null>(null);
  const [dataTabState, setDataTabState] = useState<DataTabState>({ status: "idle" });
  const [dataTabLoadedKey, setDataTabLoadedKey] = useState<string | null>(null);

  const engineRef = useRef<EngineHandle | null>(null);
  useEffect(() => () => void engineRef.current?.close().catch(() => {}), []);

  const resolveOneTable = useCallback(
    async (datasetId: string, engine: EngineHandle) => {
      if (!projectId) return;
      const dataset = useDatasetStore.getState().datasets[datasetId];
      if (!dataset) return;
      setTables((prev) => ({ ...prev, [datasetId]: { columns: [], tableSql: "", loading: true, error: null } }));
      const resolved = await resolveTableSchema(projectId, datasetId, dataset.name, engine, 500).catch(() => null);
      setTables((prev) => ({
        ...prev,
        [datasetId]: resolved
          ? {
              columns: resolved.schema.columns.map((c, i) => ({
                name: c.name,
                type: c.type,
                looksLikeKey: looksLikeKeyName(c.name),
                sampleValue: resolved.raw.map((row) => row[i]).find((v) => v !== null && v !== undefined),
              })),
              tableSql: resolved.source.tableSql,
              loading: false,
              error: null,
            }
          : { columns: [], tableSql: "", loading: false, error: "Not a table DuckDB can read." },
      }));
    },
    [projectId],
  );

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      const engine = withScopedFiles(await createEngine());
      if (cancelled) {
        engine.close().catch(() => {});
        return;
      }
      engineRef.current = engine;
      const loaded = await loadSemanticModel(projectId);
      if (cancelled) return;
      setModel(loaded);
      setLoading(false);
      for (const datasetId of loaded.datasetIds) {
        if (cancelled) return;
        await resolveOneTable(datasetId, engine);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, resolveOneTable]);

  useEffect(() => {
    if (tab !== "data" || !dataTabDatasetId) return;
    const table = tables[dataTabDatasetId];
    if (!table || table.loading || table.error || !table.tableSql || !engineRef.current) return;
    const key = `${dataTabDatasetId}::${table.tableSql}`;
    if (key === dataTabLoadedKey) return;
    let cancelled = false;
    const engine = engineRef.current;
    const tableSql = table.tableSql;
    void (async () => {
      try {
        const result = await engine.query(`SELECT * FROM ${tableSql} LIMIT ${DATA_TAB_ROW_LIMIT}`);
        if (!cancelled) setDataTabState({ status: "ready", df: engineResultToDataFrame(result) });
      } catch (err) {
        if (!cancelled) setDataTabState({ status: "error", message: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!cancelled) setDataTabLoadedKey(key);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, dataTabDatasetId, tables, dataTabLoadedKey]);

  const addTable = useCallback(
    async (datasetId: string) => {
      if (!engineRef.current) return;
      setModel((prev) => {
        if (!prev) return prev;
        const n = prev.datasetIds.length;
        return addTableToModel(prev, datasetId, { x: (n % 3) * 340, y: Math.floor(n / 3) * 300 });
      });
      setAddTableOpen(false);
      setSaved(false);
      await resolveOneTable(datasetId, engineRef.current);
    },
    [resolveOneTable],
  );

  const removeTable = useCallback((datasetId: string) => {
    setModel((prev) => (prev ? removeTableFromModel(prev, datasetId) : prev));
    setTables((prev) => {
      const next = { ...prev };
      delete next[datasetId];
      return next;
    });
    setSelectedField((cur) => (cur?.datasetId === datasetId ? null : cur));
    setSaved(false);
  }, []);

  const onConnect = useCallback((connection: Connection) => {
    const { source, sourceHandle, target, targetHandle } = connection;
    if (!source || !target || !sourceHandle || !targetHandle || source === target) return;
    const rel: Relationship = {
      id: newRelationshipId(),
      left: { datasetId: source, column: sourceHandle.replace(/__source$/, "") },
      right: { datasetId: target, column: targetHandle.replace(/__target$/, "") },
      cardinality: "one-to-many",
    };
    setModel((prev) => (prev ? addRelationship(prev, rel) : prev));
    setSelectedRelationshipId(rel.id);
    setSaved(false);
  }, []);

  // What React Flow is shown. The model says which tables there are and where; which of them are
  // selected, how large each was measured to be, and where one is in the middle of a drag is the
  // canvas's own working state (see `flow` below).
  const [flow, setFlow] = useState<{ of: RFNode[] | null; nodes: RFNode[] }>({ of: null, nodes: [] });
  const [dragging, setDragging] = useState(false);
  // Select or hand: what dragging on empty canvas does.
  const tool = useCanvasTool();
  const narrowSelection = useNarrowSelectionOnClick();

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    // A table leaves the model by its own × button, never by a key press.
    const applied = changes.filter((change) => change.type !== "remove");
    if (applied.length > 0) setFlow((current) => ({ ...current, nodes: applyNodeChanges(applied, current.nodes) }));

    // A drag reports a position on every pointer move; the model takes only where it ends.
    let nowDragging: boolean | null = null;
    const settled: [string, { x: number; y: number }][] = [];
    for (const change of changes) {
      if (change.type !== "position" || !change.position) continue;
      if (change.dragging) nowDragging = true;
      else {
        settled.push([change.id, { x: change.position.x, y: change.position.y }]);
        nowDragging ??= false;
      }
    }
    if (nowDragging !== null) setDragging(nowDragging);
    if (settled.length > 0) {
      setModel((prev) => (prev ? settled.reduce((next, [id, position]) => updateTablePosition(next, id, position), prev) : prev));
      setSaved(false);
    }
  }, []);

  const setCardinality = useCallback((id: string, cardinality: RelationshipCardinality) => {
    setModel((prev) => (prev ? updateRelationshipCardinality(prev, id, cardinality) : prev));
    setSaved(false);
  }, []);

  const removeRelationshipHandler = useCallback((id: string) => {
    setModel((prev) => (prev ? removeRelationship(prev, id) : prev));
    setSelectedRelationshipId((cur) => (cur === id ? null : cur));
    setSaved(false);
  }, []);

  const save = useCallback(async () => {
    if (!projectId || !model) return;
    await saveSemanticModel(projectId, model);
    setSaved(true);
  }, [projectId, model]);

  const runAutoDetect = useCallback(async () => {
    if (!engineRef.current || !model) return;
    const resolvedTables: TableColumns[] = model.datasetIds
      .map((id) => {
        const table = tables[id];
        const dataset = datasets[id];
        if (!table || table.loading || table.error || !dataset) return null;
        return { datasetId: id, datasetName: dataset.name, columns: table.columns.map((c) => c.name) };
      })
      .filter((t): t is TableColumns => t !== null);
    if (resolvedTables.length < 2) {
      setDetectMessage("Add at least two tables first.");
      return;
    }
    setDetecting(true);
    setDetectMessage(null);
    const tableSqlByDatasetId: Record<string, string> = {};
    for (const id of model.datasetIds) {
      const sql = tables[id]?.tableSql;
      if (sql) tableSqlByDatasetId[id] = sql;
    }
    try {
      const suggestions = await detectRelationshipSuggestions(engineRef.current, resolvedTables, tableSqlByDatasetId, model.relationships);
      if (suggestions.length === 0) {
        setDetectMessage("No new relationships found.");
      } else {
        setModel((prev) => (prev ? suggestions.reduce((acc, s) => addRelationship(acc, s), prev) : prev));
        setSaved(false);
        setDetectMessage(`${suggestions.length} suggestion${suggestions.length === 1 ? "" : "s"}, dashed until accepted.`);
      }
    } catch {
      setDetectMessage("Auto-detect failed, try again.");
    } finally {
      setDetecting(false);
    }
  }, [model, tables, datasets]);

  const acceptSuggestion = useCallback((id: string) => {
    setModel((prev) => (prev ? acceptSuggestedRelationship(prev, id) : prev));
    setSaved(false);
  }, []);

  // A column has ONE format: the one saved with its dataset's current version, which Transform, Profile, dashboards and PrepFlow read too. Picking one here sets it there; the model's own
  // per-field format (what this screen kept before) is read as a fallback for a column with none, and is dropped once the column has one.
  const setColumnFormat = useCallback((datasetId: string, column: string, format: FieldFormatKind) => {
    void useDatasetStore.getState().setColumnFormat(datasetId, column, fieldFormatToSpec(format));
    setModel((prev) => (prev ? setFieldFormat(prev, datasetId, column, "none") : prev));
    setSaved(false);
  }, []);

  // Suggested (unaccepted) relationships are heuristic guesses — never exported as real keys.
  const exportConfig: ModelExportConfig | null = useMemo(() => {
    if (!model) return null;
    const exportTables: ExportTable[] = model.datasetIds
      .map((id): ExportTable | null => {
        const table = tables[id];
        const dataset = datasets[id];
        if (!table || table.loading || table.error || !dataset) return null;
        return {
          datasetId: id,
          datasetName: dataset.name,
          columns: table.columns.map((c) => ({ name: c.name, type: c.type as ColumnType })),
          constraints: dataset.constraints?.list,
        };
      })
      .filter((t): t is ExportTable => t !== null);
    return { tables: exportTables, relationships: model.relationships.filter((r) => !r.suggested) };
  }, [model, tables, datasets]);

  const exportCode = useMemo(() => {
    if (!exportConfig) return "";
    switch (exportFormat) {
      case "json":
        return generateJsonExport(exportConfig);
      case "sql":
        return generateSqlDdl(exportConfig);
      case "pandera":
        return generatePanderaSchema(exportConfig);
      case "pydantic":
        return generatePydanticModels(exportConfig);
    }
  }, [exportConfig, exportFormat]);

  const copyExportCode = useCallback(() => {
    navigator.clipboard
      .writeText(exportCode)
      .then(() => {
        setExportCopied(true);
        setTimeout(() => setExportCopied(false), 1500);
      })
      .catch(() => {});
  }, [exportCode]);

  const measureTables: MeasureTable[] = useMemo(() => {
    if (!model) return [];
    return model.datasetIds
      .map((id): MeasureTable | null => {
        const table = tables[id];
        const dataset = datasets[id];
        if (!table || table.loading || table.error || !dataset) return null;
        return { name: dataset.name, columns: table.columns.map((c) => ({ name: c.name, type: c.type as ColumnType })) };
      })
      .filter((t): t is MeasureTable => t !== null);
  }, [model, tables, datasets]);

  // The measures saved on the model's datasets (the same ones the Transform window lists and dashboards use), with the columns a formula needs that its table no longer has.
  const datasetMeasures = useMemo(
    () =>
      (model?.datasetIds ?? []).flatMap((id) => {
        const measures = datasets[id]?.measures ?? [];
        const names = measures.map((m) => m.name);
        const columns = (tables[id]?.columns ?? []).map((c) => c.name);
        return measures.map((measure) => ({ datasetName: datasets[id]?.name ?? id, measure, missing: tables[id]?.loading ? [] : missingFor(measure, columns, names) }));
      }),
    [model?.datasetIds, datasets, tables],
  );
  const measureTableSql: MeasureTableSql = useMemo(() => {
    const map: MeasureTableSql = {};
    if (!model) return map;
    for (const id of model.datasetIds) {
      const table = tables[id];
      const dataset = datasets[id];
      if (table && !table.loading && !table.error && dataset) map[dataset.name] = table.tableSql;
    }
    return map;
  }, [model, tables, datasets]);

  // The model's names for the DAX checker: tables and columns as the canvas resolved them, and the measures already saved.
  const daxStructure = useMemo<ModelDefinition>(
    () => ({
      tables: measureTables.map((t) => ({
        name: t.name,
        rowCount: 0,
        columns: t.columns.map((c) => ({ name: c.name, type: c.type === "float64" || c.type === "int64" ? ("number" as const) : c.type === "boolean" ? ("boolean" as const) : c.type === "datetime" ? ("date" as const) : ("text" as const), values: [] })),
      })),
      relationships: [],
      measures: (model?.measures ?? []).map((m) => ({ name: m.name, expression: m.formula })),
    }),
    [measureTables, model?.measures],
  );

  const newMeasureValidation = useMemo(() => {
    if (newMeasureFormula.trim().length === 0) return null;
    const parsed = parseFormula(newMeasureFormula);
    const legacy = parsed.ok ? validateFormula(parsed.node, measureTables) : { ok: false as const, message: parsed.message };
    if (legacy.ok) return legacy;
    // The formula is not in the simple language: it may be DAX (CALCULATE over a relationship, SUMX, VAR…).
    const dax = validateDax(daxStructure, newMeasureFormula);
    if (dax.ok) return { ok: true as const, dax: true as const };
    return { ok: false as const, message: /\[|\bVAR\b|\bRETURN\b/i.test(newMeasureFormula) ? dax.message : legacy.message };
  }, [newMeasureFormula, measureTables, daxStructure]);

  const addNewMeasure = useCallback(() => {
    if (!newMeasureName.trim() || !newMeasureValidation?.ok) return;
    const measure: Measure = { id: newMeasureId(), name: newMeasureName.trim(), formula: newMeasureFormula.trim(), format: newMeasureFormat };
    setModel((prev) => (prev ? addMeasure(prev, measure) : prev));
    setSaved(false);
    setNewMeasureName("");
    setNewMeasureFormula("");
    setNewMeasureFormat("none");
    setMeasuresOpen(false);
  }, [newMeasureName, newMeasureFormula, newMeasureFormat, newMeasureValidation]);

  const removeMeasureHandler = useCallback((id: string) => {
    setModel((prev) => (prev ? removeMeasure(prev, id) : prev));
    setMeasurePreview((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setSaved(false);
  }, []);

  // The rows of each table the DAX engine works on, read once per table.
  const daxFrames = useRef<Record<string, { frame: DataFrame; truncated: boolean }>>({});
  // The model's tables written into the engine for the DAX preview: kept while the tables, the relationships and the measures stay as they were, dropped when they change and on leaving.
  const daxOnEngine = useRef<{ signature: string; run: DaxOnEngine } | null>(null);
  useEffect(
    () => () => {
      void daxOnEngine.current?.run.dispose();
      daxOnEngine.current = null;
    },
    [],
  );

  /** The model on the data engine, with its tables read (the first rows of each, DAX_PREVIEW_ROW_LIMIT) and written in; rebuilt only when they, the relationships or the measures changed. Null until the tables are there. */
  const daxRun = useCallback(
    async (): Promise<{ run: DaxOnEngine; truncated: boolean } | null> => {
      const engine = engineRef.current;
      if (!engine || !model) return null;
      const inputs: { name: string; df: DataFrame }[] = [];
      let truncated = false;
      for (const id of model.datasetIds) {
        const table = tables[id];
        const dataset = datasets[id];
        if (!table || table.loading || table.error || !dataset) continue;
        let cached = daxFrames.current[table.tableSql];
        if (!cached) {
          const result = await engine.query(`SELECT * FROM ${table.tableSql} LIMIT ${DAX_PREVIEW_ROW_LIMIT + 1}`);
          const frame = engineResultToDataFrame(result);
          const over = frame.rowCount > DAX_PREVIEW_ROW_LIMIT;
          cached = { frame: over ? { ...frame, rowCount: DAX_PREVIEW_ROW_LIMIT, columns: frame.columns.map((c) => ({ ...c, values: c.values.slice(0, DAX_PREVIEW_ROW_LIMIT) })) } : frame, truncated: over };
          daxFrames.current[table.tableSql] = cached;
        }
        truncated ||= cached.truncated;
        inputs.push({ name: dataset.name, df: cached.frame });
      }
      const nameOf = (datasetId: string): string => datasets[datasetId]?.name ?? datasetId;
      const definition = modelFromErd({
        tables: inputs,
        relationships: model.relationships
          .filter((r) => !r.suggested)
          .map((r) => ({ id: r.id, left: { table: nameOf(r.left.datasetId), column: r.left.column }, right: { table: nameOf(r.right.datasetId), column: r.right.column }, cardinality: r.cardinality })),
        measures: (model.measures ?? []).map((m) => ({ name: m.name, formula: m.formula })),
      });
      const signature = JSON.stringify([inputs.map((i) => [i.name, i.df.rowCount, i.df.columns.map((c) => c.name)]), definition.relationships, definition.measures]);
      if (daxOnEngine.current?.signature !== signature) {
        void daxOnEngine.current?.run.dispose();
        daxOnEngine.current = { signature, run: new DaxOnEngine(new DaxModel(definition), engine) };
      }
      return { run: daxOnEngine.current.run, truncated };
    },
    [model, tables, datasets],
  );

  const previewDaxMeasure = useCallback(
    async (measure: Measure) => {
      const checked = validateDax(daxStructure, measure.formula);
      if (!checked.ok) return setMeasurePreview((prev) => ({ ...prev, [measure.id]: { status: "error", message: checked.message } }));
      try {
        const made = await daxRun();
        if (!made) return;
        const { truncated } = made;
        const worked = await made.run.scalar(measure.formula);
        const notes = [...(truncated ? [`first ${DAX_PREVIEW_ROW_LIMIT.toLocaleString()} rows of each table`] : []), ...(worked.via === "sql" ? ["worked out in the data engine"] : [])];
        setMeasurePreview((prev) => ({ ...prev, [measure.id]: notes.length > 0 ? { status: "value", value: worked.value, note: notes.join("; ") } : { status: "value", value: worked.value } }));
      } catch (err) {
        setMeasurePreview((prev) => ({ ...prev, [measure.id]: { status: "error", message: err instanceof Error ? err.message : String(err) } }));
      }
    },
    [daxRun, daxStructure],
  );

  // A pivot table on the model (components/studio/dashboard/modelPivot.ts), over the same tables on the engine.
  const [pivotOpen, setPivotOpen] = useState(false);
  const pivotColumns = useMemo(() => measureTables.flatMap((t) => t.columns.map((c) => columnReference(t.name, c.name))), [measureTables]);
  const runPivot = useCallback(
    async (spec: ModelPivotSpec): Promise<PivotAnswer> => {
      const made = await daxRun();
      if (!made) throw new Error("The model's tables are not loaded yet.");
      return { ...(await modelPivotOnEngine(made.run, spec)), truncated: made.truncated };
    },
    [daxRun],
  );

  const previewMeasure = useCallback(
    async (measure: Measure) => {
      if (!engineRef.current) return;
      setMeasurePreview((prev) => ({ ...prev, [measure.id]: { status: "loading" } }));
      const parsed = parseFormula(measure.formula);
      const validated = parsed.ok ? validateFormula(parsed.node, measureTables) : null;
      // Not the simple language, or something it cannot do: the DAX engine takes it.
      if (!parsed.ok || !validated?.ok) return previewDaxMeasure(measure);
      const compiled = compileFormula(parsed.node, measureTableSql);
      if (!compiled.ok) return previewDaxMeasure(measure);
      try {
        const result = await engineRef.current.query(`SELECT ${compiled.sql} AS value`);
        setMeasurePreview((prev) => ({ ...prev, [measure.id]: { status: "value", value: result.rows[0]?.[0] ?? null } }));
      } catch (err) {
        setMeasurePreview((prev) => ({ ...prev, [measure.id]: { status: "error", message: err instanceof Error ? err.message : String(err) } }));
      }
    },
    [measureTables, measureTableSql, previewDaxMeasure],
  );

  const selectedRelationship = model?.relationships.find((r) => r.id === selectedRelationshipId) ?? null;

  // One live referential-integrity query for the selected relationship only.
  useEffect(() => {
    if (!selectedRelationship || !engineRef.current || selectedRelationship.cardinality === "many-to-many") return;
    const leftTable = tables[selectedRelationship.left.datasetId];
    const rightTable = tables[selectedRelationship.right.datasetId];
    if (!leftTable || !rightTable || leftTable.loading || rightTable.loading || leftTable.error || rightTable.error) return;
    let cancelled = false;
    const relId = selectedRelationship.id;
    const engine = engineRef.current;
    const timer = setTimeout(() => {
      if (cancelled) return;
      setIntegrityByRelationship((prev) => ({
        ...prev,
        [relId]: { orphanCount: prev[relId]?.orphanCount ?? null, reverseOrphanCount: prev[relId]?.reverseOrphanCount ?? null, checking: true },
      }));
      checkReferentialIntegrity(engine, leftTable.tableSql, rightTable.tableSql, selectedRelationship)
        .then((result) => {
          if (!cancelled) setIntegrityByRelationship((prev) => ({ ...prev, [relId]: { orphanCount: result.orphanCount, reverseOrphanCount: result.reverseOrphanCount, checking: false } }));
        })
        .catch(() => {
          if (!cancelled) setIntegrityByRelationship((prev) => ({ ...prev, [relId]: { orphanCount: null, reverseOrphanCount: null, checking: false } }));
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selectedRelationship, tables]);

  const { nodes, edges } = useMemo(() => {
    if (!model) return { nodes: [] as RFNode[], edges: [] as RFEdge[] };
    const formatByKey = new Map((model.fieldFormats ?? []).map((f) => [`${f.datasetId}::${f.column}`, f.format]));
    for (const datasetId of model.datasetIds) {
      const saved = versions[datasets[datasetId]?.currentVersionId ?? ""]?.columnFormats;
      for (const [column, spec] of Object.entries(saved ?? {})) formatByKey.set(`${datasetId}::${column}`, specToFieldFormat(spec));
    }
    const confirmed = model.relationships.filter((r) => !r.suggested);
    const rfNodes: RFNode[] = model.datasetIds.map((datasetId) => {
      const table = tables[datasetId];
      const isFact = confirmed.some((r) => r.right.datasetId === datasetId && r.cardinality !== "one-to-one");
      const isDim = confirmed.some((r) => r.left.datasetId === datasetId);
      const related = model.relationships.filter((r) => r.left.datasetId === datasetId || r.right.datasetId === datasetId);
      return {
        id: datasetId,
        type: "table",
        position: model.positions[datasetId] ?? { x: 0, y: 0 },
        data: {
          datasetId,
          datasetName: datasets[datasetId]?.name ?? datasetId,
          columns: (table?.columns ?? []).map((c) => ({ ...c, format: formatByKey.get(`${datasetId}::${c.name}`) })),
          loading: table?.loading ?? true,
          error: table?.error ?? null,
          role: isFact ? "fact" : isDim ? "dim" : null,
          foreignKeyColumns: confirmed.filter((r) => r.right.datasetId === datasetId).map((r) => r.right.column),
          suggestedOnly: related.length > 0 && related.every((r) => r.suggested),
          selectedColumn: selectedField?.datasetId === datasetId ? selectedField.column : null,
          onSelectField: (column: string) => setSelectedField({ datasetId, column }),
          onRemove: () => removeTable(datasetId),
        } satisfies TableNodeData,
      };
    });
    const rfEdges: RFEdge[] = model.relationships.map((r) => {
      const selected = r.id === selectedRelationshipId;
      return {
        id: r.id,
        source: r.left.datasetId,
        sourceHandle: `${r.left.column}__source`,
        target: r.right.datasetId,
        targetHandle: `${r.right.column}__target`,
        label: r.suggested ? "suggested" : CARDINALITY_EDGE_LABEL[r.cardinality],
        labelStyle: { fontSize: 10.5, fontFamily: "var(--font-jetbrains-mono), monospace", fill: r.suggested ? "hsl(var(--muted-foreground))" : "hsl(var(--primary))" },
        labelShowBg: true,
        labelBgPadding: [7, 3] as [number, number],
        labelBgBorderRadius: 99,
        labelBgStyle: { fill: "hsl(var(--background))", stroke: r.suggested ? "hsl(var(--border))" : "hsl(var(--primary) / 0.45)" },
        style: {
          stroke: r.suggested ? "hsl(var(--muted-foreground))" : "hsl(var(--primary))",
          strokeWidth: selected ? 2.25 : 1.5,
          strokeDasharray: r.suggested ? "5 4" : undefined,
          opacity: selectedRelationshipId && !selected ? 0.55 : 1,
        },
      };
    });
    return { nodes: rfNodes, edges: rfEdges };
  }, [model, datasets, tables, selectedRelationshipId, selectedField, removeTable]);

  // Take the model's latest picture of the tables — but not in the middle of a drag, whose
  // positions are newer than the model's. Selection and measured sizes carry over.
  if (flow.of !== nodes && !dragging) {
    const previous = new Map(flow.nodes.map((node) => [node.id, node]));
    setFlow({
      of: nodes,
      nodes: nodes.map((node) => {
        const before = previous.get(node.id);
        return before && (before.selected || before.measured) ? { ...node, selected: before.selected, measured: before.measured } : node;
      }),
    });
  }

  const availableDatasets = datasetOrder
    .map((id) => datasets[id])
    .filter((d): d is NonNullable<typeof d> => !!d && !d.deletedAt && d.kind === "tabular" && !model?.datasetIds.includes(d.id));

  if (!projectId) return null;

  const fieldTable = selectedField ? tables[selectedField.datasetId] : undefined;
  const fieldColumn = fieldTable?.columns.find((c) => c.name === selectedField?.column);
  const savedSpec = selectedField ? versions[datasets[selectedField.datasetId]?.currentVersionId ?? ""]?.columnFormats?.[selectedField.column] : undefined;
  const fieldFormat: FieldFormatKind = selectedField ? (savedSpec ? specToFieldFormat(savedSpec) : ((model?.fieldFormats ?? []).find((f) => f.datasetId === selectedField.datasetId && f.column === selectedField.column)?.format ?? "none")) : "none";
  const tableCount = model?.datasetIds.length ?? 0;

  return (
    <HubScreen>
      <HubTopBar
        crumbs={[{ label: "DataHub", onClick: onClose }, { label: "Data model", strong: true, badge: "RL" }, { label: tab === "model" ? "Model" : "Data" }]}
        onClose={onClose}
      >
        <Segmented
          className="ml-3.5"
          value={tab}
          onChange={(t) => {
            setTab(t);
            if (t === "data" && !dataTabDatasetId) {
              const firstResolved = (model?.datasetIds ?? []).find((id) => tables[id]?.tableSql);
              if (firstResolved) setDataTabDatasetId(firstResolved);
            }
          }}
          options={[
            { value: "model", label: "Model" },
            { value: "data", label: "Data" },
          ]}
        />
        <Spacer />
        {tab === "model" ? (
          <>
            {detectMessage && <span className="max-w-[240px] truncate text-[11.5px] text-muted-foreground">{detectMessage}</span>}
            <Popover open={addTableOpen} onOpenChange={setAddTableOpen}>
              <PopoverTrigger asChild>
                <HubButton variant="ghost">＋ Add table</HubButton>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 p-1">
                {availableDatasets.length === 0 ? (
                  <div className="px-2 py-2 text-[11.5px] text-muted-foreground">No more tabular datasets to add.</div>
                ) : (
                  availableDatasets.map((d) => (
                    <button key={d.id} type="button" onClick={() => void addTable(d.id)} className="block w-full truncate rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-foreground/[0.05]">
                      {d.name}
                    </button>
                  ))
                )}
              </PopoverContent>
            </Popover>
            <HubButton variant="gradient" busy={detecting} disabled={detecting} onClick={() => void runAutoDetect()}>
              Auto-detect relations
            </HubButton>
            <HubButton variant="ghost" disabled={!exportConfig || exportConfig.tables.length === 0} onClick={() => setExportOpen(true)}>
              Export
            </HubButton>
            <HubButton variant="ghost" onClick={() => void save()} className={cn(saved && "text-hub-success")}>
              {saved ? "Saved ✓" : "Save model"}
            </HubButton>
            <ZoomPill />
          </>
        ) : (
          <select value={dataTabDatasetId ?? ""} onChange={(e) => setDataTabDatasetId(e.target.value || null)} className={cn(hubSelectClass, "py-1 text-xs")}>
            <option value="" disabled>
              Select a table…
            </option>
            {(model?.datasetIds ?? [])
              .filter((id) => tables[id]?.tableSql)
              .map((id) => (
                <option key={id} value={id}>
                  {datasets[id]?.name ?? id}
                </option>
              ))}
          </select>
        )}
      </HubTopBar>

      {loading ? (
        <LoadingMessage>Loading model…</LoadingMessage>
      ) : tab === "data" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!dataTabDatasetId ? (
            <CenterMessage>Select a table to preview its raw rows (up to {DATA_TAB_ROW_LIMIT.toLocaleString()}).</CenterMessage>
          ) : (
            (() => {
              const currentTable = tables[dataTabDatasetId];
              const currentKey = currentTable?.tableSql ? `${dataTabDatasetId}::${currentTable.tableSql}` : null;
              if (currentTable?.error) return <CenterMessage className="text-hub-danger">{currentTable.error}</CenterMessage>;
              if (currentKey !== dataTabLoadedKey) return <LoadingMessage>Loading rows…</LoadingMessage>;
              if (dataTabState.status === "error") return <CenterMessage className="text-hub-danger">{dataTabState.message}</CenterMessage>;
              if (dataTabState.status === "ready") {
                return (
                  <div className="min-h-0 flex-1">
                    <DataGrid source={dataFrameSource(`erd-data-tab-${dataTabDatasetId}`, dataTabState.df)} />
                  </div>
                );
              }
              return null;
            })()
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
          <div className="hub-dots relative min-w-0 flex-1">
            {tableCount === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                <span className="font-display text-lg font-semibold">Model relationships across datasets</span>
                <span className="max-w-sm text-xs text-muted-foreground">Add tables, then drag from one field to another to join them, or let auto-detect suggest keys.</span>
                <HubButton variant="gradient" onClick={() => setAddTableOpen(true)}>
                  ＋ Add table
                </HubButton>
              </div>
            ) : (
              <ReactFlow
                nodes={flow.nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onConnect={onConnect}
                onNodeClick={narrowSelection}
                onEdgeClick={(_e, edge) => setSelectedRelationshipId(edge.id)}
                onPaneClick={() => {
                  setSelectedRelationshipId(null);
                  setSelectedField(null);
                }}
                deleteKeyCode={null}
                {...canvasToolProps(tool)}
                fitView
                fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
                proOptions={{ hideAttribution: true }}
                className="!bg-transparent"
              >
                <CanvasToolPanel />
              </ReactFlow>
            )}
            <span className="pointer-events-none absolute bottom-3.5 left-5 font-mono text-[10.5px] text-muted-foreground/70">drag field → field to create a relationship</span>
          </div>

          <aside className="flex w-[300px] shrink-0 flex-col gap-[9px] overflow-y-auto border-l border-border/70 p-3.5">
            <SectionLabel>Relationship</SectionLabel>
            {!selectedRelationship ? (
              <Panel className="px-3 py-2.5 text-xs text-muted-foreground">Click a relationship line to inspect it, or drag between two fields to draw one.</Panel>
            ) : (
              <>
                <Panel tone="accent" className="flex flex-col gap-[5px] px-3 py-2.5 font-mono text-[11.5px]">
                  <span className="truncate text-foreground/90">
                    {datasets[selectedRelationship.left.datasetId]?.name ?? "?"}.{selectedRelationship.left.column}
                  </span>
                  <span className="truncate text-primary">
                    ⟶ {datasets[selectedRelationship.right.datasetId]?.name ?? "?"}.{selectedRelationship.right.column}
                  </span>
                </Panel>
                <div className="flex flex-wrap gap-[5px]">
                  {(Object.keys(CARDINALITY_LABEL) as RelationshipCardinality[]).map((c) => (
                    <Pill key={c} size="sm" active={selectedRelationship.cardinality === c} onClick={() => setCardinality(selectedRelationship.id, c)}>
                      {CARDINALITY_LABEL[c]}
                    </Pill>
                  ))}
                </div>
                <IntegrityLine
                  relationship={selectedRelationship}
                  integrity={integrityByRelationship[selectedRelationship.id]}
                  oneLabel={datasets[selectedRelationship.left.datasetId]?.name ?? "the one side"}
                  manyLabel={datasets[selectedRelationship.right.datasetId]?.name ?? "the many side"}
                />
                {selectedRelationship.suggested ? (
                  <div className="flex flex-col gap-1.5">
                    <span className="font-mono text-[10.5px] text-muted-foreground">suggested, key names + value overlap</span>
                    <div className="flex gap-[5px]">
                      <HubButton variant="solid" size="xs" onClick={() => acceptSuggestion(selectedRelationship.id)}>
                        <Check className="h-3 w-3" /> Accept
                      </HubButton>
                      <HubButton variant="outline" size="xs" onClick={() => removeRelationshipHandler(selectedRelationship.id)}>
                        Dismiss
                      </HubButton>
                    </div>
                  </div>
                ) : (
                  <HubButton variant="text" size="xs" className="self-start text-hub-danger" onClick={() => removeRelationshipHandler(selectedRelationship.id)}>
                    Remove relationship
                  </HubButton>
                )}
              </>
            )}

            {selectedField && fieldColumn && (
              <>
                <SectionLabel className="mt-2">
                  Field · {datasets[selectedField.datasetId]?.name}.{selectedField.column}
                </SectionLabel>
                <div className="flex items-center gap-[7px] text-[11.5px]">
                  <span className="text-muted-foreground">type</span>
                  <span className="rounded-[7px] border border-border px-[9px] py-[3px] font-mono text-[10.5px] text-foreground/85">{fieldColumn.type}</span>
                  {fieldColumn.sampleValue !== undefined && (
                    <span className="truncate font-mono text-[10.5px] text-muted-foreground">sample {formatFieldValue(fieldColumn.sampleValue, fieldFormat)}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-[5px]">
                  <span className="mr-0.5 text-[11.5px] text-muted-foreground">format</span>
                  {FIELD_FORMAT_KINDS.map((f) => (
                    <Pill key={f} size="sm" active={fieldFormat === f} onClick={() => setColumnFormat(selectedField.datasetId, selectedField.column, f)}>
                      {FIELD_FORMAT_LABEL[f]}
                    </Pill>
                  ))}
                </div>
              </>
            )}

            <SectionLabel className="mt-2">Measures</SectionLabel>
            <div className="flex flex-col gap-1.5">
              {(model?.measures ?? []).length === 0 && datasetMeasures.length === 0 && <span className="text-xs text-muted-foreground">A measure is a named formula like SUM(orders.amount).</span>}
              {(model?.measures ?? []).map((m) => {
                const preview = measurePreview[m.id];
                return (
                  <div key={m.id} className="group flex flex-col gap-1 rounded-[9px] border border-border bg-card/55 px-3 py-[9px] font-mono text-[11.5px]">
                    <div className="flex items-start gap-1.5">
                      <span className="min-w-0 break-words">
                        <span className="text-foreground">{m.name}</span> <span className="text-muted-foreground">=</span> <FormulaText formula={m.formula} />
                      </span>
                      <Spacer />
                      <button type="button" onClick={() => void previewMeasure(m)} title="Compute against the live tables" className="shrink-0 text-muted-foreground hover:text-primary">
                        <Play className="h-3 w-3" />
                      </button>
                      <button type="button" onClick={() => removeMeasureHandler(m.id)} title="Remove measure" className="hidden shrink-0 text-muted-foreground hover:text-hub-danger group-hover:block">
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                    {preview?.status === "loading" && <span className="text-[10.5px] text-muted-foreground">computing…</span>}
                    {preview?.status === "value" && (
                      <span className="text-[11px] font-semibold text-hub-success">
                        = {formatFieldValue(preview.value, m.format ?? "none")}
                        {preview.note && <span className="ml-1.5 font-sans text-[10.5px] font-normal text-muted-foreground">({preview.note})</span>}
                      </span>
                    )}
                    {preview?.status === "error" && <span className="font-sans text-[10.5px] text-hub-danger">{preview.message}</span>}
                  </div>
                );
              })}
            </div>
            {datasetMeasures.length > 0 && (
              <>
                <SectionLabel className="mt-1" right="saved on the datasets">
                  On the tables
                </SectionLabel>
                <div className="flex flex-col gap-1.5" aria-label="Measures saved on the datasets">
                  {datasetMeasures.map(({ datasetName, measure, missing }) => (
                    <div key={measure.id} className={`flex flex-col gap-0.5 rounded-[9px] border bg-card/55 px-3 py-[9px] font-mono text-[11.5px] ${missing.length > 0 ? "border-hub-warn/50" : "border-border"}`}>
                      <span className="min-w-0 break-words">
                        <span className="text-foreground">{measure.name}</span> <span className="text-muted-foreground">=</span> <span className="text-muted-foreground">{measure.expression}</span>
                      </span>
                      <span className="font-sans text-[10.5px] text-muted-foreground">on {datasetName}</span>
                      {missing.length > 0 && <span className="font-sans text-[10.5px] text-hub-warn">Broken: {datasetName} has no column {missing.map((m) => `“${m}”`).join(", ")}. Edit the measure in the Transform window.</span>}
                    </div>
                  ))}
                </div>
              </>
            )}
            <HubButton variant="outline" size="sm" className="self-start" disabled={measureTables.length === 0} onClick={() => setMeasuresOpen(true)} title={measureTables.length === 0 ? "Add a table first" : undefined}>
              ＋ New measure
            </HubButton>
            <HubButton variant="outline" size="sm" className="self-start" disabled={measureTables.length === 0 || (model?.measures ?? []).length === 0} onClick={() => setPivotOpen(true)} title={(model?.measures ?? []).length === 0 ? "Add a measure first: a pivot shows measures" : "A pivot table of the measures, by the columns you pick"}>
              Pivot table
            </HubButton>

            <Hint className="mt-auto">Simple measures compile to DuckDB SQL over these tables; DAX measures run in memory. ▶ previews any of them against live data.</Hint>
          </aside>
        </div>
      )}

      {exportOpen && (
        <Dialog open onOpenChange={(open) => !open && setExportOpen(false)}>
          <DialogContent className="flex max-h-[80vh] max-w-3xl flex-col gap-3">
            <DialogHeader>
              <DialogTitle className="font-display">Export model</DialogTitle>
            </DialogHeader>
            {model?.relationships.some((r) => r.suggested) && (
              <span className="text-[11px] text-muted-foreground">Unaccepted suggestions are left out, accept a dashed relationship to include it.</span>
            )}
            <div className="flex items-center gap-1.5">
              {EXPORT_FORMAT_TABS.map((fmt) => (
                <Pill key={fmt.id} active={exportFormat === fmt.id} onClick={() => setExportFormat(fmt.id)}>
                  {fmt.label}
                </Pill>
              ))}
              <Spacer />
              <HubButton variant="outline" size="sm" onClick={copyExportCode}>
                {exportCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {exportCopied ? "Copied" : "Copy"}
              </HubButton>
            </div>
            <pre className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11px] leading-relaxed">{exportCode}</pre>
            <p className="text-[11px] text-muted-foreground">{EXPORT_FORMAT_NOTE[exportFormat]}</p>
          </DialogContent>
        </Dialog>
      )}

      {pivotOpen && (
        <Dialog open onOpenChange={(open) => !open && setPivotOpen(false)}>
          <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col gap-3 overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="font-display">Pivot table</DialogTitle>
            </DialogHeader>
            <ModelPivotPanel columns={pivotColumns} measures={(model?.measures ?? []).map((m) => m.name)} run={runPivot} />
          </DialogContent>
        </Dialog>
      )}

      {measuresOpen && (
        <Dialog open onOpenChange={(open) => !open && setMeasuresOpen(false)}>
          <DialogContent className="flex max-w-lg flex-col gap-3">
            <DialogHeader>
              <DialogTitle className="font-display">New measure</DialogTitle>
            </DialogHeader>
            <input value={newMeasureName} onChange={(e) => setNewMeasureName(e.target.value)} placeholder="name, e.g. revenue" className={hubInputClass} />
            <Textarea value={newMeasureFormula} onChange={(e) => setNewMeasureFormula(e.target.value)} placeholder="SUM(orders.amount)" rows={3} className="font-mono text-xs" />
            <div className="flex flex-wrap items-center gap-[5px]">
              <span className="mr-0.5 text-[11.5px] text-muted-foreground">format</span>
              {FIELD_FORMAT_KINDS.map((f) => (
                <Pill key={f} size="sm" active={newMeasureFormat === f} onClick={() => setNewMeasureFormat(f)}>
                  {FIELD_FORMAT_LABEL[f]}
                </Pill>
              ))}
            </div>
            {newMeasureValidation?.ok === false && <span className="text-[11.5px] text-hub-danger">{newMeasureValidation.message}</span>}
            {newMeasureValidation?.ok === true && (
              <span className="text-[11.5px] text-hub-success">
                ✓ valid against {measureTables.length} table{measureTables.length === 1 ? "" : "s"}
                {"dax" in newMeasureValidation && newMeasureValidation.dax ? " (DAX)" : ""}
              </span>
            )}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Simple: SUM / AVG / MIN / MAX / COUNT over table.column, arithmetic, and CALCULATE(expr, table.column op value, …), which compiles to SQL. DAX: write Table[column] and the formula runs in memory with filter context across the relationships drawn here:
              {" CALCULATE([Sales], Customer[region] = \"East\"), SUMX(Orders, Orders[qty] * RELATED(Product[cost])), TOTALYTD(…), VAR … RETURN …"}
              {" Quote names containing spaces or dots with backticks in the simple form (AVG(`iris.csv`.`sepal length`)) and with single quotes in DAX ('iris.csv'[sepal length])."}
            </p>
            <div className="flex justify-end gap-2">
              <HubButton variant="outline" onClick={() => setMeasuresOpen(false)}>
                Cancel
              </HubButton>
              <HubButton variant="gradient" disabled={!newMeasureName.trim() || newMeasureValidation?.ok !== true} onClick={addNewMeasure}>
                Add measure
              </HubButton>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </HubScreen>
  );
}

function IntegrityLine({
  relationship,
  integrity,
  oneLabel,
  manyLabel,
}: {
  relationship: Relationship;
  integrity: { orphanCount: number | null; reverseOrphanCount: number | null; checking: boolean } | undefined;
  oneLabel: string;
  manyLabel: string;
}) {
  if (relationship.cardinality === "many-to-many") {
    return <span className="text-[11px] text-muted-foreground">Referential integrity isn&apos;t checked for many-to-many. There&apos;s no single key direction.</span>;
  }
  if (integrity?.checking) {
    return (
      <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" /> checking referential integrity…
      </span>
    );
  }
  if (integrity?.orphanCount == null) return null;
  const line = (count: number, table: string, prefix: string) =>
    count === 0 ? (
      <span className="text-[11px] text-hub-success">✓ {prefix}, 0 orphan rows in {table}</span>
    ) : (
      <span className="text-[11px] text-hub-danger">
       {prefix}: {count.toLocaleString()} orphan row{count === 1 ? "" : "s"} in {table}
      </span>
    );
  return (
    <div className="flex flex-col gap-0.5">
      {line(integrity.orphanCount, manyLabel, "referential integrity")}
      {integrity.reverseOrphanCount != null && line(integrity.reverseOrphanCount, oneLabel, "reverse")}
    </div>
  );
}

const EXPORT_FORMAT_TABS: { id: "json" | "sql" | "pandera" | "pydantic"; label: string }[] = [
  { id: "json", label: "JSON" },
  { id: "sql", label: "SQL DDL" },
  { id: "pandera", label: "Pandera" },
  { id: "pydantic", label: "Pydantic" },
];

const EXPORT_FORMAT_NOTE: Record<"json" | "sql" | "pandera" | "pydantic", string> = {
  json: "A structural snapshot, table/column names, types, and relationships.",
  sql: "Foreign keys are inline table constraints in dependency order (DuckDB has no ALTER TABLE ADD FOREIGN KEY).",
  pandera: "A saved “unique” constraint isn't mapped, pandera's uniqueness check only covers one DataFrame.",
  pydantic: "A saved “unique” constraint isn't mapped. Pydantic validates one record at a time.",
};

export function ERDCanvas({ onClose }: { onClose: () => void }) {
  return (
    <ReactFlowProvider>
      <ERDCanvasInner onClose={onClose} />
    </ReactFlowProvider>
  );
}
