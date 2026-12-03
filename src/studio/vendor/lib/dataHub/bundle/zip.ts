// A deliberately small ZIP implementation for .dlway bundles: every entry is STORED (no
// compression — Parquet, images and audio are already compressed, and JSON is small), written in
// one streaming pass, and read back through the central directory with Blob.slice, so a
// multi-gigabyte bundle is never held in memory in either direction.
//
// Why not fflate's streaming Unzip: for a STORED entry written with a data descriptor it has to find
// the end of the data by scanning for a signature, which arbitrary binary content can contain.
// Reading the central directory from the end of the File avoids that entirely.
//
// Limits: classic ZIP (no Zip64) — under 4 GiB total and 65,535 entries. The output opens in any
// standard unzip tool.

const LOCAL_HEADER = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIR = 0x06054b50;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const MAX_UINT32 = 0xffffffff;

let crcTable: Uint32Array | null = null;

function table(): Uint32Array {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  return crcTable;
}

/** Incremental CRC-32. Start with 0; pass the previous return value back in. */
export function crc32(data: Uint8Array, previous = 0): number {
  const t = table();
  let c = previous ^ 0xffffffff;
  for (let i = 0; i < data.length; i++) c = t[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

interface WrittenEntry {
  name: Uint8Array;
  flags: number;
  crc: number;
  size: number;
  offset: number;
}

export type ZipSink = (chunk: Uint8Array) => Promise<void>;

export class ZipWriter {
  private offset = 0;
  private readonly entries: WrittenEntry[] = [];
  private readonly stamp = dosDateTime(new Date());

  constructor(private readonly sink: ZipSink) {}

  get bytesWritten(): number {
    return this.offset;
  }

  private async emit(chunk: Uint8Array): Promise<void> {
    if (this.offset + chunk.length > MAX_UINT32) throw new Error("This bundle would be larger than 4 GB. Export fewer datasets or versions.");
    await this.sink(chunk);
    this.offset += chunk.length;
  }

  private localHeader(name: Uint8Array, flags: number, crc: number, size: number): Uint8Array {
    const buf = new Uint8Array(30 + name.length);
    const v = new DataView(buf.buffer);
    v.setUint32(0, LOCAL_HEADER, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, flags, true);
    v.setUint16(8, 0, true); // STORED
    v.setUint16(10, this.stamp.time, true);
    v.setUint16(12, this.stamp.date, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, size, true);
    v.setUint32(22, size, true);
    v.setUint16(26, name.length, true);
    v.setUint16(28, 0, true);
    buf.set(name, 30);
    return buf;
  }

  private checkCount(): void {
    if (this.entries.length >= 0xffff) throw new Error("This bundle has too many files for a single archive.");
  }

  async addBytes(path: string, data: Uint8Array): Promise<void> {
    this.checkCount();
    const name = new TextEncoder().encode(path);
    const crc = crc32(data);
    const offset = this.offset;
    await this.emit(this.localHeader(name, FLAG_UTF8, crc, data.length));
    await this.emit(data);
    this.entries.push({ name, flags: FLAG_UTF8, crc, size: data.length, offset });
  }

  /** Streams an entry whose CRC is only known at the end (written in a trailing data descriptor). */
  async addStream(path: string, stream: ReadableStream<Uint8Array>, opts: { signal?: AbortSignal; onBytes?: (bytes: number) => void } = {}): Promise<number> {
    this.checkCount();
    const name = new TextEncoder().encode(path);
    const flags = FLAG_UTF8 | FLAG_DATA_DESCRIPTOR;
    const offset = this.offset;
    await this.emit(this.localHeader(name, flags, 0, 0));
    const reader = stream.getReader();
    let crc = 0;
    let size = 0;
    try {
      for (;;) {
        opts.signal?.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        crc = crc32(value, crc);
        size += value.length;
        await this.emit(value);
        opts.onBytes?.(size);
      }
    } finally {
      reader.releaseLock();
    }
    const dd = new Uint8Array(16);
    const v = new DataView(dd.buffer);
    v.setUint32(0, DATA_DESCRIPTOR, true);
    v.setUint32(4, crc, true);
    v.setUint32(8, size, true);
    v.setUint32(12, size, true);
    await this.emit(dd);
    this.entries.push({ name, flags, crc, size, offset });
    return size;
  }

  async finish(): Promise<void> {
    const start = this.offset;
    for (const e of this.entries) {
      const buf = new Uint8Array(46 + e.name.length);
      const v = new DataView(buf.buffer);
      v.setUint32(0, CENTRAL_HEADER, true);
      v.setUint16(4, 20, true);
      v.setUint16(6, 20, true);
      v.setUint16(8, e.flags, true);
      v.setUint16(10, 0, true);
      v.setUint16(12, this.stamp.time, true);
      v.setUint16(14, this.stamp.date, true);
      v.setUint32(16, e.crc, true);
      v.setUint32(20, e.size, true);
      v.setUint32(24, e.size, true);
      v.setUint16(28, e.name.length, true);
      v.setUint32(42, e.offset, true);
      buf.set(e.name, 46);
      await this.emit(buf);
    }
    const end = new Uint8Array(22);
    const v = new DataView(end.buffer);
    v.setUint32(0, END_OF_CENTRAL_DIR, true);
    v.setUint16(8, this.entries.length, true);
    v.setUint16(10, this.entries.length, true);
    v.setUint32(12, this.offset - start, true);
    v.setUint32(16, start, true);
    await this.emit(end);
  }
}

export interface ZipEntry {
  name: string;
  size: number;
  crc: number;
  method: number;
  localHeaderOffset: number;
}

async function bytesAt(file: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await file.slice(start, end).arrayBuffer());
}

const NOT_A_ZIP = "This file isn't a valid DLWAY bundle (it isn't a readable zip archive).";

export async function readZipDirectory(file: Blob): Promise<ZipEntry[]> {
  if (file.size < 22) throw new Error(NOT_A_ZIP);
  const tailStart = Math.max(0, file.size - 22 - 0xffff);
  const tail = await bytesAt(file, tailStart, file.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === END_OF_CENTRAL_DIR) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(NOT_A_ZIP);
  const count = tail.getUint16(eocd + 10, true);
  const cdSize = tail.getUint32(eocd + 12, true);
  const cdOffset = tail.getUint32(eocd + 16, true);
  if (cdOffset + cdSize > file.size) throw new Error(NOT_A_ZIP);

  const cd = await bytesAt(file, cdOffset, cdOffset + cdSize);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== CENTRAL_HEADER) throw new Error(NOT_A_ZIP);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    const name = decoder.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    entries.push({
      name,
      method: cd.getUint16(p + 10, true),
      crc: cd.getUint32(p + 16, true),
      size: cd.getUint32(p + 24, true),
      localHeaderOffset: cd.getUint32(p + 42, true),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** The entry's bytes as a lazy Blob slice of the archive. Only STORED entries are supported. */
export async function entryBlob(file: Blob, entry: ZipEntry): Promise<Blob> {
  if (entry.method !== 0) throw new Error(`"${entry.name}" is compressed. DLWAY bundles store files uncompressed; re-export it from DLWAY.`);
  const header = await bytesAt(file, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  if (header.getUint32(0, true) !== LOCAL_HEADER) throw new Error(NOT_A_ZIP);
  const start = entry.localHeaderOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  if (start + entry.size > file.size) throw new Error(`"${entry.name}" is cut short. The bundle may be incomplete.`);
  return file.slice(start, start + entry.size);
}

export async function entryText(file: Blob, entry: ZipEntry): Promise<string> {
  const blob = await entryBlob(file, entry);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (crc32(bytes) !== entry.crc) throw new Error(`"${entry.name}" is damaged (checksum mismatch).`);
  return new TextDecoder().decode(bytes);
}
