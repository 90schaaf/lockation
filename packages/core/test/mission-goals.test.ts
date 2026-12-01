import { describe, expect, it } from 'vitest';
import { applyMissionAction, computeMetadata, MissionActionError, missionGoalStatus, parseConfig, weekKey } from '../src/index.js';
import { cfg, GYM, HOME, minutes, Sim, T0, zones } from './helpers.js';

const gcfg = (goals: Record<string, unknown>, mission: Record<string, unknown> = {}) =>
  cfg({
    zones: [zones.home, zones.gym],
    rules: { mission: { enabled: true, zoneIds: ['gym'], leadMinutes: 60, random: { enabled: false }, goals, ...mission } },
  });
const DAY = 24 * 60;
const ctx = (now: Date) => ({ now, sessionId: 's1', evalId: `g${now.getTime()}`, rng: () => 0.5 });

describe('mission goals', () => {
  it('weeks start on Monday (lock timezone)', () => {
    expect(weekKey(new Date('2026-06-01T10:00:00Z'), 'Europe/Zurich')).toBe('2026-06-01'); // a Monday
    expect(weekKey(new Date('2026-06-07T21:30:00Z'), 'Europe/Zurich')).toBe('2026-06-01'); // Sunday 23:30 local
    expect(weekKey(new Date('2026-06-07T22:30:00Z'), 'Europe/Zurich')).toBe('2026-06-08'); // Monday 00:30 local
  });

  it('validates: minimum ≤ maximum, day vs week, a way to get missions', () => {
    const base = { version: 2, timezone: 'Europe/Zurich', zones: [zones.home, zones.gym] };
    const ok = (goals: Record<string, unknown>, extra: Record<string, unknown> = {}) => parseConfig({ ...base, rules: { mission: { enabled: true, goals, ...extra } } }).ok;
    const L = (count: number, per: string) => ({ count, per });
    expect(ok({ atLeast: L(1, 'day'), atMost: L(3, 'day') })).toBe(true);
    expect(ok({ atLeast: L(3, 'day'), atMost: L(2, 'day') })).toBe(false);
    expect(ok({ atLeast: L(2, 'day'), atMost: L(10, 'week') })).toBe(false); // 2 × 7 > 10
    expect(ok({ atLeast: L(8, 'week'), atMost: L(1, 'day') })).toBe(false); // 1 × 7 < 8
    expect(ok({ atLeast: L(1, 'hour'), atMost: L(30, 'day') })).toBe(true); // 24 ≤ 30
    expect(ok({ atLeast: L(2, 'lock') }, { random: { enabled: false }, keyholderCanSend: false, goals: { atLeast: L(2, 'lock'), wearerCanRequest: false } })).toBe(false);
    // older settings: the rows per day / week / lock become one "at least" and one "at most" row
    const old = parseConfig({ ...base, rules: { mission: { enabled: true, goals: { perDay: { max: 1 }, perWeek: { min: 3 } } } } });
    expect(old.ok && old.config.rules.mission.goals).toMatchObject({ atLeast: L(3, 'week'), atMost: L(1, 'day') });
  });

  it('a day below its minimum: the penalty per missing mission (not on the first, partial day)', () => {
    const c = gcfg({ atLeast: { count: 2, per: 'day' }, onShortfall: [{ type: 'add_time', seconds: 3600 }] });
    const s = new Sim(c);
    s.tick(T0); // day 1 (partial)
    expect(s.tick(minutes(T0, DAY)).consequences).toEqual([]); // day 1 is not checked
    // day 2: one mission accomplished
    const r = applyMissionAction(c, s.state, { type: 'request' }, 'wearer', ctx(minutes(T0, DAY + 60)));
    s.state = r.state;
    s.checkin(GYM, minutes(T0, DAY + 90));
    expect(s.state.mission.succeeded).toBe(1);
    expect(missionGoalStatus(c, s.state, minutes(T0, DAY + 90)).atLeast).toEqual({ count: 2, per: 'day', done: 1 });
    const end = s.tick(minutes(T0, 2 * DAY));
    expect(end.consequences.map((x) => x.consequence)).toEqual([{ type: 'add_time', seconds: 3600 }]);
    expect(end.events.join(' ')).toContain('1 of at least 2 missions');
    expect(missionGoalStatus(c, s.state, minutes(T0, 2 * DAY)).atLeast).toEqual({ count: 2, per: 'day', done: 0 });
    // nothing at all on day 3 → 2 × penalty
    const end2 = s.tick(minutes(T0, 3 * DAY));
    expect(end2.consequences).toHaveLength(1);
    expect(end2.consequences[0]!.consequence).toEqual({ type: 'add_time', seconds: 7200 });
  });

  it('the wearer asks for a mission while a minimum is open; a maximum stops requests; the minimum per lock blocks unlocking', () => {
    const c = gcfg({ atMost: { count: 1, per: 'day' }, atLeast: { count: 2, per: 'lock' } });
    const s = new Sim(c);
    s.checkin(HOME, T0);
    expect(computeMetadata(c, s.state, T0).reasonsPreventingUnlocking).toEqual(['2 more surprise missions must be accomplished (at least 2 per lock).']);
    const r = applyMissionAction(c, s.state, { type: 'request' }, 'wearer', ctx(minutes(T0, 1)));
    expect(r.events[0]).toContain('asked for by the wearer');
    expect(r.state.mission.active?.zoneId).toBe('gym');
    s.state = r.state;
    s.checkin(GYM, minutes(T0, 20));
    const st = missionGoalStatus(c, s.state, minutes(T0, 20));
    expect(st).toMatchObject({ atMost: { count: 1, per: 'day', done: 1 }, atLeast: { count: 2, per: 'lock', done: 1 }, capped: true, needed: 1 });
    expect(() => applyMissionAction(c, s.state, { type: 'request' }, 'wearer', ctx(minutes(T0, 30)))).toThrow(MissionActionError);
    expect(computeMetadata(c, s.state, minutes(T0, 30)).reasonsPreventingUnlocking).toEqual(['1 more surprise mission must be accomplished (at least 2 per lock).']);
    // the next day: allowed again
    s.checkin(HOME, minutes(T0, DAY)); // back home – the gym is far enough again
    const r2 = applyMissionAction(c, s.state, { type: 'request' }, 'wearer', ctx(minutes(T0, DAY + 1)));
    s.state = r2.state;
    s.checkin(GYM, minutes(T0, DAY + 20));
    expect(computeMetadata(c, s.state, minutes(T0, DAY + 20)).reasonsPreventingUnlocking).toEqual([]);
    expect(() => applyMissionAction(c, s.state, { type: 'request' }, 'wearer', ctx(minutes(T0, DAY + 30)))).toThrow(MissionActionError); // every minimum reached
  });

  it('a maximum stops random missions for the rest of the period', () => {
    const c = gcfg({ atMost: { count: 1, per: 'day' } }, { random: { enabled: true, everyMinutes: 5, activeHours: { start: '00:00', end: '00:00' } } });
    const s = new Sim(c);
    s.checkin(HOME, T0);
    let t = T0;
    for (let i = 0; i < 20 && !s.state.mission.active; i++) s.tick((t = minutes(t, 10)));
    expect(s.state.mission.active).toBeDefined();
    s.checkin(GYM, (t = minutes(t, 5)));
    expect(s.state.mission.succeeded).toBe(1);
    s.checkin(HOME, (t = minutes(t, 5)));
    for (let i = 0; i < 30; i++) s.tick((t = minutes(t, 10)));
    expect(s.state.mission.active).toBeUndefined(); // capped for today (until local midnight)
    for (let i = 0; i < 30 && !s.state.mission.active; i++) s.tick((t = minutes(t, 60)));
    expect(s.state.mission.active).toBeDefined(); // a new day
  });
});
