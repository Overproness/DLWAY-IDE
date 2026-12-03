// A workbook that is locked with a password ("Encrypt with Password" in Excel) is not a ZIP package any more: it is a small compound file that holds the package encrypted (MS-OFFCRYPTO). With the password this opens it
// again: the key is worked out from the password the way Office works it out, checked against the file's own verifier (so a wrong password is said to be wrong, not read as garbage), and the package is decrypted.
// Both encryptions Office uses are read: Agile (Excel 2010 and later: AES-128 or 256 in CBC mode, SHA-1 to SHA-512) and Standard (Excel 2007: AES-128 or 256 in ECB mode, SHA-1). The AES itself is written out here
// because the browser's own cannot decrypt a block without padding, which is what the file has.
import * as XLSX from "xlsx";
import { XMLParser } from "fast-xml-parser";

export class OfficePasswordError extends Error {
  constructor(
    readonly kind: "needs-password" | "wrong-password" | "unsupported",
    message: string,
  ) {
    super(message);
    this.name = "OfficePasswordError";
  }
}

// ---- AES (decryption only) ------------------------------------------------------------------------------------------------------------------------

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
const rotl8 = (x: number, n: number): number => ((x << n) | (x >> (8 - n))) & 0xff;
(() => {
  let p = 1;
  let q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x11b : 0)) & 0xff;
    q = (q ^ (q << 1)) & 0xff;
    q = (q ^ (q << 2)) & 0xff;
    q = (q ^ (q << 4)) & 0xff;
    if (q & 0x80) q ^= 0x09;
    const x = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4);
    SBOX[p] = (x ^ 0x63) & 0xff;
  } while (p !== 1);
  SBOX[0] = 0x63;
  for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
})();

const xtime = (a: number): number => ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
function gmul(a: number, b: number): number {
  let result = 0;
  let x = a;
  for (let y = b; y > 0; y >>= 1) {
    if (y & 1) result ^= x;
    x = xtime(x);
  }
  return result;
}
const MUL9 = new Uint8Array(256);
const MUL11 = new Uint8Array(256);
const MUL13 = new Uint8Array(256);
const MUL14 = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  MUL9[i] = gmul(i, 9);
  MUL11[i] = gmul(i, 11);
  MUL13[i] = gmul(i, 13);
  MUL14[i] = gmul(i, 14);
}

/** The round keys of an AES key of 16, 24 or 32 bytes. */
function expandKey(key: Uint8Array): { words: Uint8Array; rounds: number } {
  const nk = key.length / 4;
  if (![4, 6, 8].includes(nk)) throw new OfficePasswordError("unsupported", `An AES key of ${key.length} bytes is not one of 16, 24 or 32.`);
  const rounds = nk + 6;
  const w = new Uint8Array(16 * (rounds + 1));
  w.set(key);
  let rcon = 1;
  for (let i = nk; i < 4 * (rounds + 1); i++) {
    const t = w.slice((i - 1) * 4, i * 4);
    if (i % nk === 0) {
      const first = t[0];
      t[0] = SBOX[t[1]] ^ rcon;
      t[1] = SBOX[t[2]];
      t[2] = SBOX[t[3]];
      t[3] = SBOX[first];
      rcon = xtime(rcon);
    } else if (nk > 6 && i % nk === 4) {
      for (let k = 0; k < 4; k++) t[k] = SBOX[t[k]];
    }
    for (let k = 0; k < 4; k++) w[i * 4 + k] = w[(i - nk) * 4 + k] ^ t[k];
  }
  return { words: w, rounds };
}

