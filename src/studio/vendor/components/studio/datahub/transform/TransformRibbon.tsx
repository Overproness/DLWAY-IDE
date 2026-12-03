"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useSearchReveal } from "../../search/useSearchReveal";
import { BarChart3, ChevronDown, ChevronUp, Eye, Minus, Pin, Plus, RefreshCw, ScanSearch, WandSparkles, Wrench, type LucideIcon } from "lucide-react";
import { dataHubLabel, getDataHubRibbon } from "@/lib/ml/preprocessing/surfaces";
import { defaultParams } from "@/lib/ml/preprocessing/registry";
import type { Transform } from "@/lib/ml/preprocessing/types";
import { mergeRibbonCommands, resolveRibbon } from "@/lib/dataHub/transform/ribbonLayout";
import type { PresetIcon } from "@/lib/dataHub/transform/ribbonPresets";
import { PRESET_ICONS, TRANSFORM_ICONS } from "./ribbonIcons";
import { clampFrozen, type ViewOptions } from "@/lib/dataHub/transform/viewOptions";
import { cn } from "@/lib/utils";

// Artboard 11a's ribbon, laid out the way Power Query's editor is: tabs along the top, and under the
// open tab its commands in captioned groups: large icon buttons for the tools used most, and small
// icon-and-name buttons (three to a column, as Word draws its font controls) for the ones used less. The right-hand slot (the window
// puts "✨ Suggest cleanup" there) sits on the tab row. Which command lives on which tab is
// lib/dataHub/transform/ribbonLayout.ts. Only the wrangling transforms getDataHubRibbon() allows on
// this surface appear — the design's "ml" group (impute/encode/scale with fit-on-train) belongs to
// PrepFlow, not DataHub.

/** A command on the ribbon that is not a tool: it does something to the window, such as running the preview again. */
export interface RibbonCommand {
  id: string;
  label: string;
  hint: string;
  icon: "refresh" | "detect" | "examples" | PresetIcon;
  /** Drawn as a small button, for what is used now and then. */
  small?: boolean;
  disabled?: boolean;
  onRun: () => void;
}
export interface RibbonCommandGroup {
  /** The tab it goes on (home, transform, add-column, analyze, time-series, text-and-map, quality). */
  tabId: string;
  caption: string;
  commands: RibbonCommand[];
}
const COMMAND_ICONS: Record<RibbonCommand["icon"], LucideIcon> = {
  ...PRESET_ICONS,
  refresh: RefreshCw,
  detect: ScanSearch,
  examples: WandSparkles,
};

export interface RibbonView {
  options: ViewOptions;
  columnCount: number;
  onChange: (patch: Partial<ViewOptions>) => void;
}

const VIEW_TAB = "view";

/** A small ribbon button: the icon and the name on one line, for a tool used less often. */
function SmallButton({ icon: Icon, label, hint, onClick, disabled }: { icon: LucideIcon; label: string; hint: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={hint}
      className="group flex h-5 items-center gap-1.5 whitespace-nowrap rounded px-1.5 text-left text-[11px] leading-none text-foreground/85 transition-colors hover:bg-primary/10 hover:text-primary disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-foreground/85"
    >
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" strokeWidth={1.75} />
      {label}
    </button>
  );
}

/** A button that is on or off, drawn like a command. */
function ToggleCommand({ label, hint, icon: Icon, on, onToggle }: { label: string; hint: string; icon: LucideIcon; on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      title={hint}
      className={cn("group flex w-[78px] flex-col items-center gap-1 rounded-md px-1 py-1.5 transition-colors", on ? "bg-primary/12 text-primary" : "text-foreground/85 hover:bg-primary/10 hover:text-primary")}
    >
      <Icon className={cn("h-[18px] w-[18px] transition-colors", on ? "text-primary" : "text-muted-foreground group-hover:text-primary")} strokeWidth={1.75} />
      <span className="line-clamp-2 min-h-[2.1em] text-center text-[11px] leading-[1.05rem]">{label}</span>
    </button>
  );
}

