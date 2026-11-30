import { describe, expect, it } from 'vitest';
import { desiredToyEffects, leashLevel } from '../src/index.js';
import { cfg, minutes, north, Sim, T0, zones } from './helpers.js';

const leashCfg = (extra: Record<string, unknown> = {}, more: Record<string, unknown>[] = []) =>
  cfg({
    tracking: { enabled: true },
    zones: [{ ...zones.home, leash: { enabled: true, startM: 200, maxM: 2000, intensity: { min: 10, max: 70 }, ...extra } }, ...more],
    rules: { toy: { enabled: true } },
  });
const level = (s: Sim, at: Date) => desiredToyEffects(s.config, s.state, at).find((d) => d.source.startsWith('leash'))?.effect.intensity ?? 0;

describe('F31 invisible leash', () => {
  it('nothing inside or near the zone; rises with the distance from the edge in steps of 10 %; the maximum from maxM', () => {
    const s = new Sim(leashCfg());
    s.track(zones.home, T0);
    expect(level(s, T0)).toBe(0);
    s.track(north(zones.home, 100 + 150 + 10), minutes(T0, 1)); // 150 m outside the edge (accuracy 10 m in the wearer's favour)
    expect(level(s, minutes(T0, 1))).toBe(0);
    s.track(north(zones.home, 100 + 1100 + 10), minutes(T0, 2)); // 1100 m: half way 200 → 2000
    expect(level(s, minutes(T0, 2))).toBe(40);
    s.track(north(zones.home, 100 + 5000), minutes(T0, 30));
    expect(level(s, minutes(T0, 30))).toBe(70);
    s.track(zones.home, minutes(T0, 60));
    expect(level(s, minutes(T0, 60))).toBe(0);
  });

  it('the nearest leash zone counts; a free zone rests the leash; windows', () => {
    const work = { id: 'work', name: 'Work', ...north(zones.home, 5000), radiusM: 100, free: true };
    const s = new Sim(leashCfg({}, [work]));
    s.track(north(zones.home, 5000), T0);
    expect(level(s, T0)).toBe(0); // at work
    s.track(north(zones.home, 4000), minutes(T0, 10));
    expect(level(s, minutes(T0, 10))).toBe(70);
    // with a window 08:00–09:00 local (Zürich, T0 = 12:00): nothing now
    const w = new Sim(leashCfg({ windows: [{ start: '08:00', end: '09:00' }] }));
    w.track(north(zones.home, 4000), T0);
    expect(level(w, T0)).toBe(0);
  });

  it('leashLevel', () => {
    const z = leashCfg().zones[0]!;
    expect([0, 199, 200, 2000, 9000].map((m) => leashLevel(z, m))).toEqual([0, 0, 10, 70, 70]);
  });
});
