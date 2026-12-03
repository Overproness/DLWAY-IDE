// lib/governance/labels.ts
// Sensitivity labels: a short, ordered scale (Public, Internal, Confidential, Highly confidential) that is put on a dataset or a dashboard and goes with what is made from it. A label is inherited:
// what is made from several things carries the highest label among them, unless someone sets another on purpose. Where a file has a place for the label it is written there (the properties of a
// workbook, the information and every page of a PDF, the head of an HTML file, the schema of an Arrow or Avro file); a file with none gets a small text file beside it.
export const SENSITIVITY_LEVELS = ["Public", "Internal", "Confidential", "Highly confidential"] as const;
export type SensitivityLevel = (typeof SENSITIVITY_LEVELS)[number];

export const levelRank = (level: string | undefined | null): number => (level ? SENSITIVITY_LEVELS.findIndex((l) => l.toLowerCase() === level.trim().toLowerCase()) : -1);

/** Reads a label as the scale writes it (not case sensitive); undefined for anything that is not on the scale. */
export function parseLabel(text: string | undefined | null): SensitivityLevel | undefined {
  const at = levelRank(text);
  return at >= 0 ? SENSITIVITY_LEVELS[at] : undefined;
}

/** The highest of some labels; undefined when none is set. */
export function highestLabel(levels: readonly (string | undefined | null)[]): SensitivityLevel | undefined {
  let best = -1;
  for (const l of levels) best = Math.max(best, levelRank(l));
  return best >= 0 ? SENSITIVITY_LEVELS[best] : undefined;
}

/** Whether the label is Confidential or higher: what a warning on dashboards and a restriction on sharing are set from. */
export const isSensitive = (label: string | undefined | null): boolean => levelRank(label) >= levelRank("Confidential");

export interface LabelSource {
  /** The label set on the asset itself. */
  own(id: string): string | undefined;
  /** What the asset was made from. */
  inputs(id: string): string[];
}

/** The label an asset carries: the highest of its own and of everything it was made from, down the whole chain. A label set on an asset is a floor, not a ceiling: inputs can still raise it. */
export function effectiveLabel(id: string, source: LabelSource): SensitivityLevel | undefined {
  const seen = new Set<string>();
  const found: (string | undefined)[] = [];
  const walk = (at: string) => {
    if (seen.has(at)) return;
    seen.add(at);
    found.push(source.own(at));
    for (const input of source.inputs(at)) walk(input);
  };
  walk(id);
  return highestLabel(found);
}

/** The text a viewer sees at the top of a printed page or in a banner. */
export const bannerOf = (label: string): string => label.toUpperCase();
