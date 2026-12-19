"use client";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, LayoutGrid, List, Search } from "lucide-react";
import { CenterMessage, Dot, HubButton, LoadingMessage, Pill } from "@/components/studio/datahub/ui/hub";
import { formatRelativeTime } from "@/components/studio/datahub/ui/format";
import { definitionStatus, hasPinnedDrift, listDefinitionsByProject, type PipelineDefinitionStatus } from "@/lib/pipelines/definitions/revisionStore";
import { assetNamesForDefinition, matchesPipelineSearch, tagsInUse } from "@/lib/pipelines/definitions/search";
import { onShelf, type ShelfFilter } from "@/lib/library/shelf";
import { useShelf } from "@/components/studio/library/useShelf";
import { ShelfButtons } from "@/components/studio/library/ShelfButtons";
import { queryRunsByProject } from "@/lib/pipelines/runs/store";
import { describeTrigger } from "@/lib/pipelines/triggers";
import type { PipelineDefinition, PipelineRun, PipelineRunStatus } from "@/lib/pipelines/types";
import { cn } from "@/lib/utils";
import { CleanUpHistoryButton, PipelineActions } from "./PipelineActions";
import { FolderMirrorButton } from "./FolderMirrorDialog";
import { ImportPipelineButton } from "./PortabilityActions";
import { TablesButton } from "./TablesDialog";
import { TemplatesButton } from "./TemplatesDialog";
import { askText, tell } from "@/lib/askDialogs";

const STATUS_TONE: Record<PipelineRunStatus, "accent" | "neutral" | "success" | "warn" | "danger"> = {
  queued: "neutral",
  validating: "neutral",
  running: "accent",
  cancelling: "warn",
  succeeded: "success",
  succeeded_with_warnings: "warn",
  gated: "warn",
  failed: "danger",
  cancelled: "neutral",
  interrupted: "danger",
  blocked: "warn",
};

type StatusFilter = "all" | "running" | "succeeded" | "failed";

interface PipelinesLibraryProps {
  projectId: string;
  /** Omit the id to open a brand-new pipeline. */
  onOpen: (definitionId?: string) => void;
}

/** Pipelines' own library screen — modeled on DataHubHome's visual vocabulary (hub.tsx primitives,
 *  grid/list toggle, search + filter pills) but NOT its structure: no collections/trash/archive
 *  apparatus exists for pipelines, so this is a plain, self-contained list rather than an import of
 *  DataHub's own component (which statically pulls in DataHub-specific stores). */