/** The View tab: how the grid is drawn, never what the data is. */
function ViewPanel({ view }: { view: RibbonView }) {
  const { options, columnCount, onChange } = view;
  const frozen = clampFrozen(options.frozen, columnCount);
  const room = Math.max(0, columnCount - 1);
  return (
    <>
      <div className="flex shrink-0 flex-col items-center px-1.5">
        <div className="flex flex-1 items-start gap-0.5">
          <ToggleCommand label="Column quality" hint="A bar under each column's name showing how much of it is filled, with the share of different values in its tooltip" icon={BarChart3} on={options.quality} onToggle={() => onChange({ quality: !options.quality })} />
          <ToggleCommand label="Column distribution" hint="A small chart under each column's name: the bars of a number or date column, the commonest values of a text column" icon={BarChart3} on={options.distribution} onToggle={() => onChange({ distribution: !options.distribution })} />
          <ToggleCommand label="Show whitespace" hint="Draw spaces at the start or end of a cell, double spaces, tabs and line breaks as marks (·  →  ↵), to see why two values that look alike are not" icon={Eye} on={options.whitespace} onToggle={() => onChange({ whitespace: !options.whitespace })} />
        </div>
        <span className="mt-0.5 whitespace-nowrap font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/70">Show</span>
      </div>
      <div className="flex shrink-0 flex-col items-center border-l border-border/70 px-3">
        <div className="flex flex-1 flex-col items-center justify-center gap-1">
          <Pin className="h-[18px] w-[18px] text-muted-foreground" strokeWidth={1.75} />
          <div className="flex items-center gap-1" role="group" aria-label="Freeze columns">
            <button type="button" aria-label="Freeze one column fewer" disabled={frozen === 0} onClick={() => onChange({ frozen: frozen - 1 })} className="grid h-5 w-5 place-items-center rounded border border-border/70 text-muted-foreground hover:bg-foreground/[0.06] disabled:opacity-40">
              <Minus className="h-3 w-3" />
            </button>
            <span className="min-w-[4.5rem] text-center text-[11px] tabular-nums" aria-live="polite">
              {frozen === 0 ? "None frozen" : `${frozen} column${frozen === 1 ? "" : "s"}`}
            </span>
            <button type="button" aria-label="Freeze one more column" disabled={frozen >= room} onClick={() => onChange({ frozen: frozen + 1 })} className="grid h-5 w-5 place-items-center rounded border border-border/70 text-muted-foreground hover:bg-foreground/[0.06] disabled:opacity-40">
              <Plus className="h-3 w-3" />
            </button>
          </div>
        </div>
        <span className="mt-0.5 whitespace-nowrap font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/70">Freeze columns</span>
      </div>
    </>
  );
}

