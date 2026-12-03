"use client";

// Versions & diff — design artboard 12b ("timeline as a graph · diff as a ledger, not boxes"; 12a
// is superseded). Rendered as the profile screen's Versions tab; its Pin / Restore actions portal
// into that screen's top bar, where the design puts them.
//
// The diff is lib/dataHub/versionDiff.ts: files (added / removed / changed by content hash), schema
// at column-name level (no per-version column type model exists, so "age: int64 → int8" style type
// changes can't be shown), stats drift (only when both versions have a cached profile — says so
// otherwise), and the recipe that produced the newer version. Going back to an earlier version is
// "Restore as new version": it makes the next version with that version's files and makes it current,
// so the newest version is always the current one and the history stays a straight line (the old
// Rollback / Promote buttons moved a pointer and left a hidden branch). The pin is stored and
// displayed; nothing downstream resolves against it yet, and the button says so.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import { buildVersionGraph, type GraphRow } from "@/lib/dataHub/versionGraph";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { computeVersionDiff, isSameContentSmaller, type VersionDiff } from "@/lib/dataHub/versionDiff";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { cn } from "@/lib/utils";
import { Callout, CenterMessage, HubButton, Tag } from "./ui/hub";
import { formatBytes, formatCompact, formatNumber, formatPctDelta, formatVersionDate } from "./ui/format";
import { IntegrityPill } from "./IntegrityPill";

/** What a version was made from, in words, when that isn't simply "the version before it": a restored copy says which version it holds, and a
 *  version built on an older one than the one just before it (a branch) says so. Undefined for an ordinary step forward. */
export function describeParentage(version: DatasetVersion, byId: Map<string, DatasetVersion>): string | undefined {
  if (version.restoredFromVersionId) {
    const from = byId.get(version.restoredFromVersionId);
    return from ? `restored from v${from.versionNumber}` : "restored from an earlier version";
  }
  const parent = version.parentVersionId ? byId.get(version.parentVersionId) : undefined;
  if (parent && parent.versionNumber !== version.versionNumber - 1) return `from v${parent.versionNumber}`;
  return undefined;
}

function describeVersion(version: DatasetVersion): string {
  if (version.label) return version.label;
  switch (version.createdBy) {
    case "import":
      return version.parentVersionId ? "re-import" : "original upload";
    case "transform":
      return "transform recipe applied";
    case "prepflow":
      return "PrepFlow output";
    case "sync":
      return "upstream sync";
    default:
      return "structure / manual change";
  }
}

