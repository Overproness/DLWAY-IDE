// DICOM (.dcm) tag reader — single-file, explicit-VR-little-endian only, metadata
// only. No series grouping, no implicit-VR, no compressed transfer syntaxes, no
// pixel decode — explicit scope cuts (this mirrors the existing metadata-only tier
// used for ply/obj/stl/gltf/heic elsewhere in this codebase). Only ever reads a
// bounded prefix of the file, never the (potentially huge) pixel data that
// normally follows the tags this cares about.

export interface DicomMeta {
  rows?: number;
  columns?: number;
  modality?: string;
  bitsAllocated?: number;
}

const PREAMBLE_BYTES = 132; // 128-byte preamble + 4-byte "DICM" marker
const PREFIX_BYTES = 64 * 1024;
const MAX_ELEMENTS = 20_000; // guard against a malformed/hostile file spinning forever

// Long-form explicit-VR elements: 2 reserved bytes + 4-byte length (vs. short-form's plain 2-byte length).
const LONG_FORM_VRS = new Set(["OB", "OW", "OF", "SQ", "UT", "UN"]);

function tagKey(group: number, element: number): string {
  return `${group.toString(16).padStart(4, "0")},${element.toString(16).padStart(4, "0")}`;
}

/** Reads a bounded prefix and walks explicit-VR-LE data elements for a handful of known tags. */
export async function readDicomMeta(file: File): Promise<DicomMeta> {
  const buffer = await file.slice(0, PREFIX_BYTES).arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (
    bytes.length < PREAMBLE_BYTES ||
    bytes[128] !== 0x44 || // D
    bytes[129] !== 0x49 || // I
    bytes[130] !== 0x43 || // C
    bytes[131] !== 0x4d // M
  ) {
    throw new Error('Not a valid DICOM file (missing "DICM" marker at byte 128).');
  }
  const view = new DataView(buffer);
  const meta: DicomMeta = {};
  let offset = PREAMBLE_BYTES;
  let elementCount = 0;

  while (offset + 8 <= bytes.length && elementCount < MAX_ELEMENTS) {
    elementCount++;
    const group = view.getUint16(offset, true);
    const element = view.getUint16(offset + 2, true);
    const vr = String.fromCharCode(bytes[offset + 4], bytes[offset + 5]);
    let valueOffset: number;
    let length: number;
    if (LONG_FORM_VRS.has(vr)) {
      if (offset + 12 > bytes.length) break;
      length = view.getUint32(offset + 8, true);
      valueOffset = offset + 12;
    } else {
      length = view.getUint16(offset + 6, true);
      valueOffset = offset + 8;
    }
    // Undefined-length sequences (0xFFFFFFFF) need item-based parsing to skip —
    // out of scope (no SQ/series support), so stop here rather than misreading.
    if (length === 0xffffffff || valueOffset + length > bytes.length) break;

    const key = tagKey(group, element);
    if (key === "0028,0010") {
      meta.rows = view.getUint16(valueOffset, true);
    } else if (key === "0028,0011") {
      meta.columns = view.getUint16(valueOffset, true);
    } else if (key === "0028,0100") {
      meta.bitsAllocated = view.getUint16(valueOffset, true);
    } else if (key === "0008,0060") {
      meta.modality = new TextDecoder("ascii")
        .decode(bytes.subarray(valueOffset, valueOffset + length))
        .trim();
    }

    offset = valueOffset + length;
    if (
      meta.rows !== undefined &&
      meta.columns !== undefined &&
      meta.modality !== undefined &&
      meta.bitsAllocated !== undefined
    ) {
      break;
    }
  }

  return meta;
}
