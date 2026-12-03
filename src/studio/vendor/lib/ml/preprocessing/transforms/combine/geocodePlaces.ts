// Geocode from a table of your own places: the first table has rows with a city (and, to tell Springfield from Springfield, a country or a state); the second is the gazetteer: a table of place names with their
// coordinates (and, if it has them, country, state, population and other names). Each row gets the coordinates of the place its name matches, and where the second table has no such place the built-in list of
// large cities and countries is tried, when asked. A column of the second table that is not named is found by its name (name, city or place; lat or latitude; lon, lng or longitude).

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { buildGazetteer, type CustomPlace } from "../../../../geo/customGazetteer";
import { geocode } from "../../../../geo/gazetteer";

type Params = Record<string, unknown>;
interface State {
  other: { columns: Column[]; rowCount: number };
}

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const numberOr = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
const asNumber = (v: CellValue | undefined): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
const asText = (v: CellValue | undefined): string => (v === null || v === undefined ? "" : String(v));

/** The column of the second table meant by a setting: the one named, or the first whose name looks like one of the patterns. */
function pick(columns: readonly Column[], named: string, patterns: RegExp[]): Column | undefined {
  if (named) return columns.find((c) => c.name === named);
  for (const pattern of patterns) {
    const found = columns.find((c) => pattern.test(c.name.trim()));
    if (found) return found;
  }
  return undefined;
}

