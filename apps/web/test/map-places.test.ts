import { describe, expect, it } from 'vitest';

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
