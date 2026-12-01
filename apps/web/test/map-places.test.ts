import { describe, expect, it } from 'vitest';
import { buildPlacesQuery, parsePlaces } from '../src/lib/map-places.js';

describe('F34 map places', () => {
  const area = { lat: 47.37, lng: 8.54, radiusKm: 3 };
  it('the query excludes schools / playgrounds and uses only the area', () => {
    const q = buildPlacesQuery(area, ['park', 'cafe']);
    expect(q).toContain('nwr["leisure"="park"]["name"]');
    expect(q).toContain('(around:3000,47.370000,8.540000)');
    expect(q).not.toContain('!~'); // exclusions happen when parsing (lighter query)
    expect(q).toContain('[maxsize:33554432]');
  });
  it('parsing drops unnamed, excluded and duplicate places; nearest first', () => {
    const json = {
      elements: [
        { type: 'way', id: 1, center: { lat: 47.38, lon: 8.54 }, tags: { leisure: 'park', name: 'Far Park' } },
        { type: 'node', id: 2, lat: 47.371, lon: 8.54, tags: { amenity: 'cafe', name: 'Near Café' } },
        { type: 'node', id: 3, lat: 47.372, lon: 8.54, tags: { leisure: 'park', name: 'Schulhaus Park' } },
        { type: 'node', id: 4, lat: 47.372, lon: 8.54, tags: { leisure: 'park', name: 'Kids', amenity: 'kindergarten' } },
        { type: 'node', id: 5, lat: 47.373, lon: 8.54, tags: { leisure: 'park' } },
        { type: 'node', id: 6, lat: 47.371, lon: 8.54, tags: { amenity: 'cafe', name: 'Near Café' } },
        { type: 'node', id: 7, lat: 47.371, lon: 8.54, tags: { leisure: 'playground', name: 'Fun Park' } },
      ],
    };
    expect(parsePlaces(json, area, ['park', 'cafe']).map((p) => [p.id, p.name, p.category])).toEqual([
      ['n2', 'Near Café', 'cafe'],
      ['w1', 'Far Park', 'park'],
    ]);
  });
});

describe('place search (Photon)', () => {
  it('finds places by name around the area; drops schools / playgrounds and anything outside the radius', async () => {
    const { searchPlaces } = await import('../src/lib/map-places.js');
    const feature = (id: number, name: string, lat: number, lng: number, key = 'amenity', value = 'cafe') => ({ geometry: { coordinates: [lng, lat] }, properties: { osm_id: id, osm_type: 'N', osm_key: key, osm_value: value, name } });
    let url = '';
    const fake = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ features: [feature(1, 'Café Far', 47.4, 8.54), feature(2, 'Café Near', 47.371, 8.54), feature(3, 'Schulhaus Café', 47.371, 8.54), feature(4, 'Kids', 47.371, 8.54, 'leisure', 'playground'), feature(5, 'Way out', 47.6, 8.54)] }));
    }) as unknown as typeof fetch;
    const r = await searchPlaces('café', { lat: 47.37, lng: 8.54, radiusKm: 5 }, fake);
    expect(url).toContain('q=caf%C3%A9');
    expect(url).toContain('bbox=');
    expect(r.map((x) => x.name)).toEqual(['Café Near', 'Café Far']);
    expect(r[0]).toMatchObject({ id: 'n2', category: 'cafe' });
  });
});
