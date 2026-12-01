import { describe, expect, it } from 'vitest';
import { computeMetadata, evaluateTick, adjustForQuietHours, MAX_MISSED_PER_TICK } from '../src/index.js';
import { BAR, GYM, HOME, Sim, T0, cfg, minutes, north, types, zones, slot0 } from './helpers.js';

const addHour = { type: 'add_time' as const, seconds: 3600 };
const removeHour = { type: 'remove_time' as const, seconds: 3600 };

describe('F2 required check-in', () => {
  const config = cfg({
    zones: [zones.home],
    rules: {
      required: { enabled: true, zoneIds: ['home'], intervalMinutes: 240, graceMinutes: 15, onMissed: [addHour], onOutside: [{ type: 'freeze' }], onSuccess: [{ type: 'unfreeze' }] },
    },
  });

  it('initial deadline = start + interval', () => {
    const sim = new Sim(config);
    expect(slot0(sim.state).nextDeadline).toBe(minutes(T0, 240).toISOString());
  });

  it('AC1 a valid check-in resets the deadline', () => {
    const sim = new Sim(config);
    const at = minutes(T0, 100);
    const r = sim.checkin(HOME, at);
    expect(r.record.outcome).toBe('accepted');
    expect(r.record.zones).toEqual(['Home']);
    expect(types(r)).toEqual(['unfreeze']);
    expect(slot0(sim.state).nextDeadline).toBe(minutes(at, 240).toISOString());
  });

  it('AC2 an outside check-in applies onOutside and keeps the deadline', () => {
    const sim = new Sim(config);
    const before = slot0(sim.state).nextDeadline;
    const r = sim.checkin(GYM, minutes(T0, 30));
    expect(types(r)).toEqual(['freeze']);
    expect(slot0(sim.state).nextDeadline).toBe(before);
  });

  it('AC3 missed is applied once per interval, idempotent', () => {
    const sim = new Sim(config);
    const ctx = (m: number, id = 't') => ({ now: minutes(T0, m), sessionId: 's1', evalId: id });
    expect(evaluateTick(config, sim.state, ctx(250)).consequences).toHaveLength(0); // within grace
    const r1 = evaluateTick(config, sim.state, ctx(256));
    expect(types(r1)).toEqual(['add_time']);
    const again = evaluateTick(config, r1.state, ctx(260));
    expect(again.consequences).toHaveLength(0);
    // Retrying the same tick from the old state produces the same idempotency key
    const retry = evaluateTick(config, sim.state, ctx(257, 'other'));
    expect(retry.consequences[0]!.idempotencyKey).toBe(r1.consequences[0]!.idempotencyKey);
    expect(slot0(r1.state).nextDeadline).toBe(minutes(T0, 480).toISOString());
  });

  it('AC4 catches up multiple missed intervals, capped', () => {
    const sim = new Sim(config);
    const r = evaluateTick(config, sim.state, { now: minutes(T0, 240 * 3 + 20), sessionId: 's1', evalId: 't' });
    expect(r.consequences).toHaveLength(3);
    expect(slot0(r.state).missedCount).toBe(3);
    const far = evaluateTick(config, sim.state, { now: minutes(T0, 240 * 100), sessionId: 's1', evalId: 't' });
    expect(far.consequences).toHaveLength(MAX_MISSED_PER_TICK);
  });

  it('empty zone list means "anywhere"', () => {
    const anywhere = cfg({ rules: { required: { enabled: true, zoneIds: [], onSuccess: [{ type: 'log', message: 'ok' }] } } });
    const sim = new Sim(anywhere);
    expect(types(sim.checkin(BAR, minutes(T0, 5)))).toEqual(['log']);
  });

  it('AC5 quiet hours move the deadline (incl. across midnight)', () => {
    const q = { start: '23:00', end: '07:00' };
    // 23:30 local Zurich (CEST = UTC+2) → 21:30Z
    const d = adjustForQuietHours(new Date('2026-06-01T21:30:00Z'), q, 'Europe/Zurich');
    expect(d.toISOString()).toBe('2026-06-02T05:00:00.000Z'); // 07:00 local
    const early = adjustForQuietHours(new Date('2026-06-02T03:15:20Z'), q, 'Europe/Zurich');
    expect(early.toISOString()).toBe('2026-06-02T05:00:00.000Z');
    const outside = new Date('2026-06-02T08:00:00Z');
    expect(adjustForQuietHours(outside, q, 'Europe/Zurich')).toBe(outside);
    const day = adjustForQuietHours(new Date('2026-06-02T11:00:00Z'), { start: '12:00', end: '14:00' }, 'Europe/Zurich');
    expect(day.toISOString()).toBe('2026-06-02T12:00:00.000Z');
  });
});

