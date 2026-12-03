// The names of a model's classes, from the file that carries them: Teachable Machine's metadata.json (a list), or a labels.txt with a name on each line, as Keras and TensorFlow Lite
// write them, with or without a number in front ("0 Cat", "1 Dog").

/** Class names from a list, or from the text of a labels file. Null when there are none or they cannot be told apart. */
export function parseLabels(source: string[] | string | null | undefined): string[] | null {
  if (source === null || source === undefined) return null;
  const lines = Array.isArray(source) ? source : source.split(/\r?\n/);
  const names = lines.map((line) => line.trim()).filter((line) => line.length > 0);
  if (names.length === 0) return null;
  // "0 Cat": a number and a space in front of every line is the index, not part of the name.
  const numbered = names.every((name, i) => new RegExp(`^${i}\\s+\\S`).test(name));
  const cleaned = numbered ? names.map((name) => name.replace(/^\d+\s+/, "")) : names;
  return new Set(cleaned).size === cleaned.length ? cleaned : null;
}
