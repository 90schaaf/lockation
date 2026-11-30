import { describe, expect, it } from 'vitest';
import { computeMetadata, evaluateTick, haversineM, initialState, keyCircle, keyHuntAction, KeyHuntError, type LockationState } from '../src/index.js';
import { cfg, minutes, north, Sim, T0, zones } from './helpers.js';

const kh = (extra: Record<string, unknown> = {}) =>
  cfg({ zones: [zones.home], keyHunt: { enabled: true, target: { source: 'random', minKm: 1, maxKm: 2 }, ...extra } });
const tick = (c: ReturnType<typeof kh>, s: LockationState, at: Date, lock = { selfLock: false } as { selfLock: boolean; endsAt?: Date }) =>
  evaluateTick(c, s, { now: at, sessionId: 's1', evalId: `k${at.getTime()}`, rng: () => 0.5, lock });

describe('F35 key hunt', () => {
  it('blocks unlocking from the start; starts at the timer end; the key is 1–2 km from home; found on arrival', () => {
    const c = kh();
    const s0 = initialState(c, T0);
    expect(computeMetadata(c, s0, T0).reasonsPreventingUnlocking).toEqual([expect.stringContaining('has not started yet')]);
    let r = tick(c, s0, minutes(T0, 60), { selfLock: true, endsAt: minutes(T0, 120) });
    expect(r.state.keyHunt.status).toBe('waiting');
    r = tick(c, r.state, minutes(T0, 121), { selfLock: true, endsAt: minutes(T0, 120) });
    expect(r.state.keyHunt.status).toBe('active');
    expect(r.events[0]).toContain("the lock's timer ran out");
    const t = r.state.keyHunt.target!;
    const d = haversineM(zones.home, t);
    expect(d).toBeGreaterThanOrEqual(1000);
    expect(d).toBeLessThanOrEqual(2000);
    expect(computeMetadata(c, r.state, minutes(T0, 121)).reasonsPreventingUnlocking).toEqual(['The key has not been found yet (key hunt).']);
    const s = new Sim(c);
    s.state = r.state;
    s.checkin({ lat: t.lat, lng: t.lng }, minutes(T0, 150));
    expect(s.state.keyHunt.status).toBe('found');
    expect(computeMetadata(c, s.state, minutes(T0, 150)).reasonsPreventingUnlocking).toEqual([]);
  });

  it('the shrinking circle always contains the key and ends on it', () => {
    const c = kh({ start: { mode: 'after', afterHours: 1 }, circle: { startM: 2000, endM: 100, shrinkMinutes: 60 } });
    let r = tick(c, initialState(c, T0), minutes(T0, 1));
    r = tick(c, r.state, minutes(T0, 61));
    const key = r.state.keyHunt.target!;
    for (const m of [0, 15, 30, 59, 90]) {
      const circle = keyCircle(c, r.state, minutes(T0, 61 + m))!;
      expect(haversineM(circle, key)).toBeLessThan(circle.radiusM);
    }
    expect(keyCircle(c, r.state, minutes(T0, 200))!.radiusM).toBe(100);
  });

  it('a start in the night moves to its end; time limit: penalty and the key moves; reroll at a cost; keyholder start not on self-locks', () => {
    // 11 h after 12:00 local = 23:00 → moves to 07:00
    const n = kh({ start: { mode: 'after', afterHours: 11 } });
    const r0 = tick(n, initialState(n, T0), minutes(T0, 1));
    expect(r0.state.keyHunt.startAt).toBe('2026-06-02T05:00:00.000Z');
    const c = kh({ start: { mode: 'keyholder' }, timeLimitMinutes: 30, onFail: [{ type: 'add_time', seconds: 7200 }], reroll: { allowed: true, cost: [{ type: 'add_time', seconds: 600 }] } });
    const s0 = initialState(c, T0);
    expect(() => keyHuntAction(c, s0, 'start', 'keyholder', true, { now: T0, sessionId: 's1', evalId: 'a' })).toThrow(KeyHuntError);
    const st = keyHuntAction(c, s0, 'start', 'keyholder', false, { now: T0, sessionId: 's1', evalId: 'a', rng: () => 0.3 });
    expect(st.state.keyHunt.status).toBe('active');
    const first = st.state.keyHunt.target!;
    const f = tick(c, st.state, minutes(T0, 31));
    expect(f.consequences.map((x) => x.consequence)).toEqual([{ type: 'add_time', seconds: 7200 }]);
    expect(f.state.keyHunt.target).not.toEqual(first);
    expect(f.state.keyHunt.dueAt).toBe(minutes(T0, 61).toISOString());
    const rr = keyHuntAction(c, f.state, 'newTarget', 'wearer', false, { now: minutes(T0, 35), sessionId: 's1', evalId: 'b', rng: () => 0.8 });
    expect(rr.consequences.map((x) => x.consequence)).toEqual([{ type: 'add_time', seconds: 600 }]);
    expect(rr.state.keyHunt.rerolls).toBe(1);
  });

  it('distance / direction hints from the last location', () => {
    const far = { id: 'park', name: 'Park', ...north(zones.home, 3000), radiusM: 100 };
    const c2 = cfg({ zones: [zones.home, far], keyHunt: { enabled: true, start: { mode: 'after', afterHours: 0 }, reveal: 'direction', target: { source: 'zones', zoneIds: ['park'] } } });
    const s = new Sim(c2);
    s.tick(minutes(T0, 1));
    expect(s.state.keyHunt.target?.name).toBe('Park');
    s.checkin(zones.home, minutes(T0, 2));
    expect(s.state.keyHunt.lastHint).toBe('to the north, <5km');
  });

  it('the wearer may give up (default on): counts as failed, unlocking is no longer blocked', () => {
    const c = kh({ start: { mode: 'keyholder' }, onFail: [{ type: 'add_time', seconds: 3600 }] });
    expect(c.keyHunt.wearerCanGiveUp).toBe(true);
    const ctx = (at: Date) => ({ now: at, sessionId: 's1', evalId: `g${at.getTime()}`, rng: () => 0.4 });
    const s0 = initialState(c, T0);
    expect(() => keyHuntAction(c, s0, 'giveUp', 'wearer', false, ctx(T0))).toThrow(KeyHuntError); // not before it started
    const st = keyHuntAction(c, s0, 'start', 'keyholder', false, ctx(T0));
    expect(() => keyHuntAction(c, st.state, 'giveUp', 'keyholder', false, ctx(T0))).toThrow(KeyHuntError);
    const g = keyHuntAction(c, st.state, 'giveUp', 'wearer', false, ctx(minutes(T0, 20)));
    expect(g.state.keyHunt.status).toBe('givenUp');
    expect(g.state.keyHunt.failures).toBe(1);
    expect(g.consequences.map((x) => x.consequence)).toEqual([{ type: 'add_time', seconds: 3600 }]);
    expect(g.events[0]).toContain('gave up the key hunt');
    expect(computeMetadata(c, g.state, minutes(T0, 20)).reasonsPreventingUnlocking).toEqual([]);
    // switched off: no give-up
    const off = kh({ start: { mode: 'keyholder' }, wearerCanGiveUp: false });
    const st2 = keyHuntAction(off, initialState(off, T0), 'start', 'keyholder', false, ctx(T0));
    expect(() => keyHuntAction(off, st2.state, 'giveUp', 'wearer', false, ctx(T0))).toThrow(KeyHuntError);
  });
});
