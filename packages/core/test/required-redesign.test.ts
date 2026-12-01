import { describe, expect, it } from 'vitest';
import { addActiveMinutes, evaluateTick, evaluateTracked, initialState, migrateConfig, nextDueAt, parseConfig, type LockationConfig, type LockationState } from '../src/index.js';
import { BAR, HOME, T0, cfg, fixAt, minutes, types } from './helpers.js';

const tracking = { enabled: true, heartbeatMinutes: 600, onHeartbeatMissed: [{ type: 'add_time' as const, seconds: 1800 }] };
// 2026-06-01 is a Monday; Zurich = UTC+2
const stay = (req: Record<string, unknown> = {}, rule: Record<string, unknown> = {}) =>
  cfg({
    version: 2,
    zones: [{ id: 'home', name: 'Home', ...HOME, radiusM: 100, roles: ['required'], required: { manual: 'none', stayWindows: [{ start: '22:00', end: '06:00' }], ...req } }],
    tracking,
    rules: { required: { enabled: true, windowCooldownMinutes: 30, onOutsideDuringWindow: [{ type: 'add_time', seconds: 3600 }], ...rule } },
  });

class Run {
  state: LockationState;
  n = 0;
  constructor(public config: LockationConfig) {
    this.state = initialState(config, T0);
  }
  at(p: { lat: number; lng: number }, t: Date) {
    const r = evaluateTracked(this.config, this.state, { fix: fixAt(p, t) }, { now: t, sessionId: 's1', evalId: `t${++this.n}` });
    this.state = r.state;
    return r;
  }
  tick(t: Date) {
    const r = evaluateTick(this.config, this.state, { now: t, sessionId: 's1', evalId: `k${++this.n}` });
    this.state = r.state;
    return r;
  }
}

const night = new Date('2026-06-01T20:00:00Z'); // 22:00 Zurich

describe('📡 stay-inside windows: time to arrive and reminder', () => {
  it('outside at the window start is fine within the time to arrive (global value, zone override)', () => {
    const r = new Run(stay({}, { arriveWithinMinutes: 15 }));
    expect(types(r.at(BAR, minutes(night, 5)))).toEqual([]);
    expect(types(r.at(BAR, minutes(night, 16)))).toEqual(['add_time']);
    const zone0 = new Run(stay({ arriveWithinMinutes: 0 }, { arriveWithinMinutes: 15 })); // 0 = no time to arrive here
    expect(types(zone0.at(BAR, minutes(night, 5)))).toEqual(['add_time']);
  });

  it('reminds once before a window starts (not when already inside), wakes the cron for it', () => {
    const c = stay({}, { remindBeforeMinutes: 20 });
    const r = new Run(c);
    r.at(BAR, minutes(night, -60));
    expect(nextDueAt(c, r.state, minutes(night, -60))!.toISOString()).toBe(minutes(night, -20).toISOString());
    const w = r.tick(minutes(night, -20));
    expect(w.notices.filter((n) => n.audience === 'wearer').map((n) => n.title)).toEqual(['Be in "Home" soon']);
    expect(r.tick(minutes(night, -10)).notices.filter((n) => n.audience === 'wearer')).toHaveLength(0); // once
    const inside = new Run(c);
    inside.at(HOME, minutes(night, -30));
    expect(inside.tick(minutes(night, -20)).notices.filter((n) => n.audience === 'wearer')).toHaveLength(0);
  });
});

describe('active hours arithmetic', () => {
  it('counts only the time inside the windows, also across days and weekdays', () => {
    const tz = 'Europe/Zurich';
    const h = [{ start: '08:00', end: '11:45', days: ['tue' as const] }, { start: '12:45', end: '16:00', days: ['tue' as const] }];
    // Tue 2026-06-02 08:00 + 4 h of active time = 3:45 until 11:45, 0:15 from 12:45 → 13:00 local = 11:00Z
    expect(addActiveMinutes(new Date('2026-06-02T06:00:00Z'), 240, h, tz).toISOString()).toBe('2026-06-02T11:00:00.000Z');
    // from Tue 15:00 + 2 h: 1 h left that day, 1 h next Tuesday from 08:00 → 09:00 local
    expect(addActiveMinutes(new Date('2026-06-02T13:00:00Z'), 120, h, tz).toISOString()).toBe('2026-06-09T07:00:00.000Z');
    expect(addActiveMinutes(new Date('2026-06-02T13:00:00Z'), 120, [], tz).toISOString()).toBe('2026-06-02T15:00:00.000Z');
  });
});

describe('settings saved before 2026-12-01', () => {
  it('load with the new meaning: anywhere dropped, interval check-ins → own rule (with the old consequences), quiet hours → active hours, background only → manual + background', () => {
    const old = {
      version: 2,
      timezone: 'Europe/Zurich',
      zones: [
        { id: 'css', name: 'CSS', ...HOME, radiusM: 100, roles: ['required'], required: { intervalCheckins: true, intervalMinutes: 30, onMissed: [{ type: 'freeze' }], stayWindows: [{ start: '08:00', end: '16:00' }] } },
        { id: 'home', name: 'Home', ...BAR, radiusM: 100, roles: ['required'], required: { intervalCheckins: false } },
      ],
      rules: { required: { enabled: true, anywhere: true, intervalMinutes: 60, quietHours: { start: '22:00', end: '07:00' }, onMissed: [{ type: 'add_time', seconds: 60 }] } },
      tracking: { enabled: true, checkins: 'auto' },
    };
    const m = migrateConfig(old) as any;
    expect(m.rules.required.anywhere).toBeUndefined();
    expect(m.rules.required.hours).toEqual([{ start: '07:00', end: '22:00' }]);
    expect(m.zones[0].required).toMatchObject({ manual: 'own', onMissed: [{ type: 'add_time', seconds: 60 }, { type: 'freeze' }] });
    expect(m.zones[1].required.manual).toBe('none');
    const r = parseConfig(old);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.rules.required).toMatchObject({ manual: true, stay: true }); // a zone had interval check-ins / windows
    expect(migrateConfig({ version: 2, zones: [] })).toEqual({ version: 2, zones: [] }); // untouched when nothing is old
  });
});