/** One block decrypted in place at `offset` of `data`. */
function decryptBlock(schedule: { words: Uint8Array; rounds: number }, data: Uint8Array, offset: number): void {
  const { words, rounds } = schedule;
  const s = data.subarray(offset, offset + 16);
  const addRoundKey = (round: number): void => {
    for (let i = 0; i < 16; i++) s[i] ^= words[round * 16 + i];
  };
  const invShiftRowsAndSub = (): void => {
    const t = s.slice();
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) s[r + 4 * ((c + r) % 4)] = INV_SBOX[t[r + 4 * c]];
  };
  addRoundKey(rounds);
  for (let round = rounds - 1; round >= 1; round--) {
    invShiftRowsAndSub();
    addRoundKey(round);
    for (let c = 0; c < 4; c++) {
      const a0 = s[4 * c];
      const a1 = s[4 * c + 1];
      const a2 = s[4 * c + 2];
      const a3 = s[4 * c + 3];
      s[4 * c] = MUL14[a0] ^ MUL11[a1] ^ MUL13[a2] ^ MUL9[a3];
      s[4 * c + 1] = MUL9[a0] ^ MUL14[a1] ^ MUL11[a2] ^ MUL13[a3];
      s[4 * c + 2] = MUL13[a0] ^ MUL9[a1] ^ MUL14[a2] ^ MUL11[a3];
      s[4 * c + 3] = MUL11[a0] ^ MUL13[a1] ^ MUL9[a2] ^ MUL14[a3];
    }
  }
  invShiftRowsAndSub();
  addRoundKey(0);
}

/** AES decryption without padding, in CBC mode (with an IV) or ECB mode (without). The data is a whole number of 16-byte blocks. */
export function aesDecrypt(key: Uint8Array, data: Uint8Array, iv?: Uint8Array): Uint8Array {
  if (data.length % 16 !== 0) throw new OfficePasswordError("unsupported", "The encrypted data is not a whole number of blocks.");
  const schedule = expandKey(key);
  const out = data.slice();
  for (let offset = 0; offset < out.length; offset += 16) {
    decryptBlock(schedule, out, offset);
    if (iv) {
      const previous = offset === 0 ? iv : data.subarray(offset - 16, offset);
      for (let i = 0; i < 16; i++) out[offset + i] ^= previous[i];
    }
  }
  return out;
}

// ---- hashing ----------------------------------------------------------------------------------------------------------------------------------------

const HASH_NAMES: Record<string, string> = { SHA1: "SHA-1", "SHA-1": "SHA-1", SHA256: "SHA-256", SHA384: "SHA-384", SHA512: "SHA-512" };

async function digest(algorithm: string, ...parts: Uint8Array[]): Promise<Uint8Array> {
  const name = HASH_NAMES[algorithm.toUpperCase()];
  if (!name) throw new OfficePasswordError("unsupported", `The workbook uses the hash ${algorithm}, which is not supported.`);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const joined = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    joined.set(p, at);
    at += p.length;
  }
  return new Uint8Array(await crypto.subtle.digest(name, joined));
}

const utf16le = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out[2 * i] = c & 0xff;
    out[2 * i + 1] = c >> 8;
  }
  return out;
};
const u32 = (n: number): Uint8Array => new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/** A hash cut or padded (with 0x36) to the length of a key. */
function fitted(bytes: Uint8Array, length: number): Uint8Array {
  if (bytes.length >= length) return bytes.slice(0, length);
  const out = new Uint8Array(length).fill(0x36);
  out.set(bytes);
  return out;
}

// ---- the container ----------------------------------------------------------------------------------------------------------------------------------

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Whether the bytes are a compound file that holds an encrypted package (a password-protected workbook, document or presentation). */
export function isEncryptedOfficeFile(bytes: Uint8Array): boolean {
  if (bytes.length < 512 || !CFB_MAGIC.every((b, i) => bytes[i] === b)) return false;
  try {
    const cfb = XLSX.CFB.read(bytes, { type: "array" });
    return !!XLSX.CFB.find(cfb, "/EncryptedPackage") && !!XLSX.CFB.find(cfb, "/EncryptionInfo");
  } catch {
    return false;
  }
}

const streamOf = (cfb: unknown, name: string): Uint8Array => {
  const entry = XLSX.CFB.find(cfb, name);
  if (!entry || !entry.content) throw new OfficePasswordError("unsupported", `The file has no ${name.replace("/", "")} part.`);
  return Uint8Array.from(entry.content as ArrayLike<number>);
};

