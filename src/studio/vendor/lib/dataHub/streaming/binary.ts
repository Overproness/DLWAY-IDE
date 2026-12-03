// Binary frames: a board that sends numbers as bytes rather than as text, which is what fast sensors do (a 14-byte frame carries what a 50-character line would). A frame is fixed in size:
//
//   header (marks where a frame starts) · the fields, one after another · an optional checksum
//
// The person describes it: the header bytes in hex ("AA 55") and the fields as name:type, with an optional scale and offset ("ms:u32, ax:i16*0.001, temp:i16*0.01-40"). The decoder finds the
// header in the stream, checks the checksum and gives one set of numbers per good frame; when bytes are lost it looks for the next header, so one damaged frame does not spoil the rest.

export type FieldType = "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "f32" | "f64";
export type ChecksumKind = "none" | "sum8" | "xor8" | "crc8" | "crc16-ccitt" | "crc16-modbus";

export interface FrameField {
  /** A channel name, or "_" for bytes that are skipped. */
  name: string;
  type: FieldType;
  scale?: number;
  offset?: number;
}

export interface FrameSpec {
  /** The bytes every frame starts with. May be empty only where each message holds whole frames (MQTT, WebSocket). */
  header: number[];
  fields: FrameField[];
  littleEndian: boolean;
  checksum: ChecksumKind;
  /** What the checksum is worked out over: the fields, or the header and the fields. */
  checksumCovers: "fields" | "frame";
}

export const FIELD_SIZE: Record<FieldType, number> = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f32: 4, f64: 8 };
export const CHECKSUM_SIZE: Record<ChecksumKind, number> = { none: 0, sum8: 1, xor8: 1, crc8: 1, "crc16-ccitt": 2, "crc16-modbus": 2 };
export const CHECKSUM_LABELS: Record<ChecksumKind, string> = {
  none: "No checksum",
  sum8: "Sum of the bytes (low 8 bits)",
  xor8: "XOR of the bytes",
  crc8: "CRC-8 (polynomial 0x07)",
  "crc16-ccitt": "CRC-16 CCITT-FALSE",
  "crc16-modbus": "CRC-16 Modbus",
};
export const MAX_FRAME_BYTES = 512;
const MAX_HEADER_BYTES = 8;

export const payloadSize = (spec: Pick<FrameSpec, "fields">): number => spec.fields.reduce((sum, f) => sum + FIELD_SIZE[f.type], 0);
export const frameSize = (spec: FrameSpec): number => spec.header.length + payloadSize(spec) + CHECKSUM_SIZE[spec.checksum];
export const frameChannels = (spec: FrameSpec): string[] => spec.fields.filter((f) => f.name !== "_").map((f) => f.name);

/** Header bytes from text: "AA 55", "aa55", "0xAA,0x55" or "$" is not hex and is refused. */
export function parseHeader(text: string): number[] | { problem: string } {
  const cleaned = text.trim().replace(/0x/gi, "").replace(/[\s,;:-]+/g, "");
  if (cleaned === "") return [];
  if (!/^[0-9a-f]+$/i.test(cleaned) || cleaned.length % 2 !== 0) return { problem: "Write the header as pairs of hex digits, such as AA 55." };
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 2) bytes.push(parseInt(cleaned.slice(i, i + 2), 16));
  return bytes.length > MAX_HEADER_BYTES ? { problem: `A header of at most ${MAX_HEADER_BYTES} bytes.` } : bytes;
}

const NUMBER = String.raw`(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)`;
const FIELD = new RegExp(String.raw`^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(u8|i8|u16|i16|u32|i32|f32|f64)\s*(?:\*\s*(-?${NUMBER}))?\s*(?:([+-])\s*(${NUMBER}))?$`);

