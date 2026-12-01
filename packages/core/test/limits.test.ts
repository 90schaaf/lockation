import { describe, expect, it } from 'vitest';
import { applyMissionAction, countInPeriod, MissionActionError, missionDeclinesLeft, nextBoundary, parseConfig, periodKey } from '../src/index.js';
import { cfg, GYM, HOME, minutes, Sim, T0, types, zones } from './helpers.js';

const TZ = 'Europe/Zurich';

describe('periods (calendar, lock timezone)', () => {
  it('keys and boundaries for hour / day / week', () => {
    expect(periodKey('hour', T0, TZ)).toBe('2026-06-01 12');
    expect(periodKey('day', T0, TZ)).toBe('2026-06-01');
    expect(periodKey('week', new Date('2026-06-07T12:00:00Z'), TZ)).toBe('w2026-06-01'); // Sunday → the Monday
    expect(nextBoundary('hour', T0, TZ)!.toISOString()).toBe('2026-06-01T11:00:00.000Z');
    expect(nextBoundary('day', T0, TZ)!.toISOString()).toBe('2026-06-01T22:00:00.000Z');
    expect(nextBoundary('week', T0, TZ)!.toISOString()).toBe('2026-06-07T22:00:00.000Z');
    expect(countInPeriod([T0.toISOString(), minutes(T0, 70).toISOString()], 'hour', minutes(T0, 75), TZ)).toBe(1);
  });
});

describe('unified limits', () => {
  it('rewards: at most N per hour overall; a zone may have its own, lower limit', () => {
    const c = cfg({ version: 2, zones: [{ ...zones.gym, roles: ['reward'], reward: { atMost: { count: 1, per: 'day' } } }, { ...zones.home, roles: ['reward'] }], rules: { reward: { enabled: true, cooldownMinutes: 0, atMost: { count: 2, per: 'hour' }, onEnter: [{ type: 'remove_time', seconds: 60 }] } } });
    const s = new Sim(c);
    expect(types(s.checkin(GYM, T0))).toEqual(['remove_time']);
    expect(types(s.checkin(GYM, minutes(T0, 2)))).toEqual([]); // the gym's own limit: 1 per day
    expect(types(s.checkin(HOME, minutes(T0, 4)))).toEqual(['remove_time']);
    s.checkin(GYM, minutes(T0, 6));
    expect(types(s.checkin(HOME, minutes(T0, 8)))).toEqual([]); // 2 per hour overall
    expect(types(s.checkin(HOME, minutes(T0, 61)))).toEqual(['remove_time']); // next hour
  });

  it('mission declines: N per week', () => {
    const c = cfg({ version: 2, zones: [zones.home, zones.gym], rules: { mission: { enabled: true, zoneIds: ['gym'], random: { enabled: false }, declines: { count: 1, per: 'week' } } } });
    const ctx = (at: Date) => ({ now: at, sessionId: 's1', evalId: `d${at.getTime()}`, rng: () => 0.5 });
    let st = applyMissionAction(c, new Sim(c).state, { type: 'send', zoneId: 'gym' }, 'keyholder', ctx(T0)).state;
    st = applyMissionAction(c, st, { type: 'decline' }, 'wearer', ctx(minutes(T0, 1))).state;
    expect(missionDeclinesLeft(c, st, minutes(T0, 2))).toBe(0);
    st = applyMissionAction(c, st, { type: 'send', zoneId: 'gym' }, 'keyholder', ctx(minutes(T0, 3))).state;
    expect(() => applyMissionAction(c, st, { type: 'decline' }, 'wearer', ctx(minutes(T0, 4)))).toThrow(MissionActionError);
    expect(missionDeclinesLeft(c, st, new Date('2026-06-08T08:00:00Z'))).toBe(1); // next Monday
  });

  it('older settings load with the closest equivalent', () => {
    const r = parseConfig({
      version: 2,
      timezone: TZ,
      zones: [{ ...zones.gym, roles: ['reward'], reward: { maxPerDay: 2 } }],
      tracking: { enabled: true },
      rules: {
        reward: { enabled: true, maxPerDay: 3 },
        mission: { declinesPerDay: 2 },
        travel: { enabled: true, foot: { goals: { enabled: true, dailyCapKm: 5 }, required: { enabled: true, km: 3, everyDays: 1, repeat: false } }, vehicle: { forbidden: { enabled: true, allowanceKmPerDay: 10 } } },
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const R = r.config.rules;
    expect(R.reward.atMost).toEqual({ count: 3, per: 'day' });
    expect(r.config.zones[0]!.reward.atMost).toEqual({ count: 2, per: 'day' });
    expect(R.mission.declines).toEqual({ count: 2, per: 'day' });
    expect(R.travel.foot.goals.cap).toEqual({ km: 5, per: 'day' });
    expect(R.travel.foot.required).toMatchObject({ km: 3, per: 'lock' }); // "only within the first period"
    expect(R.travel.vehicle.forbidden.allowance).toEqual({ km: 10, per: 'day' });
    void HOME;
  });
});
