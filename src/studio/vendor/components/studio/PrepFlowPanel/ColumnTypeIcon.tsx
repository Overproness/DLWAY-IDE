import type { ColumnType } from "@/lib/ml/preprocessing/types";
import type { SemanticType } from "@/lib/ml/preprocessing/columnSchema";

const TYPE_ICONS: Record<ColumnType, string> = {
  float64: "#",
  int64: "Z",
  string: "T",
  boolean: "B",
  datetime: "t",
  text: "¶",
  mediaRef: "▣",
  geometry: "◇",
  json: "{}",
  unknown: "?",
};

const SEMANTIC_ICONS: Record<SemanticType, string> = {
  email: "@",
  phone: "#T",
  currency: "$",
  percentage: "%",
  category: "▤",
  geospatial: "◇",
};

export function ColumnTypeIcon({ type, semanticType }: { type?: ColumnType; semanticType?: SemanticType }) {
  return (
    <span className="mr-1 font-mono text-[10px] text-muted-foreground" title={semanticType}>
      {semanticType ? SEMANTIC_ICONS[semanticType] : TYPE_ICONS[type ?? "unknown"]}
    </span>
  );
}
