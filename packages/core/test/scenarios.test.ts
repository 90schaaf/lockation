import { describe, expect, it } from 'vitest';
import {
  allowedScenarioActions,
  applyScenarioAction,
  buildSessionView,
  drawScenario,
  evaluateScenarioTick,
  initialState,
  nextDueAt,
  parseScenarios,
  planScenarioTriggers,
  ScenarioBlocked,
  ScenarioNotAllowed,
  scenarioConfig,
  ScenarioSchema,
  switchScenario,
  type Scenario,
} from '../src/index.js';
import { cfg, HOME, GYM, T0, minutes, zones } from './helpers.js';

const addHour = { type: 'add_time' as const, seconds: 3600 };
const removeHour = { type: 'remove_time' as const, seconds: 3600 };

const global = cfg({
  zones: [zones.home],
  rules: {
    required: { enabled: true, zoneIds: ['home'], intervalMinutes: 240, graceMinutes: 15, onMissed: [addHour] },
    toy: { enabled: true },
  },
  scenarios: { enabled: true, triggers: { atStart: true, schedule: { enabled: true, mode: 'daily', time: '08:00' } } },
});

const gym: Scenario = ScenarioSchema.parse({
  id: 'gym',
  name: 'Gym day',
  icon: '🏋️',
  weight: 3,
  timerMinutes: 24 * 60,
  onStart: [{ type: 'log', message: 'go' }],
  onEnd: [removeHour],
  zones: [{ ...zones.gym, roles: ['reward'] }],
  rules: { reward: { enabled: true, onEnter: [removeHour] } },
});
const house: Scenario = ScenarioSchema.parse({
  id: 'house',
  name: 'House arrest',
  mystery: true,
  zones: [{ ...zones.home, roles: ['required'] }],
  rules: { required: { enabled: true, zoneIds: ['home'], intervalMinutes: 60, onMissed: [addHour] }, hunt: { enabled: false } },
});
const all = [gym, house];
const ctx = (at: Date, rng = () => 0.1) => ({ now: at, sessionId: 's1', evalId: `e${at.getTime()}`, rng });

describe('F28 scenarios: model and validation', () => {
  it('validates each scenario together with the global settings; ids unique; at most 30', () => {
    expect(parseScenarios([gym, house], global).ok).toBe(true);
    expect(parseScenarios([gym, gym], global)).toMatchObject({ ok: false, issues: [{ path: 'scenarios.1.id' }] });
    const bad = parseScenarios([{ ...gym, rules: { reward: { enabled: true } } }], global); // reward without reward zones? (zone has the role) → ok; forbidden without zones → issue
    expect(bad.ok).toBe(true);
    const noZone = parseScenarios([{ ...gym, zones: [], rules: { forbidden: { enabled: true } } }], global);
    expect(noZone).toMatchObject({ ok: false });
    expect((noZone as { issues: { path: string }[] }).issues[0]!.path).toMatch(/^scenarios\.0\.rules\.forbidden/);
    expect(parseScenarios(Array.from({ length: 31 }, (_, i) => ({ ...gym, id: `s${i}` })), global).ok).toBe(false);
  });

  it('the active scenario replaces zones and rules; toy control stays global; base or nothing in between', () => {
    const state = initialState(global, T0);
    expect(scenarioConfig(global, all, state)).toBe(global); // base
    state.scenario.activeId = 'gym';
    const c = scenarioConfig(global, all, state);
    expect(c.zones.map((z) => z.id)).toEqual(['gym']);
    expect(c.rules.reward.enabled).toBe(true);
    expect(c.rules.required.enabled).toBe(false);
    expect(c.rules.toy.enabled).toBe(true); // global
    const noBase = { ...global, scenarios: { ...global.scenarios, useBase: false } };
    state.scenario.activeId = undefined;
    expect(scenarioConfig(noBase, all, state).zones).toEqual([]);
  });
});

