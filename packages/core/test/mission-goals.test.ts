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
    expect(ok({ perDay: { min: 1, max: 3 }, perSession: { min: 5 } })).toBe(true);
    expect(ok({ perDay: { min: 3, max: 2 } })).toBe(false);
    expect(ok({ perDay: { min: 2 }, perWeek: { max: 10 } })).toBe(false); // 2 × 7 > 10
    expect(ok({ perDay: { max: 1 }, perWeek: { min: 8 } })).toBe(false); // 1 × 7 < 8
    expect(ok({ perSession: { min: 2 }, wearerCanRequest: false }, { random: { enabled: false }, keyholderCanSend: false })).toBe(false);
  });

  it('a day below its minimum: the penalty per missing mission (not on the first, partial day)', () => {
    const c = gcfg({ perDay: { min: 2 }, onShortfall: [{ type: 'add_time', seconds: 3600 }] });
    const s = new Sim(c);
    s.tick(T0); // day 1 (partial)
    expect(s.tick(minutes(T0, DAY)).consequences).toEqual([]); // day 1 is not checked
    // day 2: one mission accomplished
    const r = applyMissionAction(c, s.state, { type: 'request' }, 'wearer', ctx(minutes(T0, DAY + 60)));
    s.state = r.state;
    s.checkin(GYM, minutes(T0, DAY + 90));
    expect(s.state.mission.succeeded).toBe(1);
    expect(missionGoalStatus(c, s.state, minutes(T0, DAY + 90)).day).toEqual({ done: 1, min: 2 });
    const end = s.tick(minutes(T0, 2 * DAY));
    expect(end.consequences.map((x) => x.consequence)).toEqual([{ type: 'add_time', seconds: 3600 }]);
    expect(end.events.join(' ')).toContain('1 of at least 2 missions');
    expect(missionGoalStatus(c, s.state, minutes(T0, 2 * DAY)).day).toEqual({ done: 0, min: 2 });
    // nothing at all on day 3 → 2 × penalty
    const end2 = s.tick(minutes(T0, 3 * DAY));
    expect(end2.consequences).toHaveLength(1);
    expect(end2.consequences[0]!.consequence).toEqual({ type: 'add_time', seconds: 7200 });
  });

  it('the wearer asks for a mission while a minimum is open; a maximum stops requests; the minimum per lock blocks unlocking', () => {
    const c = gcfg({ perDay: { max: 1 }, perSession: { min: 2 } });
    const s = new Sim(c);
    s.checkin(HOME, T0);
    expect(computeMetadata(c, s.state, T0).reasonsPreventingUnlocking).toEqual(['2 more surprise missions must be accomplished (at least 2 per lock).']);
    const r = applyMissionAction(c, s.state, { type: 'request' }, 'wearer', ctx(minutes(T0, 1)));
    expect(r.events[0]).toContain('asked for by the wearer');
    expect(r.state.mission.active?.zoneId).toBe('gym');
    s.state = r.state;
    s.checkin(GYM, minutes(T0, 20));
    const st = missionGoalStatus(c, s.state, minutes(T0, 20));
    expect(st).toMatchObject({ day: { done: 1, max: 1 }, session: { done: 1, min: 2 }, capped: 'day', needed: 1 });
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
    const c = gcfg({ perDay: { max: 1 } }, { random: { enabled: true, everyMinutes: 5, activeHours: { start: '00:00', end: '00:00' } } });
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
