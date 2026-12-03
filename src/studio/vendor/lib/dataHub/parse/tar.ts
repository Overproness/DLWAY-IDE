export interface TarEntry {
  name: string;
  size: number;
  data: Uint8Array;
}

const BLOCK_SIZE = 512;

function readString(view: Uint8Array, start: number, length: number): string {
  let end = start;
  while (end < start + length && view[end] !== 0) end++;
  return new TextDecoder().decode(view.subarray(start, end));
}

function readOctal(view: Uint8Array, start: number, length: number): number {
  const str = readString(view, start, length).trim();
  return str ? parseInt(str, 8) : 0;
}

function isZeroBlock(view: Uint8Array, start: number): boolean {
  for (let i = 0; i < BLOCK_SIZE; i++) {
    if (view[start + i] !== 0) return false;
  }
  return true;
}

/** Reads a (non-compressed) POSIX/ustar tar archive. GNU long-name extensions are not supported. */
export function readTar(buffer: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;

  while (offset + BLOCK_SIZE <= buffer.length) {
    if (isZeroBlock(buffer, offset)) break; // end-of-archive marker

    const name = readString(buffer, offset, 100);
    const size = readOctal(buffer, offset + 124, 12);
    const typeflag = String.fromCharCode(buffer[offset + 156] || 0);
    const magic = readString(buffer, offset + 257, 6);
    const prefix = magic === "ustar" ? readString(buffer, offset + 345, 155) : "";
    const fullName = prefix ? `${prefix}/${name}` : name;

    offset += BLOCK_SIZE;
    if ((typeflag === "0" || typeflag === "\0") && fullName) {
      entries.push({ name: fullName, size, data: buffer.subarray(offset, offset + size) });
    }
    offset += Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
  }

  return entries;
}
