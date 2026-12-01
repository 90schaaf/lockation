import { describe, expect, it } from 'vitest';
import {
  allowedScenarioActions,
  applyScenarioAction,
  buildSessionView,
  drawableScenarios,
  drawScenario,
  evaluateScenarioTick,
  initialState,
  nextDueAt,
  parseScenarios,
  planScenarioTriggers,
  ScenarioBlocked,
  scenarioConfig,
  ScenarioNotAllowed,
  ScenarioSchema,
  switchScenario,
  unconfirmedScenarioPlaces,
  readScenarioFile,
  scenarioFile,
  scenarioPack,
  summarizeScenario,
  type Scenario,
} from '../src/index.js';
import { cfg, GYM, HOME, T0, minutes, zones } from './helpers.js';

const addHour = { type: 'add_time' as const, seconds: 3600 };
const removeHour = { type: 'remove_time' as const, seconds: 3600 };

/** The lock: its own setup (base) and the scenario settings. */
const lock = cfg({
  zones: [zones.home],
  rules: { required: { enabled: true, zoneIds: ['home'], intervalMinutes: 240, graceMinutes: 15, onMissed: [addHour] } },
  privacy: { coordinates: 'zone_only' },
  scenarios: { enabled: true, triggers: { atStart: true, schedule: { enabled: true, mode: 'daily', time: '08:00' } } },
});

/** Scenarios = settings files exported from a normal setup. */
const gymFile = { timezone: 'UTC', privacy: { coordinates: 'exact' }, tracking: { enabled: false }, zones: [{ ...zones.gym, roles: ['reward'] }], rules: { reward: { enabled: true, onEnter: [removeHour] } } };
const houseFile = { zones: [{ ...zones.home, roles: ['required'] }], rules: { required: { enabled: true, manual: true, intervalMinutes: 60, onMissed: [addHour] } }, tracking: { enabled: true } };
const gym: Scenario = ScenarioSchema.parse({ id: 'gym', name: 'Gym day', icon: '🏋️', weight: 3, timerMinutes: 24 * 60, onStart: [{ type: 'log', message: 'go' }], onEnd: [removeHour], config: gymFile });
const house: Scenario = ScenarioSchema.parse({ id: 'house', name: 'House arrest', mystery: true, config: houseFile });
const all = [gym, house];
const ctx = (at: Date, rng = () => 0.1) => ({ now: at, sessionId: 's1', evalId: `e${at.getTime()}`, rng });
/** Places confirmed and OwnTracks set up (House arrest uses background tracking). */
const confirmed = () => {
  const s = initialState(lock, T0);
  s.scenario.confirmedPlaces = unconfirmedScenarioPlaces(all, s, false).map((p) => p.key);
  s.tracking = { ...s.tracking, deviceUser: 'dev', pairedAt: T0.toISOString(), verifiedAt: T0.toISOString() };
  return s;
};