describe('F3 forbidden zones', () => {
  const config = cfg({
    zones: [zones.home, zones.bar],
    rules: { forbidden: { enabled: true, zoneIds: ['bar'], cooldownMinutes: 60, onEnter: [addHour, { type: 'pillory', durationMinutes: 30, reason: 'Went to the bar' }] } },
  });
  it('AC1-3 penalises inside (after the entry confirmation), repeats every hour, ignores outside', () => {
    // Since 2026-12-01 forbidden zones always run with background tracking: entering starts the escalation timeline.
    const sim = new Sim(config);
    expect(types(sim.track(HOME, minutes(T0, 1)))).toEqual([]);
    expect(types(sim.track(BAR, minutes(T0, 10)))).toEqual([]);
    expect(types(sim.tick(minutes(T0, 13)))).toEqual(['add_time', 'pillory']);
    expect(types(sim.track(BAR, minutes(T0, 40)))).toEqual([]);
    sim.track(BAR, minutes(T0, 70)); // still inside
    expect(types(sim.tick(minutes(T0, 73)))).toEqual(['add_time', 'pillory']);
  });
});

describe('F4 reward zones', () => {
  const config = cfg({
    zones: [zones.gym, zones.home],
    rules: { reward: { enabled: true, zoneIds: ['gym', 'home'], cooldownMinutes: 60, maxPerDay: 2, onEnter: [removeHour] } },
  });
  it('AC1-3 reward, cooldown, daily cap and reset', () => {
    const sim = new Sim(config);
    expect(types(sim.checkin(GYM, minutes(T0, 0)))).toEqual(['remove_time']);
    expect(types(sim.checkin(GYM, minutes(T0, 30)))).toEqual([]); // cooldown
    expect(types(sim.checkin(HOME, minutes(T0, 45)))).toEqual(['remove_time']);
    expect(types(sim.checkin(GYM, minutes(T0, 120)))).toEqual([]); // cap of 2 reached
    const nextDay = new Date('2026-06-02T08:00:00Z');
    expect(types(sim.checkin(GYM, nextDay))).toEqual(['remove_time']);
  });
});