describe('several roles per zone (2026-12-01)', () => {
  const base = { version: 2, timezone: 'Europe/Zurich', tracking: { enabled: true }, rules: { required: { enabled: true, stay: true }, forbidden: { enabled: true } } };
  const home = (forbiddenWindows: unknown[], stay: unknown[]) => ({ id: 'home', name: 'Home', ...HOME, radiusM: 100, roles: ['required', 'forbidden'], required: { manual: 'none', stayWindows: stay }, forbidden: { windows: forbiddenWindows } });
  it('forbidden + required needs forbidden times that never overlap the stay-inside times', () => {
    const school = [{ start: '07:30', end: '16:00', days: ['tue'] }];
    expect(parseConfig({ ...base, zones: [home(school, [{ start: '22:00', end: '06:00' }])] }).ok).toBe(true);
    expect(parseConfig({ ...base, zones: [home([], [{ start: '22:00', end: '06:00' }])] }).ok).toBe(false); // always forbidden
    expect(parseConfig({ ...base, zones: [home(school, [{ start: '15:00', end: '18:00', days: ['tue'] }])] }).ok).toBe(false); // overlap on Tuesday
    expect(parseConfig({ ...base, zones: [home(school, [{ start: '15:00', end: '18:00', days: ['wed'] }])] }).ok).toBe(true); // other day
  });

  it('both rules run on such a zone: forbidden during school, stay inside at night', () => {
    const c = cfg({ ...base, zones: [home([{ start: '08:00', end: '16:00' }], [{ start: '22:00', end: '06:00' }])], rules: { required: { enabled: true, stay: true, windowCooldownMinutes: 30, onOutsideDuringWindow: [{ type: 'add_time', seconds: 3600 }] }, forbidden: { enabled: true, firstWarningAfterMinutes: null, firstPenaltyAfterMinutes: 0, repeatWarningAfterMinutes: null, onEnter: [{ type: 'add_time', seconds: 60 }] } } });
    const r = new Run(c);
    // Mon 11:00 Zurich at home → forbidden
    const entered = [...types(r.at(HOME, new Date('2026-06-01T09:00:00Z'))), ...types(r.tick(new Date('2026-06-01T09:01:00Z')))];
    expect(entered).toEqual(['add_time']); // penalised once (no first-penalty delay)
    // 23:00 away → outside the stay window
    expect(types(r.at(BAR, new Date('2026-06-01T21:00:00Z')))).toEqual(['add_time']);
  });
});

describe('📡 stay-inside windows: inside long enough → a consequence (e.g. unfreeze)', () => {
  const reward = (req: Record<string, unknown> = {}, rule: Record<string, unknown> = {}) =>
    stay(req, { insideMinutes: 60, onInsideDuringWindow: [{ type: 'unfreeze' }], ...rule });

  it('after N minutes in a row inside during the window, once per window – also on a tick without a new location', () => {
    const c = reward();
    const r = new Run(c);
    r.at(HOME, minutes(night, -30)); // already inside before the window: counted from the window start
    expect(nextDueAt(c, r.state, minutes(night, 1))!.toISOString()).toBe(minutes(night, 60).toISOString());
    expect(types(r.tick(minutes(night, 59)))).toEqual([]);
    const done = r.tick(minutes(night, 60));
    expect(types(done)).toEqual(['unfreeze']);
    expect(done.events.join(' ')).toContain('60 min inside "Home"');
    expect(types(r.tick(minutes(night, 120)))).toEqual([]); // once per window
    // the next night again
    r.at(HOME, minutes(night, 24 * 60 + 10));
    expect(types(r.tick(minutes(night, 24 * 60 + 60)))).toEqual(['unfreeze']);
  });

  it('leaving resets the time; outside the window nothing happens; 0 = on arrival; zone override and extra', () => {
    const r = new Run(reward());
    r.at(HOME, minutes(night, 0));
    r.at(BAR, minutes(night, 40)); // left (penalty for being outside, not the reward)
    r.at(HOME, minutes(night, 50));
    expect(types(r.tick(minutes(night, 100)))).toEqual([]); // only 50 min since coming back
    expect(types(r.tick(minutes(night, 110)))).toEqual(['unfreeze']);

    const day = new Run(reward());
    day.at(HOME, new Date('2026-06-02T08:00:00Z')); // 10:00 – no window
    expect(types(day.tick(new Date('2026-06-02T10:00:00Z')))).toEqual([]);

    const onArrival = new Run(reward({ insideMinutes: 0, onInsideDuringWindow: [{ type: 'remove_time', seconds: 600 }] }));
    expect(types(onArrival.at(HOME, minutes(night, 5)))).toEqual(['unfreeze', 'remove_time']);
  });
});
