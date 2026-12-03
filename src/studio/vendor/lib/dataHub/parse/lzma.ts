// LZMA and LZMA2 decoding, and the x86 branch filter that goes with them in 7-Zip archives. Written from the LZMA specification (the range decoder, the literal/match/rep state machine and the length and distance models).
// Everything is decoded into one output buffer whose size the container states, so the buffer is also the dictionary.

export class LzmaError extends Error {}

const kNumBitModelTotalBits = 11;
const kBitModelTotal = 1 << kNumBitModelTotalBits;
const kNumMoveBits = 5;
const PROB_INIT = kBitModelTotal >> 1;

class RangeDecoder {
  range = 0xffffffff;
  code = 0;
  pos: number;
  constructor(
    private readonly data: Uint8Array,
    start: number,
    private readonly end: number,
  ) {
    this.pos = start;
    if (end - start < 5 || data[start] !== 0) throw new LzmaError("The compressed data does not start like LZMA data.");
    for (let i = 1; i <= 4; i++) this.code = ((this.code << 8) | data[start + i]) >>> 0;
    this.pos = start + 5;
    if (this.code === this.range) throw new LzmaError("The compressed data is corrupt.");
  }
  private next(): number {
    if (this.pos >= this.end) throw new LzmaError("The compressed data ends too soon.");
    return this.data[this.pos++];
  }
  bit(probs: Uint16Array, index: number): number {
    const prob = probs[index];
    const bound = (this.range >>> kNumBitModelTotalBits) * prob;
    let symbol: number;
    if (this.code < bound) {
      probs[index] = prob + ((kBitModelTotal - prob) >>> kNumMoveBits);
      this.range = bound;
      symbol = 0;
    } else {
      probs[index] = prob - (prob >>> kNumMoveBits);
      this.code -= bound;
      this.range -= bound;
      symbol = 1;
    }
    if (this.range < 0x1000000) {
      this.range = (this.range << 8) >>> 0;
      this.code = ((this.code << 8) | this.next()) >>> 0;
    }
    return symbol;
  }
  direct(count: number): number {
    let result = 0;
    for (let i = 0; i < count; i++) {
      this.range >>>= 1;
      this.code = (this.code - this.range) >>> 0;
      const t = 0 - (this.code >>> 31);
      this.code = (this.code + (this.range & t)) >>> 0;
      if (this.code === this.range) throw new LzmaError("The compressed data is corrupt.");
      if (this.range < 0x1000000) {
        this.range = (this.range << 8) >>> 0;
        this.code = ((this.code << 8) | this.next()) >>> 0;
      }
      result = ((result << 1) + t + 1) >>> 0;
    }
    return result;
  }
  tree(probs: Uint16Array, offset: number, bits: number): number {
    let m = 1;
    for (let i = 0; i < bits; i++) m = (m << 1) + this.bit(probs, offset + m);
    return m - (1 << bits);
  }
  reverseTree(probs: Uint16Array, offset: number, bits: number): number {
    let m = 1;
    let symbol = 0;
    for (let i = 0; i < bits; i++) {
      const b = this.bit(probs, offset + m);
      m = (m << 1) + b;
      symbol |= b << i;
    }
    return symbol;
  }
}

const kNumPosBitsMax = 4;
const kNumStates = 12;
const kNumLenToPosStates = 4;
const kEndPosModelIndex = 14;
const kNumFullDistances = 1 << (kEndPosModelIndex >> 1);
const kNumAlignBits = 4;
const kMatchMinLen = 2;

class LenDecoder {
  choice = new Uint16Array(2).fill(PROB_INIT);
  low = new Uint16Array(16 << 3).fill(PROB_INIT);
  mid = new Uint16Array(16 << 3).fill(PROB_INIT);
  high = new Uint16Array(256).fill(PROB_INIT);
  decode(rc: RangeDecoder, posState: number): number {
    if (rc.bit(this.choice, 0) === 0) return rc.tree(this.low, posState << 3, 3);
    if (rc.bit(this.choice, 1) === 0) return 8 + rc.tree(this.mid, posState << 3, 3);
    return 16 + rc.tree(this.high, 0, 8);
  }
}

/** An LZMA decoder whose state (probabilities, recent distances) can carry over from one LZMA2 chunk to the next. */
class LzmaState {
  lc = 0;
  lp = 0;
  pb = 0;
  state = 0;
  rep0 = 0;
  rep1 = 0;
  rep2 = 0;
  rep3 = 0;
  literal = new Uint16Array(0);
  isMatch = new Uint16Array(kNumStates << kNumPosBitsMax);
  isRep = new Uint16Array(kNumStates);
  isRepG0 = new Uint16Array(kNumStates);
  isRepG1 = new Uint16Array(kNumStates);
  isRepG2 = new Uint16Array(kNumStates);
  isRep0Long = new Uint16Array(kNumStates << kNumPosBitsMax);
  posSlot = new Uint16Array(kNumLenToPosStates << 6);
  posDecoders = new Uint16Array(1 + kNumFullDistances - kEndPosModelIndex);
  align = new Uint16Array(1 << kNumAlignBits);
  len = new LenDecoder();
  repLen = new LenDecoder();

