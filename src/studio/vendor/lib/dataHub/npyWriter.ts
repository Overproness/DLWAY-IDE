// Inverse of parse/npy.ts::parseNpyArray — encodes a flat Float32Array + shape into a real
// .npy v1.0 file. Used by PrepFlow's imaging transforms (resize/normalize) to persist processed
// pixel tensors to OPFS in a format this app already knows how to read back (and that any real
// numpy/pandas consumer downstream can read too), rather than inventing an ad-hoc blob format.

const MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // "\x93NUMPY"

/** Encodes a row-major (C-order) Float32Array with the given shape as a .npy v1.0 file. */
export function encodeNpyFloat32(data: Float32Array, shape: number[]): Blob {
  return new Blob([npyFloat32Bytes(data, shape) as BlobPart], { type: "application/octet-stream" });
}

/** The same file as bytes. */
export function npyFloat32Bytes(data: Float32Array, shape: readonly number[]): Uint8Array {
  const shapeStr = shape.length === 1 ? `(${shape[0]},)` : `(${shape.join(", ")})`;
  let header = `{'descr': '<f4', 'fortran_order': False, 'shape': ${shapeStr}, }`;
  const preambleLen = 6 + 2 + 2; // magic (6) + version (2) + uint16 header-length field (2)
  // Pad so the total preamble+header length is a multiple of 64 — not required for this app's
  // own reader (parse/npy.ts trusts the stored header length), but keeps the file spec-compliant
  // for any real numpy/pandas consumer that reads it back outside the browser.
  const unpadded = preambleLen + header.length + 1; // +1 for the trailing "\n"
  const pad = (64 - (unpadded % 64)) % 64;
  header += " ".repeat(pad) + "\n";

  const headerBytes = new TextEncoder().encode(header);
  const buffer = new ArrayBuffer(preambleLen + headerBytes.length + data.byteLength);
  const bytes = new Uint8Array(buffer);
  bytes.set(MAGIC, 0);
  bytes[6] = 1; // major version
  bytes[7] = 0; // minor version
  new DataView(buffer).setUint16(8, headerBytes.length, true);
  bytes.set(headerBytes, preambleLen);
  new Float32Array(buffer, preambleLen + headerBytes.length, data.length).set(data);

  return bytes;
}
