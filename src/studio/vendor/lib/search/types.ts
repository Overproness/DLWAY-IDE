import type { StudioView } from "@/lib/studio/views";

export type SearchModule = StudioView | "transform";
export type SearchKind = "module" | "tool" | "setting";
export type SearchFilter = "all" | "modules" | "tools" | "settings";

/** Feature destinations never identify project files, datasets, assets or graph objects. */
export interface SearchDestination {
  view: StudioView;
  action?: "studio-agent";
  surface?: SearchModule;
  toolId?: string;
  section?: string;
  anchor?: string;
}

/** Static application metadata only. No provider accepts user project content. */
export interface SearchDocument {
  id: string;
  module: SearchModule;
  kind: SearchKind;
  title: string;
  description?: string;
  location?: string;
  aliases?: readonly string[];
  fields?: readonly string[];
  destination: SearchDestination;
}

export interface SearchResult {
  document: SearchDocument;
  destination: SearchDestination;
  tier: number;
  score: number;
}