/** The package inside a password-protected Office file, decrypted. Throws an OfficePasswordError that says whether a password is needed, is wrong, or the encryption is one this does not read. */
export async function decryptOfficeFile(bytes: Uint8Array, password: string | undefined): Promise<Uint8Array> {
  if (!isEncryptedOfficeFile(bytes)) throw new OfficePasswordError("unsupported", "This is not a password-protected Office file.");
  if (password === undefined || password === "") throw new OfficePasswordError("needs-password", "This workbook is protected with a password. Enter it to open the workbook.");
  const cfb = XLSX.CFB.read(bytes, { type: "array" });
  const info = streamOf(cfb, "/EncryptionInfo");
  const encrypted = streamOf(cfb, "/EncryptedPackage");
  const major = info[0] | (info[1] << 8);
  const minor = info[2] | (info[3] << 8);
  if (major === 4 && minor === 4) return decryptAgile(info, encrypted, password);
  if ((major === 2 || major === 3 || major === 4) && minor === 2) return decryptStandard(info, encrypted, password);
  throw new OfficePasswordError("unsupported", `The workbook uses an encryption (version ${major}.${minor}) that is not supported.`);
}

const sizeOf = (encrypted: Uint8Array): number => {
  const low = encrypted[0] | (encrypted[1] << 8) | (encrypted[2] << 16) | (encrypted[3] << 24);
  const high = encrypted[4] | (encrypted[5] << 8) | (encrypted[6] << 16) | (encrypted[7] << 24);
  return (low >>> 0) + (high >>> 0) * 2 ** 32;
};

// ---- Standard encryption (Excel 2007) ----------------------------------------------------------------------------------------------------------------

async function decryptStandard(info: Uint8Array, encrypted: Uint8Array, password: string): Promise<Uint8Array> {
  const view = new DataView(info.buffer, info.byteOffset, info.byteLength);
  const headerSize = view.getUint32(8, true);
  const header = 12;
  const algorithm = view.getUint32(header + 8, true); // 0x660E AES-128, 0x660F AES-192, 0x6610 AES-256
  const hashAlgorithm = view.getUint32(header + 12, true); // 0x8004 SHA-1
  const keyBits = view.getUint32(header + 16, true);
  if (algorithm !== 0x660e && algorithm !== 0x660f && algorithm !== 0x6610) throw new OfficePasswordError("unsupported", "The workbook is encrypted with a cipher other than AES, which is not supported.");
  if (hashAlgorithm !== 0x8004) throw new OfficePasswordError("unsupported", "The workbook uses a hash other than SHA-1, which is not supported.");
  const verifier = header + headerSize;
  const saltSize = view.getUint32(verifier, true);
  const salt = info.slice(verifier + 4, verifier + 4 + saltSize);
  const encryptedVerifier = info.slice(verifier + 4 + saltSize, verifier + 20 + saltSize);
  const encryptedVerifierHash = info.slice(verifier + 24 + saltSize, verifier + 56 + saltSize);

  let h = await digest("SHA1", salt, utf16le(password));
  for (let i = 0; i < 50000; i++) h = await digest("SHA1", u32(i), h);
  const final = await digest("SHA1", h, u32(0));
  const xor = (pad: number): Uint8Array => {
    const buf = new Uint8Array(64).fill(pad);
    for (let i = 0; i < final.length; i++) buf[i] ^= final[i];
    return buf;
  };
  const x1 = await digest("SHA1", xor(0x36));
  const x2 = await digest("SHA1", xor(0x5c));
  const key = Uint8Array.from([...x1, ...x2]).slice(0, keyBits / 8);

  const check = aesDecrypt(key, encryptedVerifier);
  const checkHash = aesDecrypt(key, encryptedVerifierHash).slice(0, 20);
  if (!equal(await digest("SHA1", check), checkHash)) throw new OfficePasswordError("wrong-password", "The password is not right for this workbook.");
  const body = encrypted.slice(8);
  return aesDecrypt(key, body.slice(0, Math.floor(body.length / 16) * 16)).slice(0, sizeOf(encrypted));
}