  setProps(byte: number): void {
    if (byte >= 9 * 5 * 5) throw new LzmaError("The LZMA properties are not valid.");
    this.lc = byte % 9;
    const rest = Math.floor(byte / 9);
    this.lp = rest % 5;
    this.pb = Math.floor(rest / 5);
    this.literal = new Uint16Array(0x300 << (this.lc + this.lp));
    this.reset();
  }

  /** Back to the probabilities and recent distances a fresh stream starts with. */
  reset(): void {
    for (const a of [this.literal, this.isMatch, this.isRep, this.isRepG0, this.isRepG1, this.isRepG2, this.isRep0Long, this.posSlot, this.posDecoders, this.align, this.len.choice, this.len.low, this.len.mid, this.len.high, this.repLen.choice, this.repLen.low, this.repLen.mid, this.repLen.high]) a.fill(PROB_INIT);
    this.state = 0;
    this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0;
  }

  /** Decodes into `out` from `outPos` until `outEnd`. `base` is where the dictionary starts (a dictionary reset in LZMA2). Returns the new position; stops early only at an end marker. */
  decode(rc: RangeDecoder, out: Uint8Array, outPos: number, outEnd: number, base: number): number {
    const pbMask = (1 << this.pb) - 1;
    const lpMask = (1 << this.lp) - 1;
    let pos = outPos;
    let { state, rep0, rep1, rep2, rep3 } = this;
    while (pos < outEnd) {
      const processed = pos - base;
      const posState = processed & pbMask;
      if (rc.bit(this.isMatch, (state << kNumPosBitsMax) + posState) === 0) {
        const prev = processed > 0 ? out[pos - 1] : 0;
        const offset = 0x300 * (((processed & lpMask) << this.lc) + (prev >> (8 - this.lc)));
        let symbol = 1;
        if (state >= 7) {
          let matchByte = out[pos - rep0 - 1];
          do {
            const matchBit = (matchByte >> 7) & 1;
            matchByte <<= 1;
            const b = rc.bit(this.literal, offset + ((1 + matchBit) << 8) + symbol);
            symbol = (symbol << 1) | b;
            if (matchBit !== b) break;
          } while (symbol < 0x100);
        }
        while (symbol < 0x100) symbol = (symbol << 1) | rc.bit(this.literal, offset + symbol);
        out[pos++] = symbol & 0xff;
        state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
        continue;
      }
      let length: number;
      if (rc.bit(this.isRep, state) !== 0) {
        if (processed === 0) throw new LzmaError("The compressed data is corrupt.");
        if (rc.bit(this.isRepG0, state) === 0) {
          if (rc.bit(this.isRep0Long, (state << kNumPosBitsMax) + posState) === 0) {
            state = state < 7 ? 9 : 11;
            out[pos] = out[pos - rep0 - 1];
            pos++;
            continue;
          }
        } else {
          let distance: number;
          if (rc.bit(this.isRepG1, state) === 0) distance = rep1;
          else {
            if (rc.bit(this.isRepG2, state) === 0) distance = rep2;
            else {
              distance = rep3;
              rep3 = rep2;
            }
            rep2 = rep1;
          }
          rep1 = rep0;
          rep0 = distance;
        }
        length = this.repLen.decode(rc, posState);
        state = state < 7 ? 8 : 11;
      } else {
        rep3 = rep2;
        rep2 = rep1;
        rep1 = rep0;
        length = this.len.decode(rc, posState);
        state = state < 7 ? 7 : 10;
        // the distance
        const lenState = length < kNumLenToPosStates ? length : kNumLenToPosStates - 1;
        const slot = rc.tree(this.posSlot, lenState << 6, 6);
        if (slot < 4) rep0 = slot;
        else {
          const direct = (slot >> 1) - 1;
          let distance = ((2 | (slot & 1)) << direct) >>> 0;
          if (slot < kEndPosModelIndex) distance += rc.reverseTree(this.posDecoders, distance - slot, direct);
          else {
            distance = (distance + (rc.direct(direct - kNumAlignBits) << kNumAlignBits)) >>> 0;
            distance = (distance + rc.reverseTree(this.align, 0, kNumAlignBits)) >>> 0;
          }
          rep0 = distance;
          if (rep0 === 0xffffffff) {
            this.state = state;
            this.rep0 = rep0;
            this.rep1 = rep1;
            this.rep2 = rep2;
            this.rep3 = rep3;
            return pos; // the end marker
          }
        }
      }
      length += kMatchMinLen;
      if (rep0 >= processed) throw new LzmaError("The compressed data is corrupt (a match reaches before the start).");
      if (pos + length > outEnd) throw new LzmaError("The compressed data is corrupt (a match runs past the end).");
      let from = pos - rep0 - 1;
      for (let i = 0; i < length; i++) out[pos++] = out[from++];
    }
    this.state = state;
    this.rep0 = rep0;
    this.rep1 = rep1;
    this.rep2 = rep2;
    this.rep3 = rep3;
    return pos;
  }
}

