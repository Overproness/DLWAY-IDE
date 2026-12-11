// What a version is called in Data Hub's Versions tab and its lineage chain.

import type { DatasetVersion } from "@/lib/dataHub/model/types";

export function describeVersion(version: DatasetVersion): string {
  if (version.label) return version.label;
  switch (version.createdBy) {
    case "import":
      return version.parentVersionId ? "re-import" : "original upload";
    case "transform":
      return "transform recipe applied";
    case "prepflow":
      return "PrepFlow output";
    case "sync":
      return "upstream sync";
    default:
      return "structure / manual change";
  }
}