describe('F28 scenarios = settings files', () => {
  it('validates each settings file; ids unique; at most 30; a file\'s own disclaimer / scenarios are dropped', () => {
    const r = parseScenarios([{ id: 'a', name: 'A', config: { ...gymFile, disclaimer: { version: 1, acceptedAt: 'x' }, scenarios: { enabled: true } } }]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.scenarios[0]!.config.scenarios.enabled).toBe(false);
    const bad = parseScenarios([{ id: 'a', name: 'A', config: { rules: { forbidden: { enabled: true } } } }]);
    expect(bad).toMatchObject({ ok: false });
    expect((bad as { issues: { path: string }[] }).issues[0]!.path).toMatch(/^scenarios\.0\.config\.rules\.forbidden/);
    expect(parseScenarios([gym, gym]).ok).toBe(false);
    expect(parseScenarios(Array.from({ length: 31 }, (_, i) => ({ ...gym, id: `s${i}` }))).ok).toBe(false);
  });

  it('while active, the whole file applies – except timezone, privacy, disclaimer and scenario settings of the lock', () => {
    const s = initialState(lock, T0);
    const b = scenarioConfig(lock, all, s); // base – plus penalty-free tracking, because a scenario uses it
    expect(b.zones).toBe(lock.zones);
    expect(b.tracking).toMatchObject({ enabled: true, onHeartbeatMissed: [] });
    s.scenario.activeId = 'house';
    const c = scenarioConfig(lock, all, s);
    expect(c.zones.map((z) => z.id)).toEqual(['home']);
    expect(c.rules.required.intervalMinutes).toBe(60);
    expect(c.tracking.enabled).toBe(true); // from the file
    s.scenario.activeId = 'gym';
    const g = scenarioConfig(lock, all, s);
    expect(g.timezone).toBe('Europe/Zurich'); // the lock's, not the file's UTC
    expect(g.privacy.coordinates).toBe('zone_only');
    expect(g.scenarios.enabled).toBe(true);
    const noBase = { ...lock, scenarios: { ...lock.scenarios, useBase: false } };
    s.scenario.activeId = undefined;
    expect(scenarioConfig(noBase, all, s).zones).toEqual([]);
  });

  it('weighted, never the same twice in a row', () => {
    const state = initialState(lock, T0);
    expect(drawScenario(all, state, () => 0.1)!.id).toBe('gym');
    expect(drawScenario(all, state, () => 0.9)!.id).toBe('house');
    state.scenario.activeId = 'gym';
    expect(drawScenario(all, state, () => 0.1)!.id).toBe('house');
  });
});

describe('F28 the wearer confirms the places first', () => {
  it('until confirmed nothing is drawn; the wearer sees the places without roles; confirming draws the first scenario', () => {
    const s = initialState(lock, T0);
    s.tracking = { ...s.tracking, deviceUser: 'dev', pairedAt: T0.toISOString(), verifiedAt: T0.toISOString() }; // OwnTracks is set up
    expect(unconfirmedScenarioPlaces(all, s, false).map((p) => p.name).sort()).toEqual(['Gym', 'Home']);
    expect(drawableScenarios(all, s, false)).toEqual([]);
    expect(drawableScenarios(all, s, true)).toEqual(all); // self-lock: no confirmation needed
    expect(allowedScenarioActions(lock, s, 'wearer', false, all)).toEqual(['confirmPlaces']);
    const v = buildSessionView({ role: 'wearer', isSelfLock: false, config: lock, state: s, history: [], now: T0, global: lock, scenarios: all });
    expect(v.scenario?.placesToConfirm?.map((p) => Object.keys(p).sort())).toEqual([
      ['lat', 'lng', 'name', 'radiusM'],
      ['lat', 'lng', 'name', 'radiusM'],
    ]);
    expect(() => applyScenarioAction(lock, all, s, { type: 'draw' }, 'keyholder', false, ctx(T0))).toThrow(ScenarioBlocked);
    const r = applyScenarioAction(lock, all, s, { type: 'confirmPlaces' }, 'wearer', false, ctx(minutes(T0, 3)));
    expect(r.state.scenario.placesConfirmedAt).toBeDefined();
    expect(r.state.scenario.activeId).toBe('gym'); // the start draw waited for this
    expect(r.notices.map((n) => n.title)).toContain('Lockation: places confirmed');
  });

  it('a new place (replaced file) must be confirmed before its scenario can be drawn', () => {
    const s = confirmed();
    void s;
    const moved = ScenarioSchema.parse({ ...gym, config: { ...gymFile, zones: [{ ...zones.gym, lat: GYM.lat + 0.01, roles: ['reward'] }] } });
    expect(drawableScenarios([moved, house], s, false).map((x) => x.id)).toEqual(['house']);
    expect(unconfirmedScenarioPlaces([moved, house], s, false)).toHaveLength(1);
  });
});

