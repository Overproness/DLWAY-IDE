import UTIF, { type IFD } from "utif2";

export interface TiffMeta {
  width: number;
  height: number;
  pageCount: number;
}

function firstNumericTagValue(ifd: IFD, tag: string): number {
  const value = ifd[tag];
  if (Array.isArray(value)) return Number(value[0] ?? 0);
  if (typeof value === "number") return value;
  return 0;
}

/** Reads TIFF dimensions from the IFD tags without decoding pixel data (which browsers can't do natively for TIFF). */
export function readTiffMeta(buffer: ArrayBuffer): TiffMeta {
  const ifds = UTIF.decode(buffer);
  const first = ifds[0];
  const width = first ? firstNumericTagValue(first, "t256") : 0;
  const height = first ? firstNumericTagValue(first, "t257") : 0;
  return { width, height, pageCount: ifds.length };
}
