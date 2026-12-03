// NIfTI-1 (.nii/.nii.gz) header reader — metadata only, matching this codebase's
// existing tier for ply/obj/stl/gltf/heic: a real header parse, no voxel-array
// decode. Header is a fixed 348 bytes, so this only ever reads a small slice of
// the file (never the whole scan, which can be multi-GB).
// Spec: https://nifti.nimh.nih.gov/nifti-1/documentation/nifti1fields/nifti1fields_pages/header.html

export interface NiftiMeta {
  width?: number;
  height?: number;
  depth?: number;
  timepoints?: number;
  voxelDtype?: string;
  pixelDims?: number[];
}

const MAGIC_OFFSET = 344;
const HEADER_BYTES = 348;
// "n+1\0" (single-file .nii) or "ni1\0" (paired .hdr/.img — recognized, not supported, see DataHub.tsx isVolume).
const MAGIC_N_PLUS_1 = [0x6e, 0x2b, 0x31, 0x00];
const MAGIC_NI_1 = [0x6e, 0x69, 0x31, 0x00];

const DATATYPE_NAMES: Record<number, string> = {
  2: "uint8",
  4: "int16",
  8: "int32",
  16: "float32",
  32: "complex64",
  64: "float64",
  256: "int8",
  512: "uint16",
  768: "uint32",
  1024: "int64",
  1280: "uint64",
};

function matchesMagic(bytes: Uint8Array, offset: number, magic: number[]): boolean {
  for (let i = 0; i < magic.length; i++) {
    if (bytes[offset + i] !== magic[i]) return false;
  }
  return true;
}

/** Reads only the fixed 348-byte NIfTI-1 header (never the voxel data that follows it). */
export async function readNiftiMeta(file: File): Promise<NiftiMeta> {
  const buffer = await file.slice(0, HEADER_BYTES + 4).arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (
    bytes.length < HEADER_BYTES ||
    (!matchesMagic(bytes, MAGIC_OFFSET, MAGIC_N_PLUS_1) &&
      !matchesMagic(bytes, MAGIC_OFFSET, MAGIC_NI_1))
  ) {
    throw new Error("Not a valid NIfTI-1 file (missing header magic).");
  }
  const view = new DataView(buffer);
  // dim[0] (offset 40) is the number of dimensions actually used; dim[1..4]
  // (offsets 42/44/46/48) are width/height/depth/timepoints when present.
  const dim0 = view.getInt16(40, true);
  const dim1 = view.getInt16(42, true);
  const dim2 = view.getInt16(44, true);
  const dim3 = view.getInt16(46, true);
  const dim4 = view.getInt16(48, true);
  const datatype = view.getInt16(70, true);
  const pixdim: number[] = [];
  for (let i = 0; i <= dim0 && i < 8; i++) {
    pixdim.push(view.getFloat32(76 + i * 4, true));
  }
  return {
    width: dim0 >= 1 ? dim1 : undefined,
    height: dim0 >= 2 ? dim2 : undefined,
    depth: dim0 >= 3 ? dim3 : undefined,
    timepoints: dim0 >= 4 ? dim4 : undefined,
    voxelDtype: DATATYPE_NAMES[datatype] ?? `code_${datatype}`,
    pixelDims: pixdim,
  };
}