describe('F28 switching and the cron', () => {
  it('a switch starts the rules fresh, keeps the global parts and applies end / start consequences', () => {
    const s0 = confirmed();
    s0.tracking.deviceUser = 'dev';
    s0.checkinCount = 7;
    s0.presence.home = { since: T0.toISOString(), lastSeen: T0.toISOString() };
    const r1 = switchScenario(lock, all, s0, 'gym', 'start', ctx(T0));
    expect(r1.state.scenario).toMatchObject({ activeId: 'gym', since: T0.toISOString(), endsAt: minutes(T0, 24 * 60).toISOString() });
    expect(r1.state.tracking.deviceUser).toBe('dev');
    expect(r1.state.checkinCount).toBe(7);
    expect(r1.state.presence).toEqual({});
    expect(r1.consequences.map((c) => c.source)).toEqual(['scenario.onStart']);
    const later = minutes(T0, 120);
    const r2 = switchScenario(lock, all, r1.state, 'house', 'keyholder', ctx(later));
    expect(r2.consequences.map((c) => c.consequence)).toEqual([removeHour]); // gym's onEnd
    expect(Object.values(r2.state.required.slots)[0]!.nextDeadline).toBe(minutes(later, 60).toISOString());
    expect(r2.state.startedAt).toBe(T0.toISOString());
  });

  it('a running hunt blocks the switch – or is ended (with consequences)', () => {
    const hunt = ScenarioSchema.parse({ id: 'hunt', name: 'Hunt day', config: { rules: { hunt: { enabled: true, checkpoints: [{ id: 'c1', name: 'C1', ...GYM, radiusM: 80 }] } } } });
    const s = switchScenario(lock, [hunt, gym], confirmed(), 'hunt', 'start', ctx(T0)).state;
    expect(() => switchScenario(lock, [hunt, gym], s, 'gym', 'keyholder', ctx(minutes(T0, 5)))).toThrow(ScenarioBlocked);
    const ending = { ...lock, scenarios: { ...lock.scenarios, whileBusy: 'end' as const, onForcedEnd: [addHour] } };
    const r = switchScenario(ending, [hunt, gym], s, 'gym', 'keyholder', ctx(minutes(T0, 5)));
    expect(r.consequences.map((c) => c.source)).toContain('scenario.onForcedEnd');
  });

  it('daily schedule; nothing confirmed → the draw is skipped', () => {
    const unconf = initialState(lock, T0);
    planScenarioTriggers(lock, unconf, T0, () => 0.5);
    expect(unconf.scenario.nextScheduledAt).toBe('2026-06-02T06:00:00.000Z'); // 08:00 Zurich
    const skipped = evaluateScenarioTick(lock, all, unconf, ctx(new Date('2026-06-02T06:00:30Z')))!;
    expect(skipped.state.scenario.activeId).toBeUndefined();
    expect(skipped.events.join(' ')).toMatch(/skipped.*confirmed the places/);
    const s = confirmed();
    planScenarioTriggers(lock, s, T0, () => 0.5);
    expect(nextDueAt(lock, s, T0)!.getTime()).toBeLessThanOrEqual(Date.parse('2026-06-02T06:00:00.000Z'));
    const r = evaluateScenarioTick(lock, all, s, ctx(new Date('2026-06-02T06:00:30Z')))!;
    expect(r.state.scenario.activeId).toBe('gym');
    expect(r.state.scenario.nextScheduledAt).toBe('2026-06-03T06:00:00.000Z');
  });
});

describe('F28 who may do what, and what the wearer sees', () => {
  it('keyholder draws / picks / ends; the wearer may not pick', () => {
    const s = confirmed();
    expect(allowedScenarioActions(lock, s, 'keyholder', false, all)).toEqual(['draw', 'pick']);
    s.scenario.activeId = 'gym';
    expect(allowedScenarioActions(lock, s, 'keyholder', false, all)).toEqual(['draw', 'pick', 'end']);
    s.scenario.activeId = undefined;
    expect(() => applyScenarioAction(lock, all, s, { type: 'pick', id: 'house' }, 'wearer', false, ctx(T0))).toThrow(ScenarioNotAllowed);
  });

  it('mystery: the wearer sees the name, not the rules; zones without roles. The keyholder sees everything.', () => {
    const s = switchScenario(lock, all, confirmed(), 'house', 'start', ctx(T0)).state;
    const config = scenarioConfig(lock, all, s);
    const w = buildSessionView({ role: 'wearer', isSelfLock: false, config, state: s, history: [], now: T0, global: lock, scenarios: all });
    expect(w.scenario?.active).toMatchObject({ name: 'House arrest', mystery: true, rulesHidden: true });
    expect(w.rules.map((r) => r.rule)).toEqual(['scenario', 'tracking']);
    expect(w.zones.map((z) => z.kinds)).toEqual([[]]);
    const k = buildSessionView({ role: 'keyholder', isSelfLock: false, config, state: s, history: [], now: T0, global: lock, scenarios: all });
    expect(k.rules.map((r) => r.rule)).toContain('required');
    expect(k.scenario?.placesConfirmed).toBe(true);
    expect(HOME).toBeDefined();
  });
});

