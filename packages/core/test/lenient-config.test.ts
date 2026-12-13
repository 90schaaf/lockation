import { describe, expect, it } from 'vitest';
import { defaultConfig, parseConfig, parseConfigLenient } from '../src/index.js';
import { HOME } from './helpers.js';

const zone = { id: 'z1', name: 'Home', lat: HOME.lat, lng: HOME.lng, radiusM: 150, roles: ['required'] };

describe('parseConfigLenient (settings file import)', () => {
  it('a valid config parses exactly like parseConfig', () => {
    const res = parseConfigLenient({ timezone: 'UTC', zones: [zone] });
    expect(res).toMatchObject({ ok: true, issues: [], dropped: [] });
    expect(res.ok && res.config).toEqual((parseConfig({ timezone: 'UTC', zones: [zone] }) as { config: unknown }).config);
  });

  it('keeps invalid values, fills the defaults around them and reports the problems', () => {
    expect(parseConfig({ timezone: 'UTC', zones: [{ ...zone, radiusM: 1 }] }).ok).toBe(false);
    const res = parseConfigLenient({ timezone: 'UTC', zones: [{ ...zone, radiusM: 1 }] });
    if (!res.ok) throw new Error('expected ok');
    expect(res.config.zones).toHaveLength(1);
    expect(res.config.zones[0]!.radiusM).toBe(1);
    expect(res.config.zones[0]!.name).toBe('Home');
    expect(res.config.rules).toEqual(defaultConfig().rules);
    expect(res.issues.map((i) => i.path)).toEqual(['zones.0.radiusM']);
  });

  it('values of the wrong shape fall back to the default', () => {
    const res = parseConfigLenient({ timezone: 'UTC', rules: 'nope', zones: [zone] });
    if (!res.ok) throw new Error('expected ok');
    expect(res.dropped).toEqual(['rules']);
    expect(res.config.rules).toEqual(defaultConfig().rules);
    expect(res.issues).toEqual([]);
  });

  it('something that is not a config object fails', () => {
    expect(parseConfigLenient([1, 2]).ok).toBe(false);
    expect(parseConfigLenient('x').ok).toBe(false);
  });
});
