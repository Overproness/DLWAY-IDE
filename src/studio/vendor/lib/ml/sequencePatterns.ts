// Sequential pattern mining (PrefixSpan): the orders of events that many cases share, with gaps allowed: "home → search → cart" is in a case if it visited those three in that order, whatever
// else it did in between. Baskets are unordered sets (see associationRules.ts); this is for event logs, click paths and treatment histories.

export interface SequentialPattern {
  /** The events in order. */
  pattern: string[];
  /** Cases that contain the pattern. */
  count: number;
  /** count / cases. */
  support: number;
}

export interface PrefixSpanOptions {
  /** The smallest share of cases (0 to 1) that must contain a pattern. */
  minSupport: number;
  /** The longest pattern. */
  maxLength?: number;
  /** The most patterns to return (the highest support first). */
  limit?: number;
}

export function prefixSpan(sequences: readonly (readonly string[])[], options: PrefixSpanOptions): SequentialPattern[] {
  const cases = sequences.length;
  if (cases === 0) return [];
  const minCount = Math.max(1, Math.ceil(options.minSupport * cases - 1e-9));
  const maxLength = options.maxLength ?? 4;
  const found: SequentialPattern[] = [];
  /** `projected` holds, for each case that contains the prefix, where in it the prefix ended (the next event to look at). */
  const grow = (prefix: string[], projected: { seq: number; from: number }[]): void => {
    if (prefix.length >= maxLength) return;
    // Each event: in how many of the projected cases does it occur after the prefix, and where does its first occurrence end.
    const next = new Map<string, { seq: number; from: number }[]>();
    for (const { seq, from } of projected) {
      const s = sequences[seq];
      const seen = new Set<string>();
      for (let i = from; i < s.length; i++) {
        if (seen.has(s[i])) continue;
        seen.add(s[i]);
        const list = next.get(s[i]);
        if (list) list.push({ seq, from: i + 1 });
        else next.set(s[i], [{ seq, from: i + 1 }]);
      }
    }
    for (const [event, list] of [...next].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (list.length < minCount) continue;
      const pattern = [...prefix, event];
      found.push({ pattern, count: list.length, support: list.length / cases });
      grow(pattern, list);
    }
  };
  grow([], sequences.map((_, seq) => ({ seq, from: 0 })));
  found.sort((a, b) => b.count - a.count || a.pattern.length - b.pattern.length || (a.pattern.join("\u0001") < b.pattern.join("\u0001") ? -1 : 1));
  return options.limit ? found.slice(0, options.limit) : found;
}