describe('F28 files and packs', () => {
  let n = 0;
  const id = () => `x${++n}`;
  it('a settings file becomes one scenario named after the file; a pack brings all; bad files say why', () => {
    const one = readScenarioFile(JSON.stringify(gymFile), 'Gym day.json', id);
    expect(one).toMatchObject({ ok: true, scenarios: [{ name: 'Gym day', weight: 1 }] });
    expect(readScenarioFile(JSON.stringify(gymFile), 'lockation-config.json', id)).toMatchObject({ ok: true, scenarios: [{ name: 'Scenario' }] });
    const pack = readScenarioFile(JSON.stringify(scenarioPack(all)), 'lockation-scenarios.json', id);
    expect(pack.ok && pack.scenarios.map((s) => [s.name, s.weight, s.mystery])).toEqual([
      ['Gym day', 3, false],
      ['House arrest', 1, true],
    ]);
    expect(pack.ok && pack.scenarios.every((s) => s.id.startsWith('x'))).toBe(true); // new ids – a pack can be imported twice
    expect(readScenarioFile('nope', 'a.json', id)).toMatchObject({ ok: false, error: expect.stringMatching(/not JSON/) });
    expect(readScenarioFile(JSON.stringify({ rules: { forbidden: { enabled: true } } }), 'b.json', id)).toMatchObject({ ok: false, error: expect.stringMatching(/^b\.json: rules\.forbidden/) });
  });

  it('name and description travel inside the file (meta) – and back with "Download"', () => {
    const r = readScenarioFile(JSON.stringify({ ...gymFile, meta: { name: 'Leg day', description: 'Squats first.' } }), 'whatever.json', id);
    expect(r).toMatchObject({ ok: true, scenarios: [{ name: 'Leg day', description: 'Squats first.' }] });
    if (r.ok) expect((r.scenarios[0]!.config as Record<string, unknown>).meta).toBeUndefined(); // not part of the rules
    const back = readScenarioFile(JSON.stringify(scenarioFile({ ...gym, description: 'Go!' })), 'x.json', id);
    expect(back).toMatchObject({ ok: true, scenarios: [{ name: 'Gym day', description: 'Go!' }] });
  });

  it('preview: zones with their role, travel, hunt, tracking', () => {
    expect(summarizeScenario(house.config)).toBe('1 zone: ⏱ Home · 📡 tracking');
    expect(summarizeScenario(gym.config)).toBe('1 zone: 🏆 Gym');
  });
});

