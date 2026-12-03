// governance/GovernancePopover.tsx
// The chips that say what an asset is — its sensitivity label, whether it is promoted or certified, how many warnings it carries — and the popover where its owner changes them: set the label and
// the owner, promote it, ask for certification or (as a certifier) decide a request, withdraw an endorsement, set and clear warnings, and read the history.
import { useState } from "react";
import { BadgeCheck, ShieldAlert, Tag, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "../dashboard/toolbar/ToolButton";
import { addWarning, clearWarning, decideCertification, endorsementStatus, promote, requestCertification, retractEndorsement, setLabel, setMask, setOwner, setPrivacy, warningsOf, type WarningKind } from "@/lib/governance/assets";
import { describeRule as describeMask, MASKS, type MaskKind } from "@/lib/governance/masking";
import { classifyColumns, DEFAULT_PII_POLICY, PII_CLASSES, planPolicy, type PiiFinding } from "@/lib/governance/classify";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { erasureStep, planErasure, retentionStep } from "@/lib/governance/erasure";
import { SENSITIVITY_LEVELS, isSensitive } from "@/lib/governance/labels";
import { PRIVACY_INFO, PRIVACY_LEVELS, DEFAULT_PRIVACY } from "@/lib/governance/privacy";
import { useGovernance } from "./useGovernance";

const newId = (): string => globalThis.crypto.randomUUID();

export function GovernanceChips({ assetId, compact = false }: { assetId: string | null | undefined; compact?: boolean }) {
  const { governance, asset } = useGovernance(assetId);
  if (!assetId) return null;
  const status = endorsementStatus(governance, asset?.updatedAt ?? 0);
  const shown = warningsOf(governance, asset ?? undefined, governance.label);
  return (
    <span className="inline-flex items-center gap-1 text-[10px]" data-testid="governance-chips">
      {governance.label && (
        <span className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium ${isSensitive(governance.label) ? "bg-red-500/15 text-red-600" : "bg-muted text-muted-foreground"}`} title={`Sensitivity: ${governance.label}`}>
          <Tag className="h-2.5 w-2.5" /> {compact ? governance.label[0] : governance.label}
        </span>
      )}
      {governance.privacy && governance.privacy !== DEFAULT_PRIVACY && (
        <span className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium ${governance.privacy === "private" ? "bg-violet-500/15 text-violet-700" : "bg-muted text-muted-foreground"}`} title={PRIVACY_INFO[governance.privacy].description}>
          {compact ? PRIVACY_INFO[governance.privacy].label[0] : PRIVACY_INFO[governance.privacy].label}
        </span>
      )}
      {status !== "none" && (
        <span className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 ${status === "certified" ? "bg-green-500/15 text-green-700" : status === "certified-outdated" ? "bg-amber-500/15 text-amber-700" : "bg-blue-500/15 text-blue-700"}`} title={status === "certified-outdated" ? "Certified, but changed since: it needs certifying again" : undefined}>
          <BadgeCheck className="h-2.5 w-2.5" /> {status === "certified" ? "Certified" : status === "certified-outdated" ? "Certified (outdated)" : "Promoted"}
        </span>
      )}
      {shown.length > 0 && (
        <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-700" title={shown.map((w) => `${w.kind}: ${w.note}`).join("\n")}>
          <TriangleAlert className="h-2.5 w-2.5" /> {shown.length}
        </span>
      )}
    </span>
  );
}

export function GovernancePopover({ assetId, name, columns = [], frame, onErase, toolbar = false }: { assetId: string | null | undefined; name: string; /** Drawn as a button of the dashboard's toolbar. */ toolbar?: boolean; columns?: string[]; frame?: DataFrame; onErase?: (step: { transformId: string; params: Record<string, unknown> }, summary: string) => void }) {
  const { governance, asset, certifiers, me, update } = useGovernance(assetId);
  const [kind, setKind] = useState<WarningKind>("custom");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [owner, setOwnerText] = useState<string | null>(null);
  const [maskColumn, setMaskColumn] = useState("");
  const [maskKind, setMaskKind] = useState<MaskKind>("email");
  const [maskRoles, setMaskRoles] = useState("");
  const [found, setFound] = useState<PiiFinding[] | null>(null);
  if (!assetId || !asset) return null;
  const status = endorsementStatus(governance, asset.updatedAt);
  const guard = (run: () => void) => {
    try {
      run();
      setMessage(null);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  const canDecide = governance.request?.status === "pending" && governance.request.by.toLowerCase() !== me.toLowerCase() && (certifiers.length === 0 || certifiers.some((c) => c.toLowerCase() === me.toLowerCase()));
  return (
    <Popover>
      <PopoverTrigger asChild>
        {toolbar ? (
          <ToolButton icon={ShieldAlert} label="Governance" hint="Label, owner, endorsement, masks and retention" />
        ) : (
          <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[10px]" aria-label={`Governance of ${name}`}>
            <ShieldAlert className="h-3 w-3" /> Governance
            <GovernanceChips assetId={assetId} compact />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent className="w-[22rem] max-h-[70vh] space-y-3 overflow-auto p-3 text-xs" align="end">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{name}</p>
        <label className="flex items-center justify-between gap-2">
          <span>Sensitivity label</span>
          <select className="h-7 rounded-md border border-border bg-background px-2 text-xs" aria-label="Sensitivity label" value={governance.label ?? ""} onChange={(e) => guard(() => update((g) => setLabel(g, e.target.value || undefined, me, Date.now())))}>
            <option value="">None</option>
            {SENSITIVITY_LEVELS.map((l) => <option key={l}>{l}</option>)}
          </select>
        </label>
        <label className="flex items-center justify-between gap-2" title={PRIVACY_INFO[governance.privacy ?? DEFAULT_PRIVACY].description}>
          <span>Privacy level</span>
          <select className="h-7 rounded-md border border-border bg-background px-2 text-xs" aria-label="Privacy level" value={governance.privacy ?? ""} onChange={(e) => guard(() => update((g) => setPrivacy(g, e.target.value || undefined, me, Date.now())))}>
            <option value="">{PRIVACY_INFO[DEFAULT_PRIVACY].label} (default)</option>
            {PRIVACY_LEVELS.map((l) => <option key={l} value={l}>{PRIVACY_INFO[l].label}</option>)}
          </select>
        </label>
        <label className="flex items-center justify-between gap-2">
          <span>Owner</span>
          <Input className="h-7 w-40 text-xs" aria-label="Owner" value={owner ?? governance.owner ?? ""} onChange={(e) => setOwnerText(e.target.value)} onBlur={() => owner !== null && guard(() => { update((g) => setOwner(g, owner, me, Date.now())); setOwnerText(null); })} />
        </label>
        <section className="space-y-1.5 border-t border-border/60 pt-2">
          <p className="font-semibold">Endorsement: {status === "none" ? "none" : status === "certified-outdated" ? "certified, outdated" : status}</p>
          {governance.endorsement && <p className="text-muted-foreground">By {governance.endorsement.by}, {new Date(governance.endorsement.at).toLocaleDateString()}{governance.endorsement.note ? `: ${governance.endorsement.note}` : ""}</p>}
          {status === "certified-outdated" && <p className="text-amber-700">It was changed after it was certified. Ask for certification again.</p>}
          {governance.request && <p className="text-muted-foreground">{governance.request.status === "pending" ? `${governance.request.by} asked for certification${governance.request.note ? `: ${governance.request.note}` : ""}.` : `Rejected by ${governance.request.decidedBy}${governance.request.decisionNote ? `: ${governance.request.decisionNote}` : ""}.`}</p>}
          <div className="flex flex-wrap gap-1">
            {status !== "certified" && governance.endorsement?.level !== "promoted" && <Button size="sm" variant="secondary" className="h-6 px-2 text-[10px]" onClick={() => guard(() => update((g) => promote(g, me, Date.now())))}>Promote</Button>}
            {status !== "certified" && governance.request?.status !== "pending" && <Button size="sm" variant="secondary" className="h-6 px-2 text-[10px]" onClick={() => guard(() => update((g) => requestCertification(g, me, Date.now())))}>Ask for certification</Button>}
            {canDecide && (
              <>
                <Button size="sm" className="h-6 px-2 text-[10px]" onClick={() => guard(() => update((g) => decideCertification(g, me, true, Date.now(), { certifiers })))}>Certify</Button>
                <Button size="sm" variant="outline" className="h-6 px-2 text-[10px]" onClick={() => guard(() => update((g) => decideCertification(g, me, false, Date.now(), { certifiers }, "Not ready")))}>Reject</Button>
              </>
            )}
            {governance.endorsement && <Button size="sm" variant="ghost" className="h-6 px-2 text-[10px]" onClick={() => guard(() => update((g) => retractEndorsement(g, me, Date.now())))}>Withdraw</Button>}
          </div>
        </section>
        <section className="space-y-1.5 border-t border-border/60 pt-2">
          <p className="font-semibold">Warnings shown on dashboards that use this</p>
          {(governance.warnings ?? []).map((w) => (
            <div key={w.id} className="flex items-start justify-between gap-2 rounded bg-amber-500/10 p-1.5">
              <span><b>{w.kind}</b>: {w.note} <span className="text-muted-foreground">({w.setBy})</span></span>
              <button className="text-muted-foreground hover:text-destructive" aria-label={`Clear the ${w.kind} warning`} onClick={() => guard(() => update((g) => clearWarning(g, w.id, me, Date.now())))}>×</button>
            </div>
          ))}
          <div className="flex gap-1">
            <select className="h-7 rounded-md border border-border bg-background px-1 text-xs" aria-label="Kind of warning" value={kind} onChange={(e) => setKind(e.target.value as WarningKind)}>
              <option value="custom">Note</option><option value="deprecated">Deprecated</option><option value="stale">Stale</option><option value="sensitive">Sensitive</option>
            </select>
            <Input className="h-7 text-xs" aria-label="Warning text" placeholder="Why" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button size="sm" className="h-7 px-2 text-[10px]" onClick={() => guard(() => { update((g) => addWarning(g, { kind, note, by: me, at: Date.now(), id: newId() })); setNote(""); })}>Add</Button>
          </div>
        </section>
        {frame && (
          <section className="space-y-1.5 border-t border-border/60 pt-2">
            <div className="flex items-center justify-between">
              <p className="font-semibold">Personal data</p>
              <Button size="sm" variant="secondary" className="h-6 px-2 text-[10px]" onClick={() => setFound(classifyColumns(frame))}>Find personal data</Button>
            </div>
            {found && found.length === 0 && <p className="text-muted-foreground">No column looks like personal data.</p>}
            {found && found.length > 0 && (
              <>
                <ul className="space-y-0.5">
                  {found.map((f) => <li key={f.column}><b>{f.column}</b>: {PII_CLASSES.find((c) => c.id === f.class)?.label.toLowerCase()} <span className="text-muted-foreground">({f.confidence}; {f.reason})</span></li>)}
                </ul>
                {(() => {
                  const plan = planPolicy(found, DEFAULT_PII_POLICY, { label: governance.label, masks: governance.masks });
                  return (
                    <>
                      {plan.problems.map((p) => <p key={p} className="text-amber-700">{p}</p>)}
                      {plan.problems.length === 0 && <p className="text-green-700">The table follows the policy.</p>}
                      {(plan.masks.length > 0 || !plan.labelOk) && (
                        <Button size="sm" className="h-6 px-2 text-[10px]" onClick={() => guard(() => update((g) => {
                          let next = g;
                          for (const m of plan.masks) next = setMask(next, m, me, Date.now());
                          if (!plan.labelOk && plan.requiredLabel) next = setLabel(next, plan.requiredLabel, me, Date.now());
                          return next;
                        }))}>Apply the policy</Button>
                      )}
                    </>
                  );
                })()}
              </>
            )}
          </section>
        )}
        {frame && onErase && <ErasureSection frame={frame} onApply={onErase} />}
        {columns.length > 0 && (
          <section className="space-y-1.5 border-t border-border/60 pt-2">
            <p className="font-semibold">Masks: who sees a column in full</p>
            {(governance.masks ?? []).map((m) => (
              <div key={m.column} className="flex items-start justify-between gap-2 rounded bg-muted/40 p-1.5">
                <span>{describeMask(m)}</span>
                <button className="text-muted-foreground hover:text-destructive" aria-label={`Remove the mask from ${m.column}`} onClick={() => guard(() => update((g) => setMask(g, { column: m.column, remove: true }, me, Date.now())))}>×</button>
              </div>
            ))}
            <div className="grid grid-cols-2 gap-1">
              <select className="h-7 rounded-md border border-border bg-background px-1 text-xs" aria-label="Column to mask" value={maskColumn} onChange={(e) => setMaskColumn(e.target.value)}>
                <option value="">Column…</option>
                {columns.map((c) => <option key={c}>{c}</option>)}
              </select>
              <select className="h-7 rounded-md border border-border bg-background px-1 text-xs" aria-label="Kind of mask" value={maskKind} onChange={(e) => setMaskKind(e.target.value as MaskKind)}>
                {MASKS.map((m) => <option key={m.id} value={m.id}>{m.label} ({m.example})</option>)}
              </select>
              <Input className="col-span-2 h-7 text-xs" aria-label="Roles that see it in full" placeholder="Roles that see it in full, separated by commas" value={maskRoles} onChange={(e) => setMaskRoles(e.target.value)} />
              <Button size="sm" className="col-span-2 h-7 px-2 text-[10px]" disabled={!maskColumn} onClick={() => guard(() => { update((g) => setMask(g, { column: maskColumn, mask: maskKind, seeFull: maskRoles.split(",") }, me, Date.now())); setMaskColumn(""); setMaskRoles(""); })}>Set the mask</Button>
            </div>
          </section>
        )}
        {message && <p className="text-destructive" role="alert">{message}</p>}
        {(governance.history ?? []).length > 0 && (
          <details className="border-t border-border/60 pt-2">
            <summary className="cursor-pointer font-semibold">History</summary>
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {[...(governance.history ?? [])].reverse().slice(0, 30).map((h, i) => <li key={i}>{new Date(h.at).toLocaleString()} — {h.by}: {h.what}</li>)}
            </ul>
          </details>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Erase a person: find where a value that identifies them is held in this table, and remove those rows. Retention: remove the rows older than a limit. */
export function ErasureSection({ frame, onApply, recordTo }: { frame: DataFrame; onApply: (step: { transformId: string; params: Record<string, unknown> }, summary: string) => void; recordTo?: string }) {
  const [subject, setSubject] = useState("");
  const [days, setDays] = useState("365");
  const [dateColumn, setDateColumn] = useState("");
  const plan = subject.trim() ? planErasure([{ id: "this", name: "this table", df: frame }], subject) : null;
  const dates = frame.columns.filter((c) => c.type === "datetime");
  void recordTo;
  return (
    <section className="space-y-1.5 border-t border-border/60 pt-2">
      <p className="font-semibold">Erase a person</p>
      <Input className="h-7 text-xs" aria-label="Value that identifies the person" placeholder="Their email address or customer id" value={subject} onChange={(e) => setSubject(e.target.value)} />
      {plan && (
        <>
          <p className="text-muted-foreground">{plan.totalRows === 0 ? "Nobody in this table has that value." : `${plan.totalRows} row${plan.totalRows === 1 ? "" : "s"} in ${plan.matches.map((m) => m.column).join(", ")}.`}</p>
          {plan.totalRows > 0 && (
            <Button size="sm" variant="destructive" className="h-6 px-2 text-[10px]" onClick={() => { onApply(erasureStep(plan.matches.map((m) => m.column), plan.spellings), `Removed ${plan.totalRows} row${plan.totalRows === 1 ? "" : "s"} of one person`); setSubject(""); }}>
              Remove their rows
            </Button>
          )}
        </>
      )}
      <p className="text-[10px] text-muted-foreground">Earlier versions of the table still hold the person until they are deleted in Versions.</p>
      {dates.length > 0 && (
        <div className="flex items-center gap-1">
          <span>Keep</span>
          <Input className="h-7 w-16 text-xs" aria-label="Days to keep" value={days} onChange={(e) => setDays(e.target.value)} />
          <span>days by</span>
          <select className="h-7 rounded-md border border-border bg-background px-1 text-xs" aria-label="Date column" value={dateColumn || dates[0].name} onChange={(e) => setDateColumn(e.target.value)}>
            {dates.map((c) => <option key={c.name}>{c.name}</option>)}
          </select>
          <Button size="sm" variant="outline" className="h-7 px-2 text-[10px]" onClick={() => onApply(retentionStep({ dateColumn: dateColumn || dates[0].name, keepDays: Math.max(1, Number(days) || 365) }, Date.now()), "Removed the rows older than the retention")}>Apply</Button>
        </div>
      )}
    </section>
  );
}
