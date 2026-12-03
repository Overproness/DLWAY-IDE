// lib/governance/assets.ts
// What the owners of the things in a project say about them, kept with each asset: its sensitivity label, who owns it, whether it is promoted or certified (and the request that led to it), and the
// warnings set on it (stale, deprecated, sensitive, or anything else worth saying) that show on every dashboard that uses it. Certification has two people in it — one asks, another decides — and
// goes out of date when the asset changes after it was granted. The history of every change is kept on the asset.
import { getActiveProjectId, getAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import { effectiveLabel, isSensitive, parseLabel, type SensitivityLevel } from "./labels";
import { PRIVACY_INFO, effectivePrivacy, parsePrivacy, type PrivacyLevel } from "./privacy";
import type { MaskRule } from "./masking";
import { recordActivity } from "./activity";
import { governanceNotifications, notify } from "./notifications";

export type WarningKind = "stale" | "deprecated" | "sensitive" | "custom";

export interface AssetWarning {
  id: string;
  kind: WarningKind;
  note: string;
  setBy: string;
  at: number;
}

export interface Endorsement {
  level: "promoted" | "certified";
  by: string;
  at: number;
  note?: string;
}

export interface CertificationRequest {
  by: string;
  at: number;
  note?: string;
  status: "pending" | "rejected";
  decidedBy?: string;
  decidedAt?: number;
  decisionNote?: string;
}

export interface GovernanceEvent {
  at: number;
  by: string;
  what: string;
}

export interface AssetGovernance {
  label?: SensitivityLevel;
  /** Where its data may go (lib/governance/privacy.ts). Organizational when not set. */
  privacy?: PrivacyLevel;
  owner?: string;
  endorsement?: Endorsement;
  request?: CertificationRequest;
  warnings?: AssetWarning[];
  /** Columns shown masked to anyone but the owner and the roles named on the rule (lib/governance/masking.ts). */
  masks?: MaskRule[];
  history?: GovernanceEvent[];
}

const log = (g: AssetGovernance, by: string, at: number, what: string): GovernanceEvent[] => [...(g.history ?? []), { at, by, what }].slice(-200);

export function setLabel(g: AssetGovernance, label: string | undefined, by: string, at: number): AssetGovernance {
  const parsed = label === undefined || label === "" ? undefined : parseLabel(label);
  if (label && !parsed) throw new Error(`"${label}" is not a sensitivity label. The labels are Public, Internal, Confidential and Highly confidential.`);
  const next: AssetGovernance = { ...g, history: log(g, by, at, parsed ? `Label set to ${parsed}` : "Label removed") };
  if (parsed) next.label = parsed;
  else delete next.label;
  return next;
}

export function setPrivacy(g: AssetGovernance, level: string | undefined, by: string, at: number): AssetGovernance {
  const parsed = level === undefined || level === "" ? undefined : parsePrivacy(level);
  if (level && !parsed) throw new Error(`"${level}" is not a privacy level. The levels are Public, Organizational and Private.`);
  const next: AssetGovernance = { ...g, history: log(g, by, at, parsed ? `Privacy level set to ${PRIVACY_INFO[parsed].label}` : "Privacy level removed") };
  if (parsed) next.privacy = parsed;
  else delete next.privacy;
  return next;
}

export function setOwner(g: AssetGovernance, owner: string, by: string, at: number): AssetGovernance {
  return { ...g, owner: owner.trim() || undefined, history: log(g, by, at, owner.trim() ? `Owner set to ${owner.trim()}` : "Owner removed") };
}

/** Promoted: the owner recommends it for others to use. Anyone who can edit may promote. */
export function promote(g: AssetGovernance, by: string, at: number, note?: string): AssetGovernance {
  if (g.endorsement?.level === "certified") throw new Error("This is already certified; retract the certification first to promote it instead.");
  return { ...g, endorsement: { level: "promoted", by, at, ...(note ? { note } : {}) }, history: log(g, by, at, "Promoted") };
}

/** Asks for certification: a second person, a certifier, decides. */
export function requestCertification(g: AssetGovernance, by: string, at: number, note?: string): AssetGovernance {
  if (g.endorsement?.level === "certified") throw new Error("This is already certified.");
  if (g.request?.status === "pending") throw new Error(`${g.request.by} has already asked for certification and it has not been decided.`);
  return { ...g, request: { by, at, status: "pending", ...(note ? { note } : {}) }, history: log(g, by, at, "Certification requested") };
}

export interface DecisionRules {
  /** The people who may certify; when empty, anyone except the person who asked. */
  certifiers: readonly string[];
}

/** A certifier approves or rejects a request. The person who asked cannot decide their own. */
export function decideCertification(g: AssetGovernance, approver: string, approve: boolean, at: number, rules: DecisionRules, note?: string): AssetGovernance {
  const request = g.request;
  if (!request || request.status !== "pending") throw new Error("There is no request for certification waiting to be decided.");
  if (request.by.toLowerCase() === approver.toLowerCase()) throw new Error("You asked for this certification, so someone else has to decide it.");
  if (rules.certifiers.length > 0 && !rules.certifiers.some((c) => c.toLowerCase() === approver.toLowerCase())) throw new Error(`${approver} is not one of the people who may certify: ${rules.certifiers.join(", ")}.`);
  if (approve) {
    const { request: _request, ...rest } = g;
    void _request;
    return { ...rest, endorsement: { level: "certified", by: approver, at, ...(note ? { note } : {}) }, history: log(g, approver, at, `Certified (asked by ${request.by})`) };
  }
  return { ...g, request: { ...request, status: "rejected", decidedBy: approver, decidedAt: at, ...(note ? { decisionNote: note } : {}) }, history: log(g, approver, at, `Certification rejected${note ? `: ${note}` : ""}`) };
}

export function retractEndorsement(g: AssetGovernance, by: string, at: number, reason?: string): AssetGovernance {
  if (!g.endorsement) return g;
  const { endorsement, ...rest } = g;
  return { ...rest, history: log(g, by, at, `${endorsement.level === "certified" ? "Certification" : "Promotion"} withdrawn${reason ? `: ${reason}` : ""}`) };
}

export type EndorsementStatus = "none" | "promoted" | "certified" | "certified-outdated";

/** What to show for an asset: a certification stops counting when the asset has changed since it was granted. */
export function endorsementStatus(g: AssetGovernance | undefined, assetUpdatedAt: number): EndorsementStatus {
  if (!g?.endorsement) return "none";
  if (g.endorsement.level === "promoted") return "promoted";
  return assetUpdatedAt > g.endorsement.at ? "certified-outdated" : "certified";
}

export function addWarning(g: AssetGovernance, input: { kind: WarningKind; note: string; by: string; at: number; id: string }): AssetGovernance {
  if (input.note.trim() === "") throw new Error("A warning needs a few words saying why.");
  return { ...g, warnings: [...(g.warnings ?? []), { id: input.id, kind: input.kind, note: input.note.trim(), setBy: input.by, at: input.at }], history: log(g, input.by, input.at, `Warning set (${input.kind}): ${input.note.trim()}`) };
}

export function clearWarning(g: AssetGovernance, id: string, by: string, at: number): AssetGovernance {
  const warnings = (g.warnings ?? []).filter((w) => w.id !== id);
  const { warnings: _w, ...rest } = g;
  void _w;
  return { ...rest, ...(warnings.length > 0 ? { warnings } : {}), history: log(g, by, at, "Warning cleared") };
}

export interface ShownWarning {
  kind: WarningKind;
  note: string;
  /** Set by the owner, or worked out from the asset (a stale mark, a label of Confidential or higher). */
  source: "owner" | "derived";
  by?: string;
  at?: number;
}

/** The warnings a dashboard shows for an asset: the ones its owner set, a stale mark that lineage put on it, a sensitive label. */
export function warningsOf(g: AssetGovernance | undefined, asset: { status?: string } | undefined, effective: string | undefined): ShownWarning[] {
  const out: ShownWarning[] = (g?.warnings ?? []).map((w) => ({ kind: w.kind, note: w.note, source: "owner" as const, by: w.setBy, at: w.at }));
  if (asset?.status === "stale" && !out.some((w) => w.kind === "stale")) out.push({ kind: "stale", note: "Something this was made from has changed since it was last updated.", source: "derived" });
  if (isSensitive(effective) && !out.some((w) => w.kind === "sensitive")) out.push({ kind: "sensitive", note: `Labelled ${effective}: handle it with care when you share what is made from it.`, source: "derived" });
  return out;
}

// ── in the project ───────────────────────────────────────────────────────────

const governanceFrom = (asset: ProjectAsset | undefined | null): AssetGovernance => ((asset?.metadata?.governance as AssetGovernance | undefined) ?? {});

export function governanceOf(assetId: string, projectId?: string): AssetGovernance {
  const id = projectId ?? getActiveProjectId() ?? undefined;
  return governanceFrom(id ? getAsset(assetId, id) : undefined);
}

/** Changes an asset's governance and keeps it with the asset. The change does not count as a change to the asset itself (a certification is not made outdated by being granted). */
export function updateGovernance(assetId: string, change: (g: AssetGovernance) => AssetGovernance, projectId?: string): AssetGovernance {
  const id = projectId ?? getActiveProjectId();
  if (!id) throw new Error("No project is open.");
  const asset = getAsset(assetId, id);
  if (!asset) throw new Error("That is not an asset of this project.");
  const before = governanceFrom(asset);
  const next = change(before);
  upsertAsset({ ...asset, metadata: { ...asset.metadata, governance: next } }, id);
  // what changed goes in the project's activity log, and the people it concerns hear of it
  const fresh = (next.history ?? []).slice((before.history ?? []).length);
  for (const event of fresh) void recordActivity(id, { kind: /^(Label|Privacy|Mask|Owner|Certif|Promot)/.test(event.what) ? "permission" : "edit", action: event.what, target: asset.name, by: event.by, at: event.at });
  const unique = () => globalThis.crypto?.randomUUID?.() ?? `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  void notify(id, governanceNotifications(before, next, { id: assetId, name: asset.name }, certifiersOf(id), Date.now(), unique));
  return next;
}

/** The label an asset carries in this project: its own, or the highest of what it was made from. */
export function effectiveLabelOf(projectId: string, assetId: string | undefined): SensitivityLevel | undefined {
  if (!assetId) return undefined;
  return effectiveLabel(assetId, {
    own: (id) => governanceFrom(getAsset(id, projectId)).label,
    inputs: (id) => getAsset(id, projectId)?.inputs ?? [],
  });
}

/** The privacy level an asset carries in this project: the strictest of its own and of what it was made from; Organizational when nothing says. */
export function effectivePrivacyOf(projectId: string, assetId: string | undefined): PrivacyLevel {
  if (!assetId) return effectivePrivacy("", { own: () => undefined, inputs: () => [] });
  return effectivePrivacy(assetId, {
    own: (id) => governanceFrom(getAsset(id, projectId)).privacy,
    inputs: (id) => getAsset(id, projectId)?.inputs ?? [],
  });
}

/** The people who may certify in a project, kept in the project's settings asset-free place: the governance of the project itself (an asset id of its own). */
export const PROJECT_GOVERNANCE_ID = "project-governance";
export function certifiersOf(projectId?: string): string[] {
  const id = projectId ?? getActiveProjectId();
  const asset = id ? getAsset(PROJECT_GOVERNANCE_ID, id) : undefined;
  return (asset?.metadata?.certifiers as string[] | undefined) ?? [];
}
export function setCertifiers(certifiers: string[], projectId?: string): void {
  const id = projectId ?? getActiveProjectId();
  if (!id) throw new Error("No project is open.");
  upsertAsset({ id: PROJECT_GOVERNANCE_ID, type: "projectGovernance", name: "Governance settings", module: "explorer", status: "ready", metadata: { certifiers: [...new Set(certifiers.map((c) => c.trim()).filter(Boolean))] } }, id);
}

/** Sets the masking rule of a column (the rule that was there for the column is replaced), or takes it away. */
export function setMask(g: AssetGovernance, rule: MaskRule | { column: string; remove: true }, by: string, at: number): AssetGovernance {
  const others = (g.masks ?? []).filter((m) => m.column !== rule.column);
  if ("remove" in rule) {
    const { masks: _m, ...rest } = g;
    void _m;
    return { ...rest, ...(others.length > 0 ? { masks: others } : {}), history: log(g, by, at, `Mask removed from ${rule.column}`) };
  }
  if (rule.column.trim() === "") throw new Error("Pick the column to mask.");
  const seeFull = [...new Set(rule.seeFull.map((r) => r.trim()).filter(Boolean))];
  return { ...g, masks: [...others, { ...rule, seeFull }], history: log(g, by, at, `Mask set on ${rule.column} (${rule.mask}); in full for ${seeFull.length > 0 ? seeFull.join(", ") : "the owner only"}`) };
}

export function masksOf(assetId: string, projectId?: string): MaskRule[] {
  return governanceOf(assetId, projectId).masks ?? [];
}
