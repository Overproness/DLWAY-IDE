// Which column holds the text and which holds the class, guessed from the data, so choosing a dataset usually needs no further
// choosing. Pure. A guess is only a start: the screen shows it as the chosen value, and the person can change either.
//
// The text is the column of the longest words-per-value strings: a sentence, a review, a ticket. The label is a column with a few
// distinct short values; a column named like one (label, class, category, sentiment…) wins, and otherwise the last such column does,
// since a label is usually written after what it labels.

import type { DatasetChoice } from "../plan";
import { isBlank } from "../rows";

const LABEL_NAMES = /^(label|labels|class|classes|category|categories|sentiment|target|topic|intent|type|tag|y)$/i;
const SAMPLE = 400;

export interface ColumnSuggestion {
  input: string | null;
  label: string | null;
}

interface ColumnFacts {
  name: string;
  /** Average length of its values, as text. */
  averageLength: number;
  distinct: number;
  /** Every non-blank value is a number. */
  numeric: boolean;
  filled: number;
}

function factsOf(dataset: DatasetChoice, name: string): ColumnFacts {
  const seen = new Set<string>();
  let total = 0;
  let filled = 0;
  let numeric = true;
  for (const record of dataset.records.slice(0, SAMPLE)) {
    const value = record[name];
    if (isBlank(value)) continue;
    const text = String(value).trim();
    if (text === "") continue;
    filled++;
    total += text.length;
    seen.add(text);
    if (Number.isNaN(Number(text))) numeric = false;
  }
  return { name, averageLength: filled > 0 ? total / filled : 0, distinct: seen.size, numeric: numeric && filled > 0, filled };
}

/** A dataset of pictures is a manifest: one row per picture, `media_ref` naming its file (the test the Model Builder makes too). */
export function isPictureDataset(headers: readonly string[]): boolean {
  return headers.includes("media_ref") && headers.includes("sample_id");
}

export function suggestColumns(dataset: DatasetChoice | null): ColumnSuggestion {
  if (!dataset || dataset.records.length === 0) return { input: null, label: null };
  if (isPictureDataset(dataset.headers)) {
    // The pictures' class is the folder each was in: the import writes it to `label` (and `folder` holds the whole path).
    const named = ["label", "folder"].find((name) => dataset.headers.includes(name) && new Set(dataset.records.slice(0, SAMPLE).map((record) => String(record[name] ?? "").trim()).filter(Boolean)).size >= 2);
    return { input: "media_ref", label: named ?? null };
  }
  const facts = dataset.headers.map((name) => factsOf(dataset, name)).filter((column) => column.filled > 0);
  const sampled = Math.min(dataset.records.length, SAMPLE);

  // The text: the column whose values are longest, as long as they are not numbers.
  const texts = facts.filter((column) => !column.numeric).sort((a, b) => b.averageLength - a.averageLength);
  const input = texts[0]?.name ?? null;

  // The label: few distinct values, short ones, and not the text.
  const labelled = facts.filter((column) => column.name !== input && column.distinct >= 2 && column.distinct <= Math.max(2, Math.min(50, sampled / 2)) && column.averageLength <= 40);
  const named = labelled.find((column) => LABEL_NAMES.test(column.name.trim()));
  const label = (named ?? labelled[labelled.length - 1])?.name ?? null;
  return { input, label };
}
