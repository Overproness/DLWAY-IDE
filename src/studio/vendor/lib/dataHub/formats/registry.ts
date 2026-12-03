import type { FormatDescriptor } from "./types";

const formats = new Map<string, FormatDescriptor>();

export function registerFormat(d: FormatDescriptor): void {
  if (formats.has(d.id)) {
    throw new Error(
      `Duplicate format id: "${d.id}". Each format descriptor must have a unique stable id.`,
    );
  }
  formats.set(d.id, d);
}

export function getFormat(id: string): FormatDescriptor | undefined {
  return formats.get(id);
}

export function requireFormat(id: string): FormatDescriptor {
  const d = formats.get(id);
  if (!d) {
    throw new Error(
      `Unknown format id: "${id}". Make sure lib/dataHub/formats/index.ts is imported before detection runs.`,
    );
  }
  return d;
}

export function allFormats(): FormatDescriptor[] {
  return [...formats.values()];
}

/** All registered extensions, e.g. [".csv", ".tsv", ...] — drives every accept-list in the UI. */
export function acceptExtensions(): string[] {
  return allFormats().flatMap((f) => f.extensions);
}

/** For the hidden `<input type="file" accept="...">` fallback. */
export function acceptInputAttribute(): string {
  return acceptExtensions().join(",");
}

/** For `window.showOpenFilePicker({ types })`. */
export function acceptPickerTypes(): Array<{
  description: string;
  accept: Record<string, string[]>;
}> {
  return [{ description: "Data Files", accept: { "*/*": acceptExtensions() } }];
}
