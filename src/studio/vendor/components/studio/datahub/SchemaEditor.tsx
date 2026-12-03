"use client";

// Schema editor — design artboard 9a ("types + semantics + ML roles feed training & AutoML
// directly"). Left: every column as a row with its DuckDB-authoritative type, semantic type, null
// share and an editable ML role. Right: the type-change conflict preview for the selected column,
// constraints with live violation counts, the leakage check, and PII actions.
//
// Real behavior behind each panel:
//  - Roles start from lib/dataHub/schema/mlSchema.ts's heuristics ("Accept all" re-applies them)
//    and are saved on Dataset.mlSchema together with Dataset.constraints.
//  - Type change previews "N convert cleanly / M fail" with a live query, and "Fix in Transform"
//    seeds a real cast-type step — only Transform changes data, so the type column always shows
//    what's true now.
//  - The leakage check (lib/dataHub/schema/leakage.ts) scores each feature against the single
//    target column without training a model; "Mark ignore" reuses the role setter.
//  - PII detection is the semantic-type chain (email / phone); "Hash it" seeds hash-column
//    (SHA-256), "Drop it" seeds a column-select remove.
// Not reproduced: "masked in previews" (this screen shows no raw rows), and "feeds training" —
// ModelBuilder still reads its own per-graph target setting; nothing resolves against this schema yet.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { getActiveProject } from "@/lib/project-store";
import { classifyColumns, DEFAULT_PII_POLICY } from "@/lib/governance/classify";
import type { CellValue, ColumnType } from "@/lib/ml/preprocessing/types";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { createEngine } from "@/lib/dataHub/engine";
import type { LoadedDatasetSource } from "@/lib/dataHub/transform/loadDatasetSource";
import { profileDataset, type DuckDbProfileSource } from "@/lib/dataHub/profile";
import { getCachedProfile } from "@/lib/dataHub/profile/profileStore";
import { resolveTableSchema } from "@/lib/dataHub/schema/resolveTableSchema";
import {
  deriveInitialRoles,
  reconcileRoles,
  summarizeRoles,
  uniqueRatioOf,
  ML_ROLES,
  ML_ROLE_LABEL,
  type ColumnRole,
  type ColumnRoleHint,
  type MLRole,
} from "@/lib/dataHub/schema/mlSchema";
import {
  checkConstraints,
  describeConstraint,
  newConstraintId,
  type Constraint,
  type ConstraintViolation,
} from "@/lib/dataHub/schema/constraints";
import {
  previewTypeConversion,
  CAST_TARGET_TYPES,
  type CastTargetType,
  type CastOnFailure,
  type TypeConversionPreview,
} from "@/lib/dataHub/schema/typeConversion";
import { checkLeakage, type LeakageCandidate, type LeakageFinding } from "@/lib/dataHub/schema/leakage";
import type { StepSpec } from "@/lib/dataHub/transform/session";
import type { ColumnProfile } from "@/lib/dataHub/eda";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { ColumnMeta } from "@/lib/ml/preprocessing/columnSchema";
import { cn } from "@/lib/utils";
import {
  CenterMessage,
  FieldLabel,
  Hint,
  HubButton,
  HubScreen,
  HubTopBar,
  LoadingMessage,
  Panel,
  Pill,
  SectionLabel,
  Spacer,
  hubSelectClass,
} from "./ui/hub";
import { formatPercent } from "./ui/format";

interface Row {
  meta: ColumnMeta;
  missingPct: number;
}

interface NumericBounds {
  min: number;
  max: number;
}

const PII_SEMANTICS = new Set(["email", "phone"]);

const ROW_COLUMNS = "grid-cols-[minmax(0,1.05fr)_.75fr_.95fr_.4fr_1.15fr]";

