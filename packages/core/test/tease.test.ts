import { describe, expect, it } from 'vitest';
import { desiredToyEffects, evaluateTick, initialState, type LockationState, teaseEffect } from '../src/index.js';
import { cfg, minutes, T0, zones } from './helpers.js';

const tease = (extra: Record<string, unknown> = {}) =>
  cfg({ zones: [zones.home], rules: { toy: { enabled: true, tease: { enabled: true, everyMinutes: 60, minMinutes: 10, maxMinutes: 10, intensity: { min: 20, max: 80 }, ...extra } } } });
const ctx = (at: Date) => ({ now: at, sessionId: 's1', evalId: `e${at.getTime()}`, rng: () => 0.5 });
const withToys = (s: LockationState): LockationState => ({ ...s, toy: { ...s.toy, connectedAt: T0.toISOString(), toys: [{ id: 'v', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' }] } });
const tick = (c: ReturnType<typeof tease>, s: LockationState, at: Date) => evaluateTick(c, s, ctx(at));

describe('F30 teasing sessions', () => {
  it('plans a start, runs for its length (patterns change), then ends and plans the next', () => {
    const c = tease();
    let s = withToys(initialState(c, T0));
    let r = tick(c, s, T0);
    expect(r.state.toy.tease.nextAt).toBe(minutes(T0, 60).toISOString()); // 60 min × (0.5 + 0.5)
    r = tick(c, r.state, minutes(T0, 60));
    expect(r.events).toContain('😈 Teasing session (10 min).');
    s = r.state;
    const e1 = teaseEffect(c, s, minutes(T0, 61))!;
    expect(e1.effect.intensity).toBeGreaterThanOrEqual(20);
    expect(e1.effect.intensity).toBeLessThanOrEqual(80);
    expect(desiredToyEffects(c, s, minutes(T0, 61)).map((d) => d.source)).toEqual(['tease']);
    r = tick(c, s, minutes(T0, 70));
    expect(r.events).toContain('😈 Teasing session over.');
    expect(r.state.toy.tease.session).toBeUndefined();
    expect(Date.parse(r.state.toy.tease.nextAt!)).toBe(minutes(T0, 130).getTime());
  });

  it('build rises; denial stops before the end', () => {
    const b = tease({ style: 'build' });
    const s = tick(b, withToys(initialState(b, T0)), T0);
    const s2 = tick(b, s.state, minutes(T0, 60)).state;
    const lv = (m: number) => teaseEffect(b, s2, minutes(T0, 60 + m))?.effect.intensity ?? -1;
    expect(lv(1)).toBeLessThan(lv(9));
    const d = tease({ style: 'denial' });
    const sd = tick(d, tick(d, withToys(initialState(d, T0)), T0).state, minutes(T0, 60)).state;
    expect(sd.toy.tease.session?.style).toBe('denial');
    expect(teaseEffect(d, sd, minutes(T0, 61))).toBeDefined();
    expect(teaseEffect(d, sd, minutes(T0, 69.5))).toBeUndefined(); // stopped abruptly (60–90 %)
  });

  it('waits outside the active hours, without toys, inside excluded zones and in a vehicle; respects the daily maximum', () => {
    // 22:30 local – the next start moves into the active hours (09:00)
    const c = tease();
    const late = new Date('2026-06-01T20:00:00Z');
    const r = tick(c, withToys(initialState(c, late)), late);
    expect(r.state.toy.tease.nextAt).toBe('2026-06-02T07:00:00.000Z');
    // no toys: retried 5 min later
    const noToys = tick(c, tick(c, initialState(c, T0), T0).state, minutes(T0, 60));
    expect(noToys.state.toy.tease.session).toBeUndefined();
    expect(noToys.state.toy.tease.nextAt).toBe(minutes(T0, 65).toISOString());
    // excluded zone
    const ex = tease({ excludeZoneIds: ['home'] });
    const s0 = withToys(initialState(ex, T0));
    const inHome = tick(ex, { ...s0, presence: { home: { since: T0.toISOString(), lastSeen: T0.toISOString() } } }, T0).state;
    expect(tick(ex, inHome, minutes(T0, 60)).state.toy.tease.session).toBeUndefined();
    // vehicle
    const v = withToys(initialState(c, T0));
    v.travel.motion.mode = 'vehicle';
    expect(tick(c, tick(c, v, T0).state, minutes(T0, 60)).state.toy.tease.session).toBeUndefined();
    // daily maximum
    const m = tease({ maxPerDay: 1 });
    const s1 = withToys(initialState(m, T0));
    s1.toy.tease = { day: '2026-06-01', count: 1, nextAt: T0.toISOString() };
    expect(tick(m, s1, T0).state.toy.tease.session).toBeUndefined();
  });

  it('warns before when asked', () => {
    const c = tease({ warnMinutes: 5 });
    const s = tick(c, withToys(initialState(c, T0)), T0).state;
    const r = tick(c, s, minutes(T0, 55));
    expect(r.notices.map((n) => n.title)).toContain('😈 Teasing ahead');
    expect(tick(c, r.state, minutes(T0, 56)).notices.map((n) => n.title)).not.toContain('😈 Teasing ahead');
  });
});
