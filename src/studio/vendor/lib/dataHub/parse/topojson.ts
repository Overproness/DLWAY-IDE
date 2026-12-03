import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import { featuresToTable, type ParsedTable, type GeoFeatureLike } from "./geoRows";

export function parseTopoJSON(text: string): ParsedTable {
  const topology = JSON.parse(text) as Topology;
  const objectNames = Object.keys(topology.objects ?? {});
  const allFeatures: GeoFeatureLike[] = [];
  for (const name of objectNames) {
    const geojson = feature(topology, topology.objects[name] as GeometryCollection);
    const features = geojson.type === "FeatureCollection" ? geojson.features : [geojson];
    allFeatures.push(...(features as GeoFeatureLike[]));
  }
  return featuresToTable(allFeatures);
}
