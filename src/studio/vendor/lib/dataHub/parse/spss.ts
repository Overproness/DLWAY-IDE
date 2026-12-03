// SPSS system files (.sav), read in the browser. The format is the one PSPP documents ("PSPP System File Format"): a header, one record for each variable (name, label, type, print format, missing values), the value labels
// ("1 = Male, 2 = Female"), a few extension records (long variable names), then the data, either raw or in SPSS's bytecode compression. Numbers come out as numbers, text as text, dates (which SPSS keeps as seconds since
// 14 October 1582) as dates, system-missing values as blanks. The value labels are kept, and by default added beside the coded column as "gender (label)", so the codes are not lost.
import type { CellValue, Column, ColumnType, DataFrame } from "../../ml/preprocessing/types";

export interface SpssVariable {
  name: string;
  label: string | null;
  kind: "numeric" | "string";
  /** Bytes of a string variable. */
  width: number;
  /** How SPSS displays it: "F" numeric, "DATE", "DATETIME", "TIME", "A" string and so on. */
  format: string;
  /** "1" → "Male". The key is the value as a number, or the text of a string value. */
  valueLabels: Map<string | number, string>;
  /** Values the file declares as user-missing (discrete values and a range). */
  missing: { values: (number | string)[]; range: [number, number] | null };
}

export interface SpssFile {
  df: DataFrame;
  variables: SpssVariable[];
  fileLabel: string;
  product: string;
  cases: number;
  compressed: boolean;
}

export interface ReadSpssOptions {
  /** What is done with value labels: "add" a column of labels beside each coded column (default), "replace" the codes by their labels, or "none". */
  valueLabels?: "add" | "replace" | "none";
  /** Values the file declares user-missing: made blank ("null", the default) or kept. */
  userMissing?: "null" | "keep";
  /** Stop after this many cases. */
  rowLimit?: number;
}

const FORMAT_TYPES: Record<number, string> = {
  1: "A", 2: "AHEX", 3: "COMMA", 4: "DOLLAR", 5: "F", 6: "IB", 7: "PIBHEX", 8: "P", 9: "PIB", 10: "PK", 11: "RB", 12: "RBHEX", 15: "Z", 16: "N", 17: "E", 20: "DATE", 21: "TIME", 22: "DATETIME", 23: "ADATE",
  24: "JDATE", 25: "DTIME", 26: "WKDAY", 27: "MONTH", 28: "MOYR", 29: "QYR", 30: "WKYR", 31: "PCT", 32: "DOT", 33: "CCA", 34: "CCB", 35: "CCC", 36: "CCD", 37: "CCE", 38: "EDATE", 39: "SDATE", 40: "MTIME", 41: "YMDHMS",
};

// seconds from 1582-10-14 (SPSS's day zero) to 1970-01-01
const SPSS_EPOCH_OFFSET = 12219379200;
const SYSMIS = -Number.MAX_VALUE;

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

