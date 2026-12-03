import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

/**
 * Advertised in the file picker so users can select them, but not parsed yet —
 * lands as an opaque "binary" entry until its real parser phase ships (npz: Tier 6).
 */
function unsupportedPlaceholder(id: string, label: string, extensions: string[]): FormatDescriptor {
  return {
    id,
    label,
    category: "unsupported",
    datasetKind: "tabular",
    extensions,
    mimeTypes: [],
    sizeStrategy: "blob-reference",
    parserLocation: "worker",
    capabilities: { preview: false, fullParse: false, streaming: false },
    securityNotes: `${label} support is coming soon. This file will be stored but not parsed yet.`,
  };
}

export const picklePlaceholderFormat: FormatDescriptor = {
  ...unsupportedPlaceholder("pickle", "Python Pickle", [".pkl", ".pickle", ".pt", ".pth", ".joblib"]),
  securityNotes:
    "Pickle files can execute arbitrary code when loaded and are never parsed here. Convert to " +
    "SafeTensors or NPZ instead. The file will still be stored, but its contents are not read.",
};

registerFormat(picklePlaceholderFormat);
