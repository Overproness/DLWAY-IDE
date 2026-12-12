import type { ParamsFieldSchema, Transform, TransformCategory } from "./types";

export type EvidenceKind =
  | "missing"
  | "distribution"
  | "categories"
  | "rows"
  | "join"
  | "shape"
  | "text"
  | "time"
  | "statistics"
  | "media"
  | "code";
export interface NodeDefinition {
  /** What the step does in everyday words, shown under its name. */
  plain: string;
  purpose: string;
  evidence: EvidenceKind;
}
export interface FieldGuide {
  inputColumn?: boolean;
  label: string;
  help: string;
  section: "Columns" | "What to do" | "More options";
  example?: string;
}
export interface NodePresentation extends NodeDefinition {
  /** The step's standard name, the term a practitioner searches for ("One-Hot Encoding"). */
  name: string;
  group: string;
  fields: Record<string, FieldGuide>;
  references: string[];
}

// An explicit entry for every palette node. IDs and processing schemas remain the execution contract;
// names, explanations and evidence here belong only to PrepFlow, not the Data Hub Transform window.
const definitions = `
extract-date-parts|Extract parts of a date|Turn dates into separate year, month, day or time columns.|time
fill-datetime|Fill missing dates|Fill empty date cells using the date rule you choose.|time
date-difference|Time between dates|Calculate the time between two dates in your chosen unit.|time
cast-type|Change data types|Choose a new type for each column and decide what happens to values that cannot be converted.|shape
pivot|Turn values into columns|Create columns from category values and choose how repeated combinations are combined.|shape
melt|Turn columns into rows|Gather selected columns into name and value columns while keeping identifying fields.|shape
parse-values|Read numbers and dates|Interpret values using the number, date and timezone conventions you specify.|shape
parse-structured|Read JSON or XML|Extract structured fields into columns or rows using an optional path.|shape
sanitize-column-names|Clean column names|Preview how spaces, punctuation and capitalization in column names will change.|shape
drop-empty-records|Remove empty rows or columns|Choose how much missing data makes a row or column empty enough to remove.|missing
blend-data|Blend tables|Combine connected tables at the level of detail defined by your keys and calculations.|join
as-of-join|Match the nearest time|Match each row to a time in another table using your direction and tolerance.|join
schema-discovery|Discover column structure|Inspect and describe the structure of nested or changing input data.|shape
rename-column|Rename columns|Give selected columns new names without changing their values.|shape
column-select|Keep or remove columns|Choose the columns to keep or remove by name, type or a name pattern.|shape
promote-header|Use a row as column names|Choose the row that supplies the column names and inspect the resulting table.|shape
split-column|Split a column|Break values into multiple columns using a delimiter, pattern or character positions.|text
explode-to-rows|Split values into rows|Create a row for each item in a list or delimited value.|shape
merge-columns|Combine column values|Join selected column values in your chosen order with a separator.|text
reorder-columns|Reorder columns|Arrange the columns in the order you want in the output.|shape
hash-column|Create a value fingerprint|Convert selected values to a reproducible fingerprint using your chosen algorithm.|shape
transpose|Swap rows and columns|Turn rows into columns and columns into rows.|shape
demote-header|Put column names in a row|Move the current column names into the first data row.|shape
build-structured|Write JSON or XML|Build a structured value from selected columns using your chosen format.|shape
generate-sequence|Generate a sequence|Create a sequence of values using the start, increment and end you specify.|rows
generate-random-data|Generate random data|Create data with explicit distributions, sizes and a reproducible random seed.|distribution
create-table|Create a table|Define column names, types and starting rows for a new table.|shape
expand-rows|Repeat or expand rows|Choose how existing rows produce additional rows.|rows
apply-per-group|Run steps within groups|Apply a saved sequence separately to each group you choose.|shape
use-recipe|Run a saved recipe|Choose a saved sequence and supply its parameter values.|shape
generate-date-table|Create a calendar table|Generate dates across your chosen range with calendar attributes.|time
flatten-hierarchy|Expand a hierarchy|Turn parent and child relationships into a table of levels or paths.|shape
format-column|Format values|Choose how numbers, dates or text are written and inspect real examples.|text
edit-cells|Edit individual cells|Change specific cells while preserving the rest of the table.|shape
add-rows|Add rows|Enter additional records with values matching the table's columns.|rows
drop-missing-rows|Remove rows with missing values|Select the columns to check and decide whether any or all must be missing.|missing
impute-statistic|Fill missing values with statistics|Compare the actual mean, median and most common value, then choose a method for each column.|missing
deduplicate-rows|Remove duplicate rows|Choose what makes rows duplicates and which record to keep.|rows
standardize-values|Replace and group values|Map spelling variants or existing values to the exact replacements you choose.|categories
normalize-delimited-tokens|Clean lists inside cells|Split, clean and rejoin list items using your chosen separators and rules.|text
interpolate-numeric|Fill gaps between numbers|Calculate missing numbers between known values using an explicit order and method.|time
impute-constant|Fill missing values with a fixed value|Select columns and enter the exact value to put in their missing cells.|missing
fill-forward-backward|Fill from nearby rows|Copy a known value forward or backward in the row order you choose.|missing
outlier-flag|Mark unusual values|Choose a statistical boundary and add a flag without removing values.|distribution
winsorize|Limit extreme values|Replace values outside your chosen percentile bounds with the boundary values.|distribution
outlier-treatment|Handle unusual values|Inspect the distribution, choose the limits, then decide whether to cap, replace or remove values.|distribution
bin|Group numbers into ranges|Choose how number ranges are formed and inspect the resulting boundaries.|distribution
percentile-flag|Mark values by percentile|Flag values above or below the percentile limits you specify.|distribution
drop-constant-columns|Remove columns that do not vary|Inspect constant columns and choose any that must be retained.|categories
fuzzy-cluster|Group similar text values|Compare similar spellings and choose the similarity rule and grouping behavior.|categories
label-noise-diagnostics|Inspect inconsistent labels|Find records whose target labels disagree with nearby or similar records.|categories
phonetic-fingerprint|Group words by pronunciation|Create pronunciation-based fingerprints using your selected language rule.|text
find-replace|Find and replace values|Set the text or pattern to find and the exact replacement.|text
round-numbers|Round numbers|Choose the precision and rounding rule for selected numeric columns.|distribution
merge-duplicates|Combine duplicate records|Define duplicate groups and choose how each field is kept or combined.|rows
dictionary-replace|Match values to a dictionary|Choose a reference list and control how unmatched and similar values are handled.|categories
impute-model|Fill missing values from other columns|Choose which columns to fill and which other columns the method may learn from.|missing
remove-errors|Remove rows with errors|Select the error checks and inspect which rows will be removed.|rows
replace-errors|Replace error values|Choose the errors to handle and the values to use in their place.|missing
one-hot-encode|Create a column for each category|Turn category values into separate indicator columns and control unknown values.|categories
ordinal-encode|Give categories ordered numbers|Choose the category order and inspect the number assigned to each value.|categories
target-encode|Encode categories using a target|Replace categories with statistics of the target, learned only from eligible training data.|categories
rare-label-grouping|Group infrequent categories|Choose a frequency threshold and the label used for small categories.|categories
frequency-encode|Encode category frequency|Replace categories with their counts or proportions in the training data.|categories
woe-encode|Encode categories by target odds|Choose a binary target and inspect the learned relationship for each category.|categories
hashing-encode|Encode categories into fixed columns|Choose the output width and hashing rule without storing a category dictionary.|categories
z-score-standardization|Scale around the average|Center number columns around their training mean and scale by their spread.|distribution
min-max-scaling|Scale to a chosen range|Map numbers from their training range to the output minimum and maximum you choose.|distribution
pca|Reduce numeric dimensions|Choose the number of components or retained variation and inspect the resulting features.|statistics
trim-whitespace|Remove extra spaces|Choose which surrounding or repeated spaces to remove from text.|text
normalize-case|Change text capitalization|Choose lowercase, uppercase or another supported capitalization rule.|text
regex-extract|Extract text with a pattern|Test your regular expression on actual values and choose which matches become columns.|text
tokenize|Split text into tokens|Choose how text is split into words or smaller pieces.|text
stem|Reduce words to stems|Choose a language and reduce related words to a shared stem.|text
tfidf-vectorize|Turn text into weighted features|Choose vocabulary limits and weighting settings for text features.|text
remove-stopwords|Remove selected common words|Choose a language word list and any additional words to remove.|text
text-tokens|Clean and split text|Control the language, token boundaries and cleanup rules used on your text.|text
detect-language|Identify text language|Choose the detection settings and inspect the assigned languages.|text
score-sentiment|Measure text sentiment|Choose the supported scoring method and inspect scores beside the original text.|text
extract-keywords|Find keywords|Choose how phrases are scored and how many keywords to retain.|text
topic-model|Discover text topics|Choose the topic model settings and inspect the terms and assignments it produces.|text
text-similarity|Compare text similarity|Choose the text fields and comparison method, then inspect the resulting scores.|text
tag-text|Label phrases and entities|Choose entity types or supply your own phrase dictionary.|text
sentence-embed|Create text embeddings|Choose the embedding model and output settings; model files may need to load.|text
assert-not-null|Check for missing values|Choose required columns and whether a failed check warns or stops the flow.|missing
assert-unique|Check for unique values|Choose individual or combined keys and decide how a failed check is handled.|categories
assert-range|Check allowed ranges|Set the acceptable limits and inspect values that fall outside them.|distribution
drift-detection|Compare data distributions|Choose reference data, columns and thresholds for detecting a distribution change.|distribution
join|Join tables side by side|Choose the matching fields and which matched or unmatched rows to retain.|join
union|Append tables vertically|Choose how columns from each table align and how mismatches are handled.|join
scd-merge|Update records with history|Choose record keys and how new or changed values affect the history table.|join
record-linkage|Match similar records|Choose comparison fields, similarity rules and acceptable match scores.|join
compare-tables|Compare two tables|Choose the keys and fields used to identify added, missing or changed records.|join
geocode-places|Match places to coordinates|Map place fields to a reference table and decide how ambiguous names are handled.|join
consolidate|Consolidate tables|Choose how the connected tables align and how repeated values are combined.|join
filter-rows|Keep or remove matching rows|Build conditions with real column values and inspect which rows match.|rows
keep-rows|Keep part of a table|Choose a row range or position rule and inspect the retained rows.|rows
keep-duplicates|Keep duplicate records|Choose which fields define duplicates and retain the matching records.|rows
reverse-rows|Reverse row order|Put the last record first and the first record last.|rows
sort-rows|Sort rows|Choose sort columns in priority order, with a direction for each.|rows
sample-rows|Take a sample of rows|Choose the sample size, sampling method and random seed.|rows
add-row-origin|Label where rows came from|Add an origin column with the name or value you specify.|shape
advanced-filter|Build an advanced row filter|Combine your conditions with an explicit expression and inspect matching rows.|rows
select-features|Choose useful features|Choose the evaluation method, target where needed and how many features to retain.|statistics
project-rows|Project data into fewer dimensions|Choose the projection method and output dimensions, then inspect the result.|statistics
learn-rules|Discover rules in data|Choose the fields and support or confidence limits used to find rules.|statistics
polynomial-features|Create interactions and powers|Choose numeric fields and polynomial degree, with explicit interaction controls.|shape
cluster-rows|Group similar records|Choose features, grouping method and its size or distance settings.|distribution
detect-anomalies|Find unusual records|Choose the detection method, input features and anomaly threshold.|distribution
geo-calculate|Calculate geographic values|Choose coordinate or shape columns and the geographic operation and units.|shape
relational-features|Calculate features from another table|Choose a reference table, matching keys and calculations to add to this table.|join
cluster-quality|Evaluate record groups|Choose group labels and features to calculate group-quality measures.|statistics
association-rules|Find items that occur together|Choose basket fields and minimum frequency and confidence for item relationships.|statistics
graph-analysis|Analyze a network|Choose source and destination fields and the network measures to calculate.|statistics
shortest-paths|Find shortest network paths|Choose network edges, a starting point and optional distance weights.|statistics
cluster-features|Create cluster-based features|Choose the input features and cluster settings for new numeric features.|distribution
lag-lead|Use a value from another time|Choose the row order, groups and number of rows to look backward or forward.|time
rolling-window|Calculate over a moving window|Choose the ordering, window size, grouping and calculation.|time
resample-series|Summarize by time period|Choose the time interval, grouping and how values within each interval are combined.|time
difference-series|Calculate changes over time|Choose the time order and distance between values to subtract.|time
autocorrelation|Compare a series with its past|Choose the series and lag range to measure repeating relationships.|time
decompose-series|Separate trend and seasonality|Choose the series, seasonal period and decomposition settings.|time
detect-changepoints|Find changes in a series|Choose the series and the method and threshold for detecting changes.|time
event-paths|Inspect event sequences|Choose event, time and entity fields to assemble ordered paths.|time
signal-detrend|Remove a slow drift|Choose the channels and whether to remove only the average or the best straight line from each session.|time
signal-calibrate|Calibrate to real units|Choose the channels, then multiply and add, or give two known readings to turn the board's numbers into units.|time
signal-filter|Filter frequencies|Choose the channels, the kind of filter and its cutoff in Hz to keep or remove a range of frequencies.|time
signal-notch|Remove mains hum|Choose the channels and the hum frequency, 50 or 60 Hz, to cut out electrical interference.|time
signal-smooth|Smooth a signal|Choose the channels, a method and a window to average out jitter and single bad readings.|time
signal-despike|Remove spikes|Choose the channels and how far from its neighbours a reading may be before it is replaced by the local median.|time
signal-envelope|Find the envelope|Choose the channels and a method to follow how large the swings of an oscillating signal are over time.|time
signal-peaks|Find peaks|Choose the channels and the height, spacing and prominence a peak must have to be marked in a true or false column.|time
signal-magnitude|Combine channels into one size|Choose two or more channels, such as accelerometer axes, to combine into a single vector length.|time
signal-resample|Resample to a fixed rate|Choose the channels and a new sample rate in Hz so every session has the same regular timing.|time
signal-spectrum|Show the frequencies in a signal|Choose the channels and a method to make a table of frequency against strength for each session.|time
signal-spectrogram|Show frequencies over time|Choose the channels and a window to make a table of strength by time and frequency.|time
signal-window-features|Describe windows of signal|Choose the channels, a window length and the features to calculate, one row per window with its label.|time
smote|Create synthetic minority records|Choose the target class and neighbor settings for new training records.|categories
random-oversample|Repeat minority training records|Choose the target class and desired balance, with a reproducible seed.|categories
random-undersample|Reduce majority training records|Choose the target class and how many training records to retain.|categories
smote-tomek|Create and clean training records|Choose synthetic sampling settings and remove overlapping class pairs.|categories
smote-enn|Create and refine training records|Choose synthetic sampling and neighbor-cleaning settings.|categories
near-miss|Select nearby majority records|Choose the neighbor rule and target balance for training records.|categories
aggregate-group-by|Group and summarize rows|Choose grouping columns and name the calculations that produce each summary row.|statistics
count-rows|Count rows|Produce a row count for the input table.|statistics
describe-statistics|Describe numeric columns|Choose columns and statistical measures to summarize their values.|statistics
correlation-matrix|Compare numeric relationships|Choose columns and a correlation method to measure pairwise relationships.|statistics
statistical-test|Compare groups statistically|Choose the test and inputs; inspect its assumptions and results.|statistics
regression-analysis|Analyze a numeric relationship|Choose the outcome, explanatory fields and regression settings.|statistics
forecast-series|Forecast future values|Choose the time series, forecast length and method settings.|time
adjust-p-values|Adjust multiple test results|Choose the probability column and the multiple-comparison correction method.|statistics
sample-size-calculator|Calculate a sample size|Set the statistical inputs and inspect the calculated sample size.|statistics
bootstrap-interval|Estimate an uncertainty interval|Choose the statistic, number of resamples, confidence level and seed.|statistics
goal-seek|Find an input for a target result|Choose the expression, desired result and the input that may vary.|statistics
what-if-table|Compare input scenarios|Choose the expressions and values to compare across scenarios.|statistics
linear-solver|Solve a constrained calculation|Define variables, the objective and allowed constraints.|statistics
fit-distribution|Fit a probability distribution|Choose numeric values and distributions to compare.|distribution
lorenz-curve|Describe concentration of values|Choose the amount and optional weights to calculate concentration measures.|distribution
kaplan-meier|Estimate survival over time|Choose elapsed time, event status and optional groups for a survival curve.|time
sessionize|Group events into sessions|Choose entity and timestamp fields and the gap that starts a new session.|time
event-windows|Summarize events in time windows|Choose event timing, window boundaries, groups and calculations.|time
image-resize|Resize images|Choose image fields, dimensions and how the aspect ratio is handled.|media
image-normalize|Normalize image values|Choose image fields, numeric range and channel normalization settings.|media
image-augment|Create image variations|Choose transformations, strengths and randomness for training images.|media
image-blur|Blur or sharpen pictures|Choose the image column, a method and a size to smooth noise away or make edges crisper.|media
image-edges|Find the edges in pictures|Choose the image column and a method such as Canny, with its thresholds, to make an edge picture.|media
image-threshold|Make pictures black and white|Choose the image column and how to split bright from dark, a fixed value, Otsu or an adaptive neighbourhood.|media
image-morphology|Grow, shrink and clean shapes|Choose the image column, an operation and the size of the brush to remove specks or fill holes in white shapes.|media
image-contrast|Change grey, contrast and brightness|Choose the image column and a method such as grey, equalise, brightness or gamma to prepare the pictures.|media
image-color-mask|Pick out a colour|Choose the image column and the range of hue, saturation and brightness that counts as the colour to keep.|media
image-texture|Describe texture|Choose the image column, how many neighbours and the radius to turn each picture into its local binary pattern.|media
image-shapes|Find outlines, lines and circles|Choose the image column and whether to trace the outlines of white shapes or find straight lines or circles, with the settings of each.|media
image-measure|Measure pictures as numbers|Choose the image column and which numbers to measure, such as brightness, white share, object count and sharpness.|media
image-quality-check|Check image quality|Choose quality measures and the thresholds used to flag images.|media
derive-column|Calculate a new column|Write a formula using existing columns and give the result a name.|shape
column-math|Calculate with numbers|Choose number columns and the mathematical operation to apply.|distribution
conditional-column|Create a column using conditions|Build rules and choose the result for matching and remaining rows.|shape
index-column|Add a row number|Choose the new column name, starting value and increment.|rows
duplicate-column|Copy a column|Choose a source column and a distinct name for the copy.|shape
rank-column|Rank values|Choose the values, direction, groups and handling of ties.|distribution
running-total|Calculate a running total|Choose the values, row order and groups used to accumulate totals.|time
percent-of-total|Calculate a share of the total|Choose the amount and grouping used as the denominator.|distribution
derive-columns|Calculate several columns|Define named formulas and control the order in which they are evaluated.|shape
fill-series|Fill a sequence of values|Choose the columns, sequence rule and range to fill.|rows
resample-waveform|Change audio sample rate|Choose the audio column and target samples per second.|media
mel-spectrogram|Create an audio spectrogram|Choose the audio field and time, frequency and scaling settings.|media
data-valuation|Estimate training-record value|Choose features, target and valuation settings to inspect record contributions.|statistics
ip-convert|Convert IP addresses|Choose the address field and the supported output representation.|shape
url-parse|Extract parts of a URL|Choose the URL field and parts such as host, path or query to extract.|text
custom-code|Run custom code|Choose the language and write code using the input table; inspect the output and errors before applying.|code
`.trim();