describe('F5 travel: on foot and by vehicle', () => {
  const minus10 = { type: 'remove_time' as const, seconds: 600 };
  const travelCfg = (rules: Record<string, unknown>) => cfg({ tracking: { enabled: true }, rules: { travel: { enabled: true, ...rules } } });
  const goals = travelCfg({ foot: { goals: { enabled: true, stepKm: 1, onStep: [minus10, { type: 'log', message: 'step' }] } }, vehicle: { goals: { enabled: true, stepKm: 5, onStep: [addHour] } } });
  const sec = (s: number) => new Date(T0.getTime() + s * 1000);
  /** Walk / drive north: `metres` in total at `kmh`, one location every `every` seconds. */
  function move(sim: Sim, from: { lat: number; lng: number }, startS: number, metres: number, kmh: number, every: number, accuracy = 10) {
    const step = (kmh / 3.6) * every;
    let s = startS;
    let p = from;
    for (let m = step; m <= metres + 1e-6; m += step) {
      s += every;
      p = north(from, m);
      sim.track(p, sec(s), { accuracy });
    }
    return { at: s, p };
  }

  it('needs background tracking and at least one rule', () => {
    expect(() => cfg({ rules: { travel: { enabled: true, foot: { goals: { enabled: true } } } } })).toThrow(/background tracking/);
    expect(() => travelCfg({})).toThrow(/at least one goal/);
  });

  it('AC1 standing still with ±40 m jitter adds nothing', () => {
    const sim = new Sim(goals);
    for (let i = 0; i <= 60; i++) {
      const j = ((i * 37) % 80) - 40; // −40 … +40 m
      sim.track(north(HOME, j), sec(i * 30), { accuracy: 25 });
    }
    expect(sim.state.travel.foot.totalKm).toBe(0);
    expect(sim.state.travel.vehicle.totalKm).toBe(0);
    expect(sim.state.travel.motion.mode).toBe('still');
  });

  it('AC4 walking 2.5 km → 2 goals on foot (time scaled), 0.5 km carried over', () => {
    const sim = new Sim(goals);
    sim.track(HOME, sec(0));
    let all: string[] = [];
    let mins = 0;
    const step = (5 / 3.6) * 60; // 5 km/h, a location every minute (~83 m)
    for (let m = step; m <= 2500 + 1; m += step) {
      const r = sim.track(north(HOME, m), sec(++mins * 60));
      all = [...all, ...r.consequences.map((c) => JSON.stringify(c.consequence))];
    }
    expect(sim.state.travel.motion.mode).toBe('foot');
    expect(sim.state.travel.foot.totalKm).toBeCloseTo(2.5, 1);
    expect(sim.state.travel.vehicle.totalKm).toBe(0);
    expect(all.filter((x) => x.includes('remove_time'))).toHaveLength(2);
    expect(sim.state.travel.foot.pendingKm).toBeCloseTo(0.5, 1);
  });

  it('AC2 a train ride counts for the vehicle, including a stop in a station', () => {
    const sim = new Sim(goals);
    sim.track(HOME, sec(0));
    const a = move(sim, HOME, 0, 5000, 60, 30); // 5 km at 60 km/h
    expect(sim.state.travel.motion.mode).toBe('vehicle');
    // 2 min standing in a station (within the GPS noise)
    sim.track(a.p, sec(a.at + 60));
    sim.track(a.p, sec(a.at + 120));
    expect(sim.state.travel.motion.mode).toBe('vehicle');
    const b = move(sim, a.p, a.at + 120, 5000, 60, 30);
    expect(sim.state.travel.foot.totalKm).toBe(0);
    expect(sim.state.travel.vehicle.totalKm).toBeCloseTo(10, 0);
    expect(sim.state.travel.motion.mode).toBe('vehicle');
    // getting off and walking: after 3 slow minutes on foot again
    move(sim, b.p, b.at, 600, 5, 60);
    expect(sim.state.travel.motion.mode).toBe('foot');
    expect(sim.state.travel.foot.totalKm).toBeGreaterThan(0.2);
  });

  it('AC3 a GPS outlier (out and back) counts for nothing and does not switch the mode', () => {
    const sim = new Sim(goals);
    sim.track(HOME, sec(0));
    const a = move(sim, HOME, 0, 300, 5, 60);
    const before = sim.state.travel.foot.totalKm;
    sim.track(north(a.p, 400), sec(a.at + 10), { accuracy: 30 }); // jump 400 m in 10 s
    sim.track(north(a.p, 20), sec(a.at + 20)); // and back
    expect(sim.state.travel.motion.mode).not.toBe('vehicle');
    expect(sim.state.travel.vehicle.totalKm).toBe(0);
    expect(sim.state.travel.foot.totalKm).toBe(before);
  });

  it('uses the speed the phone reports (OwnTracks vel)', () => {
    const sim = new Sim(goals);
    sim.track(HOME, sec(0));
    // slow-looking average (stop and go) but the GPS says 40 km/h
    sim.track(north(HOME, 150), sec(60), { speedKmh: 40 });
    sim.track(north(HOME, 300), sec(120), { speedKmh: 40 });
    expect(sim.state.travel.motion.mode).toBe('vehicle');
  });

  it('ignores inaccurate locations and gaps', () => {
    const sim = new Sim(goals);
    sim.track(HOME, sec(0));
    sim.track(north(HOME, 500), sec(300), { accuracy: 80 }); // too inaccurate
    expect(sim.state.travel.foot.totalKm).toBe(0);
    const r = sim.track(north(HOME, 1200), sec(20 * 60)); // 20 min later: gap
    expect(r.events.join(' ')).toMatch(/not counted/);
    expect(sim.state.travel.foot.totalKm).toBe(0);
  });

  it('AC5 required distance per calendar day: the first, partial day is not checked; missed → scaled per missing km', () => {
    const config = travelCfg({ foot: { required: { enabled: true, km: 3, per: 'day', onMissed: [addHour], perMissingKm: true } } });
    const sim = new Sim(config);
    sim.track(HOME, sec(0)); // Mon 12:00 – a partial day
    expect(sim.tick(sec(12 * 3600 + 60)).consequences).toEqual([]); // Tue 00:01: Monday is not checked
    sim.track(HOME, sec(12 * 3600 + 120));
    move(sim, HOME, 12 * 3600 + 120, 1200, 5, 60); // 1.2 km on Tuesday
    const r = sim.tick(sec(36 * 3600 + 60)); // Wed 00:01
    expect(r.consequences.map((c) => c.consequence)).toEqual([{ type: 'add_time', seconds: 2 * 3600 }]); // 1.8 km missing → 2
    expect(sim.tick(sec(36 * 3600 + 120)).consequences).toEqual([]);
    expect(sim.state.travel.foot.day).toMatchObject({ km: 0, full: true });
  });

  it('AC5b per lock: unlocking is blocked until the distance is done; old "every N days" settings convert', () => {
    const config = travelCfg({ foot: { required: { enabled: true, km: 1, per: 'lock', onMissed: [addHour] } } });
    const sim = new Sim(config);
    sim.track(HOME, sec(0));
    expect(computeMetadata(config, sim.state, sec(10)).reasonsPreventingUnlocking).toEqual(['1.0 more km on foot required (at least 1 km per lock).']);
    move(sim, HOME, 0, 1200, 5, 60);
    expect(computeMetadata(config, sim.state, sec(2000)).reasonsPreventingUnlocking).toEqual([]);
    const old = travelCfg({ foot: { required: { enabled: true, km: 14, everyDays: 7 } }, vehicle: { required: { enabled: true, km: 6, everyDays: 3 } } });
    expect(old.rules.travel.foot.required).toMatchObject({ km: 14, per: 'week' });
    expect(old.rules.travel.vehicle.required).toMatchObject({ km: 2, per: 'day' });
  });

  it('AC6 forbidden vehicle: warning first (grace), then penalties while it lasts; allowed windows', () => {
    const config = travelCfg({ vehicle: { forbidden: { enabled: true, graceMinutes: 5, repeatEveryMinutes: 10, onDetected: [addHour] } } });
    const sim = new Sim(config);
    sim.track(HOME, sec(0));
    let warned = false;
    let penalties = 0;
    let s = 0;
    for (let m = 500; m <= 20_000; m += 500) {
      s += 30; // 60 km/h for 20 min
      const r = sim.track(north(HOME, m), sec(s));
      if (r.notices.some((n) => n.audience === 'wearer' && /Vehicle detected/.test(n.title))) warned = true;
      penalties += r.consequences.length;
    }
    expect(warned).toBe(true);
    expect(penalties).toBe(2); // after 5 min grace, then 10 min later
    expect(sim.state.travel.vehicle.violation?.penalties).toBe(2);
    const allowed = travelCfg({ vehicle: { forbidden: { enabled: true, onDetected: [addHour], allowedWindows: [{ start: '00:00', end: '23:59' }] } } });
    const ok = new Sim(allowed);
    ok.track(HOME, sec(0));
    const r = move(ok, HOME, 0, 5000, 60, 30);
    expect(ok.state.travel.motion.mode).toBe('vehicle');
    expect(ok.tick(sec(r.at + 60)).consequences).toEqual([]);
  });
});
