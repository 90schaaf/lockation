/**
 * F34 – geo dares: public places from OpenStreetMap (Overpass), loaded once on the settings page from the browser.
 * Only the chosen area (a zone's centre + radius) is sent – never a live position. Schools, kindergartens, childcare,
 * playgrounds and similar are excluded in the query and again here.
 */
import { overpassQuery, type OverpassOptions } from './overpass.js';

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
    // light: schools / playgrounds are dropped when parsing (no regex filters on the busy public server)
    for (const [k, v] of def.tags) parts.push(`nwr["${k}"="${v}"]["name"]${around};`);
  }
  // a small declared size gets a slot faster on a busy server
  return `[out:json][timeout:25][maxsize:33554432];(${parts.join('')});out center 400;`;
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

/** Load the places (retries a busy OpenStreetMap server, then a second one – see overpass.ts). */
export async function loadMapPlaces(area: { lat: number; lng: number; radiusKm: number }, categories: string[], opts: OverpassOptions = {}): Promise<MapPlace[]> {
  return parsePlaces(await overpassQuery(buildPlacesQuery(area, categories), opts), area, categories);
}

export const PHOTON_URL = 'https://photon.komoot.io/api/';

/** Kinds of places a dare can go to: amenities (without utilities), leisure, tourism, history, shops, nature, stations. */
const DARE_KEYS = new Set(['amenity', 'leisure', 'tourism', 'historic', 'shop', 'natural', 'railway']);
const NOT_A_PLACE = /^(taxi|toilets|bicycle_rental|bicycle_parking|car_sharing|car_rental|parking|parking_space|parking_entrance|motorcycle_parking|bench|waste_basket|waste_disposal|recycling|atm|vending_machine|charging_station|fuel|telephone|post_box|drinking_water|shelter|clock|police|fire_station|bus_station|ferry_terminal|loading_dock|compressed_air|parcel_locker|bicycle_repair_station|grit_bin|hunting_stand|picnic_table|information|guidepost|board|map)$/;

export function isDarePlace(key: string | undefined, value: string | undefined): boolean {
  if (!key || !DARE_KEYS.has(key)) return false;
  if (key === 'railway') return value === 'station' || value === 'halt';
  return !NOT_A_PLACE.test(value ?? '');
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: { osm_id?: number; osm_type?: string; osm_key?: string; osm_value?: string; name?: string };
}

/**
 * Search places by name or word around the area (Photon – OpenStreetMap data, fast). Photon finds places by their name,
 * so "café" finds cafés with "café" in the name – not every café. Schools, playgrounds & co. are dropped; nearest
 * first, within the radius, at most 40.
 */
export async function searchPlaces(query: string, area: { lat: number; lng: number; radiusKm: number }, doFetch: typeof fetch = (...a) => fetch(...a)): Promise<MapPlace[]> {
  const dLat = area.radiusKm / 111.2;
  const dLng = area.radiusKm / (111.2 * Math.cos((area.lat * Math.PI) / 180));
  const bbox = [area.lng - dLng, area.lat - dLat, area.lng + dLng, area.lat + dLat].map((x) => x.toFixed(5)).join(',');
  const url = `${PHOTON_URL}?q=${encodeURIComponent(query)}&lat=${area.lat.toFixed(5)}&lon=${area.lng.toFixed(5)}&bbox=${bbox}&limit=50`;
  let r: Response;
  try {
    r = await doFetch(url);
  } catch {
    throw new Error('The place search is not reachable right now – try again in a moment, or tap the map.');
  }
  if (!r.ok) throw new Error(`The place search answered ${r.status} – try again in a moment, or tap the map.`);
  const json = (await r.json()) as { features?: PhotonFeature[] };
  const out: (MapPlace & { d: number })[] = [];
  const seen = new Set<string>();
  for (const f of json.features ?? []) {
    const p = f.properties ?? {};
    const c = f.geometry?.coordinates;
    const name = (p.name ?? '').trim();
    if (!c || !name || p.osm_id === undefined) continue;
    const [lng, lat] = c;
    if (EXCLUDED_TAGS.some(([k, re]) => p.osm_key === k && re.test(p.osm_value ?? '')) || EXCLUDED_NAME.test(name)) continue;
    if (!isDarePlace(p.osm_key, p.osm_value)) continue; // no streets, stops, taxi stands, toilets …
    const d = dist(area, { lat, lng });
    if (d > area.radiusKm * 1000) continue;
    const id = `${(p.osm_type ?? 'n').toLowerCase()[0]}${p.osm_id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: name.slice(0, 80), lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, category: p.osm_value ?? 'place', d });
  }
  return out
    .sort((a, b) => a.d - b.d)
    .slice(0, 40)
    .map(({ d: _d, ...x }) => x);
}