export const NODE_DEFINITIONS: Readonly<Record<string, NodeDefinition>> =
  Object.fromEntries(
    definitions.split("\n").map((line) => {
      const [id, name, purpose, evidence] = line.split("|");
      return [id, { plain: name, purpose, evidence: evidence as EvidenceKind }];
    }),
  );

export const TASK_GROUPS = [
  "Clean and fix",
  "Rows and checks",
  "Columns and table shape",
  "Combine tables",
  "Prepare for modeling",
  "Summaries and statistics",
  "Text",
  "Dates and time",
  "Images and audio",
  "Specialized and code",
  "Sensors and signals",
  "Your steps",
];
const GROUPS: Record<TransformCategory, string> = {
  cleaning: TASK_GROUPS[0],
  row: TASK_GROUPS[1],
  validation: TASK_GROUPS[1],
  structural: TASK_GROUPS[2],
  derive: TASK_GROUPS[2],
  combine: TASK_GROUPS[3],
  encoding: TASK_GROUPS[4],
  scaling: TASK_GROUPS[4],
  imbalance: TASK_GROUPS[4],
  featureEngineering: TASK_GROUPS[4],
  mlprep: TASK_GROUPS[4],
  aggregate: TASK_GROUPS[5],
  text: TASK_GROUPS[6],
  datetime: TASK_GROUPS[7],
  timeseries: TASK_GROUPS[7],
  signal: TASK_GROUPS[10],
  imaging: TASK_GROUPS[8],
  audio: TASK_GROUPS[8],
  specialized: TASK_GROUPS[9],
  code: TASK_GROUPS[9],
  custom: TASK_GROUPS[11],
};
const HELP: Record<string, string> = {
  columns:
    "Choose the columns this step may change. Columns you do not select remain outside its scope.",
  column:
    "Choose the input column to read. Its current values and type are available in the data panel.",
  strategy:
    "Compare the available methods and choose how this operation should work on your data.",
  method:
    "Choose the calculation rule. Different methods can produce different results on the same values.",
  randomSeed:
    "Use the same seed to reproduce a random result on the same input. Changing it creates a different selection.",
  seed: "A fixed seed makes repeated runs reproducible on the same input.",
  threshold:
    "The boundary at which this rule takes effect. Inspect the distribution before choosing the boundary.",
  targetColumn:
    "Choose the outcome the calculation may learn from. This choice is never inferred from a column name.",
  joinKey:
    "Choose the column that identifies related records. Repeated keys can match more than one record.",
  keyPairs:
    "Match a column in the first input to a column in the second. All pairs participate in the match.",
  fillValue:
    "Enter the exact replacement value. Missing values and text containing only spaces are different.",
  failureMode:
    "Decide whether a failed check should stop processing or report a warning and continue.",
  groupBy:
    "Values are processed separately for each distinct combination of these columns.",
  groupColumns:
    "Rows sharing these values belong to the same group. Other groups are processed independently.",
  outputPrefix:
    "Prefix added to generated column names. Check the output preview for the full names.",
  outputColumn:
    "Name of the output column. An existing name may replace that column; inspect the result before applying.",
  newColumnName:
    "Give the calculated values a column name. Check that the name does not replace an input you want to keep.",
  outputName:
    "Name used for the resulting column or calculation in the output.",
  language:
    "Choose the language used by the text rules or code runtime. This affects how the input is interpreted.",
  pattern:
    "Enter the pattern to match. Test it against real values in the output preview.",
  delimiter:
    "The characters that separate items. Use the actual separator in your input, for example a comma or semicolon.",
  separator:
    "The characters written between joined values or field names. Spaces are preserved.",
  windowSize:
    "Number of observations included in each moving calculation. The row order determines which values are included.",
  timeColumn:
    "Choose the date or time that establishes the sequence. Check the sort order and any duplicate timestamps.",
  nComponents:
    "Number of dimensions to keep. More components preserve more detail and produce a wider output.",
  kNeighbors:
    "Number of nearby records used by the method. The input must contain enough eligible records.",
  confidenceLevel:
    "The requested coverage of the uncertainty interval. This is not a probability that an individual prediction is correct.",
  sampleSize:
    "Number of records to select or generate. The available input and sampling method determine the valid limit.",
  code: "Code runs only when you request a preview or run the flow. Use the language's table contract and inspect the result.",
  formula:
    "Build the expression using input column names. The preview shows its results on your data.",
};
const REFS: Partial<Record<TransformCategory, string>> = {
  cleaning: "https://scikit-learn.org/stable/modules/impute.html",
  scaling: "https://scikit-learn.org/stable/modules/preprocessing.html",
  encoding: "https://scikit-learn.org/stable/modules/preprocessing.html",
  imbalance: "https://imbalanced-learn.org/stable/user_guide.html",
  featureEngineering:
    "https://scikit-learn.org/stable/modules/feature_selection.html",
  row: "https://pandas.pydata.org/docs/user_guide/indexing.html",
  combine: "https://pandas.pydata.org/docs/user_guide/merging.html",
  structural: "https://pandas.pydata.org/docs/user_guide/reshaping.html",
  timeseries: "https://pandas.pydata.org/docs/user_guide/window.html",
  datetime: "https://pandas.pydata.org/docs/user_guide/timeseries.html",
  aggregate: "https://pandas.pydata.org/docs/user_guide/groupby.html",
  text: "https://pandas.pydata.org/docs/user_guide/text.html",
};
const friendly = (text: string) =>
  text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