export function TransformRibbon({ onAddStep, right, view, commands }: { onAddStep: (transformId: string, params: Record<string, unknown>) => void; right?: ReactNode; view?: RibbonView; commands?: RibbonCommandGroup[] }) {
  const commandTabs = useMemo(() => resolveRibbon<Transform>(Object.values(getDataHubRibbon()).flat()), []);
  const tabs = useMemo(() => [...commandTabs, ...(view ? [{ id: VIEW_TAB, label: "View", groups: [] as (typeof commandTabs)[number]["groups"] }] : [])], [commandTabs, view]);
  const [activeTab, setActiveTab] = useState(tabs[0]?.id ?? "home");
  const [collapsed, setCollapsed] = useState(false);
  const current = tabs.find((tab) => tab.id === activeTab) ?? tabs[0];
  useSearchReveal("data", destination => {
    if (destination.surface !== "transform") return false;
    const tab = destination.section ? tabs.find(tab => tab.id === destination.section)
      : tabs.find(tab => tab.groups.some(group => [...group.items, ...group.compactItems].some(tool => tool.id === destination.toolId)));
    if (tab) setActiveTab(tab.id);
    setCollapsed(false);
    return true;
  });

  return (
    <div className="shrink-0 border-b border-border/70 bg-foreground/[0.02]">
      <div className="flex items-center gap-1 px-3 pt-1.5" role="tablist" aria-label="Transform commands">
        {tabs.map((tab) => {
          const selected = tab.id === current?.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => {
                // Choosing the open tab again folds the ribbon away, as in Office; any other tab opens it.
                setCollapsed(selected && !collapsed);
                setActiveTab(tab.id);
              }}
              className={cn(
                "relative rounded-t-md px-3 py-1.5 text-xs font-medium transition-colors",
                selected ? "text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
              {selected && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary" />}
            </button>
          );
        })}
        <span className="flex-1" />
        {right}
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? "Expand the ribbon" : "Collapse the ribbon"}
          title={collapsed ? "Expand the ribbon" : "Collapse the ribbon"}
          className="ml-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
        >
          {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
        </button>
      </div>

      {!collapsed && current && current.id === VIEW_TAB && view && (
        <div role="tabpanel" aria-label="View" className="flex items-stretch gap-0 overflow-x-auto border-t border-border/70 bg-background/40 px-2 py-1.5">
          <ViewPanel view={view} />
        </div>
      )}
      {!collapsed && current && current.id !== VIEW_TAB && (
        <div role="tabpanel" className="flex items-stretch gap-0 overflow-x-auto border-t border-border/70 bg-background/40 px-2 py-1.5">
          {mergeRibbonCommands(current.groups, (commands ?? []).filter((c) => c.tabId === current.id)).map((group, i) => (
            <div key={group.caption} className={cn("flex shrink-0 flex-col items-center px-1.5", i > 0 && "border-l border-border/70")}>
              <div className="flex flex-1 items-start gap-0.5">
                {group.items.map((t) => {
                  const Icon = TRANSFORM_ICONS[t.id] ?? Wrench;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onAddStep(t.id, defaultParams(t.id))}
                      title={t.description ? `${t.name}: ${t.description}` : t.name}
                      className="group flex w-[68px] flex-col items-center gap-1 rounded-md px-1 py-1.5 text-foreground/85 transition-colors hover:bg-primary/10 hover:text-primary"
                    >
                      <Icon className="h-[18px] w-[18px] text-muted-foreground transition-colors group-hover:text-primary" strokeWidth={1.75} />
                      <span className="line-clamp-2 min-h-[2.1em] text-center text-[11px] leading-[1.05rem]">{dataHubLabel(t)}</span>
                    </button>
                  );
                })}
                {group.commands.map((command) => {
                  const CommandIcon = COMMAND_ICONS[command.icon];
                  return (
                    <button
                      key={command.id}
                      type="button"
                      disabled={command.disabled}
                      onClick={command.onRun}
                      title={command.hint}
                      className="group flex w-[68px] flex-col items-center gap-1 rounded-md px-1 py-1.5 text-foreground/85 transition-colors hover:bg-primary/10 hover:text-primary disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-foreground/85"
                    >
                      <CommandIcon className="h-[18px] w-[18px] text-muted-foreground transition-colors group-hover:text-primary" strokeWidth={1.75} />
                      <span className="line-clamp-2 min-h-[2.1em] text-center text-[11px] leading-[1.05rem]">{command.label}</span>
                    </button>
                  );
                })}
                {group.compactItems.length + group.compactCommands.length > 0 && (
                  // The tools used now and then: an icon and a name on one line, three to a column, as Word draws its font controls.
                  <div className="grid h-[64px] grid-flow-col grid-rows-3 content-start items-center gap-x-1 gap-y-0.5 pl-0.5" data-ribbon-compact>
                    {group.compactItems.map((t) => {
                      const Icon = TRANSFORM_ICONS[t.id] ?? Wrench;
                      return (
                        <SmallButton key={t.id} icon={Icon} label={dataHubLabel(t)} hint={t.description ? `${t.name}: ${t.description}` : t.name} onClick={() => onAddStep(t.id, defaultParams(t.id))} />
                      );
                    })}
                    {group.compactCommands.map((command) => (
                      <SmallButton key={command.id} icon={COMMAND_ICONS[command.icon]} label={command.label} hint={command.hint} disabled={command.disabled} onClick={command.onRun} />
                    ))}
                  </div>
                )}
              </div>
              <span className="mt-0.5 whitespace-nowrap font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/70">{group.caption}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
