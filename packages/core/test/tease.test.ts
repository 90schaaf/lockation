import { describe, expect, it } from 'vitest';
import { desiredToyEffects, evaluateTick, initialState, type LockationState, teaseEffect } from '../src/index.js';
import { cfg, minutes, T0, zones } from './helpers.js';

// T0 = Mon 2026-06-01 12:00 Zurich (10:00Z)
const tease = (extra: Record<string, unknown> = {}, toy: Record<string, unknown> = {}) =>
  cfg({ zones: [zones.home], rules: { toy: { enabled: true, wearerNeverDrives: true, ...toy, tease: { enabled: true, atLeast: { count: 2, per: 'day' }, atMost: { count: 2, per: 'day' }, activeHours: { start: '00:00', end: '00:00' }, minMinutes: 10, maxMinutes: 10, intensity: { min: 20, max: 80 }, ...extra } } } });
const ctx = (at: Date, rng = () => 0.5) => ({ now: at, sessionId: 's1', evalId: `e${at.getTime()}`, rng });
const withToys = (s: LockationState): LockationState => ({ ...s, toy: { ...s.toy, connectedAt: T0.toISOString(), toys: [{ id: 'v', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' }] } });
const tick = (c: ReturnType<typeof tease>, s: LockationState, at: Date, rng?: () => number) => evaluateTick(c, s, ctx(at, rng));
const MIDNIGHT = new Date('2026-06-01T22:00:00Z'); // Tue 00:00 Zurich

/** Plan, then make the first planned session due at `at`. */
function dueAt(c: ReturnType<typeof tease>, s: LockationState, at: Date) {
  const planned = tick(c, s, at).state;
  planned.toy.tease.plan = [at.toISOString(), ...planned.toy.tease.plan.slice(1)];
  return planned;
}

describe('F30 teasing sessions – at least / at most per period', () => {
  it('plans the period: N random times within the active hours, one session apart; runs and ends them', () => {
    const c = tease({ atLeast: { count: 3, per: 'day' }, atMost: { count: 3, per: 'day' } });
    const r = tick(c, withToys(initialState(c, MIDNIGHT)), MIDNIGHT, () => 0.3);
    const plan = r.state.toy.tease.plan.map((x) => Date.parse(x));
    expect(plan).toHaveLength(3);
    for (const p of plan) expect(p).toBeGreaterThanOrEqual(MIDNIGHT.getTime());
    for (const p of plan) expect(p).toBeLessThan(MIDNIGHT.getTime() + 24 * 3_600_000);
    for (let i = 1; i < plan.length; i++) expect(plan[i]! - plan[i - 1]!).toBeGreaterThanOrEqual(15 * 60_000);
    // the first one starts, runs 10 min, ends
    const at = new Date(plan[0]!);
    const s = tick(c, r.state, at);
    expect(s.events).toContain('😈 Teasing session (10 min).');
    expect(desiredToyEffects(c, s.state, minutes(at, 1)).map((d) => d.source)).toEqual(['tease']);
    const e = teaseEffect(c, s.state, minutes(at, 1))!;
    expect(e.effect.intensity).toBeGreaterThanOrEqual(20);
    expect(e.effect.intensity).toBeLessThanOrEqual(80);
    const end = tick(c, s.state, minutes(at, 10));
    expect(end.events).toContain('😈 Teasing session over.');
    expect(end.state.toy.tease.plan).toHaveLength(2);
  });

  it('a period that already started gets only its share (12:00 of 09–21 → 3 of 4)', () => {
    const c = tease({ atLeast: { count: 4, per: 'day' }, atMost: { count: 4, per: 'day' }, activeHours: { start: '09:00', end: '21:00' } });
    const r = tick(c, withToys(initialState(c, T0)), T0);
    expect(r.state.toy.tease.plan).toHaveLength(3);
    for (const p of r.state.toy.tease.plan) expect(new Date(p).getTime()).toBeLessThan(Date.parse('2026-06-01T19:00:00Z')); // before 21:00
  });

  it('"at most" with another unit drops a session over the limit', () => {
    const c = tease({ atLeast: { count: 4, per: 'day' }, atMost: { count: 1, per: 'hour' } });
    const s = dueAt(c, withToys(initialState(c, T0)), T0);
    s.toy.tease.starts = [T0.toISOString()]; // already one this hour (12:00–13:00)
    const before = s.toy.tease.plan.length;
    const r = tick(c, s, minutes(T0, 5));
    expect(r.state.toy.tease.session).toBeUndefined();
    expect(r.state.toy.tease.plan).toHaveLength(before - 1);
  });

  it('per lock: spread over the days until the timer end', () => {
    const c = tease({ atLeast: { count: 6, per: 'lock' }, atMost: undefined });
    const r = evaluateTick(c, withToys(initialState(c, MIDNIGHT)), { ...ctx(MIDNIGHT), lock: { selfLock: true, endsAt: new Date(MIDNIGHT.getTime() + 3 * 24 * 3_600_000) } });
    expect(r.state.toy.tease.plan).toHaveLength(2); // 6 over 3 days
  });

  it('blocked → retried 5 min later: no toys, excluded zone, a vehicle without the confirmation, a running punishment', () => {
    const c = tease();
    const noToys = dueAt(c, initialState(c, T0), T0);
    const r1 = tick(c, noToys, T0);
    expect(r1.state.toy.tease.session).toBeUndefined();
    expect(r1.state.toy.tease.plan[0]).toBe(minutes(T0, 5).toISOString());
    // excluded zone
    const ex = tease({ excludeZoneIds: ['home'] });
    const inHome = dueAt(ex, { ...withToys(initialState(ex, T0)), presence: { home: { since: T0.toISOString(), lastSeen: T0.toISOString() } } }, T0);
    expect(tick(ex, inHome, T0).state.toy.tease.session).toBeUndefined();
    // vehicle: blocked without the confirmation, fine with it
    const noConfirm = tease({}, { wearerNeverDrives: false });
    const v = withToys(initialState(noConfirm, T0));
    v.travel.motion.mode = 'vehicle';
    expect(tick(noConfirm, dueAt(noConfirm, v, T0), T0).state.toy.tease.session).toBeUndefined();
    const v2 = withToys(initialState(c, T0));
    v2.travel.motion.mode = 'vehicle';
    expect(tick(c, dueAt(c, v2, T0), T0).state.toy.tease.session).toBeDefined();
    // a toy punishment runs (kept until leaving)
    const p = withToys(initialState(c, T0));
    p.presence = { home: { since: T0.toISOString(), lastSeen: T0.toISOString() } };
    p.toy.kept = { k1: { label: 'punishment', target: { bodyPart: 'all' }, shape: 'pulse', level: 60, until: 'leave', zoneIds: ['home'], startedAt: T0.toISOString() } };
    expect(tick(c, dueAt(c, p, T0), T0).state.toy.tease.session).toBeUndefined();
  });

  it('a punishment that starts during a session takes over; the session keeps its time', () => {
    const c = tease();
    const s = tick(c, dueAt(c, withToys(initialState(c, T0)), T0), T0).state;
    expect(s.toy.tease.session).toBeDefined();
    s.presence = { home: { since: T0.toISOString(), lastSeen: T0.toISOString() } };
    s.toy.kept = { k1: { label: 'punishment', target: { bodyPart: 'all' }, shape: 'pulse', level: 60, until: 'leave', zoneIds: ['home'], startedAt: T0.toISOString() } };
    expect(desiredToyEffects(c, s, minutes(T0, 2)).map((d) => d.source)).toEqual(['k1']);
    expect(s.toy.tease.session!.endsAt).toBe(minutes(T0, 10).toISOString());
  });

  it('build rises; denial stops before the end; warns before when asked', () => {
    const b = tease({ style: 'build' });
    const s2 = tick(b, dueAt(b, withToys(initialState(b, T0)), T0), T0).state;
    const lv = (m: number) => teaseEffect(b, s2, minutes(T0, m))?.effect.intensity ?? -1;
    expect(lv(1)).toBeLessThan(lv(9));
    const d = tease({ style: 'denial' });
    const sd = tick(d, dueAt(d, withToys(initialState(d, T0)), T0), T0).state;
    expect(teaseEffect(d, sd, minutes(T0, 1))).toBeDefined();
    expect(teaseEffect(d, sd, minutes(T0, 9.5))).toBeUndefined(); // stopped abruptly (60–90 %)
    const w = tease({ warnMinutes: 5 });
    const planned = tick(w, withToys(initialState(w, T0)), T0).state;
    const first = Date.parse(planned.toy.tease.plan[0]!);
    const r = tick(w, planned, new Date(first - 5 * 60_000));
    expect(r.notices.map((n) => n.title)).toContain('😈 Teasing ahead');
  });

  it('old settings: "on average every N min, at most M a day" → at least / at most per day', () => {
    const c = cfg({ zones: [zones.home], rules: { toy: { enabled: true, tease: { enabled: true, everyMinutes: 180, maxPerDay: 4, activeHours: { start: '09:00', end: '21:00' } } } } });
    expect(c.rules.toy.tease.atLeast).toEqual({ count: 4, per: 'day' });
    expect(c.rules.toy.tease.atMost).toEqual({ count: 4, per: 'day' });
  });
});
