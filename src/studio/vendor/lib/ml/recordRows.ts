// Which row arrays an array of records was made from. A wide table's records (107 keys after one-hot encoding) are slow to read cell by
// cell: V8 keeps objects with that many keys as hash tables. Their rows are plain arrays, quick to read. Whoever makes records from rows
// notes it here, and code that reads every cell (packing a run's rows for its worker, hashing them for the run's record) reads the rows.
//
// The rows must hold, at each header's position, the value the record holds under that header.

export interface RecordRows {
  headers: string[];
  rows: unknown[][];
}

const registry = new WeakMap<object, () => RecordRows>();

/** Notes that `records` were made from `rows()`, in `headers` order. `rows` is called only when something asks. */
export function noteRecordRows(records: object, read: () => RecordRows): void {
  registry.set(records, read);
}

/** The rows `records` were made from, when that is known and they match in length, else null. */
export function recordRowsOf(records: object & { length: number }): RecordRows | null {
  const read = registry.get(records);
  if (!read) return null;
  const found = read();
  // With a header twice, a record keeps only the last of the two values: its row does not match it.
  if (found.rows.length !== records.length || new Set(found.headers).size !== found.headers.length) return null;
  return found;
}

const ROWS_PER_SLICE = 2000;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** `Number(record[name]) || 0` for each name, for the records at `picks`: from the rows when they are known, a slice of rows at a time with
 *  a pause between slices. */
export async function featureMatrix(records: readonly Record<string, unknown>[], picks: readonly number[], names: readonly string[]): Promise<number[][]> {
  const known = recordRowsOf(records);
  const positions = known ? names.map((name) => known.headers.indexOf(name)) : null;
  const fromRows = known && positions && positions.every((position) => position >= 0) ? { rows: known.rows, positions } : null;
  const out: number[][] = new Array(picks.length);
  for (let start = 0; start < picks.length; start += ROWS_PER_SLICE) {
    if (start > 0) await pause();
    const end = Math.min(picks.length, start + ROWS_PER_SLICE);
    for (let i = start; i < end; i++) {
      const features = new Array<number>(names.length);
      if (fromRows) {
        const cells = fromRows.rows[picks[i]];
        for (let f = 0; f < names.length; f++) features[f] = Number(cells[fromRows.positions[f]]) || 0;
      } else {
        const record = records[picks[i]];
        for (let f = 0; f < names.length; f++) features[f] = Number(record[names[f]]) || 0;
      }
      out[i] = features;
    }
  }
  return out;
}
