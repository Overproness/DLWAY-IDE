// Permutation importance: how much a model's score drops when one feature's values are shuffled among the rows, which breaks its link to the target
// while keeping its spread. Done on rows the model did not train on, several times per feature, so the spread of the drops is shown too. It needs
// nothing from a model but its predictions, so it works for every model, and it is offered beside SHAP for all of them.
import type { EncodedCell } from "../classical/types";
import type { PermutationResult } from "./types";
import { makeRandom, shuffleInPlace } from "./random";

export interface PermutationInput {
  features: string[];
  rows: readonly (readonly EncodedCell[])[];
  /** What the model says about rows: probabilities per class for a classifier, [value] for a regressor. */
  predict: (rows: EncodedCell[][]) => Promise<number[][]>;
  /** The model's score from those answers (the true labels are held by the caller). */
  score: (outputs: number[][]) => number;
  metric: string;
  /** True for an error (RMSE, log loss): the importance is then how much the error rises. */
  lowerIsBetter?: boolean;
  repeats?: number;
  seed: number;
  /** Features that are really one (the columns of a one-hot encoding): each group is shuffled together, so the model sees a whole category. */
  groups?: number[][];
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/** Rows asked of the model in one call. A neural network is predicted in a worker that takes a moment to start, so many shuffled copies go in one call. */
const ROWS_PER_CALL = 50_000;

export async function permutationImportance(input: PermutationInput): Promise<PermutationResult> {
  const repeats = input.repeats ?? 5;
  const random = makeRandom(input.seed);
  const rows = input.rows.map((r) => [...r]) as EncodedCell[][];
  const n = rows.length;
  const groups = input.groups ?? input.features.map((_, j) => [j]);

  // Every shuffled copy, in a fixed order, so the same seed gives the same numbers however the predictions are batched.
  const shuffles: { group: number; rows: EncodedCell[][] }[] = [];
  groups.forEach((columns, g) => {
    for (let k = 0; k < repeats; k++) {
      // One shuffle of the rows, applied to every column of the group, so they keep their values together.
      const order = shuffleInPlace(Array.from({ length: n }, (_, i) => i), random);
      shuffles.push({
        group: g,
        rows: rows.map((row, i) => {
          const copy = [...row];
          for (const c of columns) copy[c] = rows[order[i]][c];
          return copy;
        }),
      });
    }
  });

  const baseline = input.score(await input.predict(rows));
  const results = new Map<number, number[]>();
  const perCall = Math.max(1, Math.floor(ROWS_PER_CALL / Math.max(1, n)));
  for (let start = 0; start < shuffles.length; start += perCall) {
    if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const chunk = shuffles.slice(start, start + perCall);
    const outputs = await input.predict(chunk.flatMap((s) => s.rows));
    chunk.forEach((shuffle, i) => {
      const score = input.score(outputs.slice(i * n, (i + 1) * n));
      const list = results.get(shuffle.group) ?? [];
      list.push(input.lowerIsBetter ? score - baseline : baseline - score);
      results.set(shuffle.group, list);
    });
    input.onProgress?.(Math.min(shuffles.length, start + chunk.length), shuffles.length);
  }
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  return {
    metric: input.metric,
    baseline,
    features: groups.map((columns, g) => {
      const runs = results.get(g) as number[];
      const m = mean(runs);
      return {
        feature: columns.map((c) => input.features[c]).join(" + "),
        mean: m,
        std: Math.sqrt(mean(runs.map((r) => (r - m) ** 2))),
        runs,
      };
    }),
    settings: { rows: n, repeats, seed: input.seed },
  };
}