describe('F28 giving up a scenario', () => {
  const quitter = ScenarioSchema.parse({ ...gym, onGiveUp: [addHour] });
  const hunt = ScenarioSchema.parse({ id: 'hunt', name: 'Hunt day', config: { rules: { hunt: { enabled: true, checkpoints: [{ id: 'c1', name: 'C1', ...GYM, radiusM: 80 }] } } } });
  const list = [quitter, house, hunt];
  const confirmedAll = () => {
    const s = initialState(lock, T0);
    s.scenario.confirmedPlaces = unconfirmedScenarioPlaces(list, s, false).map((p) => p.key);
    return s;
  };

  it('self-locks: always; other locks only when the keyholder allows it', () => {
    const s = switchScenario(lock, list, confirmedAll(), 'gym', 'start', ctx(T0)).state;
    expect(allowedScenarioActions(lock, s, 'wearer', true, list)).toContain('giveUp');
    expect(allowedScenarioActions(lock, s, 'wearer', false, list)).not.toContain('giveUp');
    const allow = { ...lock, scenarios: { ...lock.scenarios, wearerCanGiveUp: true } };
    expect(allowedScenarioActions(allow, s, 'wearer', false, list)).toContain('giveUp');
    expect(allowedScenarioActions(allow, s, 'keyholder', false, list)).not.toContain('giveUp');
    expect(() => applyScenarioAction(lock, list, s, { type: 'giveUp' }, 'wearer', false, ctx(T0))).toThrow(ScenarioNotAllowed);
  });

  it('the punishment instead of "when it ends"; works while a hunt runs; then the next draw', () => {
    const allow = { ...lock, scenarios: { ...lock.scenarios, wearerCanGiveUp: true } };
    const s = switchScenario(allow, list, confirmedAll(), 'gym', 'start', ctx(T0)).state;
    const r = applyScenarioAction(allow, list, s, { type: 'giveUp' }, 'wearer', false, ctx(minutes(T0, 10)));
    expect(r.consequences.map((c) => c.consequence)).toEqual([addHour]); // not gym's onEnd (remove 1h)
    expect(r.events.join(' ')).toMatch(/gave up the scenario "Gym day"/);
    expect(r.notices.map((n) => n.title)).toContain('Lockation: scenario given up');
    expect(r.state.scenario.history[0]).toMatchObject({ id: 'gym', gaveUp: true });
    expect(r.state.scenario.activeId).not.toBe('gym'); // afterTimer: draw
    const h = switchScenario(allow, list, confirmedAll(), 'hunt', 'start', ctx(T0)).state; // the hunt runs
    expect(applyScenarioAction(allow, list, h, { type: 'giveUp' }, 'wearer', false, ctx(minutes(T0, 5))).state.scenario.activeId).not.toBe('hunt');
    const toBase = { ...allow, scenarios: { ...allow.scenarios, afterTimer: 'base' as const } };
    expect(applyScenarioAction(toBase, list, s, { type: 'giveUp' }, 'wearer', false, ctx(minutes(T0, 10))).state.scenario.activeId).toBeUndefined();
  });
});

describe('F28 scenarios with background tracking', () => {
  it('are drawn only after OwnTracks is set up; until then tracking runs without penalties; then the first one is drawn', () => {
    const s = initialState(lock, T0);
    s.scenario.confirmedPlaces = unconfirmedScenarioPlaces(all, s, false).map((p) => p.key);
    expect(drawableScenarios(all, s, false)).toEqual([]); // default: nothing before OwnTracks is set up
    expect(drawableScenarios(all, s, false, false).map((x) => x.id)).toEqual(['gym']); // switched off: those without tracking
    expect(scenarioConfig(lock, [house], s).tracking).toMatchObject({ enabled: true, heartbeatMinutes: house.config.tracking.heartbeatMinutes, onHeartbeatMissed: [] });
    const v = buildSessionView({ role: 'wearer', isSelfLock: false, config: scenarioConfig(lock, [house], s), state: s, history: [], now: T0, global: lock, scenarios: [house] });
    expect(v.scenario?.trackingNeeded).toBe(true);
    expect(v.tracking).toBeDefined(); // the 📡 card is there to set it up
    expect(() => applyScenarioAction(lock, [house], s, { type: 'draw' }, 'keyholder', false, ctx(T0))).toThrow(/OwnTracks/);
    // set up → the cron draws the first scenario ("at the start")
    s.tracking = { ...s.tracking, deviceUser: 'dev', pairedAt: T0.toISOString(), verifiedAt: minutes(T0, 2).toISOString() };
    const r = evaluateScenarioTick(lock, [house], s, ctx(minutes(T0, 3)))!;
    expect(r.state.scenario.activeId).toBe('house');
  });
});
