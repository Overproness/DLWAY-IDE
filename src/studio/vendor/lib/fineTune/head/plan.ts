// Whether, and on what, a head can be tuned: decided as soon as an encoder, a dataset and its two columns are chosen, with every row
// left out counted before the run. Pure, like lib/fineTune/plan.ts, whose findings and hold-out it reuses.
//
// The input column holds the text (a sentence, a review, a ticket); the label column holds the class. The classes are the labels that
// occur, in sorted order, so the same data always gives the same classes. A row with no text or no label cannot be learned from and is
// left out; the rest are split into training and validation rows by the data's own train / val column, or held out at random from
// every class, with a fixed seed, so a rerun validates on the same rows.

import { DEFAULT_VALIDATION_FRACTION } from "../defaults";
import type { TuneHead } from "../model";
import { findSplitColumn, type DatasetChoice, type Finding, type Severity } from "../plan";
import { isBlank, prepareFineTuneRows, type Row } from "../rows";
import { isPictureDataset } from "./columns";
import { HEAD_LONG_TEXT_CHARS, HEAD_MAX_CLASSES, HEAD_MAX_ROWS } from "./defaults";
import type { EncoderSupport } from "./encoderSupport";

/** One row to embed and learn from: a text, or for a picture encoder the name of the picture's file (`media_ref`), and its class. */
export interface HeadRow {
  input: string;
  label: string;
}

export interface HeadRows {
  train: HeadRow[];
  val: HeadRow[];
  split: "given" | "held-out";
  droppedBlankInput: number;
  droppedBlankLabel: number;
  /** Rows in a partition that is neither train nor val. */
  leftOut: number;
  /** Training rows per class. */
  classCounts: Record<string, number>;
}

export interface HeadPlanInput {
  /** Null until a model is chosen. */
  encoder: { modelId: string; support: EncoderSupport | null | undefined } | null;
  dataset: DatasetChoice | null;
  inputColumn: string | null;
  labelColumn: string | null;
  valFraction?: number;
  seed?: number;
  /** Rows per second measured on this device earlier in the session, for the time estimate; null when nothing has run yet. */
  rowsPerSecond?: number | null;
}

export interface HeadPlan {
  ready: boolean;
  findings: Finding[];
  /** The classes, sorted, once the label column says what they are. */
  classNames: string[];
  rows: HeadRows | null;
  /** How many rows will be embedded. */
  rowsToEmbed: number;
  /** A time for embedding them from the rate measured on this device; null before there is a rate. */
  estimateSeconds: number | null;
}

const finding = (id: string, severity: Severity, message: string): Finding => ({ id, severity, message });
const plural = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;

/** Sorted, so the same labels always give the same class order. */
export function classesOf(labels: Iterable<string>): string[] {
  return [...new Set(labels)].sort((a, b) => a.localeCompare(b));
}

