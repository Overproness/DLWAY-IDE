// dashboard/ReferenceMarksEditor.tsx
// Tableau/Power BI-style reference line/band editor for the MarksPanel — add a constant/average/median/min/max/percentile line (with a "{value}" label template),
// a shaded band between two computed stats or a distribution band (mean ± standard deviations, a confidence interval, a pair of percentiles), a box-plot overlay,
// and on a scatter a vertical line or a quadrant.
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Plus, X } from "lucide-react";
import type { BandMode, ReferenceLineSpec, ReferenceStatType } from "./chartGenerators/shared/referenceLines";
import type { DashboardParameter } from "./types";

interface ReferenceMarksEditorProps {
  marks: ReferenceLineSpec[];
  onChange: (marks: ReferenceLineSpec[]) => void;
  /** A scatter has an X axis too: lines can be vertical, and a quadrant can cut it in four. */
  scatter?: boolean;
  /** The dashboard's parameters: the value of a constant line can come from a number parameter. */
  parameters?: DashboardParameter[];
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `ref-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const STAT_OPTIONS: ReferenceStatType[] = ["average", "median", "min", "max", "percentile", "constant"];
const BAND_MODES: { id: BandMode; label: string }[] = [
  { id: "stat", label: "Between two statistics" },
  { id: "stdev", label: "Mean ± standard deviations" },
  { id: "ci", label: "Confidence interval of the mean" },
  { id: "quantile", label: "Between two percentiles" },
];

const selectClass = "h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-1";
const title = (s: string) => s[0].toUpperCase() + s.slice(1);

/** A statistic picker with the number it needs (a constant's value, a percentile's rank). */
function StatPicker({ label, type, value, percentile, onChange }: { label: string; type: ReferenceStatType; value?: number; percentile?: number; onChange: (patch: { type?: ReferenceStatType; value?: number; percentile?: number }) => void }) {
  return (
    <div className="space-y-1">
      <select className={selectClass} aria-label={label} value={type} onChange={(e) => onChange({ type: e.target.value as ReferenceStatType })}>
        {STAT_OPTIONS.map((s) => (
          <option key={s} value={s}>{label ? `${label}: ` : ""}{title(s)}</option>
        ))}
      </select>
      {type === "constant" && <Input className="h-7 text-xs" type="number" placeholder="Value" value={value ?? ""} onChange={(e) => onChange({ value: Number(e.target.value) })} />}
      {type === "percentile" && <Input className="h-7 text-xs" type="number" min={0} max={100} placeholder="Percentile (0–100)" value={percentile ?? ""} onChange={(e) => onChange({ percentile: Number(e.target.value) })} />}
    </div>
  );
}

function MarkEditor({ spec, onSave, scatter, parameters = [] }: { spec: ReferenceLineSpec; onSave: (s: ReferenceLineSpec) => void; scatter?: boolean; parameters?: DashboardParameter[] }) {
  const numberParameters = parameters.filter((p) => p.kind === "number");
  const [local, setLocal] = useState(spec);
  const set = (patch: Partial<ReferenceLineSpec>) => {
    const next = { ...local, ...patch };
    setLocal(next);
    onSave(next);
  };
  const kinds: { id: ReferenceLineSpec["kind"]; label: string }[] = [
    { id: "line", label: "Line" },
    { id: "band", label: "Band" },
    { id: "box", label: "Box" },
    ...(scatter ? [{ id: "quadrant" as const, label: "Quadrant" }] : []),
  ];
  const mode = local.bandMode ?? "stat";
  return (
    <div className="space-y-2 w-56">
      <div className="flex gap-1">
        {kinds.map((k) => (
          <Button key={k.id} size="sm" variant={local.kind === k.id ? "default" : "outline"} className="h-6 text-[10px] flex-1 px-1" onClick={() => set({ kind: k.id })}>
            {k.label}
          </Button>
        ))}
      </div>

      {local.kind === "line" && (
        <>
          {scatter && (
            <select className={selectClass} aria-label="Axis" value={local.axis ?? "y"} onChange={(e) => set({ axis: e.target.value as "x" | "y" })}>
              <option value="y">Horizontal line (on Y)</option>
              <option value="x">Vertical line (on X)</option>
            </select>
          )}
          <StatPicker label="" type={local.type ?? "average"} value={local.value} percentile={local.percentile} onChange={set} />
          {(local.type ?? "average") === "constant" && numberParameters.length > 0 && (
            <select className={selectClass} aria-label="Value from a parameter" value={local.valueParam ?? ""} onChange={(e) => set({ valueParam: e.target.value || undefined })}>
              <option value="">The value typed above</option>
              {numberParameters.map((p) => (
                <option key={p.id} value={p.id}>The parameter {p.name}</option>
              ))}
            </select>
          )}
          <Input className="h-7 text-xs" placeholder='Label, e.g. "Avg: {value}"' value={local.label ?? ""} onChange={(e) => set({ label: e.target.value })} />
        </>
      )}

      {local.kind === "band" && (
        <>
          <select className={selectClass} aria-label="Band" value={mode} onChange={(e) => set({ bandMode: e.target.value as BandMode })}>
            {BAND_MODES.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </select>
          {mode === "stat" && (
            <div className="grid grid-cols-2 gap-1.5">
              <StatPicker label="From" type={local.fromType ?? "min"} value={local.fromValue} percentile={local.fromPercentile} onChange={(p) => set({ fromType: p.type ?? local.fromType, fromValue: p.value ?? local.fromValue, fromPercentile: p.percentile ?? local.fromPercentile })} />
              <StatPicker label="To" type={local.toType ?? "average"} value={local.toValue} percentile={local.toPercentile} onChange={(p) => set({ toType: p.type ?? local.toType, toValue: p.value ?? local.toValue, toPercentile: p.percentile ?? local.toPercentile })} />
            </div>
          )}
          {mode === "stdev" && <Input className="h-7 text-xs" type="number" step="0.5" min={0} placeholder="Standard deviations (1)" value={local.k ?? ""} onChange={(e) => set({ k: e.target.value === "" ? undefined : Number(e.target.value) })} />}
          {mode === "ci" && <Input className="h-7 text-xs" type="number" min={50} max={99.9} placeholder="Confidence % (95)" value={local.confidence !== undefined ? local.confidence * 100 : ""} onChange={(e) => set({ confidence: e.target.value === "" ? undefined : Math.min(99.9, Math.max(50, Number(e.target.value))) / 100 })} />}
          {mode === "quantile" && (
            <div className="grid grid-cols-2 gap-1.5">
              <Input className="h-7 text-xs" type="number" min={0} max={100} placeholder="From % (25)" value={local.lowQuantile ?? ""} onChange={(e) => set({ lowQuantile: e.target.value === "" ? undefined : Number(e.target.value) })} />
              <Input className="h-7 text-xs" type="number" min={0} max={100} placeholder="To % (75)" value={local.highQuantile ?? ""} onChange={(e) => set({ highQuantile: e.target.value === "" ? undefined : Number(e.target.value) })} />
            </div>
          )}
          <Input className="h-7 text-xs" placeholder="Band label" value={local.label ?? ""} onChange={(e) => set({ label: e.target.value })} />
        </>
      )}

      {local.kind === "box" && (
        <>
          <p className="text-[9px] text-muted-foreground/70">A box plot of every mark&apos;s value, drawn at the end of the value axis: quartiles, median, whiskers and outliers.</p>
          <Input className="h-7 text-xs" placeholder="Label" value={local.label ?? ""} onChange={(e) => set({ label: e.target.value })} />
        </>
      )}

      {local.kind === "quadrant" && (
        <>
          <StatPicker label="X" type={local.xType ?? "average"} value={local.xValue} percentile={local.xPercentile} onChange={(p) => set({ xType: p.type ?? local.xType, xValue: p.value ?? local.xValue, xPercentile: p.percentile ?? local.xPercentile })} />
          <StatPicker label="Y" type={local.yType ?? "average"} value={local.yValue} percentile={local.yPercentile} onChange={(p) => set({ yType: p.type ?? local.yType, yValue: p.value ?? local.yValue, yPercentile: p.percentile ?? local.yPercentile })} />
          <div className="grid grid-cols-2 gap-1.5">
            {["Top left", "Top right", "Bottom left", "Bottom right"].map((placeholder, i) => (
              <Input
                key={placeholder}
                className="h-7 text-xs"
                placeholder={placeholder}
                value={local.quadrantLabels?.[i] === placeholder ? "" : (local.quadrantLabels?.[i] ?? "")}
                onChange={(e) => {
                  const labels = (local.quadrantLabels ?? ["Top left", "Top right", "Bottom left", "Bottom right"]).slice() as [string, string, string, string];
                  labels[i] = e.target.value || placeholder;
                  set({ quadrantLabels: labels });
                }}
              />
            ))}
          </div>
        </>
      )}

      <Input className="h-7 text-xs font-mono" placeholder="#hex color (optional)" value={local.color ?? ""} onChange={(e) => set({ color: e.target.value || undefined })} />
    </div>
  );
}

/** What the badge in the list says about a mark. */
export function markSummary(m: ReferenceLineSpec): string {
  if (m.kind === "band") {
    const mode = m.bandMode ?? "stat";
    if (mode === "stdev") return `Band mean ± ${m.k ?? 1}σ`;
    if (mode === "ci") return `Band ${Math.round((m.confidence ?? 0.95) * 100)}% CI`;
    if (mode === "quantile") return `Band ${m.lowQuantile ?? 25}–${m.highQuantile ?? 75}th percentile`;
    return `Band ${m.fromType ?? "min"}→${m.toType ?? "average"}`;
  }
  if (m.kind === "box") return "Box plot";
  if (m.kind === "quadrant") return `Quadrant at ${m.xType ?? "average"} / ${m.yType ?? "average"}`;
  const stat = m.type === "percentile" ? `${m.percentile ?? 50}th percentile` : (m.type ?? "average");
  return `${m.axis === "x" ? "X line" : "Line"} ${stat}`;
}

export function ReferenceMarksEditor({ marks, onChange, scatter, parameters }: ReferenceMarksEditorProps) {
  const [openId, setOpenId] = useState<string | null>(null);

  const update = (id: string, updater: (s: ReferenceLineSpec) => ReferenceLineSpec) => {
    onChange(marks.map((m) => (m.id === id ? updater(m) : m)));
  };

  return (
    <div className="space-y-1.5">
      {marks.map((m) => (
        <Popover key={m.id} open={openId === m.id} onOpenChange={(o) => setOpenId(o ? m.id : null)}>
          <PopoverTrigger asChild>
            <Badge variant="outline" className="text-[10px] h-6 gap-1 cursor-pointer bg-accent/10 border-accent/30 text-accent w-full justify-start">
              {markSummary(m)}
              <X
                className="h-2.5 w-2.5 ml-auto cursor-pointer hover:text-destructive transition-colors"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(marks.filter((x) => x.id !== m.id));
                }}
              />
            </Badge>
          </PopoverTrigger>
          <PopoverContent className="p-2" align="start">
            <MarkEditor spec={m} scatter={scatter} parameters={parameters} onSave={(s) => update(m.id, () => s)} />
          </PopoverContent>
        </Popover>
      ))}
      <Button
        size="sm"
        variant="outline"
        className="h-6 text-[10px] w-full gap-1"
        onClick={() => onChange([...marks, { id: newId(), kind: "line", type: "average", label: "{value}" }])}
      >
        <Plus className="h-3 w-3" /> Add reference line
      </Button>
    </div>
  );
}
