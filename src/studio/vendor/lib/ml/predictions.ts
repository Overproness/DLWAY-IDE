// Turning a TF.js model's raw output row into a prediction, the way the generated training code
// encoded its targets: a single sigmoid unit is a binary model (index 1 is the second sorted class),
// several softmax units a multi-class one, and a regression model's first unit is the value. Pure
// functions, shared by the Evaluate and Batch-predict steps so the two can never disagree.

export interface DecodedClassification {
  index: number;
  label: string;
  /** Probability of the predicted class. */
  confidence: number;
  /** One probability per class, in `classNames` order. */
  probabilities: number[];
}

export function argmax(row: number[]): number {
  let best = 0;
  for (let i = 1; i < row.length; i++) if (row[i] > row[best]) best = i;
  return best;
}

export function decodeClassification(row: number[], classNames: string[]): DecodedClassification {
  if (row.length === 1) {
    const p = row[0];
    const index = p >= 0.5 ? 1 : 0;
    return { index, label: classNames[index], confidence: index === 1 ? p : 1 - p, probabilities: [1 - p, p] };
  }
  const index = argmax(row);
  return { index, label: classNames[index], confidence: row[index], probabilities: row };
}

export function decodeRegression(row: number[]): number {
  return row[0];
}

/** True when `row` has a usable number of outputs for `classNames` (1 for binary, one per class otherwise). */
export function rowMatchesClasses(row: number[], classNames: string[]): boolean {
  return row.length === classNames.length || (row.length === 1 && classNames.length === 2);
}