function roleTone(role: MLRole, leaking: boolean): string {
  if (leaking) return "border-hub-danger/50 bg-hub-danger/[0.07] text-hub-danger";
  switch (role) {
    case "target":
      return "border-primary/55 bg-primary/[0.14] text-primary";
    case "feature":
      return "border-hub-success/40 bg-hub-success/[0.07] text-hub-success";
    case "unresolved":
      return "border-hub-warn/45 bg-hub-warn/[0.07] text-hub-warn";
    case "ignore":
      return "border-border text-muted-foreground/80";
    default:
      return "border-border text-muted-foreground";
  }
}

export function SchemaEditor({
  datasetId,
  onClose,
  onOpenTransform,
}: {
  datasetId: string;
  onClose: () => void;
  onOpenTransform: (datasetId: string, seedSteps?: StepSpec[]) => void;
}) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  const version = useDatasetStore((s) => (dataset ? s.versions[dataset.currentVersionId] : undefined));
  const setMLSchema = useDatasetStore((s) => s.setMLSchema);
  const setConstraintsOnDataset = useDatasetStore((s) => s.setConstraints);

  const [rows, setRows] = useState<Row[] | null>(null);
  const [hints, setHints] = useState<ColumnRoleHint[]>([]);
  const [roles, setRoles] = useState<ColumnRole[]>([]);
  const [autoInferred, setAutoInferred] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const [resolved, setResolved] = useState<LoadedDatasetSource | null>(null);
  const [numericBounds, setNumericBounds] = useState<Map<string, NumericBounds>>(new Map());
  const [constraints, setConstraints] = useState<Constraint[]>([]);
  const [violations, setViolations] = useState<ConstraintViolation[]>([]);
  const [checkingViolations, setCheckingViolations] = useState(false);
  const [constraintFormOpen, setConstraintFormOpen] = useState(false);
  const [newConstraintColumn, setNewConstraintColumn] = useState("");
  const [newConstraintKind, setNewConstraintKind] = useState<Constraint["kind"]>("range");
  const [newConstraintMin, setNewConstraintMin] = useState("");
  const [newConstraintMax, setNewConstraintMax] = useState("");
  const [newConstraintValues, setNewConstraintValues] = useState("");

  const [typeChangeColumn, setTypeChangeColumn] = useState<string | null>(null);
  const [typeChangeTarget, setTypeChangeTarget] = useState<CastTargetType>("float64");
  const [typeChangeOnFailure, setTypeChangeOnFailure] = useState<CastOnFailure>("null");
  const [typeChangePreview, setTypeChangePreview] = useState<{ key: string; preview: TypeConversionPreview | null } | null>(null);

  const [profiles, setProfiles] = useState<ColumnProfile[]>([]);
  const [leakageFindings, setLeakageFindings] = useState<LeakageFinding[]>([]);
  const [leakageChecking, setLeakageChecking] = useState(false);
  const [leakageChecked, setLeakageChecked] = useState(false);
  const [whyOpen, setWhyOpen] = useState<string | null>(null);

  const engineRef = useRef<EngineHandle | null>(null);
  useEffect(() => () => void engineRef.current?.close().catch(() => {}), []);

  const versionId = version?.id;

  useEffect(() => {
    if (!versionId) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      const { datasets, versions } = useDatasetStore.getState();
      const current = datasets[datasetId];
      const currentVersion = current ? versions[current.currentVersionId] : undefined;
      const finish = (msg?: string) => {
        if (cancelled) return;
        if (msg) setError(msg);
        setLoading(false);
      };
      const projectId = getActiveProject()?.id;
      if (!projectId || !current || !currentVersion) return finish("No active project.");
      if (!currentVersion.primaryAssetPath) return finish("This dataset is a multi-file tree with no single table to build a schema from.");

      const engine = engineRef.current ?? (await createEngine());
      if (cancelled) return;
      engineRef.current = engine;
      try {
        const resolvedSchema = await resolveTableSchema(projectId, current.id, current.name, engine, 2000);
        if (cancelled) return;
        if (!resolvedSchema) return finish("This file's format can't be read directly. It isn't a table DuckDB can read.");
        const { source, schema, raw } = resolvedSchema;

        let profs = (await getCachedProfile(currentVersion.id, currentVersion.primaryAssetPath))?.profiles ?? null;
        if (!profs) {
          const profileSource: DuckDbProfileSource = { kind: "duckdb", engine, tableSql: source.tableSql, columns: source.columns };
          profs = await profileDataset(profileSource).catch(() => null);
        }
        if (cancelled) return;
        const missingByName = new Map((profs ?? []).map((p) => [p.header, p.count > 0 ? p.missing / p.count : 0]));
        // personal data the project's policy keeps out of model features: names, birth dates, addresses, ids and the like are found by their name and their values
        const personal = new Set(
          classifyColumns({ rowCount: raw.length, columns: schema.columns.map((meta, ci) => ({ name: meta.name, type: meta.type as ColumnType, values: raw.map((r) => (r[ci] ?? null) as CellValue) })) })
            .filter((f) => DEFAULT_PII_POLICY[f.class]?.excludeFromModels)
            .map((f) => f.column),
        );
        const nextHints: ColumnRoleHint[] = schema.columns.map((meta, ci) => ({
          name: meta.name,
          type: meta.type,
          uniqueRatio: uniqueRatioOf(raw.map((r) => r[ci])),
          semanticType: meta.semanticType,
          missingRatio: missingByName.get(meta.name) ?? 0,
          ...(personal.has(meta.name) ? { personal: true } : {}),
        }));

        setRows(schema.columns.map((meta) => ({ meta, missingPct: (missingByName.get(meta.name) ?? 0) * 100 })));
        setHints(nextHints);
        setRoles(current.mlSchema ? reconcileRoles(current.mlSchema.roles, nextHints) : deriveInitialRoles(nextHints));
        setAutoInferred(schema.columns.filter((c) => c.type !== "unknown").length);
        setResolved(source);
        setNumericBounds(new Map((profs ?? []).filter((p) => p.numeric).map((p) => [p.header, { min: p.numeric!.min, max: p.numeric!.max }])));
        setConstraints(current.constraints?.list ?? []);
        setProfiles(profs ?? []);
        setLeakageFindings([]);
        setLeakageChecked(false);
        finish();
      } catch (err) {
        finish(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [datasetId, versionId]);

  // Live violation counts whenever the constraint list changes.
  useEffect(() => {
    if (!resolved || !engineRef.current || constraints.length === 0) return;
    let cancelled = false;
    const profileSource: DuckDbProfileSource = { kind: "duckdb", engine: engineRef.current, tableSql: resolved.tableSql, columns: resolved.columns };
    const timer = setTimeout(() => {
      setCheckingViolations(true);
      checkConstraints(profileSource, constraints)
        .then((result) => !cancelled && setViolations(result))
        .catch(() => !cancelled && setViolations([]))
        .finally(() => !cancelled && setCheckingViolations(false));
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [resolved, constraints]);

  // Live "convert cleanly / fail" preview for the selected column and target type.
  const typeChangeKey = typeChangeColumn ? `${typeChangeColumn}::${typeChangeTarget}` : null;
  useEffect(() => {
    if (!typeChangeColumn || !resolved || !engineRef.current) return;
    let cancelled = false;
    const key = `${typeChangeColumn}::${typeChangeTarget}`;
    const profileSource: DuckDbProfileSource = { kind: "duckdb", engine: engineRef.current, tableSql: resolved.tableSql, columns: resolved.columns };
    previewTypeConversion(profileSource, typeChangeColumn, typeChangeTarget)
      .then((preview) => !cancelled && setTypeChangePreview({ key, preview }))
      .catch(() => !cancelled && setTypeChangePreview({ key, preview: null }));
    return () => {
      cancelled = true;
    };
  }, [typeChangeColumn, typeChangeTarget, resolved]);
  const shownPreview = typeChangePreview && typeChangePreview.key === typeChangeKey ? typeChangePreview.preview : undefined;

  const selectTypeChange = useCallback((column: string, currentType: string) => {
    setTypeChangeColumn(column);
    setTypeChangeTarget(currentType === "float64" ? "int64" : "float64");
    setTypeChangeOnFailure("null");
  }, []);

  const summary = useMemo(() => summarizeRoles(roles), [roles]);

  const setRole = useCallback((name: string, role: MLRole) => {
    setRoles((prev) => prev.map((r) => (r.name === name ? { ...r, role } : r)));
    setSaved(false);
    setLeakageFindings([]);
    setLeakageChecked(false);
  }, []);

  const targetColumn = summary.counts.target === 1 ? (roles.find((r) => r.role === "target")?.name ?? null) : null;
  const targetProfile = targetColumn ? (profiles.find((p) => p.header === targetColumn) ?? null) : null;
  const targetIsCategorical = !targetProfile?.numeric || targetProfile.distinct <= 20;

  const runLeakageCheck = useCallback(async () => {
    if (!targetColumn || !resolved || !engineRef.current) return;
    setLeakageChecking(true);
    try {
      const candidates: LeakageCandidate[] = roles
        .filter((r) => r.role === "feature")
        .map((r) => {
          const hint = hints.find((h) => h.name === r.name);
          return { name: r.name, uniqueRatio: hint?.uniqueRatio ?? 0, isNumeric: hint?.type === "float64" || hint?.type === "int64" };
        });
      const profileSource: DuckDbProfileSource = { kind: "duckdb", engine: engineRef.current, tableSql: resolved.tableSql, columns: resolved.columns };
      setLeakageFindings(await checkLeakage(profileSource, targetColumn, targetIsCategorical, candidates, profiles));
      setLeakageChecked(true);
    } finally {
      setLeakageChecking(false);
    }
  }, [targetColumn, targetIsCategorical, resolved, roles, hints, profiles]);

  const effectiveConstraintColumn = newConstraintColumn || rows?.[0]?.meta.name || "";

  const addConstraint = useCallback(() => {
    if (!effectiveConstraintColumn) return;
    const base = { id: newConstraintId(), column: effectiveConstraintColumn };
    let next: Constraint;
    if (newConstraintKind === "range") {
      const min = newConstraintMin.trim() === "" ? undefined : Number(newConstraintMin);
      const max = newConstraintMax.trim() === "" ? undefined : Number(newConstraintMax);
      if (min === undefined && max === undefined) return;
      next = { ...base, kind: "range", min, max };
    } else if (newConstraintKind === "in-list") {
      const values = newConstraintValues.split(",").map((v) => v.trim()).filter(Boolean);
      if (values.length === 0) return;
      next = { ...base, kind: "in-list", values };
    } else if (newConstraintKind === "length") {
      const min = newConstraintMin.trim() === "" ? undefined : Number(newConstraintMin);
      const max = newConstraintMax.trim() === "" ? undefined : Number(newConstraintMax);
      if (min === undefined && max === undefined) return;
      next = { ...base, kind: "length", min, max };
    } else if (newConstraintKind === "unique") {
      next = { ...base, kind: "unique" };
    } else {
      next = { ...base, kind: "not-null" };
    }
    setConstraints((prev) => [...prev, next]);
    setNewConstraintMin("");
    setNewConstraintMax("");
    setNewConstraintValues("");
    setConstraintFormOpen(false);
    setSaved(false);
  }, [effectiveConstraintColumn, newConstraintKind, newConstraintMin, newConstraintMax, newConstraintValues]);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      // Sequential: both setters read-spread-write the same Dataset row.
      await setMLSchema(datasetId, { roles, updatedAt: Date.now() });
      await setConstraintsOnDataset(datasetId, { list: constraints, updatedAt: Date.now() });
      setSaved(true);
    } finally {
      setSaving(false);
    }
  }, [datasetId, roles, constraints, setMLSchema, setConstraintsOnDataset]);

  if (!dataset || !version) return null;

  const piiRows = rows?.filter((r) => PII_SEMANTICS.has(r.meta.semanticType ?? "")) ?? [];
  const leakingColumns = new Set(leakageFindings.map((f) => f.column));
  const typeChangeRow = rows?.find((r) => r.meta.name === typeChangeColumn) ?? null;
  const tableName = version.primaryAssetPath?.split("/").pop() ?? dataset.name;
  const activeConstraints = constraints.length > 0 ? violations : [];

  return (
    <HubScreen>
      <HubTopBar crumbs={[{ label: "DataHub", onClick: onClose }, { label: dataset.name, strong: true, badge: "TB" }, { label: "Schema" }]} onClose={onClose}>
        <span className="ml-2 flex items-center gap-1.5 rounded-lg border border-border bg-foreground/[0.04] px-[11px] py-1 text-xs">
          <FieldLabel>table</FieldLabel>
          <span className="max-w-[180px] truncate font-semibold">{tableName}</span>
        </span>
        <Spacer />
        {rows && (
          <span className="text-xs text-primary">
           {autoInferred} of {rows.length} types auto-inferred
          </span>
        )}
        <HubButton
          variant="ghost"
          disabled={!rows}
          onClick={() => {
            setRoles(deriveInitialRoles(hints));
            setSaved(false);
          }}
          title="Apply every suggested ML role"
        >
          Accept all
        </HubButton>
        <HubButton variant="gradient" disabled={!rows} busy={saving} onClick={() => void save()}>
          {saved ? "Saved ✓" : "Save schema"}
        </HubButton>
      </HubTopBar>

      {loading ? (
        <LoadingMessage>Reading schema…</LoadingMessage>
      ) : error ? (
        <CenterMessage>{error}</CenterMessage>
      ) : rows ? (
        <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
          {/* ── Columns ── */}
          <div className="flex min-w-0 flex-[1.55] flex-col gap-[5px] overflow-hidden border-r border-border/70 px-4 py-3.5">
            <div className={cn("grid gap-2.5 px-3 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80", ROW_COLUMNS)}>
              <span>column</span>
              <span>type</span>
              <span>semantic</span>
              <span>null</span>
              <span>ml role</span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-[5px] overflow-y-auto">
              {rows.map(({ meta, missingPct }) => {
                const role = roles.find((r) => r.name === meta.name)?.role ?? "unresolved";
                const isPii = PII_SEMANTICS.has(meta.semanticType ?? "");
                const leaking = leakingColumns.has(meta.name) && role === "feature";
                const selected = typeChangeColumn === meta.name;
                return (
                  <div
                    key={meta.name}
                    className={cn(
                      "grid items-center gap-2.5 rounded-[9px] border px-3 py-[7px] transition-colors",
                      ROW_COLUMNS,
                      selected || role === "target" ? "border-primary/50 bg-primary/[0.07]" : "border-border/55 hover:bg-foreground/[0.04]",
                    )}
                  >
                    <span className="truncate font-mono text-[12.5px] font-semibold" title={meta.name}>
                      {meta.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => selectTypeChange(meta.name, meta.type)}
                      title="Preview a type change"
                      className="inline-flex items-center gap-[5px] justify-self-start rounded-[7px] border border-border px-[9px] py-[3px] font-mono text-[10.5px] text-foreground/85 hover:border-primary/45"
                    >
                      {meta.type} <span className="text-muted-foreground">▾</span>
                    </button>
                    <span
                      className={cn(
                        "justify-self-start truncate rounded-full border px-[9px] py-0.5 font-mono text-[10.5px]",
                        isPii ? "border-hub-danger/50 text-hub-danger" : "border-border text-muted-foreground",
                      )}
                    >
                      {meta.semanticType ?? "-"}
                      {isPii && " · PII"}
                    </span>
                    <span className={cn("font-mono text-[11px]", missingPct > 0 ? "text-foreground/65" : "text-muted-foreground/50")} title={`${formatPercent(missingPct)} of values are missing`}>
                      {missingPct > 0 ? `✓ ${formatPercent(missingPct)}` : "✗"}
                    </span>
                    <label className={cn("relative inline-flex items-center justify-self-start rounded-full border pl-[11px] pr-6 text-[11px] font-semibold", roleTone(role, leaking))}>
                      <span className="pointer-events-none whitespace-nowrap py-[3px]">
                        {leaking ? "leakage?" : ML_ROLE_LABEL[role]}
                      </span>
                      <span className="pointer-events-none absolute right-2 text-[9px] opacity-70">▾</span>
                      <select value={role} onChange={(e) => setRole(meta.name, e.target.value as MLRole)} className="absolute inset-0 cursor-pointer opacity-0" aria-label={`ML role for ${meta.name}`}>
                        {ML_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ML_ROLE_LABEL[r]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                );
              })}
            </div>
            <Hint className="mt-1 shrink-0">
              Role summary:{" "}
              {ML_ROLES.filter((r) => summary.counts[r] > 0)
                .map((r) => `${summary.counts[r]} ${ML_ROLE_LABEL[r].toLowerCase()}`)
                .join(" · ")}
              {summary.noTarget && <span className="text-hub-warn"> · no target</span>}
              {summary.multipleTargets && <span className="text-hub-warn"> · more than one target</span>}
            </Hint>
          </div>

          {/* ── Details ── */}
          <div className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3.5">
            <SectionLabel>{typeChangeRow ? `Type change · ${typeChangeRow.meta.name} → ${typeChangeTarget}` : "Type change"}</SectionLabel>
            {!typeChangeRow ? (
              <Panel className="px-[13px] py-[11px] text-xs text-muted-foreground">Click a column&apos;s type to preview how its values would convert.</Panel>
            ) : (
              <Panel className="flex flex-col gap-2 px-[13px] py-[11px]">
                <div className="flex flex-wrap gap-[5px]">
                  {CAST_TARGET_TYPES.filter((t) => t !== typeChangeRow.meta.type).map((t) => (
                    <Pill key={t} size="sm" active={t === typeChangeTarget} onClick={() => setTypeChangeTarget(t)} className="font-mono">
                      {t}
                    </Pill>
                  ))}
                </div>
                {shownPreview === undefined ? (
                  <span className="text-[12.5px] text-muted-foreground">checking…</span>
                ) : shownPreview === null ? (
                  <span className="text-[12.5px] text-hub-danger">Couldn&apos;t preview this conversion.</span>
                ) : shownPreview.unavailable ? (
                  <span className="text-[12.5px] text-muted-foreground">No live preview for a datetime target. The conversion still runs correctly in Transform.</span>
                ) : (
                  <>
                    <span className="flex items-center gap-2 text-[12.5px] text-foreground/75">
                      <span className="text-hub-success">✓</span>
                      <span className="font-mono text-[11.5px] text-foreground/90">{shownPreview.cleanCount.toLocaleString()}</span> convert cleanly
                    </span>
                    {shownPreview.failCount > 0 && (
                      <>
                        <span className="flex items-center gap-2 text-[12.5px] text-foreground/75">
                          <span className="text-hub-warn">!</span>
                          <span className="font-mono text-[11.5px] text-foreground/90">{shownPreview.failCount.toLocaleString()}</span> won&apos;t convert, on conflict:
                        </span>
                        <div className="flex flex-wrap gap-[5px] pl-[21px]">
                          {(
                            [
                              ["null", "set null"],
                              ["error", "error"],
                              ["keep_original", `keep as ${typeChangeRow.meta.type}`],
                            ] as [CastOnFailure, string][]
                          ).map(([value, label]) => (
                            <Pill key={value} size="sm" active={typeChangeOnFailure === value} onClick={() => setTypeChangeOnFailure(value)}>
                              {label}
                            </Pill>
                          ))}
                        </div>
                      </>
                    )}
                  </>
                )}
                <div className="flex gap-1.5 pt-1">
                  <HubButton variant="outline" size="sm" onClick={() => setTypeChangeColumn(null)}>
                    Cancel
                  </HubButton>
                  <HubButton
                    variant="solid"
                    size="sm"
                    onClick={() =>
                      onOpenTransform(datasetId, [
                        {
                          transformId: "cast-type",
                          params: { columns: { [typeChangeRow.meta.name]: { targetType: typeChangeTarget, onFailure: typeChangeOnFailure } } },
                          label: `Cast ${typeChangeRow.meta.name} to ${typeChangeTarget}`,
                        },
                      ])
                    }
                  >
                    Fix in Transform
                  </HubButton>
                </div>
              </Panel>
            )}

            <SectionLabel className="mt-1" right={checkingViolations ? "checking…" : undefined}>
              Constraints
            </SectionLabel>
            <div className="flex flex-col gap-1.5">
              {constraints.length === 0 && <span className="text-xs text-muted-foreground">No constraints yet, they&apos;re re-checked against every new version.</span>}
              {constraints.map((c) => {
                const count = activeConstraints.find((v) => v.constraint.id === c.id)?.count ?? null;
                return (
                  <div
                    key={c.id}
                    className={cn("group flex items-center gap-[9px] rounded-[9px] border px-3 py-2", count ? "border-hub-warn/40 bg-hub-warn/[0.05]" : "border-border")}
                  >
                    <span className="truncate font-mono text-[11.5px] text-foreground/90">{describeConstraint(c)}</span>
                    <Spacer />
                    {count === null ? (
                      <span className="font-mono text-[11px] text-muted-foreground/60">-</span>
                    ) : count === 0 ? (
                      <span className="font-mono text-[11px] text-hub-success">✓ 0 violations</span>
                    ) : (
                      <span className="font-mono text-[11px] text-hub-warn">
                       {count.toLocaleString()} violation{count === 1 ? "" : "s"}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setConstraints((prev) => prev.filter((x) => x.id !== c.id));
                        setSaved(false);
                      }}
                      title="Remove constraint"
                      className="text-muted-foreground/60 hover:text-hub-danger"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
            {constraintFormOpen ? (
              <Panel className="flex flex-wrap items-center gap-1.5 px-3 py-2.5">
                <select value={effectiveConstraintColumn} onChange={(e) => setNewConstraintColumn(e.target.value)} className={hubSelectClass}>
                  {rows.map(({ meta }) => (
                    <option key={meta.name} value={meta.name}>
                      {meta.name}
                    </option>
                  ))}
                </select>
                <select
                  value={newConstraintKind}
                  onChange={(e) => {
                    const kind = e.target.value as Constraint["kind"];
                    setNewConstraintKind(kind);
                    const bounds = numericBounds.get(effectiveConstraintColumn);
                    if (kind === "range" && bounds && newConstraintMin === "" && newConstraintMax === "") {
                      setNewConstraintMin(String(bounds.min));
                      setNewConstraintMax(String(bounds.max));
                    }
                  }}
                  className={hubSelectClass}
                >
                  <option value="range">in range</option>
                  <option value="unique">unique</option>
                  <option value="not-null">not null</option>
                  <option value="in-list">one of a list</option>
                  <option value="length">text length</option>
                </select>
                {newConstraintKind === "in-list" && (
                  <input value={newConstraintValues} onChange={(e) => setNewConstraintValues(e.target.value)} placeholder="East, West, North" className={cn(hubSelectClass, "w-48")} />
                )}
                {(newConstraintKind === "range" || newConstraintKind === "length") && (
                  <>
                    <input type="number" value={newConstraintMin} onChange={(e) => setNewConstraintMin(e.target.value)} placeholder="min" className={cn(hubSelectClass, "w-20")} />
                    <span className="text-muted-foreground">-</span>
                    <input type="number" value={newConstraintMax} onChange={(e) => setNewConstraintMax(e.target.value)} placeholder="max" className={cn(hubSelectClass, "w-20")} />
                  </>
                )}
                <Spacer />
                <HubButton variant="outline" size="sm" onClick={() => setConstraintFormOpen(false)}>
                  Cancel
                </HubButton>
                <HubButton variant="solid" size="sm" onClick={addConstraint}>
                  Add
                </HubButton>
              </Panel>
            ) : (
              <HubButton variant="outline" size="sm" className="self-start" onClick={() => setConstraintFormOpen(true)}>
                ＋ Add constraint
              </HubButton>
            )}

            <SectionLabel className="mt-1">{targetColumn ? `Leakage check · features vs ${targetColumn}` : "Leakage check"}</SectionLabel>
            {!targetColumn ? (
              <Panel className="px-[13px] py-[11px] text-xs text-muted-foreground">Set exactly one column&apos;s role to target to check features for leakage.</Panel>
            ) : !leakageChecked ? (
              <HubButton variant="outline" size="sm" className="self-start" busy={leakageChecking} disabled={leakageChecking} onClick={() => void runLeakageCheck()}>
                {leakageChecking ? "Checking features…" : `Check ${summary.counts.feature} features against ${targetColumn}`}
              </HubButton>
            ) : leakageFindings.length === 0 ? (
              <Panel className="px-[13px] py-[11px] text-xs text-hub-success">✓ No feature predicts {targetColumn} suspiciously well.</Panel>
            ) : (
              leakageFindings.map((f) => (
                <Panel key={f.column} tone="danger" className="flex flex-col gap-[9px] px-[13px] py-[11px]">
                  <span className="text-[12.5px] leading-normal text-foreground/90">
                    <span className="font-semibold text-hub-danger">
                     <span className="font-mono">{f.column}</span>{" "}
                      {f.method === "majority-accuracy" ? `predicts the target with ${f.score.toFixed(2)} accuracy` : `correlates with the target at r = ${f.score.toFixed(3)}`}
                    </span>{" "}
, likely derived from <span className="font-mono text-[11.5px]">{targetColumn}</span> after the fact. Training on it would leak.
                  </span>
                  {whyOpen === f.column && (
                    <span className="text-[11.5px] leading-relaxed text-muted-foreground">
                      {f.method === "majority-accuracy"
                        ? `Grouping rows by ${f.column} and predicting each group's most common ${targetColumn} gets ${(f.score * 100).toFixed(1)}% right, no honest feature is that informative on its own.`
                        : `The linear correlation between ${f.column} and ${targetColumn} is almost perfect, which usually means one was computed from the other.`}
                    </span>
                  )}
                  <div className="flex gap-1.5">
                    <HubButton variant="solid" size="sm" onClick={() => setRole(f.column, "ignore")}>
                      Mark ignore
                    </HubButton>
                    <HubButton variant="outline" size="sm" onClick={() => setLeakageFindings((prev) => prev.filter((x) => x.column !== f.column))}>
                      Keep as feature
                    </HubButton>
                    <HubButton variant="text" size="sm" className="px-2 text-muted-foreground" onClick={() => setWhyOpen((cur) => (cur === f.column ? null : f.column))}>
                      why?
                    </HubButton>
                  </div>
                </Panel>
              ))
            )}

            {piiRows.map(({ meta }) => (
              <div key={meta.name} className="flex flex-col gap-2">
                <SectionLabel className="mt-1">PII · {meta.name}</SectionLabel>
                <Panel className="flex flex-wrap items-center gap-[9px] px-3 py-[9px]">
                  <span className="text-xs text-foreground/75">
                    Detected as {meta.semanticType}, role{" "}
                    <span className="font-semibold text-foreground">{ML_ROLE_LABEL[roles.find((r) => r.name === meta.name)?.role ?? "unresolved"].toLowerCase()}</span>.
                  </span>
                  <Spacer />
                  <HubButton
                    variant="outline"
                    size="xs"
                    title="Replace values with their SHA-256 hash (one-way)"
                    onClick={() => onOpenTransform(datasetId, [{ transformId: "hash-column", params: { columns: [meta.name] }, label: `Hash ${meta.name}` }])}
                  >
                    Hash it
                  </HubButton>
                  <HubButton
                    variant="outline"
                    size="xs"
                    title="Remove the column"
                    onClick={() => onOpenTransform(datasetId, [{ transformId: "column-select", params: { action: "remove", columns: [meta.name] }, label: `Drop ${meta.name}` }])}
                  >
                    Drop it
                  </HubButton>
                </Panel>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </HubScreen>
  );
}