export function fieldGuide(
  key: string,
  field: ParamsFieldSchema,
  node: NodeDefinition,
): FieldGuide {
  const isColumn =
    field.columnRole ||
    ([
      "columns",
      "multiselect",
      "keyPairs",
      "orderedColumns",
      "sortKeys",
    ].includes(field.type) &&
      /column|key/i.test(key));
  let help = field.description || HELP[key];
  if (!help) {
    if (field.type === "select" || field.enum)
      help = `Choose the ${field.label.toLowerCase()} used to ${node.plain.toLowerCase()}. The output preview lets you inspect the effect of your choice.`;
    else if (field.type === "number")
      help = `Set ${field.label.toLowerCase()} for this calculation.${field.minimum !== undefined ? ` Minimum: ${field.minimum}.` : ""}${field.maximum !== undefined ? ` Maximum: ${field.maximum}.` : ""}`;
    else if (isColumn)
      help =
        "Choose from the connected input. Review its type, missing values and examples before selecting.";
    else if (field.type === "boolean")
      help = `Turn this on to include “${field.label}” in this step. Turn it off to omit that behavior.`;
    else
      help = `Specify ${field.label.toLowerCase()} for this step. Changes are kept in your draft until you apply the settings.`;
  }
  // A new step does not apply until a choice outside "More options" is made (configurationIssues), so that default is a suggestion there, not what happens when it is left alone.
  const mustChoose = field.type === "select" && !field.advanced;
  const shownDefault = field.options?.find((o) => o.value === field.default)?.label ?? String(field.default);
  const defaults =
    field.default !== undefined && typeof field.default !== "object"
      ? mustChoose
        ? ` Usual choice: ${shownDefault}.`
        : ` When left unchanged: ${shownDefault}.`
      : "";
  const inputColumn =
    field.type === "string" &&
    /Column$|^blockLeft$|^blockRight$|^rightTimestampColumn$/.test(key) &&
    !/new|output|distance|sourceColumnName|indicator/i.test(key);
  return {
    inputColumn,
    label: field.label.replace(/\s*\(empty\s*=.*?\)/gi, "") || friendly(key),
    help: help + defaults,
    section: field.advanced
      ? "More options"
      : isColumn
        ? "Columns"
        : "What to do",
    example:
      field.placeholder ||
      field.suggestions?.[0]?.label ||
      field.options?.find((o) => o.hint)?.hint,
  };
}
// Where the tool's own name is wordier or stranger than the term people use.
const TERMS: Record<string, string> = {
  "add-row-origin": "Row Origin Columns",
  "add-rows": "Add Rows",
  "cast-type": "Type Casting",
  "column-select": "Select Columns",
  "deduplicate-rows": "Deduplication",
  "demote-header": "Demote Headers",
  "drop-constant-columns": "Drop Constant Columns",
  "drop-empty-records": "Drop Empty Rows and Columns",
  "drop-missing-rows": "Drop Missing Rows",
  "edit-cells": "Edit Cells",
  "explode-to-rows": "Explode to Rows",
  "geocode-places": "Geocoding",
  "impute-constant": "Constant Imputation",
  "impute-model": "Model-Based Imputation",
  "impute-statistic": "Statistical Imputation",
  melt: "Unpivot (Melt)",
  "normalize-delimited-tokens": "Delimited List Cleanup",
  pca: "PCA / SVD",
  pivot: "Pivot",
  "promote-header": "Promote Header Row",
  "split-dataset": "Train / Validation / Test Split",
  "z-score-standardization": "Standard Scaling (Z-Score)",
};

