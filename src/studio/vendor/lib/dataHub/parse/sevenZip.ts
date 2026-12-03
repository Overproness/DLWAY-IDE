// 7-Zip archives (.7z), opened in the browser. The container is the one 7-Zip documents (7zFormat.txt): a small signature header points to the archive's header, which describes the "folders" (each a chain of coders such as BCJ and
// LZMA2 turning one or more packed streams into one stream of bytes) and the files (names, sizes, which are empty, which are folders). The header is usually itself compressed, which is read first.
// Supported coders: Copy, LZMA, LZMA2, the x86 branch filter (BCJ), Deflate and Deflate64-free Deflate. BZip2, PPMd, the other branch filters and encrypted archives are named and refused rather than guessed.
import { inflateSync } from "fflate";
import { bcjX86Decode, lzma2Decode, lzmaDecode } from "./lzma";

export class SevenZipError extends Error {}

export interface SevenZipEntry {
  path: string;
  isDirectory: boolean;
  size: number;
  modified: Date | null;
  data: Uint8Array;
}

const SIGNATURE = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];

export function isSevenZip(bytes: Uint8Array): boolean {
  return bytes.length >= 32 && SIGNATURE.every((b, i) => bytes[i] === b);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

class Reader {
  pos = 0;
  constructor(readonly data: Uint8Array) {}
  byte(): number {
    if (this.pos >= this.data.length) throw new SevenZipError("The 7z header ends too soon.");
    return this.data[this.pos++];
  }
  bytes(n: number): Uint8Array {
    if (this.pos + n > this.data.length) throw new SevenZipError("The 7z header ends too soon.");
    const out = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  u32(): number {
    const b = this.bytes(4);
    return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  }
  u64(): number {
    const lo = this.u32();
    const hi = this.u32();
    return hi * 2 ** 32 + lo;
  }
  /** 7z's variable-length number: the leading one-bits of the first byte say how many bytes follow. */
  number(): number {
    const first = this.byte();
    let mask = 0x80;
    let value = 0;
    for (let i = 0; i < 8; i++) {
      if ((first & mask) === 0) {
        const high = first & (mask - 1);
        return value + high * 2 ** (8 * i);
      }
      value += this.byte() * 2 ** (8 * i);
      mask >>= 1;
    }
    return value;
  }
  bitVector(count: number): boolean[] {
    const out: boolean[] = [];
    let b = 0;
    let mask = 0;
    for (let i = 0; i < count; i++) {
      if (mask === 0) {
        b = this.byte();
        mask = 0x80;
      }
      out.push((b & mask) !== 0);
      mask >>= 1;
    }
    return out;
  }
  /** "All defined" byte, then a bit vector when not all are. */
  definedVector(count: number): boolean[] {
    return this.byte() !== 0 ? new Array<boolean>(count).fill(true) : this.bitVector(count);
  }
}

interface Coder {
  id: string;
  inStreams: number;
  outStreams: number;
  properties: Uint8Array;
}
interface Folder {
  coders: Coder[];
  bindPairs: { inIndex: number; outIndex: number }[];
  packedStreams: number[];
  unpackSizes: number[];
  crc: number | null;
  /** The first pack stream this folder reads. */
  firstPack: number;
}
interface StreamsInfo {
  packPos: number;
  packSizes: number[];
  folders: Folder[];
  /** Per folder: the sizes (and CRCs) of the files cut from its output. */
  substreams: { sizes: number[]; crcs: (number | null)[] }[];
}

const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

function readDigests(r: Reader, count: number): (number | null)[] {
  const defined = r.definedVector(count);
  return defined.map((d) => (d ? r.u32() : null));
}

function readFolder(r: Reader): Folder {
  const numCoders = r.number();
  const coders: Coder[] = [];
  let inTotal = 0;
  let outTotal = 0;
  for (let i = 0; i < numCoders; i++) {
    const flags = r.byte();
    const id = hex(r.bytes(flags & 0x0f));
    let inStreams = 1;
    let outStreams = 1;
    if (flags & 0x10) {
      inStreams = r.number();
      outStreams = r.number();
    }
    const properties = flags & 0x20 ? r.bytes(r.number()) : new Uint8Array(0);
    coders.push({ id, inStreams, outStreams, properties });
    inTotal += inStreams;
    outTotal += outStreams;
  }
  const bindPairs: Folder["bindPairs"] = [];
  for (let i = 0; i < outTotal - 1; i++) bindPairs.push({ inIndex: r.number(), outIndex: r.number() });
  const packedCount = inTotal - bindPairs.length;
  const packedStreams: number[] = [];
  if (packedCount === 1) {
    for (let i = 0; i < inTotal; i++) if (!bindPairs.some((b) => b.inIndex === i)) packedStreams.push(i);
  } else for (let i = 0; i < packedCount; i++) packedStreams.push(r.number());
  return { coders, bindPairs, packedStreams, unpackSizes: [], crc: null, firstPack: 0 };
}

function readStreamsInfo(r: Reader): StreamsInfo {
  const info: StreamsInfo = { packPos: 0, packSizes: [], folders: [], substreams: [] };
  let unpackCrcs: (number | null)[] = [];
  let haveSubstreams = false;
  for (;;) {
    const id = r.number();
    if (id === 0x00) break;
    if (id === 0x06) {
      info.packPos = r.number();
      const count = r.number();
      for (;;) {
        const sub = r.number();
        if (sub === 0x00) break;
        if (sub === 0x09) for (let i = 0; i < count; i++) info.packSizes.push(r.number());
        else if (sub === 0x0a) readDigests(r, count);
        else throw new SevenZipError(`The 7z header has an unknown pack property (${sub}).`);
      }
    } else if (id === 0x07) {
      if (r.number() !== 0x0b) throw new SevenZipError("The 7z header's folder list is missing.");
      const count = r.number();
      if (r.byte() !== 0) throw new SevenZipError("The 7z header keeps its folders in an external stream, which is not supported.");
      let pack = 0;
      for (let i = 0; i < count; i++) {
        const folder = readFolder(r);
        folder.firstPack = pack;
        pack += folder.packedStreams.length;
        info.folders.push(folder);
      }
      if (r.number() !== 0x0c) throw new SevenZipError("The 7z header's unpack sizes are missing.");
      for (const folder of info.folders) {
        const outs = folder.coders.reduce((n, c) => n + c.outStreams, 0);
        for (let k = 0; k < outs; k++) folder.unpackSizes.push(r.number());
      }
      for (;;) {
        const sub = r.number();
        if (sub === 0x00) break;
        if (sub === 0x0a) unpackCrcs = readDigests(r, info.folders.length);
        else throw new SevenZipError(`The 7z header has an unknown folder property (${sub}).`);
      }
      info.folders.forEach((f, i) => (f.crc = unpackCrcs[i] ?? null));
    } else if (id === 0x08) {
      haveSubstreams = true;
      const counts = info.folders.map(() => 1);
      let sub = r.number();
      if (sub === 0x0d) {
        for (let i = 0; i < info.folders.length; i++) counts[i] = r.number();
        sub = r.number();
      }
      const sizes: number[][] = info.folders.map((f, i) => {
        if (counts[i] === 0) return [];
        const out: number[] = [];
        if (sub === 0x09) {
          let sum = 0;
          for (let k = 0; k < counts[i] - 1; k++) {
            const s = r.number();
            out.push(s);
            sum += s;
          }
          out.push(mainSize(f) - sum);
        } else out.push(mainSize(f));
        return out;
      });
      if (sub === 0x09) sub = r.number();
      // CRCs for the streams whose folder does not carry one
      const needCrc: number[] = [];
      info.folders.forEach((f, i) => {
        if (!(counts[i] === 1 && f.crc !== null)) for (let k = 0; k < counts[i]; k++) needCrc.push(i);
      });
      let crcs: (number | null)[] = [];
      while (sub !== 0x00) {
        if (sub === 0x0a) crcs = readDigests(r, needCrc.length);
        else throw new SevenZipError(`The 7z header has an unknown substream property (${sub}).`);
        sub = r.number();
      }
      let used = 0;
      info.substreams = info.folders.map((f, i) => ({
        sizes: sizes[i],
        crcs: sizes[i].map(() => (counts[i] === 1 && f.crc !== null ? f.crc : (crcs[used++] ?? null))),
      }));
    } else throw new SevenZipError(`The 7z header has an unknown section (${id}).`);
  }
  if (!haveSubstreams) info.substreams = info.folders.map((f) => ({ sizes: [mainSize(f)], crcs: [f.crc] }));
  return info;
}

/** The size of a folder's final output: the out stream no bind pair consumes. */
function mainSize(folder: Folder): number {
  return folder.unpackSizes[mainOut(folder)];
}
function mainOut(folder: Folder): number {
  const outs = folder.unpackSizes.length;
  for (let i = 0; i < outs; i++) if (!folder.bindPairs.some((b) => b.outIndex === i)) return i;
  throw new SevenZipError("The 7z folder has no output stream.");
}

const METHODS: Record<string, string> = { "00": "Copy", "21": "LZMA2", "030101": "LZMA", "03030103": "BCJ", "0303011b": "BCJ2", "03030205": "PowerPC", "03030401": "IA64", "03030501": "ARM", "03030701": "ARMT", "03030805": "SPARC", "04": "x86 filter", "040108": "Deflate", "040109": "Deflate64", "040202": "BZip2", "030401": "PPMd", "06f10701": "AES-256 encryption" };

function runCoder(coder: Coder, inputs: Uint8Array[], outputSize: number): Uint8Array {
  switch (coder.id) {
    case "00":
      return inputs[0].subarray(0, outputSize);
    case "030101":
      return lzmaDecode(inputs[0], coder.properties, outputSize);
    case "21":
      return lzma2Decode(inputs[0], outputSize);
    case "03030103":
    case "04":
      return bcjX86Decode(inputs[0]).subarray(0, outputSize);
    case "040108": {
      const out = inflateSync(inputs[0]);
      return out.subarray(0, outputSize);
    }
    case "06f10701":
      throw new SevenZipError("This archive is encrypted with a password, which is not supported. Extract it with 7-Zip and add the files.");
    default:
      throw new SevenZipError(`This archive uses ${METHODS[coder.id] ?? `a compression method (${coder.id})`}, which is not supported. Extract it with 7-Zip and add the files.`);
  }
}

function decodeFolder(folder: Folder, data: Uint8Array, packOffsets: number[], packSizes: number[], base: number): Uint8Array {
  // start index of each coder's streams
  const inStart: number[] = [];
  const outStart: number[] = [];
  let i = 0;
  let o = 0;
  for (const c of folder.coders) {
    inStart.push(i);
    outStart.push(o);
    i += c.inStreams;
    o += c.outStreams;
  }
  const decodeOut = (outIndex: number): Uint8Array => {
    const coderIndex = outStart.findLastIndex((s) => s <= outIndex);
    const coder = folder.coders[coderIndex];
    if (coder.outStreams !== 1 || coder.inStreams !== 1) throw new SevenZipError(`This archive uses ${METHODS[coder.id] ?? coder.id}, which needs several streams and is not supported.`);
    const inIndex = inStart[coderIndex];
    const bound = folder.bindPairs.find((b) => b.inIndex === inIndex);
    let input: Uint8Array;
    if (bound) input = decodeOut(bound.outIndex);
    else {
      const k = folder.packedStreams.indexOf(inIndex);
      const pack = folder.firstPack + k;
      const start = base + packOffsets[pack];
      input = data.subarray(start, start + packSizes[pack]);
    }
    return runCoder(coder, [input], folder.unpackSizes[outIndex]);
  };
  return decodeOut(mainOut(folder));
}

const FILETIME_EPOCH = 11644473600000;

export interface ReadSevenZipOptions {
  /** Stop with an error when the files would add up to more than this many bytes. */
  maxBytes?: number;
}

export function readSevenZip(input: ArrayBuffer | Uint8Array, options: ReadSevenZipOptions = {}): SevenZipEntry[] {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isSevenZip(bytes)) throw new SevenZipError("This is not a 7z archive.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nextOffset = Number(view.getBigUint64(12, true));
  const nextSize = Number(view.getBigUint64(20, true));
  const nextCrc = view.getUint32(28, true);
  if (nextSize === 0) return []; // an empty archive
  const start = 32 + nextOffset;
  if (start + nextSize > bytes.length) throw new SevenZipError("The 7z archive is cut short.");
  let header = bytes.subarray(start, start + nextSize);
  if (crc32(header) !== nextCrc) throw new SevenZipError("The 7z archive's header is damaged (its checksum does not match).");

  // an encoded header is a stream that unpacks to the header
  for (let depth = 0; depth < 4; depth++) {
    const r = new Reader(header);
    const id = r.number();
    if (id === 0x17) {
      const info = readStreamsInfo(r);
      if (info.folders.length === 0) throw new SevenZipError("The 7z archive's encoded header is empty.");
      const offsets = packOffsetsOf(info);
      header = decodeFolder(info.folders[0], bytes, offsets, info.packSizes, 32 + info.packPos).slice();
      continue;
    }
    if (id !== 0x01) throw new SevenZipError("The 7z archive's header is not one this reader knows.");
    return readHeader(r, bytes, options);
  }
  throw new SevenZipError("The 7z archive's header is nested too deeply.");
}

function packOffsetsOf(info: StreamsInfo): number[] {
  const offsets: number[] = [];
  let at = 0;
  for (const size of info.packSizes) {
    offsets.push(at);
    at += size;
  }
  return offsets;
}

function readHeader(r: Reader, bytes: Uint8Array, options: ReadSevenZipOptions): SevenZipEntry[] {
  let streams: StreamsInfo = { packPos: 0, packSizes: [], folders: [], substreams: [] };
  let names: string[] = [];
  let emptyStream: boolean[] = [];
  let emptyFile: boolean[] = [];
  let modified: (Date | null)[] = [];
  let fileCount = 0;
  for (;;) {
    const id = r.number();
    if (id === 0x00) break;
    if (id === 0x02) {
      // archive properties: skipped
      for (;;) {
        const t = r.number();
        if (t === 0x00) break;
        r.bytes(r.number());
      }
    } else if (id === 0x03) {
      readStreamsInfo(r); // additional streams: not used
    } else if (id === 0x04) {
      streams = readStreamsInfo(r);
    } else if (id === 0x05) {
      fileCount = r.number();
      for (;;) {
        const type = r.number();
        if (type === 0x00) break;
        const size = r.number();
        const body = new Reader(r.bytes(size));
        if (type === 0x0e) emptyStream = body.bitVector(fileCount);
        else if (type === 0x0f) emptyFile = body.bitVector(emptyStream.filter(Boolean).length);
        else if (type === 0x11) {
          if (body.byte() !== 0) throw new SevenZipError("The 7z archive keeps file names in an external stream, which is not supported.");
          names = [];
          let current = "";
          const raw = body.bytes(body.data.length - 1);
          for (let i = 0; i + 1 < raw.length; i += 2) {
            const unit = raw[i] | (raw[i + 1] << 8);
            if (unit === 0) {
              names.push(current);
              current = "";
            } else current += String.fromCharCode(unit);
          }
        } else if (type === 0x14) {
          const defined = body.definedVector(fileCount);
          if (body.byte() !== 0) continue;
          modified = defined.map((d) => (d ? new Date(body.u64() / 10000 - FILETIME_EPOCH) : null));
        }
      }
    } else throw new SevenZipError(`The 7z header has an unknown section (${id}).`);
  }
  if (streams.folders.length === 0 && fileCount === 0) return [];

  // unpack each folder once and cut the files from it
  const offsets = packOffsetsOf(streams);
  const entries: SevenZipEntry[] = [];
  const total = streams.substreams.reduce((n, s) => n + s.sizes.reduce((a, b) => a + b, 0), 0);
  if (options.maxBytes !== undefined && total > options.maxBytes) throw new SevenZipError(`The files in this archive add up to ${total.toLocaleString()} bytes, more than the ${options.maxBytes.toLocaleString()} allowed.`);
  let folderIndex = -1;
  let folderData: Uint8Array | null = null;
  let within = 0;
  let cut = 0;
  let emptyIndex = 0;
  for (let f = 0; f < fileCount; f++) {
    const path = (names[f] ?? `file${f}`).replace(/\\/g, "/");
    const when = modified[f] ?? null;
    if (emptyStream[f]) {
      const isFile = emptyFile[emptyIndex++] === true;
      entries.push({ path, isDirectory: !isFile, size: 0, modified: when, data: new Uint8Array(0) });
      continue;
    }
    // the next stream of the next folder that still has one
    while (folderData === null || within >= streams.substreams[folderIndex].sizes.length) {
      folderIndex++;
      if (folderIndex >= streams.folders.length) throw new SevenZipError("The 7z archive lists more files than it holds data for.");
      within = 0;
      cut = 0;
      folderData = streams.substreams[folderIndex].sizes.length === 0 ? new Uint8Array(0) : decodeFolder(streams.folders[folderIndex], bytes, offsets, streams.packSizes, 32 + streams.packPos);
      if (streams.substreams[folderIndex].sizes.length === 0) folderData = null;
    }
    const size = streams.substreams[folderIndex].sizes[within];
    const data = folderData.slice(cut, cut + size);
    const expected = streams.substreams[folderIndex].crcs[within];
    if (expected !== null && expected !== undefined && crc32(data) !== expected) throw new SevenZipError(`${path} is damaged: its checksum does not match.`);
    cut += size;
    within++;
    entries.push({ path, isDirectory: false, size, modified: when, data });
  }
  return entries;
}