function dateText(seconds: number, withTime: boolean): string {
  const d = new Date((seconds - SPSS_EPOCH_OFFSET) * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return withTime ? `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` : day;
}

const DATE_FORMATS = new Set(["DATE", "ADATE", "EDATE", "SDATE", "JDATE", "MOYR", "WKYR", "QYR"]);

function decodeText(bytes: Uint8Array, encoding: string): string {
  let end = bytes.length;
  while (end > 0 && (bytes[end - 1] === 0x20 || bytes[end - 1] === 0)) end--;
  try {
    return new TextDecoder(encoding).decode(bytes.subarray(0, end));
  } catch {
    return new TextDecoder("utf-8").decode(bytes.subarray(0, end));
  }
}

/** Whether the bytes begin like an SPSS system file. */
export function isSpssFile(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x24 && bytes[1] === 0x46 && bytes[2] === 0x4c && (bytes[3] === 0x32 || bytes[3] === 0x33);
}

export function readSpss(input: ArrayBuffer | Uint8Array, options: ReadSpssOptions = {}): SpssFile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isSpssFile(bytes)) throw new Error("This is not an SPSS system file (.sav).");
  if (bytes[3] === 0x33) throw new Error("This is a compressed SPSS file (.zsav), which is not supported. Save it again as a plain .sav.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // the layout code is 2 or 3 in the file's own byte order, which says which order that is
  let little = true;
  if (view.getInt32(64, true) !== 2 && view.getInt32(64, true) !== 3) little = false;
  if (!little && view.getInt32(64, false) !== 2 && view.getInt32(64, false) !== 3) throw new Error("The SPSS file's header is not valid.");
  const i32 = (at: number): number => view.getInt32(at, little);
  const f64 = (at: number): number => view.getFloat64(at, little);

  const product = decodeText(bytes.subarray(4, 64), "windows-1252");
  const caseSize = i32(68);
  const compression = i32(72);
  const ncasesHeader = i32(80);
  const bias = f64(84);
  const fileLabel = decodeText(bytes.subarray(109, 173), "windows-1252");
  if (compression === 2) throw new Error("This SPSS file is compressed with zlib, which is not supported. Save it again as a plain .sav.");
  if (compression !== 0 && compression !== 1) throw new Error(`The SPSS file uses an unknown compression (${compression}).`);

  // The text encoding is declared in an extension record (subtype 3, code page); 65001 is UTF-8, 1252 Windows Latin 1.
  let encoding = "utf-8";
  interface RawVariable {
    index: number; // the slot (8-byte column) the variable starts at
    slots: number;
    width: number; // 0 numeric
    printFormat: number;
    missingKind: number;
    missingRaw: Uint8Array[];
  }
  const raw: RawVariable[] = [];
  const slotToVariable = new Map<number, RawVariable>();
  const longNames = new Map<string, string>();
  let slot = 0;
  let at = 176;
  let dataStart = -1;

  // The first pass reads the dictionary; strings are decoded once the encoding is known, so names and labels are kept as bytes.
  const rawNames: Uint8Array[] = [];
  const rawLabels: (Uint8Array | null)[] = [];
  const rawLabelSets: { labels: { value: Uint8Array; label: Uint8Array }[]; slots: number[] }[] = [];
  let extensionLong: Uint8Array | null = null;
  loop: while (at + 4 <= bytes.length) {
    const type = i32(at);
    at += 4;
    switch (type) {
      case 2: {
        const width = i32(at);
        const hasLabel = i32(at + 4);
        const nMissing = i32(at + 8);
        const printFormat = i32(at + 12);
        const name = bytes.slice(at + 20, at + 28);
        at += 28;
        let label: Uint8Array | null = null;
        if (hasLabel) {
          const length = i32(at);
          label = bytes.slice(at + 4, at + 4 + length);
          at += 4 + Math.ceil(length / 4) * 4;
        }
        const missingRaw: Uint8Array[] = [];
        for (let k = 0; k < Math.abs(nMissing); k++) missingRaw.push(bytes.slice(at + 8 * k, at + 8 * k + 8));
        at += 8 * Math.abs(nMissing);
        if (width === -1) {
          // a continuation of a long string: it only takes up a slot
          slot++;
          break;
        }
        const slots = width === 0 ? 1 : Math.ceil(width / 8);
        const variable: RawVariable = { index: slot, slots, width, printFormat, missingKind: nMissing, missingRaw };
        rawNames.push(name);
        rawLabels.push(label);
        raw.push(variable);
        slotToVariable.set(slot + 1, variable); // value label records count variables from 1
        slot++;
        break;
      }
      case 3: {
        const count = i32(at);
        at += 4;
        const labels: { value: Uint8Array; label: Uint8Array }[] = [];
        for (let k = 0; k < count; k++) {
          const value = bytes.slice(at, at + 8);
          const length = bytes[at + 8];
          labels.push({ value, label: bytes.slice(at + 9, at + 9 + length) });
          // the value takes 8 bytes, and the label with its length byte is padded to a multiple of 8
          at += 8 + Math.ceil((length + 1) / 8) * 8;
        }
        rawLabelSets.push({ labels, slots: [] });
        break;
      }
      case 4: {
        const n = i32(at);
        at += 4;
        const target = rawLabelSets[rawLabelSets.length - 1];
        for (let k = 0; k < n; k++) target?.slots.push(i32(at + 4 * k));
        at += 4 * n;
        break;
      }
      case 6: {
        const lines = i32(at);
        at += 4 + 80 * lines;
        break;
      }
      case 7: {
        const subtype = i32(at);
        const size = i32(at + 4);
        const count = i32(at + 8);
        const body = bytes.slice(at + 12, at + 12 + size * count);
        at += 12 + size * count;
        if (subtype === 3 && body.length >= 32) {
          const codePage = new DataView(body.buffer, body.byteOffset, body.byteLength).getInt32(28, little);
          if (codePage === 65001) encoding = "utf-8";
          else if (codePage === 1252 || codePage === 1250 + 2) encoding = "windows-1252";
          else if (codePage === 28591 || codePage === 819) encoding = "iso-8859-1";
          else if (codePage === 28605) encoding = "iso-8859-15";
        }
        if (subtype === 13) extensionLong = body;
        break;
      }
      case 999: {
        at += 4;
        dataStart = at;
        break loop;
      }
      default:
        throw new Error(`The SPSS file has a record of type ${type} that is not understood (at byte ${at - 4}).`);
    }
  }
  if (dataStart < 0) throw new Error("The SPSS file has no data section.");

  const name = (b: Uint8Array): string => decodeText(b, encoding);
  if (extensionLong) {
    for (const entry of name(extensionLong).split("\t")) {
      const eq = entry.indexOf("=");
      if (eq > 0) longNames.set(entry.slice(0, eq).trim(), entry.slice(eq + 1).trim());
    }
  }
  const variables: SpssVariable[] = raw.map((r, i) => {
    const short = name(rawNames[i]).trim();
    const format = FORMAT_TYPES[(r.printFormat >> 16) & 0xff] ?? "F";
    const missing: SpssVariable["missing"] = { values: [], range: null };
    if (r.missingKind !== 0) {
      const numeric = r.width === 0;
      const toValue = (b: Uint8Array): number | string => (numeric ? new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, little) : name(b));
      const vals = r.missingRaw.map(toValue);
      if (r.missingKind === -2 || r.missingKind === -3) {
        missing.range = [vals[0] as number, vals[1] as number];
        if (r.missingKind === -3 && vals[2] !== undefined) missing.values.push(vals[2]);
      } else missing.values.push(...vals);
    }
    return {
      name: longNames.get(short) ?? short,
      label: rawLabels[i] ? name(rawLabels[i]!).trim() || null : null,
      kind: r.width === 0 ? "numeric" : "string",
      width: r.width,
      format: r.width === 0 ? format : "A",
      valueLabels: new Map(),
      missing,
    };
  });
  // value labels attach to the variables the record lists (counted over the variable records, continuations included)
  for (const set of rawLabelSets) {
    for (const slotNumber of set.slots) {
      const variable = slotToVariable.get(slotNumber);
      const target = variable ? variables[raw.indexOf(variable)] : undefined;
      if (!target) continue;
      for (const { value, label } of set.labels) {
        const key = target.kind === "numeric" ? new DataView(value.buffer, value.byteOffset, 8).getFloat64(0, little) : name(value);
        target.valueLabels.set(key, name(label));
      }
    }
  }

  // ---- the data ----
  const nSlots = caseSize > 0 ? caseSize : slot;
  const limit = options.rowLimit ?? Infinity;
  const slotBytes = (b: Uint8Array, o: number): Uint8Array => b.subarray(o, o + 8);
  const body = bytes;
  const casesRead: Uint8Array[][] = [];
  if (compression === 0) {
    const total = ncasesHeader >= 0 ? ncasesHeader : Math.floor((body.length - dataStart) / (8 * nSlots));
    for (let c = 0; c < total && c < limit; c++) {
      const row: Uint8Array[] = [];
      for (let s = 0; s < nSlots; s++) row.push(slotBytes(body, dataStart + (c * nSlots + s) * 8));
      casesRead.push(row);
    }
  } else {
    let p = dataStart;
    let row: Uint8Array[] = [];
    const spaces = new Uint8Array(8).fill(0x20);
    const sysmis = new Uint8Array(8);
    new DataView(sysmis.buffer).setFloat64(0, SYSMIS, little);
    const numberBytes = (n: number): Uint8Array => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setFloat64(0, n, little);
      return b;
    };
    const push = (b: Uint8Array): void => {
      row.push(b);
      if (row.length === nSlots) {
        casesRead.push(row);
        row = [];
      }
    };
    outer: while (p + 8 <= body.length && casesRead.length < limit) {
      const codes = body.subarray(p, p + 8);
      p += 8;
      for (let k = 0; k < 8; k++) {
        const code = codes[k];
        if (code === 0) continue;
        if (code === 252) break outer;
        if (code === 253) {
          if (p + 8 > body.length) break outer;
          push(body.slice(p, p + 8));
          p += 8;
        } else if (code === 254) push(spaces);
        else if (code === 255) push(sysmis);
        else push(numberBytes(code - bias));
        if (casesRead.length >= limit) break outer;
      }
    }
  }

  // ---- the table ----
  const keep = options.userMissing !== "keep";
  const labelMode = options.valueLabels ?? "add";
  const columns: Column[] = [];
  const used = new Set<string>();
  const unique = (base: string): string => {
    let n = base || "column";
    for (let i = 2; used.has(n); i++) n = `${base || "column"}_${i}`;
    used.add(n);
    return n;
  };
  variables.forEach((variable, vi) => {
    const r = raw[vi];
    const values: CellValue[] = new Array<CellValue>(casesRead.length);
    const labelled: CellValue[] | null = labelMode !== "none" && variable.valueLabels.size > 0 ? new Array<CellValue>(casesRead.length) : null;
    const asDate = variable.kind === "numeric" && (DATE_FORMATS.has(variable.format) || variable.format === "DATETIME" || variable.format === "YMDHMS");
    const withTime = variable.format === "DATETIME" || variable.format === "YMDHMS";
    for (let c = 0; c < casesRead.length; c++) {
      const cell = casesRead[c];
      let value: CellValue = null;
      let key: string | number | null = null;
      if (variable.kind === "numeric") {
        const n = new DataView(cell[r.index].buffer, cell[r.index].byteOffset, 8).getFloat64(0, little);
        if (n === SYSMIS || Number.isNaN(n)) value = null;
        else {
          key = n;
          const userMissing = keep && (variable.missing.values.includes(n) || (variable.missing.range !== null && n >= variable.missing.range[0] && n <= variable.missing.range[1]));
          value = userMissing ? null : asDate ? dateText(n, withTime) : n;
        }
      } else {
        const chunks: Uint8Array[] = [];
        for (let s = 0; s < r.slots; s++) chunks.push(cell[r.index + s]);
        const joined = new Uint8Array(chunks.length * 8);
        chunks.forEach((chunk, i) => joined.set(chunk, i * 8));
        const text = decodeText(joined.subarray(0, r.width), encoding);
        key = text;
        value = text;
        if (keep && variable.missing.values.includes(text)) value = null;
      }
      values[c] = value;
      if (labelled) labelled[c] = key !== null && value !== null ? (variable.valueLabels.get(key) ?? (typeof value === "number" ? value : value)) : null;
    }
    const type: ColumnType = asDate ? "datetime" : variable.kind === "numeric" ? (values.every((v) => v === null || (typeof v === "number" && Number.isInteger(v))) ? "int64" : "float64") : "string";
    const columnName = unique(variable.name);
    if (labelled && labelMode === "replace") {
      columns.push({ name: columnName, type: "string", values: labelled.map((v) => (v === null ? null : String(v))) });
    } else {
      columns.push({ name: columnName, type, values });
      if (labelled && labelMode === "add") columns.push({ name: unique(`${variable.name} (label)`), type: "string", values: labelled.map((v) => (v === null ? null : String(v))) });
    }
  });
  return { df: { columns, rowCount: casesRead.length }, variables, fileLabel, product, cases: casesRead.length, compressed: compression === 1 };
}
