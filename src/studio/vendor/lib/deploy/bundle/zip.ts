// A bundle as one .zip, for download. The files are stored under their own paths, so unzipping gives the folder a host expects.
// fflate is loaded when a zip is asked for, not with the Studio.

import type { BundleFile } from "./files";

/** A fixed date, so the same bundle always zips to the same bytes. */
const ZIP_DATE = new Date(2000, 0, 1);

export async function zipBundle(files: BundleFile[], folder?: string): Promise<Uint8Array> {
  const { zipSync } = await import("fflate");
  const entries: Record<string, [Uint8Array, { mtime: Date; level: 0 | 6 }]> = {};
  for (const file of files) {
    // A model's weights are already dense floats and hardly compress; spending time on them gains nothing.
    entries[folder ? `${folder}/${file.path}` : file.path] = [file.bytes, { mtime: ZIP_DATE, level: file.path.endsWith(".bin") ? 0 : 6 }];
  }
  return zipSync(entries);
}
