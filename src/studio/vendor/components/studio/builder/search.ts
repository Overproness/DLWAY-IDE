// How quick add ranks what was typed against the layers and templates. Kept apart from the dialog
// so the ranking can be tested on its own.

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** "BatchNorm" → batch, norm; "Conv2DTranspose" → conv2, d, transpose. */
const words = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** How well `query` names something: its name, an identifier for it, and looser text about it.
 *  0 means it does not match at all. */
export function matchScore(query: string, name: string, id: string, loose: string[]): number {
  const wanted = squash(query);
  if (!wanted) return 1;
  const squashed = squash(name);
  if (squashed === wanted) return 100;
  if (squashed.startsWith(wanted)) return 90;
  if (words(name).some((word) => word.startsWith(wanted))) return 80;
  if (squashed.includes(wanted)) return 70;
  if (squash(id).includes(wanted)) return 60;
  if (loose.some((text) => words(text).some((word) => word.startsWith(wanted)))) return 30;
  return 0;
}

export function ranked<T>(items: T[], score: (item: T) => number): T[] {
  return items
    .map((item, index) => ({ item, index, score: score(item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}