export function planHeadTune(input: HeadPlanInput): HeadPlan {
  const findings: Finding[] = [];
  const block = (id: string, message: string) => findings.push(finding(id, "blocking", message));
  const warn = (id: string, message: string) => findings.push(finding(id, "warning", message));
  const note = (id: string, message: string) => findings.push(finding(id, "info", message));
  const stop = (): HeadPlan => ({ ready: false, findings, classNames: [], rows: null, rowsToEmbed: 0, estimateSeconds: null });

  if (!input.encoder) {
    block("no-encoder", "Choose the encoder that reads the text.");
    return stop();
  }
  const { support } = input.encoder;
  if (support === undefined) {
    block("reading-encoder", "Reading what the model holds…");
    return stop();
  }
  if (!support) block("encoder-unknown", "The Hub could not say what this model holds, so there is no telling whether it runs in a browser.");
  else if (!support.usable) block("encoder-unusable", support.reason);
  if (support?.usable) for (const message of support.warnings) warn(`encoder-warning:${message.slice(0, 24)}`, message);
  const pictures = support?.usable && support.kind === "image";

  const { dataset } = input;
  if (!dataset) {
    block("no-dataset", "Choose a dataset to learn from.");
    return stop();
  }
  // What the encoder reads and what the dataset holds must be the same thing.
  const picturesInData = isPictureDataset(dataset.headers);
  if (pictures && !picturesInData) {
    block("no-pictures", "This encoder reads pictures, and this dataset has no pictures: a dataset of pictures has a “media_ref” column naming each file. Import a folder of images in the Data Hub, one folder for each class.");
    return stop();
  }
  if (support?.usable && !pictures && picturesInData) {
    block("pictures-for-text", "This dataset is a set of pictures, and this encoder reads text. Choose an image encoder, such as Xenova/dinov2-small.");
    return stop();
  }
  const noun = pictures ? "picture" : "text";
  if (!input.inputColumn || !dataset.headers.includes(input.inputColumn)) {
    block("no-input-column", pictures ? "Choose the column that names each picture's file (media_ref)." : "Choose the column that holds the text.");
    return stop();
  }
  if (!input.labelColumn || !dataset.headers.includes(input.labelColumn)) {
    block("no-label-column", "Choose the column that holds the class to predict.");
    return stop();
  }
  if (input.inputColumn === input.labelColumn) {
    block("same-column", `The ${noun} and the label are the same column; a model that reads its own answer learns nothing.`);
    return stop();
  }
  if (dataset.records.length > HEAD_MAX_ROWS) {
    block("too-many-rows", `The dataset has ${plural(dataset.records.length, "row")}; embedding in the browser is limited to ${HEAD_MAX_ROWS.toLocaleString()}. Use PrepFlow or a pipeline to take a sample first.`);
    return stop();
  }

  // A row needs both a text and a label.
  const inputColumn = input.inputColumn;
  const labelColumn = input.labelColumn;
  let droppedBlankInput = 0;
  let droppedBlankLabel = 0;
  const usable: { record: Row; index: number }[] = [];
  dataset.records.forEach((record, index) => {
    if (isBlank(record[labelColumn]) || String(record[labelColumn]).trim() === "") droppedBlankLabel++;
    else if (isBlank(record[inputColumn]) || String(record[inputColumn]).trim() === "") droppedBlankInput++;
    else usable.push({ record, index });
  });
  const classNames = classesOf(usable.map(({ record }) => String(record[labelColumn]).trim()));
  if (classNames.length < 2) {
    block("few-classes", classNames.length === 0 ? `No row has both ${pictures ? "a picture" : "a text"} in “${inputColumn}” and a label in “${labelColumn}”.` : `Every usable row has the label “${classNames[0]}”; a classifier needs at least two classes.`);
    return { ...stop(), classNames };
  }
  if (classNames.length > HEAD_MAX_CLASSES) {
    block("many-classes", `“${labelColumn}” has ${plural(classNames.length, "different value")}. A column with that many is more likely an identifier than a class; choose another, or group the values first.`);
    return { ...stop(), classNames };
  }

  // Split with the shared preparation, so the hold-out and the counts follow one rule everywhere.
  const head: TuneHead = { name: null, targetColumn: labelColumn, regression: false, classNames };
  const normalised = usable.map(({ record }) => ({ ...record, [labelColumn]: String(record[labelColumn]).trim() }));
  const splitColumn = findSplitColumn(dataset);
  const partitions = splitColumn ? usable.map(({ record }) => String(record[splitColumn] ?? "").trim().toLowerCase()) : null;
  const prepared = prepareFineTuneRows({ records: normalised, heads: [head], partitions, valFraction: input.valFraction ?? DEFAULT_VALIDATION_FRACTION, seed: input.seed });
  const toRow = (row: Row): HeadRow => ({ input: String(row[inputColumn]).trim(), label: String(row[labelColumn]) });
  const rows: HeadRows = {
    train: prepared.train.map(toRow),
    val: prepared.val.map(toRow),
    split: prepared.split,
    droppedBlankInput,
    droppedBlankLabel,
    leftOut: prepared.leftOut,
    classCounts: prepared.classCounts ?? {},
  };
  const rowsToEmbed = rows.train.length + rows.val.length;

  if (rows.train.length === 0) {
    block("no-train-rows", "No row is left to train on.");
    return { ...stop(), classNames, rows, rowsToEmbed };
  }
  if (droppedBlankInput > 0) warn("dropped-blank-input", `${plural(droppedBlankInput, "row")} have no ${noun} in “${inputColumn}” and are left out.`);
  if (droppedBlankLabel > 0) warn("dropped-blank-label", `${plural(droppedBlankLabel, "row")} have no label in “${labelColumn}” and are left out.`);
  if (rows.leftOut > 0) note("left-out", `${plural(rows.leftOut, "row")} in other partitions (such as test) are not used.`);

  if (rows.val.length === 0) warn("no-validation", "There are no validation rows, so there will be no early stopping and no comparison with the most common class. Add more rows, or a train / val split column.");
  else if (rows.val.length < 5) warn("few-validation", `Only ${plural(rows.val.length, "row")} to validate on: the comparison will say little.`);
  note("split", splitColumn ? `${plural(rows.train.length, "row")} train, ${plural(rows.val.length, "row")} validate, as the “${splitColumn}” column says.` : `${plural(rows.train.length, "row")} train, ${plural(rows.val.length, "row")} validate, held out at random from every class, the same way each time.`);
  if (rows.train.length + rows.val.length < 40) warn("few-rows", `${plural(rows.train.length + rows.val.length, "row")} is little to learn from. ${pictures ? "A few dozen pictures of each class" : "A few hundred, spread across the classes,"} makes a classifier worth having.`);

  const thin = Object.entries(rows.classCounts).filter(([, n]) => n < 2).map(([name]) => name);
  if (thin.length > 0) warn("thin-classes", `${thin.length === 1 ? "The class" : "The classes"} ${thin.slice(0, 4).map((name) => `“${name}”`).join(", ")}${thin.length > 4 ? ` and ${thin.length - 4} more` : ""} ${thin.length === 1 ? "has" : "have"} one training row or none, which is too few to learn.`);
  const counts = Object.values(rows.classCounts).filter((n) => n > 0);
  if (counts.length > 1) {
    const [fewest, most] = [Math.min(...counts), Math.max(...counts)];
    if (fewest * 10 < most) warn("imbalance", `The classes are uneven: the rarest has ${plural(fewest, "training row")} against ${most.toLocaleString()} for the commonest.`);
  }
  const long = pictures ? 0 : usable.filter(({ record }) => String(record[inputColumn]).length > HEAD_LONG_TEXT_CHARS).length;
  if (long > 0) warn("long-text", `${plural(long, "text")} ${long === 1 ? "is" : "are"} longer than ${HEAD_LONG_TEXT_CHARS.toLocaleString()} characters. The encoder reads only the first few hundred words of each.`);

  const estimateSeconds = input.rowsPerSecond && input.rowsPerSecond > 0 ? Math.ceil(rowsToEmbed / input.rowsPerSecond) : null;
  return { ready: !findings.some((f) => f.severity === "blocking"), findings, classNames, rows, rowsToEmbed, estimateSeconds };
}
