// lib/governance/privacy.ts
// Privacy levels and the firewall between sources. A sensitivity label (labels.ts) says how carefully a thing is handled; a privacy level says where its data may go. Public data may go anywhere; Organizational data may go to
// places the organization controls; Private data stays with the person or the connections they mark Private. Every dataset and every connection has a level (Organizational unless set); what is made from several sources carries the
// strictest level among them. The firewall is one rule: data does not go to a place with a lower level than its own: Private data is not written to an Organizational (or Public) database, and is not put into an app others can open.
// Combining sources of different levels is allowed, because the combining happens here in the browser, but it is said, since the result takes the strictest level.
export const PRIVACY_LEVELS = ["public", "organizational", "private"] as const;
export type PrivacyLevel = (typeof PRIVACY_LEVELS)[number];

export const DEFAULT_PRIVACY: PrivacyLevel = "organizational";

export const PRIVACY_INFO: Record<PrivacyLevel, { label: string; description: string }> = {
  public: { label: "Public", description: "Open data: it may go to any destination." },
  organizational: { label: "Organizational", description: "For the organization: it may go to destinations the organization controls, not to Public ones." },
  private: { label: "Private", description: "Stays with you: it may be written only to connections you mark Private, and is kept out of shared apps." },
};

export const privacyRank = (level: PrivacyLevel): number => PRIVACY_LEVELS.indexOf(level);

/** Reads a level as written (not case sensitive); undefined for anything else. */
export function parsePrivacy(text: string | undefined | null): PrivacyLevel | undefined {
  const t = (text ?? "").trim().toLowerCase();
  return (PRIVACY_LEVELS as readonly string[]).includes(t) ? (t as PrivacyLevel) : undefined;
}

/** The strictest (most private) of some levels; undefined when none is given. */
export function strictestPrivacy(levels: readonly (PrivacyLevel | undefined | null)[]): PrivacyLevel | undefined {
  let best = -1;
  for (const l of levels) if (l) best = Math.max(best, privacyRank(l));
  return best >= 0 ? PRIVACY_LEVELS[best] : undefined;
}

export interface PrivacySource {
  /** The level set on the asset itself. */
  own(id: string): PrivacyLevel | undefined;
  /** What the asset was made from. */
  inputs(id: string): string[];
}

/** The level an asset carries: the strictest of its own and of everything it was made from, down the whole chain (Organizational when nothing in the chain says). */
export function effectivePrivacy(id: string, source: PrivacySource): PrivacyLevel {
  const seen = new Set<string>();
  const found: (PrivacyLevel | undefined)[] = [];
  const walk = (at: string): void => {
    if (seen.has(at)) return;
    seen.add(at);
    found.push(source.own(at));
    for (const input of source.inputs(at)) walk(input);
  };
  walk(id);
  return strictestPrivacy(found) ?? DEFAULT_PRIVACY;
}

/** Whether data of this level may go to a destination of that level: not to a lower one. */
export const mayFlow = (data: PrivacyLevel, destination: PrivacyLevel): boolean => privacyRank(data) <= privacyRank(destination);

export interface Named {
  name: string;
  level: PrivacyLevel;
}

/** A sentence for data that may not go where it is going, or null when it may. */
export function flowProblem(data: Named, destination: Named, what = "written to"): string | null {
  if (mayFlow(data.level, destination.level)) return null;
  return `${data.name} is ${PRIVACY_INFO[data.level].label} data and ${destination.name} is ${PRIVACY_INFO[destination.level].label}: it cannot be ${what} it. Mark ${destination.name} ${PRIVACY_INFO[data.level].label} if it is yours alone, or lower the level of ${data.name}.`;
}

export interface CombineNotice {
  mixed: boolean;
  result: PrivacyLevel;
  message: string | null;
}

/** What to say when sources are combined: nothing when they share a level, otherwise that the result takes the strictest. */
export function combineNotice(sources: readonly Named[]): CombineNotice {
  const result = strictestPrivacy(sources.map((s) => s.level)) ?? DEFAULT_PRIVACY;
  const levels = new Set(sources.map((s) => s.level));
  if (levels.size <= 1) return { mixed: false, result, message: null };
  const list = sources.map((s) => `${s.name} (${PRIVACY_INFO[s.level].label})`).join(", ");
  return { mixed: true, result, message: `${list} are combined, so the result is ${PRIVACY_INFO[result].label}.` };
}
