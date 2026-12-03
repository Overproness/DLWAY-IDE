import { featuresToTable, type ParsedTable, type GeoFeatureLike } from "./geoRows";

interface GeoJsonDoc {
  type: string;
  features?: GeoFeatureLike[];
  geometry?: unknown;
  properties?: Record<string, unknown> | null;
}

export function parseGeoJSON(text: string): ParsedTable {
  const doc = JSON.parse(text) as GeoJsonDoc;
  let features: GeoFeatureLike[];
  if (doc.type === "FeatureCollection") {
    features = doc.features ?? [];
  } else if (doc.type === "Feature") {
    features = [doc as GeoFeatureLike];
  } else if (doc.type) {
    // A bare geometry object (Point/LineString/Polygon/...) with no Feature wrapper.
    features = [{ type: "Feature", geometry: doc, properties: {} }];
  } else {
    features = [];
  }
  return featuresToTable(features);
}
