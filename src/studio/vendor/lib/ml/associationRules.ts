// Market-basket analysis: frequent itemsets by the Apriori method (level by level, each level joined from the one before and pruned by the rule that a set can only be frequent if all its subsets are), and the
// rules "customers who buy A also buy C" with support, confidence, lift, leverage and conviction. The references are mlxtend's apriori + association_rules (checked against a brute-force count in the tests).

export interface Itemset {
  items: string[];
  /** Transactions holding every item. */
  count: number;
  /** count / number of transactions. */
  support: number;
}

export interface Rule {
  antecedent: string[];
  consequent: string[];
  /** Transactions holding both sides. */
  count: number;
  support: number;
  confidence: number;
  lift: number;
  /** support(A∪C) − support(A)·support(C): how far from independent. */
  leverage: number;
  /** (1 − support(C)) / (1 − confidence): how much more often A is without C than chance says; Infinity when the rule always holds. */
  conviction: number;
  antecedentSupport: number;
  consequentSupport: number;
}

export interface AprioriOptions {
  /** A fraction of the transactions (0 to 1). */
  minSupport: number;
  /** Largest number of items in a set. Default 3. */
  maxLength?: number;
}

const MAX_ITEMSETS = 200_000;

/** `transactions`: the items of each basket (repeats inside a basket count once). */
export function apriori(transactions: readonly (readonly string[])[], options: AprioriOptions): Itemset[] {
  const n = transactions.length;
  if (n === 0) return [];
  const minCount = Math.max(1, Math.ceil(options.minSupport * n - 1e-9));
  const maxLength = Math.max(1, options.maxLength ?? 3);
  // Vertical layout: for each item, the sorted list of the baskets it is in.
  const tids = new Map<string, number[]>();
  transactions.forEach((basket, t) => {
    for (const item of new Set(basket)) {
      const list = tids.get(item);
      if (list) list.push(t);
      else tids.set(item, [t]);
    }
  });
  const intersect = (a: readonly number[], b: readonly number[]): number[] => {
    const out: number[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        out.push(a[i]);
        i++;
        j++;
      } else if (a[i] < b[j]) i++;
      else j++;
    }
    return out;
  };
  const frequentItems = [...tids.entries()].filter(([, list]) => list.length >= minCount).sort((x, y) => (x[0] < y[0] ? -1 : 1));
  const all: Itemset[] = frequentItems.map(([item, list]) => ({ items: [item], count: list.length, support: list.length / n }));
  let level: { items: string[]; tids: number[] }[] = frequentItems.map(([item, list]) => ({ items: [item], tids: list }));
  for (let size = 2; size <= maxLength && level.length > 1; size++) {
    const known = new Set(level.map((s) => s.items.join("\u0001")));
    const next: { items: string[]; tids: number[] }[] = [];
    for (let a = 0; a < level.length; a++) {
      for (let b = a + 1; b < level.length; b++) {
        const x = level[a].items;
        const y = level[b].items;
        // Two sets that share all but their last item join into one of the next size.
        let same = true;
        for (let k = 0; k < size - 2; k++) if (x[k] !== y[k]) same = false;
        if (!same) break;
        const items = [...x, y[size - 2]];
        // Every subset one item smaller must be frequent.
        let pruned = false;
        for (let drop = 0; drop < size - 2 && !pruned; drop++) if (!known.has(items.filter((_, i) => i !== drop).join("\u0001"))) pruned = true;
        if (pruned) continue;
        const list = intersect(level[a].tids, level[b].tids);
        if (list.length >= minCount) {
          next.push({ items, tids: list });
          all.push({ items, count: list.length, support: list.length / n });
          if (all.length > MAX_ITEMSETS) throw new Error("There are more than 200,000 frequent sets: raise the minimum support, or lower the longest set.");
        }
      }
    }
    level = next;
  }
  return all;
}

export interface RuleOptions extends AprioriOptions {
  minConfidence?: number;
  minLift?: number;
  /** Only rules with this many items on the right (default: any size). */
  consequentSize?: number;
}

/** The rules from the frequent sets, the highest lift first (ties: higher confidence, then more transactions, then by name). */
export function associationRules(transactions: readonly (readonly string[])[], options: RuleOptions): { rules: Rule[]; itemsets: Itemset[] } {
  const itemsets = apriori(transactions, options);
  const support = new Map(itemsets.map((s) => [s.items.join("\u0001"), s]));
  const rules: Rule[] = [];
  for (const set of itemsets) {
    const size = set.items.length;
    if (size < 2) continue;
    // Every split of the set into a non-empty left side and a non-empty right side.
    for (let mask = 1; mask < (1 << size) - 1; mask++) {
      const left = set.items.filter((_, i) => mask & (1 << i));
      const right = set.items.filter((_, i) => !(mask & (1 << i)));
      if (options.consequentSize && right.length !== options.consequentSize) continue;
      const a = support.get(left.join("\u0001"));
      const c = support.get(right.join("\u0001"));
      if (!a || !c) continue;
      const confidence = set.support / a.support;
      const lift = confidence / c.support;
      if (confidence < (options.minConfidence ?? 0) - 1e-12 || lift < (options.minLift ?? 0) - 1e-12) continue;
      rules.push({
        antecedent: left,
        consequent: right,
        count: set.count,
        support: set.support,
        confidence,
        lift,
        leverage: set.support - a.support * c.support,
        conviction: confidence >= 1 ? Infinity : (1 - c.support) / (1 - confidence),
        antecedentSupport: a.support,
        consequentSupport: c.support,
      });
    }
  }
  rules.sort((x, y) => y.lift - x.lift || y.confidence - x.confidence || y.count - x.count || (x.antecedent.join() + x.consequent.join() < y.antecedent.join() + y.consequent.join() ? -1 : 1));
  return { rules, itemsets };
}