/** Fields from text: "ms:u32, ax:i16*0.001, _:u8, temp:i16*0.01-40". */
export function parseFields(text: string): FrameField[] | { problem: string } {
  const parts = text.split(/[,\n]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return { problem: "Describe the fields of a frame, such as ms:u32, ax:i16, ay:i16, az:i16." };
  const fields: FrameField[] = [];
  const names = new Set<string>();
  for (const part of parts) {
    const m = FIELD.exec(part);
    if (!m) return { problem: `"${part.slice(0, 30)}" is not a field. Write name:type, with a type from u8, i8, u16, i16, u32, i32, f32, f64, optionally *scale and +offset.` };
    const [, name, type, scale, sign, offset] = m;
    if (name !== "_") {
      if (names.has(name)) return { problem: `Two fields are called "${name}".` };
      names.add(name);
    }
    fields.push({ name, type: type as FieldType, ...(scale !== undefined ? { scale: Number(scale) } : {}), ...(offset !== undefined ? { offset: Number(offset) * (sign === "-" ? -1 : 1) } : {}) });
  }
  return names.size === 0 ? { problem: "At least one field must have a name other than _." } : fields;
}

/** Why a frame description cannot be used, or null. `streamed` is for a source that is a plain stream of bytes (USB, Bluetooth), where only the header says where a frame starts. */
export function frameProblem(spec: FrameSpec, streamed: boolean): string | null {
  if (spec.fields.length === 0 || frameChannels(spec).length === 0) return "Describe at least one field.";
  if (streamed && spec.header.length === 0) return "Give the frames a header (such as AA 55): without one there is no telling where a frame starts in a stream of bytes.";
  if (frameSize(spec) > MAX_FRAME_BYTES) return `A frame may hold at most ${MAX_FRAME_BYTES} bytes.`;
  return null;
}

export function checksum(kind: Exclude<ChecksumKind, "none">, bytes: Uint8Array): number {
  if (kind === "sum8") return bytes.reduce((s, b) => (s + b) & 0xff, 0);
  if (kind === "xor8") return bytes.reduce((s, b) => s ^ b, 0);
  if (kind === "crc8") {
    let crc = 0;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
    return crc;
  }
  let crc = 0xffff;
  if (kind === "crc16-ccitt") {
    for (const byte of bytes) {
      crc ^= byte << 8;
      for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc;
  }
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

export const hexBytes = (bytes: Uint8Array | readonly number[]): string => Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");

function readField(view: DataView, at: number, type: FieldType, little: boolean): number {
  switch (type) {
    case "u8": return view.getUint8(at);
    case "i8": return view.getInt8(at);
    case "u16": return view.getUint16(at, little);
    case "i16": return view.getInt16(at, little);
    case "u32": return view.getUint32(at, little);
    case "i32": return view.getInt32(at, little);
    case "f32": return view.getFloat32(at, little);
    case "f64": return view.getFloat64(at, little);
  }
}

export interface Decoded {
  /** One row of values per good frame, in the order of `frameChannels`. */
  frames: number[][];
  /** Runs of bytes that were not part of a good frame, with why. */
  bad: { hex: string; reason: string }[];
}

/** Takes the bytes of a stream as they come and gives the frames in them. */
export class FrameDecoder {
  readonly channels: string[];
  private readonly size: number;
  private pending: Uint8Array = new Uint8Array(0);
  /** Whether a good frame has been seen. Bytes before the first one are the tail of a frame cut off where listening began, and are not an error. */
  private started = false;
  /** Bytes since the last good frame that belong to no frame. */
  private lost: number[] = [];
  private lostCount = 0;
  private lostReason = "";

  constructor(private readonly spec: FrameSpec) {
    this.channels = frameChannels(spec);
    this.size = frameSize(spec);
  }

  private miss(bytes: Uint8Array, reason: string): void {
    this.lostCount += bytes.length;
    this.lostReason ||= reason;
    for (let i = 0; i < bytes.length && this.lost.length < 24; i++) this.lost.push(bytes[i]);
  }

  private reportLost(out: Decoded): void {
    if (this.lostCount > 0 && this.started) out.bad.push({ hex: hexBytes(this.lost) + (this.lostCount > this.lost.length ? " …" : ""), reason: `${this.lostReason} (${this.lostCount} byte${this.lostCount === 1 ? "" : "s"} skipped)` });
    this.lost = [];
    this.lostCount = 0;
    this.lostReason = "";
  }

  private checks(at: number): boolean {
    const { spec } = this;
    if (spec.checksum === "none") return true;
    const width = CHECKSUM_SIZE[spec.checksum];
    const end = at + this.size - width;
    const covered = this.pending.subarray(spec.checksumCovers === "frame" ? at : at + spec.header.length, end);
    const given = width === 1 ? this.pending[end] : spec.littleEndian ? this.pending[end] | (this.pending[end + 1] << 8) : (this.pending[end] << 8) | this.pending[end + 1];
    return checksum(spec.checksum, covered) === given;
  }

  private values(at: number): number[] {
    const { spec } = this;
    const view = new DataView(this.pending.buffer, this.pending.byteOffset + at, this.size);
    const out: number[] = [];
    let offset = spec.header.length;
    for (const field of spec.fields) {
      if (field.name !== "_") {
        const raw = readField(view, offset, field.type, spec.littleEndian);
        const value = raw * (field.scale ?? 1) + (field.offset ?? 0);
        out.push(Number.isFinite(value) ? value : NaN);
      }
      offset += FIELD_SIZE[field.type];
    }
    return out;
  }

  private headerAt(at: number): boolean {
    return this.spec.header.every((byte, i) => this.pending[at + i] === byte);
  }

  /** `wholeMessage`: these bytes are a complete message (MQTT, WebSocket), so nothing carries over to the next one. */
  push(bytes: Uint8Array, wholeMessage = false): Decoded {
    const out: Decoded = { frames: [], bad: [] };
    const joined = new Uint8Array(this.pending.length + bytes.length);
    joined.set(this.pending);
    joined.set(bytes, this.pending.length);
    this.pending = joined;
    let at = 0;
    while (this.pending.length - at >= this.size) {
      if (!this.headerAt(at)) {
        this.miss(this.pending.subarray(at, at + 1), "no header where a frame should start");
        at++;
        continue;
      }
      if (!this.checks(at)) {
        // The header may have turned up inside damaged data: look again from the next byte. With no header, the next frame is a frame's length on.
        const step = this.spec.header.length > 0 ? 1 : this.size;
        this.miss(this.pending.subarray(at, at + step), "the checksum does not match");
        at += step;
        continue;
      }
      this.reportLost(out);
      this.started = true;
      out.frames.push(this.values(at));
      at += this.size;
    }
    this.pending = this.pending.slice(at);
    if (wholeMessage && this.pending.length > 0) {
      this.miss(this.pending, "the message does not hold a whole number of frames");
      this.pending = new Uint8Array(0);
    }
    if (wholeMessage) {
      this.started = true;
      this.reportLost(out);
    } else if (this.lostCount > 4 * this.size) {
      // A long run of rubbish is worth saying even before the next good frame.
      this.started = true;
      this.reportLost(out);
    }
    return out;
  }
}

const C_TYPE: Record<FieldType, string> = { u8: "uint8_t", i8: "int8_t", u16: "uint16_t", i16: "int16_t", u32: "uint32_t", i32: "int32_t", f32: "float", f64: "double" };

/** The Arduino code that sends frames laid out as this description says, to copy into a sketch. */
export function arduinoSender(spec: FrameSpec): string {
  let skipped = 0;
  const members = spec.fields.map((f) => `  ${C_TYPE[f.type]} ${f.name === "_" ? `unused${++skipped}` : f.name};${f.scale !== undefined || f.offset !== undefined ? ` // value = raw * ${f.scale ?? 1} + ${f.offset ?? 0}` : ""}`);
  const lines: string[] = [];
  lines.push("struct __attribute__((packed)) Reading {", ...members, "};", "");
  if (!spec.littleEndian) lines.push("// The description says big-endian: AVR, ESP32 and ARM boards are little-endian, so swap the bytes of each value before sending.", "");
  const header = spec.header.map((b) => `0x${b.toString(16).toUpperCase().padStart(2, "0")}`).join(", ");
  const kind = spec.checksum;
  if (kind !== "none") {
    const body: Record<Exclude<ChecksumKind, "none">, string[]> = {
      sum8: ["uint8_t c = 0;", "while (n--) c += *p++;", "return c;"],
      xor8: ["uint8_t c = 0;", "while (n--) c ^= *p++;", "return c;"],
      crc8: ["uint8_t c = 0;", "while (n--) { c ^= *p++; for (int i = 0; i < 8; i++) c = (c & 0x80) ? (c << 1) ^ 0x07 : c << 1; }", "return c;"],
      "crc16-ccitt": ["uint16_t c = 0xFFFF;", "while (n--) { c ^= (uint16_t)(*p++) << 8; for (int i = 0; i < 8; i++) c = (c & 0x8000) ? (c << 1) ^ 0x1021 : c << 1; }", "return c;"],
      "crc16-modbus": ["uint16_t c = 0xFFFF;", "while (n--) { c ^= *p++; for (int i = 0; i < 8; i++) c = (c & 1) ? (c >> 1) ^ 0xA001 : c >> 1; }", "return c;"],
    };
    lines.push(`${CHECKSUM_SIZE[kind] === 1 ? "uint8_t" : "uint16_t"} checksum(const uint8_t *p, size_t n) {`, ...body[kind].map((l) => `  ${l}`), "}", "");
  }
  lines.push("void sendReading(const Reading &r) {");
  const parts: string[] = [];
  if (spec.header.length > 0) parts.push(`const uint8_t header[] = {${header}};`);
  if (kind !== "none") {
    if (spec.checksumCovers === "frame" && spec.header.length > 0) {
      parts.push("uint8_t covered[sizeof(header) + sizeof(r)];", "memcpy(covered, header, sizeof(header));", "memcpy(covered + sizeof(header), &r, sizeof(r));", "auto c = checksum(covered, sizeof(covered));");
    } else parts.push("auto c = checksum((const uint8_t *)&r, sizeof(r));");
  }
  if (spec.header.length > 0) parts.push("Serial.write(header, sizeof(header));");
  parts.push("Serial.write((const uint8_t *)&r, sizeof(r));");
  if (kind !== "none") parts.push("Serial.write((const uint8_t *)&c, sizeof(c));");
  lines.push(...parts.map((l) => `  ${l}`), "}");
  return lines.join("\n");
}