// ---- Agile encryption (Excel 2010 and later) ---------------------------------------------------------------------------------------------------------

const BLOCK_KEY_VERIFIER_INPUT = Uint8Array.from([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79]);
const BLOCK_KEY_VERIFIER_VALUE = Uint8Array.from([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e]);
const BLOCK_KEY_KEY_VALUE = Uint8Array.from([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6]);
const SEGMENT = 4096;

type Attrs = Record<string, string>;

async function decryptAgile(info: Uint8Array, encrypted: Uint8Array, password: string): Promise<Uint8Array> {
  const xml = new TextDecoder("utf-8").decode(info.slice(8)).replace(/^﻿/, "").replace(/\0+$/, "");
  const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "", removeNSPrefix: true }).parse(xml) as {
    encryption?: { keyData?: Attrs; keyEncryptors?: { keyEncryptor?: { encryptedKey?: Attrs } | { encryptedKey?: Attrs }[] } };
  };
  const keyData = parsed.encryption?.keyData;
  const encryptors = parsed.encryption?.keyEncryptors?.keyEncryptor;
  const keyEncryptor = (Array.isArray(encryptors) ? encryptors : encryptors ? [encryptors] : []).find((e) => e.encryptedKey)?.encryptedKey;
  if (!keyData || !keyEncryptor) throw new OfficePasswordError("unsupported", "The workbook's encryption description cannot be read.");
  if (keyEncryptor.cipherAlgorithm !== "AES" || keyEncryptor.cipherChaining !== "ChainingModeCBC") throw new OfficePasswordError("unsupported", "The workbook uses a cipher other than AES in CBC mode, which is not supported.");

  const algorithm = keyEncryptor.hashAlgorithm;
  const salt = fromBase64(keyEncryptor.saltValue);
  const spin = Number(keyEncryptor.spinCount);
  const keyLength = Number(keyEncryptor.keyBits) / 8;
  let h = await digest(algorithm, salt, utf16le(password));
  for (let i = 0; i < spin; i++) h = await digest(algorithm, u32(i), h);
  const derive = async (blockKey: Uint8Array): Promise<Uint8Array> => fitted(await digest(algorithm, h, blockKey), keyLength);
  const iv = fitted(salt, 16);

  const verifierInput = aesDecrypt(await derive(BLOCK_KEY_VERIFIER_INPUT), fromBase64(keyEncryptor.encryptedVerifierHashInput), iv);
  const verifierValue = aesDecrypt(await derive(BLOCK_KEY_VERIFIER_VALUE), fromBase64(keyEncryptor.encryptedVerifierHashValue), iv);
  const expected = await digest(algorithm, verifierInput.slice(0, Number(keyEncryptor.saltSize)));
  if (!equal(expected, verifierValue.slice(0, expected.length))) throw new OfficePasswordError("wrong-password", "The password is not right for this workbook.");
  const key = aesDecrypt(await derive(BLOCK_KEY_KEY_VALUE), fromBase64(keyEncryptor.encryptedKeyValue), iv).slice(0, Number(keyData.keyBits) / 8);

  // the package is encrypted in segments of 4096 bytes, each with its own IV
  const dataSalt = fromBase64(keyData.saltValue);
  const dataAlgorithm = keyData.hashAlgorithm;
  const size = sizeOf(encrypted);
  const body = encrypted.subarray(8);
  const out = new Uint8Array(Math.ceil(body.length / SEGMENT) * SEGMENT);
  for (let segment = 0, offset = 0; offset < body.length; segment++, offset += SEGMENT) {
    const part = body.slice(offset, Math.min(offset + SEGMENT, body.length));
    const blocks = part.slice(0, Math.floor(part.length / 16) * 16);
    const segmentIv = fitted(await digest(dataAlgorithm, dataSalt, u32(segment)), 16);
    out.set(aesDecrypt(key, blocks, segmentIv), offset);
  }
  return out.slice(0, size);
}