export function VersionsPanel({
  datasetId,
  actionsSlot,
  onOpenColumns,
}: {
  datasetId: string;
  /** Top-bar element to portal the Pin / Promote / Rollback buttons into; rendered inline when absent. */
  actionsSlot?: HTMLElement | null;
  /** Shown as "Open vN profile →" when the compared version is the current one. */
  onOpenColumns?: () => void;
}) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  const loadVersionHistory = useDatasetStore((s) => s.loadVersionHistory);
  const restoreVersionAsNew = useDatasetStore((s) => s.restoreVersionAsNew);
  const setPinnedVersion = useDatasetStore((s) => s.setPinnedVersion);

  const [history, setHistory] = useState<DatasetVersion[]>([]);
  const [toId, setToId] = useState<string | null>(null);
  const [fromId, setFromId] = useState<string | null>(null);
  const [diff, setDiff] = useState<VersionDiff | null>(null);
  const [diffKey, setDiffKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!dataset) return;
    let cancelled = false;
    void loadVersionHistory(dataset.id).then((h) => {
      if (!cancelled) setHistory(h);
    });
    return () => {
      cancelled = true;
    };
    // `dataset` (not just its id): re-runs after a promote/rollback or a new Transform version.
  }, [dataset, loadVersionHistory]);

  const sortedHistory = useMemo(() => [...history].sort((a, b) => b.versionNumber - a.versionNumber), [history]);
  // Where each version sits on the timeline: a straight line, with a version built on an older one drawn as a branch.
  const graph = useMemo(() => buildVersionGraph(sortedHistory, dataset?.currentVersionId ?? null), [sortedHistory, dataset?.currentVersionId]);

  // Seed the selection once history arrives — adjust-state-during-render, not an effect.
  if (dataset && sortedHistory.length > 0 && toId === null) {
    const current = sortedHistory.find((v) => v.id === dataset.currentVersionId) ?? sortedHistory[0];
    setToId(current.id);
    setFromId(current.parentVersionId ?? sortedHistory.find((v) => v.versionNumber < current.versionNumber)?.id ?? null);
  }

  useEffect(() => {
    if (!toId || !fromId || toId === fromId) return;
    const to = history.find((v) => v.id === toId);
    const from = history.find((v) => v.id === fromId);
    if (!to || !from) return;
    let cancelled = false;
    void computeVersionDiff(from, to).then((d) => {
      if (!cancelled) {
        setDiff(d);
        setDiffKey(`${from.id}:${to.id}`);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [toId, fromId, history]);

  const pairKey = toId && fromId && toId !== fromId ? `${fromId}:${toId}` : null;
  const shownDiff = diff && diffKey === pairKey ? diff : null;
  const diffLoading = pairKey !== null && diffKey !== pairKey;

  const toVersion = history.find((v) => v.id === toId) ?? null;
  const currentVersion = dataset ? (history.find((v) => v.id === dataset.currentVersionId) ?? null) : null;
  const isToCurrent = !!toVersion && toVersion.id === dataset?.currentVersionId;
  const isPinned = !!toVersion && dataset?.pinnedVersionId === toVersion.id;
  const versionsById = useMemo(() => new Map(history.map((v) => [v.id, v])), [history]);
  const newest = sortedHistory[0] ?? null;
  // A dataset whose current version isn't its newest was rolled back under the old Rollback / Promote buttons. Nothing is wrong with it,
  // but a new version made now would grow from the current one, not from the newest, which is what that history made confusing.
  const currentIsNewest = !newest || !currentVersion || currentVersion.id === newest.id;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /** Makes a new current version holding `version`'s files. Nothing is deleted. */
  const restore = (version: DatasetVersion) =>
    run(async () => {
      const previous = currentVersion;
      const restored = await restoreVersionAsNew(dataset!.id, version);
      setToId(restored.id);
      setFromId(previous?.id ?? version.id);
      setNotice(`Restored v${version.versionNumber} as v${restored.versionNumber}. ${previous ? `v${previous.versionNumber} and every earlier version are kept.` : "Every earlier version is kept."}`);
    });

  if (!dataset) return null;

  const nothingToRestore = !toVersion || (isToCurrent && currentIsNewest);
  const actions = (
    <>
      <HubButton
        variant="ghost"
        disabled={busy || !toVersion}
        onClick={() => void run(() => setPinnedVersion(dataset.id, isPinned ? null : toVersion!.id))}
        className={cn(isPinned && "border-hub-warn/45 text-hub-warn")}
        title="Records this version as the one training should use. Nothing reads the pin yet, so training still uses the current version."
      >
        {isPinned ? `Unpin v${toVersion?.versionNumber}` : "Pin (recorded only)"}
      </HubButton>
      <HubButton
        variant="ghost"
        disabled={busy || nothingToRestore}
        onClick={() => toVersion && void restore(toVersion)}
        title={
          nothingToRestore
            ? isToCurrent
              ? "This is already the newest version"
              : "Pick a version"
            : `Makes a new version v${(newest?.versionNumber ?? 0) + 1} with the files of v${toVersion?.versionNumber}. Nothing is deleted.`
        }
      >
        Restore as new version
      </HubButton>
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
      {actionsSlot ? createPortal(actions, actionsSlot) : null}

      {/* ── Timeline ── */}
      <div className="flex w-[430px] shrink-0 flex-col overflow-y-auto border-r border-border/70 pb-7 pl-10 pr-9 pt-9">
        {sortedHistory.length === 0 && <span className="text-xs text-muted-foreground">Loading history…</span>}
        {sortedHistory.map((v, i) => {
          const isTo = v.id === toId;
          const isFrom = v.id === fromId;
          const isCurrent = v.id === dataset.currentVersionId;
          const last = i === sortedHistory.length - 1;
          const major = isTo || isFrom;
          return (
            <div key={v.id} className="group flex gap-5">
              <VersionGutter row={graph.rows[i]} lanes={graph.lanes} state={isTo ? "to" : isFrom ? "from" : "other"} label={`Compare to v${v.versionNumber}`} onSelect={() => setToId(v.id)} />
              <div className={cn("min-w-0 flex-1", !last && "pb-[34px]")}>
                <div className="flex items-baseline gap-2.5">
                  <button type="button" onClick={() => setToId(v.id)} className={cn("font-display font-bold", major ? "text-[21px]" : "text-[17px] font-semibold text-muted-foreground", isFrom && !isTo && "text-foreground/85")}>
                    v{v.versionNumber}
                  </button>
                  <span className={cn(major ? "text-[12.5px] text-muted-foreground" : "text-xs text-muted-foreground/80")}>{formatVersionDate(v.createdAt)}</span>
                  <span className="font-mono text-[11px] text-muted-foreground/70" title="Stored size of this version. A version made by Transform, Splits or PrepFlow is compressed Parquet, much smaller than a CSV of the same rows.">
                    {formatBytes(v.stats.totalBytes)}
                  </span>
                  <IntegrityPill versionId={v.id} />
                  {isFrom && !isTo ? (
                    <span className="ml-auto font-mono text-[10px] text-primary">compare base</span>
                  ) : !isTo ? (
                    <button type="button" onClick={() => setFromId(v.id)} className="ml-auto hidden font-mono text-[10px] text-muted-foreground hover:text-primary group-hover:inline">
                      set as base
                    </button>
                  ) : null}
                </div>
                <div className={cn("mt-[3px]", major ? "text-[13px] text-foreground/85" : "text-[12.5px] text-muted-foreground")}>
                  {v.recipeRef ? (
                    <>
                      transform <span className="text-primary">recipe</span> · {describeVersion(v)}
                    </>
                  ) : (
                    describeVersion(v)
                  )}
                  {(() => {
                    const parentage = describeParentage(v, versionsById);
                    return parentage && v.label !== parentage && !v.label?.startsWith("restored from") ? <span className="text-hub-warn"> · {parentage}</span> : null;
                  })()}
                </div>
                {(isCurrent || dataset.pinnedVersionId === v.id || v.status !== "ready") && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {isCurrent && (
                      <Tag tone="accent" filled className="border-transparent">
                        current
                      </Tag>
                    )}
                    {dataset.pinnedVersionId === v.id && (
                      <Tag tone="warn" filled className="border-transparent">
                       pinned for training
                      </Tag>
                    )}
                    {v.status === "failed" && <Tag tone="danger">failed</Tag>}
                    {v.status === "building" && <Tag tone="warn">building…</Tag>}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div className="mt-auto pt-6 text-[11.5px] leading-relaxed text-muted-foreground/80">
          Versions are immutable. Unchanged files are shared across versions, content-addressed, nothing is duplicated.
        </div>
      </div>

      {/* ── Diff ledger ── */}
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto pb-6 pl-11 pr-12 pt-[34px]">
        {!actionsSlot && <div className="mb-4 flex flex-wrap justify-end gap-2">{actions}</div>}
        {actionError && (
          <Callout tone="danger" className="mb-4">
            {actionError}
          </Callout>
        )}
        {notice && (
          <Callout tone="success" className="mb-4">
            {notice}
          </Callout>
        )}
        {!currentIsNewest && currentVersion && newest && (
          <Callout
            tone="warn"
            className="mb-4"
            actions={
              <HubButton variant="text" size="xs" disabled={busy} onClick={() => void restore(currentVersion)}>
                Restore v{currentVersion.versionNumber} as new version
              </HubButton>
            }
          >
            The current version is v{currentVersion.versionNumber}, but v{newest.versionNumber} is newer, so new work grows from v{currentVersion.versionNumber}. Restoring v{currentVersion.versionNumber} as a new version
            puts the current one at the end of the history. Nothing is deleted.
          </Callout>
        )}

        <div className="flex flex-wrap items-end gap-[26px]">
          <span className="flex items-end gap-3">
            <VersionSelect
              caption="Compare from"
              hint="The older version to measure changes against"
              emptyLabel="No earlier version"
              value={fromId}
              versions={sortedHistory.filter((v) => v.id !== toId)}
              currentId={dataset.currentVersionId}
              onChange={setFromId}
            />
            <span className="pb-1.5 font-display text-2xl text-primary" aria-label="to">
              →
            </span>
            <VersionSelect
              caption="Compare to"
              hint="The version whose changes are shown below"
              emptyLabel="No versions yet"
              value={toId}
              versions={sortedHistory}
              currentId={dataset.currentVersionId}
              onChange={setToId}
            />
          </span>
          <div className="flex-1" />
          {shownDiff?.rowsBefore != null && shownDiff.rowsAfter != null && (
            <DeltaStat label="rows" value={formatCompact(shownDiff.rowsAfter)} before={shownDiff.rowsBefore} after={shownDiff.rowsAfter} />
          )}
          {shownDiff?.qualityBefore != null && shownDiff.qualityAfter != null && (
            <DeltaStat
              label="quality"
              value={String(shownDiff.qualityAfter)}
              delta={shownDiff.qualityAfter === shownDiff.qualityBefore ? "±0" : `${shownDiff.qualityAfter > shownDiff.qualityBefore ? "▲ +" : "▼ −"}${Math.abs(shownDiff.qualityAfter - shownDiff.qualityBefore)}`}
              good={shownDiff.qualityAfter >= shownDiff.qualityBefore}
            />
          )}
          {shownDiff && (
            <DeltaStat
              title="Stored size. A version made by Transform, Splits or PrepFlow is compressed Parquet, much smaller than a CSV of the same rows: the rows and columns are all still there (see the rows count beside it)."
              label="size"
              value={formatBytes(shownDiff.sizeAfterBytes)}
              delta={shownDiff.sizeAfterBytes === shownDiff.sizeBeforeBytes ? "±0" : `${shownDiff.sizeAfterBytes > shownDiff.sizeBeforeBytes ? "+" : "−"}${formatBytes(Math.abs(shownDiff.sizeAfterBytes - shownDiff.sizeBeforeBytes))}`}
              neutral
            />
          )}
        </div>
        {shownDiff && isSameContentSmaller(shownDiff) && (
          <p className="mt-3 text-[12px] leading-snug text-muted-foreground" data-testid="smaller-on-disk">
            Smaller on disk, not in content: v{shownDiff.to.versionNumber} has the same {formatCompact(shownDiff.rowsAfter ?? 0)} rows and none of the columns were dropped. A version saved by Transform, Splits or PrepFlow is stored as compressed
            Parquet, which takes a fraction of the space of the CSV text it was made from.
          </p>
        )}
        <div className="mt-[22px] h-px bg-border" />

        {sortedHistory.length === 1 ? (
          <CenterMessage>Only one version so far. Transform, a structure change or a re-import creates the next one.</CenterMessage>
        ) : diffLoading ? (
          <CenterMessage>Computing diff…</CenterMessage>
        ) : !shownDiff ? (
          <CenterMessage>Pick two different versions to compare.</CenterMessage>
        ) : (
          <>
            <LedgerRow label="files">
              {shownDiff.files.length === 0 ? (
                <Muted>no file changes</Muted>
              ) : (
                shownDiff.files.slice(0, 12).map((f) => (
                  <span key={f.path} className="flex gap-3">
                    <Sign kind={f.kind} />
                    <span className={cn("min-w-0 truncate", f.kind === "removed" ? "text-muted-foreground line-through decoration-muted-foreground/50" : "text-foreground/90")}>{f.path}</span>
                    <span className="shrink-0 text-muted-foreground/70">{formatBytes(f.sizeBytes)}</span>
                  </span>
                ))
              )}
              {shownDiff.files.length > 12 && <Muted>+ {shownDiff.files.length - 12} more files</Muted>}
            </LedgerRow>
            <LedgerRow label="schema">
              {shownDiff.schema.length === 0 ? (
                <Muted>no column changes</Muted>
              ) : (
                shownDiff.schema.map((s) => (
                  <span key={s.column} className="flex gap-3">
                    <Sign kind={s.kind} />
                    <span className={cn(s.kind === "removed" ? "text-muted-foreground line-through decoration-muted-foreground/50" : "text-foreground/90")}>{s.column}</span>
                    <span className="text-muted-foreground/70">{s.kind === "added" ? "new column" : "dropped"}</span>
                  </span>
                ))
              )}
            </LedgerRow>
            <LedgerRow label="stats drift">
              {!shownDiff.statsDriftAvailable ? (
                <Muted>needs a cached profile of both v{shownDiff.from.versionNumber} and v{shownDiff.to.versionNumber}, profile each (Re-profile) to compare</Muted>
              ) : shownDiff.statsDrift.length === 0 ? (
                <Muted>no meaningful drift</Muted>
              ) : (
                shownDiff.statsDrift.map((s) => {
                  const meanShift = s.meanBefore !== undefined && s.meanAfter !== undefined ? formatPctDelta(s.meanBefore, s.meanAfter) : "";
                  const drifted = s.meanBefore !== undefined && s.meanAfter !== undefined && Math.abs((s.meanAfter - s.meanBefore) / (s.meanBefore || 1)) > 0.05;
                  return (
                    <span key={s.column} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span className={cn("w-3 shrink-0", drifted ? "text-hub-warn" : "text-hub-success")}>{drifted ? "!" : "✓"}</span>
                      <span className="text-foreground/90">{s.column}</span>
                      {s.meanBefore !== undefined && s.meanAfter !== undefined && (
                        <span className="text-muted-foreground">
                          mean {formatNumber(s.meanBefore)} → {formatNumber(s.meanAfter)}
                        </span>
                      )}
                      {meanShift && <span className={drifted ? "text-hub-warn" : "text-muted-foreground"}>{meanShift}</span>}
                      {s.missingPctBefore !== s.missingPctAfter && (
                        <span className="text-muted-foreground">
                          missing {s.missingPctBefore}% → {s.missingPctAfter}%
                        </span>
                      )}
                      {drifted && <span className="font-sans text-[10.5px] text-muted-foreground/80">check before retraining</span>}
                    </span>
                  );
                })
              )}
            </LedgerRow>
            <LedgerRow label="recipe" last>
              {shownDiff.recipeSteps === null ? (
                <Muted>v{shownDiff.to.versionNumber} wasn&apos;t produced by a transform recipe</Muted>
              ) : shownDiff.recipeSteps.length === 0 ? (
                <Muted>empty recipe</Muted>
              ) : (
                shownDiff.recipeSteps.map(({ step }) => (
                  <span key={step.id} className="flex gap-3">
                    <span className={cn("w-3 shrink-0", step.enabled ? "text-hub-success" : "text-muted-foreground")}>{step.enabled ? "+" : "○"}</span>
                    <span className={step.enabled ? "text-foreground/90" : "text-muted-foreground"}>{step.label ?? step.transformId}</span>
                    {!step.enabled && <span className="text-muted-foreground/70">disabled</span>}
                  </span>
                ))
              )}
            </LedgerRow>
          </>
        )}

        <div className="mt-auto flex items-center gap-2.5 pt-4">
          <span className="text-primary">◈</span>
          <span className="text-xs text-muted-foreground">A pin is recorded here only. Training doesn&apos;t read it yet, so it still uses the current version.</span>
          <div className="flex-1" />
          {isToCurrent && onOpenColumns && (
            <HubButton variant="text" onClick={onOpenColumns}>
              Open v{toVersion?.versionNumber} profile →
            </HubButton>
          )}
        </div>
      </div>
    </div>
  );
}

const LANE_WIDTH = 18;
/** How far down a version's row its dot is centred. */
const DOT_CENTER = 12;

/** The left edge of a row of the timeline: a dot in its lane, the line of the main history through it, and, where a version was built on an older one, the branch drawn in
 *  a lane of its own that leaves the main line at the version it came from. */
function VersionGutter({ row, lanes, state, label, onSelect }: { row: GraphRow; lanes: number; state: "to" | "from" | "other"; label: string; onSelect: () => void }) {
  const x = (lane: number) => lane * LANE_WIDTH + LANE_WIDTH / 2;
  const size = state === "other" ? 10 : 14;
  return (
    <div className="relative shrink-0 self-stretch" style={{ width: lanes * LANE_WIDTH }} data-testid="version-gutter" data-lane={row.lane}>
      {row.segments.map((segment) => {
        const color = segment.lane === 0 ? (state === "to" ? "bg-primary/70" : "bg-border") : "bg-hub-warn/60";
        const left = x(segment.lane) - 1;
        // A line passing through another lane's row runs its whole height. In the dot's own lane (and where a branch joins the main line) it runs up to the dot and down from it.
        const passing = segment.lane !== row.lane && segment.up && segment.down;
        return (
          <span key={segment.lane}>
            {passing ? (
              <span className={`absolute w-0.5 ${color}`} style={{ left, top: 0, bottom: 0 }} />
            ) : (
              <>
                {segment.up && <span className={`absolute w-0.5 ${color}`} style={{ left, top: 0, height: DOT_CENTER }} />}
                {segment.down && <span className={`absolute w-0.5 ${color}`} style={{ left, top: DOT_CENTER, bottom: 0 }} />}
              </>
            )}
          </span>
        );
      })}
      {row.forkedFrom.map((from) => (
        <span key={`link-${from}`} className="absolute h-0.5 bg-hub-warn/60" style={{ left: x(row.lane), width: x(from) - x(row.lane), top: DOT_CENTER - 1 }} aria-hidden />
      ))}
      <button
        type="button"
        onClick={onSelect}
        aria-label={label}
        className={cn("absolute rounded-full", state === "to" ? "hub-gradient shadow-[0_0_16px_hsl(var(--primary)/0.7)]" : state === "from" ? "border-2 border-primary bg-background" : cn("border-2 bg-background", row.lane === 0 ? "border-muted-foreground/40" : "border-hub-warn/70"))}
        style={{ width: size, height: size, left: x(row.lane) - size / 2, top: DOT_CENTER - size / 2 }}
      />
    </div>
  );
}

function VersionSelect({
  caption,
  hint,
  emptyLabel,
  value,
  versions,
  currentId,
  onChange,
}: {
  caption: string;
  hint: string;
  emptyLabel: string;
  value: string | null;
  versions: DatasetVersion[];
  currentId: string;
  onChange: (id: string) => void;
}) {
  const selected = versions.find((v) => v.id === value);
  return (
    <label className="flex flex-col gap-1" title={hint}>
      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground/80">{caption}</span>
      <span className={cn("relative inline-flex min-w-[120px] items-center gap-2 rounded-lg border px-3 py-1.5", selected ? "cursor-pointer border-border bg-foreground/[0.03] hover:border-primary/50" : "border-dashed border-border/70")}>
        {selected ? (
          <>
            <span className="font-display text-[26px] font-bold leading-none tracking-[-0.01em]">v{selected.versionNumber}</span>
            {selected.id === currentId && <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-primary">current</span>}
            <ChevronDown className="ml-auto h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <select value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label={`${caption}: choose a version`}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.versionNumber} · {formatVersionDate(v.createdAt)}
                  {v.id === currentId ? " · current" : ""}
                </option>
              ))}
            </select>
          </>
        ) : (
          <span className="py-1 text-[13px] text-muted-foreground">{emptyLabel}</span>
        )}
      </span>
    </label>
  );
}

function DeltaStat({
  title,
  label,
  value,
  before,
  after,
  delta,
  good,
  neutral,
}: {
  title?: string;
  label: string;
  value: string;
  before?: number;
  after?: number;
  delta?: string;
  good?: boolean;
  neutral?: boolean;
}) {
  const shown = delta ?? (before !== undefined && after !== undefined ? formatPctDelta(before, after) : "");
  const positive = good ?? (before !== undefined && after !== undefined ? after >= before : true);
  return (
    <span className="flex flex-col gap-px" title={title}>
      <span className="font-mono text-[17px] text-foreground">
        {value} {shown && <span className={cn("text-[11px]", neutral ? "text-muted-foreground" : positive ? "text-hub-success" : "text-hub-danger")}>{shown}</span>}
      </span>
      <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">{label}</span>
    </span>
  );
}

function LedgerRow({ label, children, last }: { label: string; children: ReactNode; last?: boolean }) {
  return (
    <div className={cn("grid grid-cols-[130px_minmax(0,1fr)] gap-3.5 py-[18px]", !last && "border-b border-border/60")}>
      <span className="pt-0.5 font-mono text-[10.5px] uppercase tracking-[0.14em] text-muted-foreground/80">{label}</span>
      <div className="flex min-w-0 flex-col gap-[7px] font-mono text-[12.5px]">{children}</div>
    </div>
  );
}

function Sign({ kind }: { kind: "added" | "removed" | "changed" }) {
  return <span className={cn("w-3 shrink-0", kind === "added" ? "text-hub-success" : kind === "removed" ? "text-hub-danger" : "text-muted-foreground")}>{kind === "added" ? "+" : kind === "removed" ? "−" : "~"}</span>;
}

function Muted({ children }: { children: ReactNode }) {
  return <span className="font-sans text-[12px] text-muted-foreground">{children}</span>;
}