export const geocodePlaces: Transform<Params, State> = {
  id: "geocode-places",
  name: "Geocode from a table of places",
  category: "combine",
  priority: 9,
  description: "Give rows a place on the map from your own table of places (names with coordinates): matched without case or accents, by other names, with a country or state to tell places apart, and, if asked, by a name one slip away. Places your table lacks can be looked up in the built-in list.",
  workerRequired: false,
  trainingOnly: false,
  multiInput: true,
  paramsSchema: {
    properties: {
      cityColumn: { type: "string", label: "Column with the place name (in this table)", default: "" },
      countryColumn: { type: "string", label: "Column with the country (optional)", default: "" },
      regionColumn: { type: "string", label: "Column with the state or province (optional)", default: "" },
      placeNameColumn: { type: "string", label: "Place name in the table of places (empty: name, city or place)", default: "", advanced: true },
      placeLatColumn: { type: "string", label: "Latitude in the table of places (empty: lat or latitude)", default: "", advanced: true },
      placeLonColumn: { type: "string", label: "Longitude in the table of places (empty: lon, lng or longitude)", default: "", advanced: true },
      placeCountryColumn: { type: "string", label: "Country in the table of places (empty: country)", default: "", advanced: true },
      placeRegionColumn: { type: "string", label: "State or province in the table of places (empty: state, province or region)", default: "", advanced: true },
      placeAliasColumn: { type: "string", label: "Other names in the table of places, separated by ; (empty: alias or aliases)", default: "", advanced: true },
      placePopulationColumn: { type: "string", label: "Size in the table of places, to choose between places with one name (empty: population)", default: "", advanced: true },
      fuzzy: { type: "number", label: "A name may be this many letters wrong (0 = exactly)", default: 0, minimum: 0, maximum: 2 },
      useBuiltIn: { type: "boolean", label: "Look in the built-in list when the table of places has no such place", default: true },
      outputName: { type: "string", label: "Prefix of the new columns", default: "geo", allowNewColumn: true },
    },
    required: ["cityColumn"],
  },
  validateParams: (p) => (text(p.cityColumn) === "" ? "Pick the column with the place name." : null),

  // Not invoked at runtime: multiInput routes execution through fitMulti / transformMulti.
  fit(): State {
    return { other: { columns: [], rowCount: 0 } };
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, multiInput transform, use fitMulti/transformMulti"] };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
  fitMulti(inputs: DataFrame[]): State {
    const other = inputs[1] ?? { columns: [], rowCount: 0 };
    return { other: { columns: other.columns, rowCount: other.rowCount } };
  },
  fitTransformMulti(inputs: DataFrame[], params: Params) {
    const state = this.fitMulti!(inputs, params);
    return { result: this.transformMulti!(inputs, params, state), state };
  },

  transformMulti(inputs: DataFrame[], params: Params, state: State): TransformResult {
    const df = inputs[0];
    const cols = state.other.columns;
    const nameCol = pick(cols, text(params.placeNameColumn), [/^(name|place|city|town|location|site)$/i, /name/i]);
    const latCol = pick(cols, text(params.placeLatColumn), [/^(lat|latitude)$/i, /^lat/i]);
    const lonCol = pick(cols, text(params.placeLonColumn), [/^(lon|lng|long|longitude)$/i, /^(lon|lng)/i]);
    if (!nameCol || !latCol || !lonCol) {
      const missing = [!nameCol && "the place name", !latCol && "the latitude", !lonCol && "the longitude"].filter(Boolean).join(", ");
      throw new Error(`The table of places has no column for ${missing}. Name them in the step's settings.`);
    }
    const countryCol = pick(cols, text(params.placeCountryColumn), [/^country$/i, /^(country|nation)/i]);
    const regionCol = pick(cols, text(params.placeRegionColumn), [/^(state|province|region)$/i]);
    const aliasCol = pick(cols, text(params.placeAliasColumn), [/^(alias|aliases|other.?names?|aka)$/i]);
    const sizeCol = pick(cols, text(params.placePopulationColumn), [/^(population|pop|size)$/i]);
    const places: CustomPlace[] = [];
    for (let i = 0; i < state.other.rowCount; i++) {
      const lat = asNumber(latCol.values[i]);
      const lon = asNumber(lonCol.values[i]);
      if (lat === null || lon === null) continue;
      places.push({
        name: asText(nameCol.values[i]),
        lat,
        lon,
        country: countryCol ? asText(countryCol.values[i]) : undefined,
        region: regionCol ? asText(regionCol.values[i]) : undefined,
        population: sizeCol ? (asNumber(sizeCol.values[i]) ?? undefined) : undefined,
        aliases: aliasCol ? asText(aliasCol.values[i]).split(";").map((s) => s.trim()).filter(Boolean) : undefined,
      });
    }
    const gazetteer = buildGazetteer(places);
    const cityCol = df.columns.find((c) => c.name === text(params.cityColumn));
    if (!cityCol) throw new Error(`There is no column "${text(params.cityColumn)}".`);
    const countryOfRows = text(params.countryColumn) ? df.columns.find((c) => c.name === text(params.countryColumn)) : undefined;
    const regionOfRows = text(params.regionColumn) ? df.columns.find((c) => c.name === text(params.regionColumn)) : undefined;
    const fuzzy = Math.max(0, Math.min(2, Math.trunc(numberOr(params.fuzzy, 0))));
    const useBuiltIn = params.useBuiltIn !== false;
    const n = df.rowCount;
    const lat: (number | null)[] = [];
    const lon: (number | null)[] = [];
    const match: string[] = [];
    const source: string[] = [];
    const place: (string | null)[] = [];
    const tally = { table: 0, builtIn: 0, none: 0, ambiguous: 0, fuzzy: 0 };
    for (let i = 0; i < n; i++) {
      const query = { city: asText(cityCol.values[i]), country: countryOfRows ? asText(countryOfRows.values[i]) : undefined, region: regionOfRows ? asText(regionOfRows.values[i]) : undefined };
      const own = gazetteer.geocode(query, fuzzy);
      if (own) {
        lat.push(own.lat);
        lon.push(own.lon);
        match.push(own.level);
        source.push("your table");
        place.push(own.place);
        tally.table++;
        if (own.level === "ambiguous") tally.ambiguous++;
        if (own.level === "fuzzy") tally.fuzzy++;
        continue;
      }
      const built = useBuiltIn ? geocode(query) : null;
      if (built) {
        lat.push(built.lat);
        lon.push(built.lon);
        match.push(built.level);
        source.push("built-in list");
        place.push(built.place);
        tally.builtIn++;
      } else {
        lat.push(null);
        lon.push(null);
        match.push("none");
        source.push("none");
        place.push(null);
        tally.none++;
      }
    }
    const prefix = text(params.outputName, "geo") || "geo";
    const added: { name: string; type: ColumnType; values: CellValue[] }[] = [
      { name: `${prefix}_lat`, type: "float64", values: lat },
      { name: `${prefix}_lon`, type: "float64", values: lon },
      { name: `${prefix}_match`, type: "string", values: match },
      { name: `${prefix}_source`, type: "string", values: source },
      { name: `${prefix}_place`, type: "string", values: place },
    ];
    const names = new Set(added.map((a) => a.name));
    const diagnostics = [`${tally.table} rows placed from your table of ${gazetteer.size} places${tally.builtIn ? `, ${tally.builtIn} from the built-in list` : ""}, ${tally.none} not found`];
    if (tally.fuzzy > 0) diagnostics.push(`${tally.fuzzy} name${tally.fuzzy === 1 ? " was" : "s were"} matched with a slip in the spelling (see ${prefix}_match)`);
    if (tally.ambiguous > 0) diagnostics.push(`${tally.ambiguous} row${tally.ambiguous === 1 ? " shares" : "s share"} a name with another place and nothing told them apart: the largest was taken (add the country or state)`);
    return { df: { ...df, columns: [...df.columns.filter((c) => !names.has(c.name)), ...added] }, diagnostics };
  },

  describeFit: () => "Looks places up in the second table",
};

registerTransform(geocodePlaces);
