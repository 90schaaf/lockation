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