/** A raw LZMA stream (the coder of a 7z folder): `properties` are the five bytes (lc/lp/pb, then the dictionary size). */
export function lzmaDecode(input: Uint8Array, properties: Uint8Array, outputSize: number): Uint8Array {
  if (properties.length < 5) throw new LzmaError("The LZMA properties are too short.");
  const state = new LzmaState();
  state.setProps(properties[0]);
  const out = new Uint8Array(outputSize);
  if (outputSize === 0) return out;
  const rc = new RangeDecoder(input, 0, input.length);
  const done = state.decode(rc, out, 0, outputSize, 0);
  if (done !== outputSize) throw new LzmaError("The compressed data ended before the expected size.");
  return out;
}

/** An LZMA2 stream: chunks, each LZMA-compressed or stored, with state and dictionary resets between them. */
export function lzma2Decode(input: Uint8Array, outputSize: number): Uint8Array {
  const out = new Uint8Array(outputSize);
  const state = new LzmaState();
  let pos = 0;
  let at = 0;
  let base = 0;
  let needProps = true;
  while (at < input.length) {
    const control = input[at++];
    if (control === 0) break;
    if (control === 1 || control === 2) {
      const size = ((input[at] << 8) | input[at + 1]) + 1;
      at += 2;
      if (control === 1) base = pos;
      if (pos + size > outputSize || at + size > input.length) throw new LzmaError("The compressed data is corrupt (a stored chunk is too long).");
      out.set(input.subarray(at, at + size), pos);
      at += size;
      pos += size;
      continue;
    }
    if (control < 0x80) throw new LzmaError("The LZMA2 data is corrupt (an unknown chunk type).");
    const unpacked = (((control & 0x1f) << 16) | (input[at] << 8) | input[at + 1]) + 1;
    const packed = ((input[at + 2] << 8) | input[at + 3]) + 1;
    at += 4;
    const mode = (control >> 5) & 3;
    if (mode === 3) base = pos;
    if (mode >= 2) {
      state.setProps(input[at++]);
      needProps = false;
    } else if (needProps) throw new LzmaError("The LZMA2 data is corrupt (no properties).");
    else if (mode === 1) state.reset();
    if (pos + unpacked > outputSize) throw new LzmaError("The compressed data is longer than expected.");
    const rc = new RangeDecoder(input, at, at + packed);
    const end = state.decode(rc, out, pos, pos + unpacked, base);
    if (end !== pos + unpacked) throw new LzmaError("An LZMA2 chunk ended before its size.");
    pos = end;
    at += packed;
  }
  if (pos !== outputSize) throw new LzmaError("The compressed data ended before the expected size.");
  return out;
}

const MASK_TO_ALLOWED = [true, true, true, false, true, false, false, false];
const MASK_TO_BIT_NUMBER = [0, 1, 2, 2, 3, 3, 3, 3];
const msByte = (b: number): boolean => b === 0 || b === 0xff;

/** The x86 branch converter (BCJ), undone: relative call and jump targets are turned back from absolute ones. */
export function bcjX86Decode(data: Uint8Array): Uint8Array {
  const buf = data.slice();
  const size = buf.length;
  if (size < 5) return buf;
  const ip = 5;
  let bufferPos = 0;
  let prevMask = 0;
  let prevPosT = -1;
  for (;;) {
    let p = bufferPos;
    const limit = size - 4;
    for (; p < limit; p++) if ((buf[p] & 0xfe) === 0xe8) break;
    bufferPos = p;
    if (p >= limit) break;
    prevPosT = bufferPos - prevPosT;
    if (prevPosT > 3) prevMask = 0;
    else {
      prevMask = (prevMask << (prevPosT - 1)) & 7;
      if (prevMask !== 0) {
        const b = buf[p + 4 - MASK_TO_BIT_NUMBER[prevMask]];
        if (!MASK_TO_ALLOWED[prevMask] || msByte(b)) {
          prevPosT = bufferPos;
          prevMask = ((prevMask << 1) & 7) | 1;
          bufferPos++;
          continue;
        }
      }
    }
    prevPosT = bufferPos;
    if (msByte(buf[p + 4])) {
      let src = ((buf[p + 4] << 24) | (buf[p + 3] << 16) | (buf[p + 2] << 8) | buf[p + 1]) >>> 0;
      let dest: number;
      for (;;) {
        dest = (src - (ip + bufferPos)) >>> 0;
        if (prevMask === 0) break;
        const index = MASK_TO_BIT_NUMBER[prevMask] * 8;
        const b = (dest >>> (24 - index)) & 0xff;
        if (!msByte(b)) break;
        src = (dest ^ ((1 << (32 - index)) - 1)) >>> 0;
      }
      buf[p + 4] = (~(((dest >>> 24) & 1) - 1)) & 0xff;
      buf[p + 3] = (dest >>> 16) & 0xff;
      buf[p + 2] = (dest >>> 8) & 0xff;
      buf[p + 1] = dest & 0xff;
      bufferPos += 5;
    } else {
      prevMask = ((prevMask << 1) & 7) | 1;
      bufferPos++;
    }
  }
  return buf;
}