describe('F28 scenarios: drawing and switching', () => {
  it('weighted, never the same twice in a row', () => {
    const state = initialState(global, T0);
    expect(drawScenario(all, state, () => 0.1)!.id).toBe('gym'); // weight 3 of 4
    expect(drawScenario(all, state, () => 0.9)!.id).toBe('house');
    state.scenario.activeId = 'gym';
    expect(drawScenario(all, state, () => 0.1)!.id).toBe('house');
    state.scenario.activeId = undefined;
    state.scenario.lastId = 'house';
    expect(drawScenario(all, state, () => 0.99)!.id).toBe('gym');
  });

  it('a switch starts the rules fresh, keeps the global parts and applies end / start consequences', () => {
    const s0 = initialState(global, T0);
    s0.tracking.deviceUser = 'dev';
    s0.checkinCount = 7;
    s0.presence.home = { since: T0.toISOString(), lastSeen: T0.toISOString() };
    const r1 = switchScenario(global, all, s0, 'gym', 'start', ctx(T0));
    expect(r1.state.scenario).toMatchObject({ activeId: 'gym', since: T0.toISOString(), endsAt: minutes(T0, 24 * 60).toISOString() });
    expect(r1.state.tracking.deviceUser).toBe('dev');
    expect(r1.state.checkinCount).toBe(7);
    expect(r1.state.presence).toEqual({}); // "home" is no zone of the gym scenario
    expect(r1.consequences.map((c) => c.source)).toEqual(['scenario.onStart']);
    expect(r1.notices.map((n) => n.title)).toContain('🎲 New scenario: 🏋️ Gym day');
    const later = minutes(T0, 120);
    const r2 = switchScenario(global, all, r1.state, 'house', 'keyholder', ctx(later));
    expect(r2.consequences.map((c) => c.source)).toEqual(['scenario.onEnd']);
    expect(Object.values(r2.state.required.slots)[0]!.nextDeadline).toBe(minutes(later, 60).toISOString()); // fresh deadline
    expect(r2.state.scenario.history.map((h) => [h.id, !!h.endedAt])).toEqual([
      ['gym', true],
      ['house', false],
    ]);
    expect(r2.state.startedAt).toBe(T0.toISOString()); // the lock start stays
  });

  it('a running hunt blocks the switch – or is ended (with consequences) when configured', () => {
    const hunt = ScenarioSchema.parse({ id: 'hunt', name: 'Hunt day', rules: { hunt: { enabled: true, checkpoints: [{ id: 'c1', name: 'C1', ...GYM, radiusM: 80 }] } } });
    const s = switchScenario(global, [hunt, gym], initialState(global, T0), 'hunt', 'start', ctx(T0)).state;
    expect(() => switchScenario(global, [hunt, gym], s, 'gym', 'keyholder', ctx(minutes(T0, 5)))).toThrow(ScenarioBlocked);
    const ending = { ...global, scenarios: { ...global.scenarios, whileBusy: 'end' as const, onForcedEnd: [addHour] } };
    const r = switchScenario(ending, [hunt, gym], s, 'gym', 'keyholder', ctx(minutes(T0, 5)));
    expect(r.consequences.map((c) => c.source)).toContain('scenario.onForcedEnd');
    expect(r.state.scenario.activeId).toBe('gym');
  });

  it('cron: timer → next draw; daily schedule; a blocked draw is skipped, not caught up', () => {
    let s = switchScenario(global, all, initialState(global, T0), 'gym', 'start', ctx(T0)).state;
    planScenarioTriggers(global, s, T0, () => 0.5);
    // 08:00 Europe/Zurich (summer, UTC+2) = 06:00Z the next day
    expect(s.scenario.nextScheduledAt).toBe('2026-06-02T06:00:00.000Z');
    expect(nextDueAt(scenarioConfig(global, all, s), s, T0)!.getTime()).toBeLessThanOrEqual(Date.parse('2026-06-02T06:00:00.000Z'));
    expect(evaluateScenarioTick(global, all, s, ctx(minutes(T0, 60)))).toBeUndefined();
    const r = evaluateScenarioTick(global, all, s, ctx(new Date('2026-06-02T06:00:30Z')))!;
    expect(r.state.scenario.activeId).toBe('house');
    expect(r.state.scenario.nextScheduledAt).toBe('2026-06-03T06:00:00.000Z');
    s = r.state;
    // timer of "house": none → only the schedule; make the next draw blocked by a surprise hold
    s.surprise.zones.x = { visits: 1, active: { outcomeId: 'o', since: T0.toISOString(), until: '2026-06-09T00:00:00Z', mode: 'stay' } };
    const skipped = evaluateScenarioTick(global, all, s, ctx(new Date('2026-06-03T06:00:30Z')))!;
    expect(skipped.state.scenario.activeId).toBe('house');
    expect(skipped.events.join(' ')).toMatch(/skipped/);
    expect(skipped.state.scenario.nextScheduledAt).toBe('2026-06-04T06:00:00.000Z');
  });

  it('timer → back to the base when configured', () => {
    const toBase = { ...global, scenarios: { ...global.scenarios, afterTimer: 'base' as const, triggers: { ...global.scenarios.triggers, schedule: { ...global.scenarios.triggers.schedule, enabled: false } } } };
    const s = switchScenario(toBase, all, initialState(toBase, T0), 'gym', 'start', ctx(T0)).state;
    const r = evaluateScenarioTick(toBase, all, s, ctx(minutes(T0, 24 * 60 + 1)))!;
    expect(r.state.scenario.activeId).toBeUndefined();
    expect(r.consequences.map((c) => c.consequence)).toEqual([removeHour]); // gym's onEnd
    expect(r.events.join(' ')).toMatch(/Back to the base rules/);
  });
});

