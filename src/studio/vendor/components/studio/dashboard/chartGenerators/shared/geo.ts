// dashboard/chartGenerators/shared/geo.ts
// Bundled basemap topology (world countries + US states) for choropleth/symbol-map — embedded
// directly into each chart's generated code string, the same way every other chart embeds
// JSON.stringify(data). This avoids fetching an external/same-origin asset from inside the
// sandboxed srcDoc iframe (which has no reliable CORS story — see ChartArea.tsx's sandbox
// attr), at the cost of a larger generated script; both bundled files are pre-simplified to
// their lowest standard resolution (world-atlas's 110m, us-atlas's 10m) specifically to keep
// that cost small (~100-115KB each, only for widgets that actually use a geo chart type).
import worldTopology from "world-atlas/countries-110m.json";
import usTopology from "us-atlas/states-10m.json";

export type GeoScope = "world" | "us-states";

/** Emits `topojson.feature(...)`-ready setup — assumes the `topojson-client` UMD bundle is
 *  loaded in the iframe (see ChartArea.tsx's script tags, alongside d3). Produces `geoFeatures`,
 *  an array of GeoJSON Feature objects each with a `properties.name` to match data rows against. */
export function geoTopologySnippet(scope: GeoScope): string {
  const topology = scope === "us-states" ? usTopology : worldTopology;
  const objectKey = scope === "us-states" ? "states" : "countries";
  return `
const geoTopology = ${JSON.stringify(topology)};
const geoFeatures = topojson.feature(geoTopology, geoTopology.objects.${objectKey}).features;
`.trim();
}
