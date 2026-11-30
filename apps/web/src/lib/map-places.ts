/**
 * F34 – geo dares: public places from OpenStreetMap (Overpass), loaded once on the settings page from the browser.
 * Only the chosen area (a zone's centre + radius) is sent – never a live position. Schools, kindergartens, childcare,
 * playgrounds and similar are excluded in the query and again here.
 */
import { OVERPASS_URL } from './reachability.js';

export const PLACE_CATEGORIES = {
  park: { label: '🌳 Parks', tags: [['leisure', 'park']] },
  cafe: { label: '☕ Cafés', tags: [['amenity', 'cafe']] },
  restaurant: { label: '🍽️ Restaurants', tags: [['amenity', 'restaurant']] },
  bar: { label: '🍺 Bars / pubs', tags: [['amenity', 'bar'], ['amenity', 'pub']] },
  supermarket: { label: '🛒 Supermarkets', tags: [['shop', 'supermarket']] },
  church: { label: '⛪ Places of worship', tags: [['amenity', 'place_of_worship']] },
  library: { label: '📚 Libraries', tags: [['amenity', 'library']] },
  station: { label: '🚉 Train stations', tags: [['railway', 'station']] },
  viewpoint: { label: '🔭 Viewpoints', tags: [['tourism', 'viewpoint']] },
  beach: { label: '🏖️ Beaches / lake shores', tags: [['natural', 'beach']] },
  museum: { label: '🏛️ Museums', tags: [['tourism', 'museum']] },
  monument: { label: '🗿 Monuments', tags: [['historic', 'monument'], ['historic', 'memorial']] },
  fountain: { label: '⛲ Fountains', tags: [['amenity', 'fountain']] },
} as const satisfies Record<string, { label: string; tags: readonly (readonly [string, string])[] }>;
export type PlaceCategory = keyof typeof PLACE_CATEGORIES;

/** Never offered as dares. */
const EXCLUDED_TAGS: [string, RegExp][] = [
  ['amenity', /^(school|kindergarten|childcare|college|university|social_facility|clinic|hospital|doctors|prison)$/],
  ['leisure', /^(playground|schoolyard)$/],
  ['building', /^(school|kindergarten)$/],
];
const EXCLUDED_NAME = /schul|school|kita\b|kinder|krippe|hort\b|spielplatz|playground|nursery|daycare|crèche|creche|école|ecole/i;

export const MAX_MAP_PLACES = 100;

export interface MapPlace {
  id: string;
  name: string;
  lat: number;
  lng: number;
  category: string;
}

export function buildPlacesQuery(area: { lat: number; lng: number; radiusKm: number }, categories: string[]): string {
  const r = Math.round(area.radiusKm * 1000);
  const around = `(around:${r},${area.lat.toFixed(6)},${area.lng.toFixed(6)})`;
  const parts: string[] = [];
  for (const c of categories) {
    const def = PLACE_CATEGORIES[c as PlaceCategory];
    if (!def) continue;
    for (const [k, v] of def.tags) parts.push(`nwr["${k}"="${v}"]["name"]["amenity"!~"school|kindergarten|childcare"]["leisure"!~"playground|schoolyard"]${around};`);
  }
  return `[out:json][timeout:25];(${parts.join('')});out center 400;`;
}

interface OsmElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

const dist = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** Overpass response → named, allowed places in the chosen categories, nearest first, at most 100 (no duplicates). */
export function parsePlaces(json: unknown, area: { lat: number; lng: number }, categories: string[]): MapPlace[] {
  const els = ((json as { elements?: OsmElement[] })?.elements ?? []).filter((e) => e && typeof e === 'object');
  const out: (MapPlace & { d: number })[] = [];
  const seen = new Set<string>();
  for (const e of els) {
    const t = e.tags ?? {};
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    const name = (t.name ?? '').trim();
    if (lat === undefined || lng === undefined || !name) continue;
    if (EXCLUDED_TAGS.some(([k, re]) => t[k] && re.test(t[k]!)) || EXCLUDED_NAME.test(name)) continue;
    const category = categories.find((c) => PLACE_CATEGORIES[c as PlaceCategory]?.tags.some(([k, v]) => t[k] === v));
    if (!category) continue;
    const key = `${name.toLowerCase()}|${lat.toFixed(3)}|${lng.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: `${e.type[0]}${e.id}`, name: name.slice(0, 80), lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, category, d: dist(area, { lat, lng }) });
  }
  return out
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX_MAP_PLACES)
    .map(({ d: _d, ...p }) => p);
}

export async function loadMapPlaces(area: { lat: number; lng: number; radiusKm: number }, categories: string[], doFetch: typeof fetch = (...a) => fetch(...a)): Promise<MapPlace[]> {
  const r = await doFetch(OVERPASS_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(buildPlacesQuery(area, categories))}` });
  if (!r.ok) throw new Error(`OpenStreetMap (Overpass) answered ${r.status} – try again in a minute.`);
  return parsePlaces(await r.json(), area, categories);
}
