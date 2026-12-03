// A gazetteer made from a table of the person's own places (stores, depots, villages, internal site codes), used to give rows a place on the map the way the built-in list does. Names are compared without
// case, accents or full stops; an alias column may hold other names for the same place; a country or a state narrows places that share a name; and a name that is one slip away from a place's may still
// match when asked to (a mistyped "Sprngfield"). Where several places carry the name, the largest by population is taken and the answer says it was ambiguous.
import { findCountry, fold } from "./gazetteer";
import { withinDistance } from "../ml/preprocessing/stringDistance";

export interface CustomPlace {
  name: string;
  lat: number;
  lon: number;
  country?: string;
  region?: string;
  population?: number;
  aliases?: string[];
}

export interface CustomGeocode {
  lat: number;
  lon: number;
  /** "exact" for a name that matches, "fuzzy" for one a slip away, "ambiguous" when several places had the name and the largest was taken. */
  level: "exact" | "fuzzy" | "ambiguous";
  place: string;
  /** How many places carried the name before the country and state were applied. */
  candidates: number;
}

export interface CustomGazetteer {
  size: number;
  geocode(query: { city?: string; country?: string; region?: string }, fuzzy?: number): CustomGeocode | null;
}

const countryKey = (c: string): string => findCountry(c)?.code ?? fold(c);

export function buildGazetteer(places: readonly CustomPlace[]): CustomGazetteer {
  const valid = places.filter((p) => p.name.trim() !== "" && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
  const byName = new Map<string, CustomPlace[]>();
  for (const place of valid) {
    for (const n of [place.name, ...(place.aliases ?? [])]) {
      const k = fold(n);
      if (k === "") continue;
      const list = byName.get(k);
      if (list) list.push(place);
      else byName.set(k, [place]);
    }
  }
  const names = [...byName.keys()];
  const narrow = (candidates: CustomPlace[], query: { country?: string; region?: string }): CustomPlace[] => {
    let out = candidates;
    if (query.country && query.country.trim() !== "") out = out.filter((p) => p.country !== undefined && p.country !== "" && countryKey(p.country) === countryKey(query.country as string));
    if (query.region && query.region.trim() !== "") out = out.filter((p) => p.region !== undefined && fold(p.region) === fold(query.region as string));
    return out;
  };
  return {
    size: valid.length,
    geocode(query, fuzzy = 0) {
      if (!query.city || query.city.trim() === "") return null;
      const wanted = fold(query.city);
      let level: CustomGeocode["level"] = "exact";
      let candidates = byName.get(wanted) ?? [];
      if (candidates.length === 0 && fuzzy > 0 && wanted.length >= 4) {
        // The closest name within the slip allowed (the first of equals in the table's order).
        let bestDistance = fuzzy + 1;
        let bestName: string | null = null;
        for (const n of names) {
          if (Math.abs(n.length - wanted.length) > fuzzy) continue;
          for (let d = 1; d <= fuzzy && d < bestDistance; d++) {
            if (withinDistance(wanted, n, d)) {
              bestDistance = d;
              bestName = n;
              break;
            }
          }
        }
        if (bestName !== null) {
          candidates = byName.get(bestName) ?? [];
          level = "fuzzy";
        }
      }
      if (candidates.length === 0) return null;
      const total = candidates.length;
      const narrowed = narrow(candidates, query);
      if (narrowed.length === 0) return null;
      const best = [...narrowed].sort((a, b) => (b.population ?? 0) - (a.population ?? 0))[0];
      return { lat: best.lat, lon: best.lon, level: narrowed.length > 1 || (total > 1 && !query.country && !query.region) ? "ambiguous" : level, place: best.name, candidates: total };
    },
  };
}