/** The standard name of a step's tool. */
export function standardName(transform: Pick<Transform, "id" | "name">): string {
  return TERMS[transform.id] ?? transform.name;
}

const presentationCache = new WeakMap<Transform, NodePresentation>();
export function presentationFor(transform: Transform): NodePresentation {
  const cached = presentationCache.get(transform);
  if (cached) return cached;
  const definition = NODE_DEFINITIONS[transform.id] ?? {
    plain: transform.name,
    purpose: transform.description ?? "Configure this saved operation.",
    evidence: "shape" as const,
  };
  const presentation: NodePresentation = {
    ...definition,
    name: standardName(transform),
    group: GROUPS[transform.category],
    fields: Object.fromEntries(
      Object.entries(transform.paramsSchema.properties).map(([key, schema]) => [
        key,
        fieldGuide(key, schema, definition),
      ]),
    ),
    references: REFS[transform.category] ? [REFS[transform.category]!] : [],
  };
  presentationCache.set(transform, presentation);
  return presentation;
}
export function configurationSummary(
  transform: Transform,
  params: Record<string, unknown>,
): string {
  if (params.columnStrategies && typeof params.columnStrategies === "object")
    return `${Object.keys(params.columnStrategies).length} columns · individual fill methods`;
  const names = Array.isArray(params.columns)
    ? params.columns.filter((v) => typeof v === "string")
    : [];
  const choice = Object.entries(params).find(
    ([key, value]) =>
      transform.paramsSchema.properties[key]?.type === "select" &&
      value != null,
  );
  const option = choice && transform.paramsSchema.properties[choice[0]];
  const method = choice
    ? (option?.options?.find((o) => String(o.value) === String(choice[1]))
        ?.label ?? friendly(String(choice[1])))
    : "";
  return (
    [
      names.length
        ? `${names.length} column${names.length === 1 ? "" : "s"}`
        : "",
      method,
    ]
      .filter(Boolean)
      .join(" · ") ||
    (Object.keys(params).length ? "Settings saved" : "Choose your settings")
  );
}