export function PipelinesLibrary({ projectId, onOpen }: PipelinesLibraryProps) {
  // Every pipeline of the project, archived ones included; what is shown depends on the "Archived" view.
  const [allDefinitions, setAllDefinitions] = useState<PipelineDefinition[]>([]);
  // The names of the datasets, models and workflows each pipeline uses, for searching by them.
  const [usedAssets, setUsedAssets] = useState<Record<string, string[]>>({});
  const [showArchived, setShowArchived] = useState(false);
  const [latestRun, setLatestRun] = useState<Record<string, PipelineRun>>({});
  // Published pipelines whose model graph or PrepFlow workflow has changed since they were published.
  const [drifted, setDrifted] = useState<Set<string>>(new Set());
  // Derived, not a separate boolean: avoids a synchronous setState(true) at the top of the effect
  // below (which re-firing on a projectId change would need, to re-show the spinner) by instead
  // comparing what's loaded against what's currently asked for.
  const [loadedForProjectId, setLoadedForProjectId] = useState<string | null>(null);
  const loading = loadedForProjectId !== projectId;
  const library = useShelf(projectId);
  const [shelfFilter, setShelfFilter] = useState<ShelfFilter>({ by: "all" });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  // Bumped after a copy, a delete or a cleanup so the list is read again.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [defs, runs] = await Promise.all([listDefinitionsByProject(projectId), queryRunsByProject(projectId)]);
      const driftFlags = await Promise.all(defs.map((d) => hasPinnedDrift(d).catch(() => false)));
      const assetNames = await Promise.all(defs.map((d) => assetNamesForDefinition(projectId, d).catch(() => [])));
      if (cancelled) return;
      setUsedAssets(Object.fromEntries(defs.map((d, i) => [d.id, assetNames[i]])));
      setDrifted(new Set(defs.filter((_, i) => driftFlags[i]).map((d) => d.id)));
      const latest: Record<string, PipelineRun> = {};
      for (const run of runs) {
        const existing = latest[run.definitionId];
        if (!existing || run.createdAt > existing.createdAt) latest[run.definitionId] = run;
      }
      setAllDefinitions([...defs].sort((a, b) => b.updatedAt - a.updatedAt));
      setLatestRun(latest);
      setLoadedForProjectId(projectId);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, reloadKey]);

  const definitions = useMemo(() => allDefinitions.filter((d) => !!d.archived === showArchived), [allDefinitions, showArchived]);
  const archivedCount = useMemo(() => allDefinitions.filter((d) => d.archived).length, [allDefinitions]);
  const tags = useMemo(() => tagsInUse(definitions).slice(0, 10), [definitions]);

  const rows = useMemo(() => {
    return onShelf(library.shelf, "pipeline", definitions, (d) => d.id, shelfFilter).filter((d) => {
      if (!matchesPipelineSearch(search, d, usedAssets[d.id] ?? [])) return false;
      const run = latestRun[d.id];
      if (status === "running") return run?.status === "running" || run?.status === "queued" || run?.status === "validating" || run?.status === "cancelling";
      if (status === "failed") return run?.status === "failed" || run?.status === "interrupted" || run?.status === "blocked";
      if (status === "succeeded") return run?.status === "succeeded" || run?.status === "succeeded_with_warnings";
      return true;
    });
  }, [definitions, latestRun, search, status, usedAssets, library.shelf, shelfFilter]);

  if (loading) {
    return (
      <div className="hub-surface flex h-full flex-1 items-center justify-center">
        <LoadingMessage>Loading pipelines…</LoadingMessage>
      </div>
    );
  }

  return (
    <div className="hub-surface flex h-full min-h-0 flex-1 flex-col text-foreground">
      <div className="flex flex-wrap items-center gap-3 px-[18px] py-4">
        <span className="font-display text-xl font-semibold">Pipelines</span>
        <span className="text-xs text-muted-foreground">
          {rows.length === definitions.length ? definitions.length : `${rows.length} of ${definitions.length}`} pipeline{definitions.length === 1 ? "" : "s"}
        </span>
        <div className="flex-1" />
        <label className="flex w-[260px] items-center gap-2 rounded-lg border border-border bg-foreground/[0.04] px-2.5 py-[5px]">
          <Search className="h-3 w-3 shrink-0 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, tags, or datasets and models used…"
            title='Words must all match. tag:sales finds a tag exactly; uses:orders finds pipelines using something with "orders" in its name.'
            aria-label="Search pipelines"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
        </label>
        <TemplatesButton projectId={projectId} onOpen={onOpen} />
        <ImportPipelineButton projectId={projectId} onImported={() => setReloadKey((k) => k + 1)} onOpen={onOpen} />
        <TablesButton projectId={projectId} onOpen={onOpen} />
        <FolderMirrorButton projectId={projectId} onChanged={() => setReloadKey((k) => k + 1)} />
        <CleanUpHistoryButton projectId={projectId} onChanged={() => setReloadKey((k) => k + 1)} />
        <HubButton variant="gradient" size="md" onClick={() => onOpen()} className="px-3.5 py-1.5 text-[12.5px]">
          ＋ New pipeline
        </HubButton>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 px-[18px]">
        <Pill active={status === "all"} onClick={() => setStatus("all")}>
          All
        </Pill>
        <Pill active={status === "running"} onClick={() => setStatus("running")}>
          Running
        </Pill>
        <Pill active={status === "succeeded"} onClick={() => setStatus("succeeded")}>
          Succeeded
        </Pill>
        <Pill active={status === "failed"} onClick={() => setStatus("failed")}>
          Failed
        </Pill>
        <span className="mx-1 h-4 w-px bg-border" aria-hidden />
        <Pill active={shelfFilter.by === "favourites"} onClick={() => setShelfFilter((f) => (f.by === "favourites" ? { by: "all" } : { by: "favourites" }))} title="The pipelines you starred">
          ★ Favourites
        </Pill>
        <Pill active={shelfFilter.by === "recent"} onClick={() => setShelfFilter((f) => (f.by === "recent" ? { by: "all" } : { by: "recent" }))} title="The pipelines you opened last, the latest first">
          Recent
        </Pill>
        {library.shelf.collections.map((c) => (
          <Pill key={c.id} active={shelfFilter.by === "collection" && shelfFilter.id === c.id} onClick={() => setShelfFilter((f) => (f.by === "collection" && f.id === c.id ? { by: "all" } : { by: "collection", id: c.id }))} title={`${c.items.length} item${c.items.length === 1 ? "" : "s"} in this collection`}>
            {c.name}
          </Pill>
        ))}
        <button type="button" className="rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground" aria-label="New collection" onClick={() => { void askText("", "", { title: "New collection", placeholder: "Name of the collection", okLabel: "Create" }).then((name) => { if (name) try { library.createCollection(name); } catch (e) { void tell(e instanceof Error ? e.message : String(e), { title: "The collection was not created", kind: "warning" }); } }); }}>
          ＋ Collection
        </button>
        {(archivedCount > 0 || showArchived) && (
          <Pill active={showArchived} onClick={() => setShowArchived((v) => !v)} title="Pipelines you put away: they don't run on a schedule, and nothing is deleted">
            Archived ({archivedCount})
          </Pill>
        )}
        {tags.length > 0 && <span className="mx-1 h-4 w-px bg-border" aria-hidden />}
        {tags.map(({ tag, count }) => {
          const term = `tag:${tag.toLowerCase()}`;
          const on = search.toLowerCase().split(/\s+/).includes(term);
          return (
            <Pill key={tag} active={on} onClick={() => setSearch((current) => (on ? current.split(/\s+/).filter((w) => w.toLowerCase() !== term).join(" ") : `${current.trim()} ${term}`.trim()))} title={`Pipelines tagged "${tag}"`}>
              {tag} · {count}
            </Pill>
          );
        })}
        <div className="flex-1" />
        <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
          view:
          <button type="button" onClick={() => setLayout("grid")} className={cn("flex items-center gap-1 px-1", layout === "grid" ? "font-semibold text-foreground" : "hover:text-foreground")}>
            <LayoutGrid className="h-3 w-3" /> grid
          </button>
          |
          <button type="button" onClick={() => setLayout("list")} className={cn("flex items-center gap-1 px-1", layout === "list" ? "font-semibold text-foreground" : "hover:text-foreground")}>
            <List className="h-3 w-3" /> list
          </button>
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-[18px] py-4">
        {rows.length === 0 ? (
          <CenterMessage>
            {definitions.length === 0 ? (showArchived ? "No archived pipelines." : "No pipelines yet, create one to orchestrate datasets, recipes, and PrepFlow workflows.") : "No pipelines match these filters."}
          </CenterMessage>
        ) : layout === "grid" ? (
          <div className="grid auto-rows-min grid-cols-[repeat(auto-fill,minmax(236px,1fr))] gap-3">
            {rows.map((d) => (
              <div key={d.id} className="relative">
                <PipelineCard definition={d} run={latestRun[d.id]} drifted={drifted.has(d.id)} onOpen={() => { library.touch("pipeline", d.id); onOpen(d.id); }} onChanged={() => setReloadKey((k) => k + 1)} />
                <ShelfButtons library={library} kind="pipeline" id={d.id} name={d.name} />
              </div>
            ))}
          </div>
        ) : (
          <div className="overflow-hidden rounded-[11px] border border-border bg-card/55">
            {rows.map((d) => (
              <div key={d.id} className="relative">
                <PipelineRow definition={d} run={latestRun[d.id]} drifted={drifted.has(d.id)} onOpen={() => { library.touch("pipeline", d.id); onOpen(d.id); }} onChanged={() => setReloadKey((k) => k + 1)} />
                <ShelfButtons library={library} kind="pipeline" id={d.id} name={d.name} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function statusLabel(run: PipelineRun | undefined): string {
  return run ? run.status.replace(/_/g, " ") : "never run";
}

const PUBLISH_LABEL: Record<PipelineDefinitionStatus, string> = {
  draft: "Draft",
  published: "Published",
  "unpublished-changes": "Unpublished changes",
};

/** "Runs every hour" — only shown for a pipeline with an automatic trigger. */
function ScheduleNote({ definition, inline }: { definition: PipelineDefinition; inline?: boolean }) {
  const text = describeTrigger(definition.trigger);
  if (!text) return inline ? <span className="w-44 shrink-0" /> : null;
  return (
    <span className={inline ? "w-44 shrink-0 truncate text-primary/90" : "text-[11px] text-primary/90"} title="Runs only while DLWAY is open in this browser tab">
      Runs {text}
    </span>
  );
}

const DRIFT_NOTE = "A model or workflow this pipeline uses has changed since it was published. Publish & Run picks up the new version.";

function PipelineCard({ definition, run, drifted, onOpen, onChanged }: { definition: PipelineDefinition; run: PipelineRun | undefined; drifted: boolean; onOpen: () => void; onChanged: () => void }) {
  return (
    <div className="relative">
      <div className="absolute right-2 top-2 z-10">
        <PipelineActions definition={definition} onChanged={onChanged} />
      </div>
      <PipelineCardBody definition={definition} run={run} drifted={drifted} onOpen={onOpen} />
    </div>
  );
}

function PipelineCardBody({ definition, run, drifted, onOpen }: { definition: PipelineDefinition; run: PipelineRun | undefined; drifted: boolean; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full flex-col gap-2 rounded-[11px] border border-border bg-card/55 p-3.5 text-left transition-colors hover:border-primary/45">
      <span className="truncate text-[13.5px] font-semibold" title={definition.name}>
        {definition.name}
      </span>
      <span className="flex items-center gap-1.5 text-[11px] capitalize text-muted-foreground">
        <Dot tone={run ? STATUS_TONE[run.status] : "neutral"} glow={run?.status === "running"} />
        {statusLabel(run)}
      </span>
      <span className="text-[11px] text-muted-foreground/80">
        {PUBLISH_LABEL[definitionStatus(definition)]} · Updated {formatRelativeTime(definition.updatedAt)}
      </span>
      <ScheduleNote definition={definition} />
      {definition.description && <span className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">{definition.description}</span>}
      {definition.tags && definition.tags.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {definition.tags.map((tag) => (
            <span key={tag} className="rounded bg-foreground/[0.07] px-1.5 py-px text-[10px] text-muted-foreground">
              {tag}
            </span>
          ))}
        </span>
      )}
      {drifted && (
        <span className="flex items-center gap-1 text-[11px] text-hub-warn" title={DRIFT_NOTE}>
          <AlertTriangle className="h-3 w-3" /> Its model or workflow changed since publishing
        </span>
      )}
    </button>
  );
}

function PipelineRow({ definition, run, drifted, onOpen, onChanged }: { definition: PipelineDefinition; run: PipelineRun | undefined; drifted: boolean; onOpen: () => void; onChanged: () => void }) {
  return (
    <div className="flex items-center border-b border-border/55 last:border-b-0 hover:bg-foreground/[0.03]">
      <PipelineRowBody definition={definition} run={run} drifted={drifted} onOpen={onOpen} />
      <div className="shrink-0 px-2">
        <PipelineActions definition={definition} onChanged={onChanged} />
      </div>
    </div>
  );
}

function PipelineRowBody({ definition, run, drifted, onOpen }: { definition: PipelineDefinition; run: PipelineRun | undefined; drifted: boolean; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left text-[12.5px]">
      <span className="min-w-0 flex-1 truncate font-semibold" title={definition.name}>
        {definition.name}
      </span>
      <span className="flex w-36 shrink-0 items-center gap-1 text-muted-foreground/80">
        {PUBLISH_LABEL[definitionStatus(definition)]}
        {drifted && <AlertTriangle className="h-3 w-3 shrink-0 text-hub-warn" aria-label="Its model or workflow changed since publishing" />}
      </span>
      <ScheduleNote definition={definition} inline />
      <span className="flex w-28 shrink-0 items-center gap-1.5 capitalize text-muted-foreground">
        <Dot tone={run ? STATUS_TONE[run.status] : "neutral"} glow={run?.status === "running"} />
        {statusLabel(run)}
      </span>
      <span className="w-24 shrink-0 text-right text-muted-foreground/80">{formatRelativeTime(definition.updatedAt)}</span>
    </button>
  );
}
