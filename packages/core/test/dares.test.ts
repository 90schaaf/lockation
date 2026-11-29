import { describe, expect, it } from 'vitest';
import { applyMissionAction, buildSessionView, startDare, startRandomMissionNow } from '../src/index.js';
import { cfg, minutes, north, Sim, T0, zones } from './helpers.js';

const park = { id: 'w1', name: 'City Park', ...north(zones.home, 1500), category: 'park' };
const cafe = { id: 'n2', name: 'Café Blue', ...north(zones.home, 2500), category: 'cafe' };
const c = (mp: Record<string, unknown> = {}) =>
  cfg({
    zones: [zones.home],
    rules: { mission: { enabled: true, zoneIds: [], random: { enabled: false }, mapPlaces: { enabled: true, places: [park, cafe], chancePercent: 100, ...mp }, onSuccess: [{ type: 'remove_time', seconds: 600 }] } },
  });
const ctx = (at: Date, rng = () => 0.1) => ({ now: at, sessionId: 's1', evalId: `e${at.getTime()}`, rng });

describe('F34 geo dares', () => {
  it('a random mission goes to a map place (named, on the map); arriving completes it', () => {
    const s = new Sim(c());
    s.checkin(zones.home, T0);
    s.state = startRandomMissionNow(s.config, s.state, ctx(minutes(T0, 1))).state;
    expect(s.state.mission.active!.point).toMatchObject({ name: 'City Park', placeId: 'w1', radiusM: 60 });
    const v = buildSessionView({ role: 'wearer', isSelfLock: false, config: s.config, state: s.state, history: [], now: minutes(T0, 1) }).mission!.active!;
    expect(v).toMatchObject({ zoneName: 'City Park', mapPlace: true, target: { radiusM: 60 } });
    expect(v.secretSpot).toBeUndefined();
    const r = s.checkin(park, minutes(T0, 20));
    expect(r.consequences.map((x) => x.consequence.type)).toEqual(['remove_time']);
    expect(s.state.mission.last).toMatchObject({ placeId: 'w1', name: 'City Park', outcome: 'success' });
  });

  it('stay N minutes (leaving resets), verification picture on arrival; the stay can end after the deadline', () => {
    const s = new Sim(c({ stayMinutes: 10, verificationPicture: true }));
    s.checkin(zones.home, T0);
    s.state = startRandomMissionNow(s.config, s.state, ctx(minutes(T0, 1))).state;
    let r = s.checkin(park, minutes(T0, 40));
    expect(r.events.join(' ')).toContain('now stay 10 min');
    expect(r.consequences.map((x) => x.consequence.type)).toContain('verification_picture');
    r = s.checkin(north(zones.home, 500), minutes(T0, 42));
    expect(r.events.join(' ')).toContain('too early');
    r = s.checkin(park, minutes(T0, 44)); // back before the deadline (45 min)
    r = s.checkin(park, minutes(T0, 56)); // stayed 12 min – past the deadline is fine
    expect(s.state.mission.last?.outcome).toBe('success');
  });

  it('keyholder sends to a map place; the dare consequence starts a mission, not while one runs', () => {
    const s = new Sim(c());
    s.checkin(zones.home, T0);
    const k = applyMissionAction(s.config, s.state, { type: 'send', zoneId: 'place:n2' }, 'keyholder', ctx(minutes(T0, 1)));
    expect(k.state.mission.active!.point?.name).toBe('Café Blue');
    expect(startDare(s.config, k.state, 30, ctx(minutes(T0, 2)))).toBeUndefined();
    const d = startDare(s.config, s.state, 30, ctx(minutes(T0, 2)))!;
    expect(d.events[0]).toMatch(/^🎯 Dare: be at "/);
    expect(Date.parse(d.state.mission.active!.dueAt) - minutes(T0, 2).getTime()).toBe(30 * 60_000);
  });
});
