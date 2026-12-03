"use client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { CLASSIFICATION_METRIC_OPTIONS, REGRESSION_METRIC_OPTIONS, metricOptionFor, type GateOperator } from "@/lib/ml/qualityGate";
import type { BranchAdapterConfig, BranchCondition, CountOperator } from "@/lib/pipelines/adapters/branchAdapter";
import type { StopAdapterConfig } from "@/lib/pipelines/adapters/stopAdapter";
import type { PromoteModelAdapterConfig } from "@/lib/pipelines/adapters/promoteModelAdapter";

const FieldLabel = ({ children, htmlFor }: { children: string; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
  </Label>
);

type MetricCondition = Extract<BranchCondition, { kind: "metric" }>["conditions"][number];

const DEFAULTS: { [K in BranchCondition["kind"]]: Extract<BranchCondition, { kind: K }> } = {
  switch: { kind: "switch", takeThen: true },
  rowCount: { kind: "rowCount", op: ">=", value: 100 },
  metric: { kind: "metric", conditions: [{ metric: "accuracy", op: ">=", value: 0.9, against: "threshold" }] },
};

const KIND_LABELS: Record<BranchCondition["kind"], string> = {
  switch: "A yes / no switch",
  rowCount: "How many rows a dataset has",
  metric: "How good an evaluation is",
};

export function BranchForm({ config, testConnected, update }: { config: BranchAdapterConfig; testConnected: boolean; update: (config: BranchAdapterConfig) => void }) {
  const condition = config.condition;
  const set = (next: BranchCondition) => update({ ...config, condition: next });

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Sends what is connected to <em>route</em> down ONE of its two outputs. Steps that depend only on the other output are skipped (not failed). Bring the paths back together with a Merge step, or end a path with a Stop
        step.
      </p>

      <div className="space-y-1.5">
        <FieldLabel htmlFor="branch-kind">Choose the path by</FieldLabel>
        <select id="branch-kind" className={`${hubSelectClass} w-full`} value={condition.kind} onChange={(e) => set(DEFAULTS[e.target.value as BranchCondition["kind"]])}>
          {(Object.keys(KIND_LABELS) as BranchCondition["kind"][]).map((kind) => (
            <option key={kind} value={kind}>
              {KIND_LABELS[kind]}
            </option>
          ))}
        </select>
      </div>

      {condition.kind === "switch" && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="branch-switch">Take the</FieldLabel>
          <select id="branch-switch" className={`${hubSelectClass} w-full`} value={condition.takeThen ? "then" : "else"} onChange={(e) => set({ kind: "switch", takeThen: e.target.value === "then" })}>
            <option value="then">then path</option>
            <option value="else">else path</option>
          </select>
          <p className="text-[10px] text-muted-foreground">To let each run decide, bind this setting to a yes / no pipeline parameter under &ldquo;Parameters&rdquo; below.</p>
        </div>
      )}

      {condition.kind === "rowCount" && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="branch-count-op">Take the then path when the dataset has</FieldLabel>
          <div className="flex items-center gap-1.5">
            <select
              id="branch-count-op"
              aria-label="Row count comparison"
              className={`${hubSelectClass} w-36`}
              value={condition.op}
              onChange={(e) => set({ ...condition, op: e.target.value as CountOperator })}
            >
              <option value=">=">at least</option>
              <option value=">">more than</option>
              <option value="<=">at most</option>
              <option value="<">fewer than</option>
              <option value="==">exactly</option>
              <option value="!=">anything but</option>
            </select>
            <Input
              aria-label="Row count"
              type="number"
              min={0}
              step={1}
              value={Number.isFinite(condition.value) ? condition.value : ""}
              onChange={(e) => set({ ...condition, value: Math.max(0, Math.round(Number(e.target.value))) })}
              className="h-8 w-28 text-xs"
            />
            <span className="text-xs text-muted-foreground">rows</span>
          </div>
        </div>
      )}

      {condition.kind === "metric" && (
        <div className="space-y-2">
          <p className="text-[11px] text-muted-foreground">Take the then path when every condition holds. A metric that is missing counts as not met.</p>
          {condition.conditions.map((c, index) => {
            const option = metricOptionFor(c.metric);
            const setOne = (patch: Partial<MetricCondition>) => set({ kind: "metric", conditions: condition.conditions.map((x, i) => (i === index ? { ...x, ...patch } : x)) });
            return (
              <div key={index} className="space-y-1.5 rounded-md border border-border bg-card/55 p-2">
                <div className="flex items-center gap-1.5">
                  <select aria-label={`Metric ${index + 1}`} className={`${hubSelectClass} min-w-0 flex-1`} value={c.metric} onChange={(e) => setOne({ metric: e.target.value })}>
                    <optgroup label="Classification">
                      {CLASSIFICATION_METRIC_OPTIONS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Regression">
                      {REGRESSION_METRIC_OPTIONS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                  {condition.conditions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => set({ kind: "metric", conditions: condition.conditions.filter((_, i) => i !== index) })}
                      className="rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-destructive"
                      aria-label={`Remove condition ${index + 1}`}
                    >
                      Remove
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <select aria-label={`Operator ${index + 1}`} className={`${hubSelectClass} w-16`} value={c.op} onChange={(e) => setOne({ op: e.target.value as GateOperator })}>
                    <option value=">=">≥</option>
                    <option value=">">&gt;</option>
                    <option value="<=">≤</option>
                    <option value="<">&lt;</option>
                  </select>
                  <Input aria-label={`Value ${index + 1}`} type="number" step="any" value={Number.isFinite(c.value) ? c.value : ""} onChange={(e) => setOne({ value: Number(e.target.value) })} className="h-8 w-24 text-xs" />
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {option ? `${option.label}: ${option.better} is better.` : "Unknown metric."}
                  {option?.fraction ? " Enter a fraction, 0.9 means 90%." : ""}
                </p>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => set({ kind: "metric", conditions: [...condition.conditions, { metric: "accuracy", op: ">=", value: 0.9, against: "threshold" }] })}
            className="rounded-md border border-dashed border-border px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted/50"
          >
            Add a condition
          </button>
        </div>
      )}

      {condition.kind !== "switch" && (
        <p className="text-[10px] text-muted-foreground">
          {testConnected
            ? `The ${condition.kind === "rowCount" ? "dataset" : "evaluation"} connected to “test” is what gets checked; the value on “route” is what continues.`
            : `Nothing is connected to “test”, so the value on “route” is what gets checked. It must be ${condition.kind === "rowCount" ? "a dataset" : "an evaluation"}. To route something else (a model, say) connect the ${condition.kind === "rowCount" ? "dataset" : "evaluation"} to “test”.`}
        </p>
      )}
    </>
  );
}

export function StopForm({ config, update }: { config: StopAdapterConfig; update: (config: StopAdapterConfig) => void }) {
  return (
    <>
      <p className="text-xs text-muted-foreground">
        When the run reaches this step it ends here: steps that have not started are skipped. Put it on one path of a Branch so it only stops the run when that path is taken.
      </p>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="stop-outcome">End the run as</FieldLabel>
        <select id="stop-outcome" className={`${hubSelectClass} w-full`} value={config.outcome} onChange={(e) => update({ ...config, outcome: e.target.value as StopAdapterConfig["outcome"] })}>
          <option value="succeeded">Succeeded, nothing more to do</option>
          <option value="failed">Failed, something is wrong</option>
        </select>
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="stop-message">Message</FieldLabel>
        <Input id="stop-message" value={config.message} onChange={(e) => update({ ...config, message: e.target.value })} placeholder="Why the run stops here" className="h-8 text-xs" maxLength={300} />
        {config.message.trim() === "" && <p className="text-[11px] text-destructive">Say why the run stops here.</p>}
      </div>
    </>
  );
}

export function PromoteModelForm({ config, update }: { config: PromoteModelAdapterConfig; update: (config: PromoteModelAdapterConfig) => void }) {
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Connect the model that was judged and the quality gate&apos;s <em>decision</em>. When the gate approves, this model becomes the champion of the slot below and the champion before it is retired; when it rejects, this step is
        withheld, the champion stays, and the run ends as &ldquo;gated&rdquo;. To judge a challenger against the champion, connect the champion&apos;s evaluation to the gate&apos;s baseline.
      </p>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="promote-slot">What the model is used for</FieldLabel>
        <Input id="promote-slot" value={config.slot} onChange={(e) => update({ ...config, slot: e.target.value })} placeholder="churn" className="h-8 text-xs" maxLength={100} />
        {config.slot.trim() === "" && <p className="text-[11px] text-destructive">Name what the model is used for. There is one champion for each name.</p>}
      </div>
    </>
  );
}