describe('F28 scenarios: who may do what, and what the wearer sees', () => {
  it('keyholder draws / picks / ends; the wearer may only draw when allowed and none is active; self-locks: like the wearer', () => {
    const s = initialState(global, T0);
    expect(allowedScenarioActions(global, s, 'keyholder', false)).toEqual(['draw', 'pick', 'end']);
    expect(allowedScenarioActions(global, s, 'wearer', false)).toEqual([]);
    const wearerOk = { ...global, scenarios: { ...global.scenarios, triggers: { ...global.scenarios.triggers, wearer: true } } };
    expect(allowedScenarioActions(wearerOk, s, 'wearer', false)).toEqual(['draw']);
    expect(allowedScenarioActions(wearerOk, s, 'keyholder', true)).toEqual([]);
    const r = applyScenarioAction(wearerOk, all, s, { type: 'draw' }, 'wearer', true, ctx(T0));
    expect(r.state.scenario.activeId).toBe('gym');
    expect(allowedScenarioActions(wearerOk, r.state, 'wearer', true)).toEqual([]); // one is active now
    expect(() => applyScenarioAction(global, all, s, { type: 'pick', id: 'house' }, 'wearer', false, ctx(T0))).toThrow(ScenarioNotAllowed);
  });

  it('mystery: the wearer sees the name, not the rules; zones without roles. The keyholder sees everything.', () => {
    const s = switchScenario(global, all, initialState(global, T0), 'house', 'start', ctx(T0)).state;
    const config = scenarioConfig(global, all, s);
    const w = buildSessionView({ role: 'wearer', isSelfLock: false, config, state: s, history: [], now: T0, global, scenarios: all });
    expect(w.scenario?.active).toMatchObject({ name: 'House arrest', mystery: true, rulesHidden: true });
    expect(w.rules.map((r) => r.rule)).toEqual(['scenario', 'toy']);
    expect(w.zones.map((z) => z.kinds)).toEqual([[]]);
    expect(w.scenario?.list).toBeUndefined();
    const k = buildSessionView({ role: 'keyholder', isSelfLock: false, config, state: s, history: [], now: T0, global, scenarios: all });
    expect(k.rules.map((r) => r.rule)).toContain('required');
    expect(k.zones[0]!.kinds).toEqual(['required']);
    expect(k.scenario?.list?.map((x) => x.id)).toEqual(['gym', 'house']);
    expect(HOME).toBeDefined();
  });
});

describe('F28 shared places', () => {
  const places = [
    { id: 'home', name: 'Home', ...HOME, radiusM: 100 },
    { id: 'gym', name: 'Gym', ...GYM, radiusM: 120 },
  ];
  const g = cfg({ places, zones: [{ id: 'home', name: 'x', lat: 0, lng: 0, radiusM: 50, shared: true, roles: ['required'] }], rules: { required: { enabled: true, zoneIds: ['home'], intervalMinutes: 240 } }, scenarios: { enabled: true } });
  const sc = ScenarioSchema.parse({
    id: 'mix',
    name: 'Mix',
    zones: [
      { id: 'home', name: 'stale', lat: 1, lng: 1, radiusM: 60, shared: true, roles: ['forbidden'] },
      { id: 'own', name: 'Own café', lat: 47.38, lng: 8.54, radiusM: 80 },
    ],
    rules: { forbidden: { enabled: true }, hunt: { enabled: true, checkpoints: [{ id: 'gym', name: 'old', lat: 0, lng: 0, radiusM: 60, shared: true }] } },
  });

  it('shared zones and checkpoints take name, position and radius from the library; own ones stay', () => {
    expect(g.zones[0]).toMatchObject({ name: 'Home', lat: HOME.lat, radiusM: 100, roles: ['required'] });
    const c = scenarioConfig(g, [sc], { ...initialState(g, T0), scenario: { ...initialState(g, T0).scenario, activeId: 'mix' } });
    expect(c.zones.map((z) => [z.name, z.radiusM, z.roles])).toEqual([
      ['Home', 100, ['forbidden']], // same place, another role in this scenario
      ['Own café', 80, []],
    ]);
    expect(c.rules.hunt.checkpoints[0]).toMatchObject({ name: 'Gym', radiusM: 120 });
    // moving the place in the library moves it everywhere
    const moved = { ...g, places: [{ ...places[0]!, radiusM: 250 }, places[1]!] };
    expect(scenarioConfig(moved, [sc], { ...initialState(g, T0), scenario: { ...initialState(g, T0).scenario, activeId: 'mix' } }).zones[0]!.radiusM).toBe(250);
    expect(parseScenarios([sc], g).ok).toBe(true);
  });

  it('a shared zone must exist in the library; a place once per scenario', () => {
    expect(() => cfg({ zones: [{ id: 'ghost', name: 'Ghost', ...HOME, radiusM: 100, shared: true }] })).toThrow(/no longer exists/);
    expect(parseScenarios([{ ...sc, rules: { ...sc.rules, hunt: { ...sc.rules.hunt, checkpoints: [{ id: 'home', name: 'Home', ...HOME, radiusM: 60, shared: true }] } } }], g).ok).toBe(false);
  });

  it('switching between scenarios that share a place keeps the presence (no new "entered")', () => {
    const s0 = initialState(g, T0);
    s0.presence.home = { since: T0.toISOString(), lastSeen: T0.toISOString() };
    const r = switchScenario(g, [sc], s0, 'mix', 'keyholder', ctx(minutes(T0, 5)));
    expect(Object.keys(r.state.presence)).toEqual(['home']);
  });
});
