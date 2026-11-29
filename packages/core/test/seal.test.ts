import { describe, expect, it } from 'vitest';
import { effectiveConfig, initialState, peekAtRules, SealError, settingsOpenForWearer, unconfirmedPlaces } from '../src/index.js';
import { cfg, T0, minutes, zones } from './helpers.js';

const sealed = cfg({ zones: [zones.bar], rules: { forbidden: { enabled: true, zoneIds: ['bar'] } }, seal: { enabled: true, peek: { allowed: true, cost: [{ type: 'add_time', seconds: 7200 }] } } });
const ctx = (at: Date) => ({ now: at, sessionId: 's1', evalId: `e${at.getTime()}` });

describe('F29 sealed rules', () => {
  it('nothing applies before the wearer confirmed the places (self-locks: no confirmation)', () => {
    const s = initialState(sealed, T0);
    expect(effectiveConfig(sealed, [], s, false).zones).toEqual([]);
    expect(effectiveConfig(sealed, [], s, true).zones.map((z) => z.id)).toEqual(['bar']);
    s.scenario.confirmedPlaces = unconfirmedPlaces(sealed, [], s, false).map((p) => p.key);
    expect(effectiveConfig(sealed, [], s, false).zones.map((z) => z.id)).toEqual(['bar']);
    expect(effectiveConfig(sealed, [], s, false).rules.forbidden.enabled).toBe(true);
  });

  it('peek: the settings open for 15 minutes at a cost; not without permission', () => {
    const s = initialState(sealed, T0);
    expect(settingsOpenForWearer(sealed, s, T0)).toBe(false);
    const r = peekAtRules(sealed, s, ctx(T0));
    expect(r.consequences.map((c) => c.consequence)).toEqual([{ type: 'add_time', seconds: 7200 }]);
    expect(settingsOpenForWearer(sealed, r.state, minutes(T0, 14))).toBe(true);
    expect(settingsOpenForWearer(sealed, r.state, minutes(T0, 16))).toBe(false);
    expect(r.state.seal.peeks).toBe(1);
    expect(() => peekAtRules({ ...sealed, seal: { enabled: true, peek: { allowed: false, cost: [] } } }, s, ctx(T0))).toThrow(SealError);
  });
});
