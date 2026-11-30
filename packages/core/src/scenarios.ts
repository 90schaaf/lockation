/**
 * F28 – random scenarios: up to 30 settings files per lock, each exported from a normal setup. Lockation draws one, it
 * applies for a while, the next one follows. The scenarios are stored by the worker (D1), not in the Chaster
 * configuration (30 files would be too large); the configuration holds the lock's own setup ("Base") and `scenarios`
 * (settings + set reference). Before the first scenario the wearer confirms all places (without their roles).
 *
 * Everything here is pure: the caller (app service) loads the scenarios, computes the effective configuration and
 * applies the switch results like any other evaluation.
 */
import { type ConfigIssue, importableConfig, type LockationConfig, MAX_SCENARIOS, RulesSchema, type Scenario, ScenarioSchema } from './config.js';
import { describeConsequence, type Consequence } from './consequences.js';
import type { EvalContext, EvalResult, Notice, PlannedConsequence } from './engine.js';
import { initialState, type LockationState } from './state.js';
import { localParts, MINUTE, parseHHMM, zonedWallTimeToUtc } from './time.js';

export type ScenarioTrigger = 'start' | 'schedule' | 'random' | 'keyholder' | 'wearer' | 'timer' | 'wheel' | 'giveUp';

const BY: Record<ScenarioTrigger, string> = {
  start: 'at the lock start',
  schedule: 'on schedule',
  random: 'at random',
  keyholder: 'by the keyholder',
  wearer: 'by the wearer',
  timer: 'after the timer',
  wheel: 'by the wheel of fortune',
  giveUp: 'after the wearer gave up',
};

/** A scenario's settings file on top of the lock: everything applies, except timezone, privacy, disclaimer, scenarios and seal. */
export function withScenario(lock: LockationConfig, sc: Pick<Scenario, 'config'>): LockationConfig {
  return { ...sc.config, timezone: lock.timezone, privacy: lock.privacy, disclaimer: lock.disclaimer, scenarios: lock.scenarios, seal: lock.seal, escalation: lock.escalation, keyHunt: lock.keyHunt };
}

/** Validate a scenario list. Issue paths start with `scenarios.<index>` (the settings file: `scenarios.<i>.config.…`). */
export function parseScenarios(raw: unknown): { ok: true; scenarios: Scenario[] } | { ok: false; issues: ConfigIssue[] } {
  if (raw === undefined || raw === null) return { ok: true, scenarios: [] };
  if (!Array.isArray(raw)) return { ok: false, issues: [{ path: 'scenarios', message: 'expected a list of scenarios' }] };
  if (raw.length > MAX_SCENARIOS) return { ok: false, issues: [{ path: 'scenarios', message: `at most ${MAX_SCENARIOS} scenarios` }] };
  const issues: ConfigIssue[] = [];
  const out: Scenario[] = [];
  const ids = new Set<string>();
  raw.forEach((r, i) => {
    // A settings file may be one of an older version (migrated); a scenario never contains scenarios itself.
    const file = r && typeof r === 'object' ? importableConfig((r as { config?: unknown }).config) : undefined;
    const res = ScenarioSchema.safeParse({ ...(r as object), config: file });
    if (!res.success) {
      for (const x of res.error.issues) issues.push({ path: ['scenarios', i, ...x.path].join('.'), message: x.message });
      return;
    }
    if (ids.has(res.data.id)) issues.push({ path: `scenarios.${i}.id`, message: `duplicate scenario id "${res.data.id}"` });
    ids.add(res.data.id);
    out.push(res.data);
  });
  return issues.length ? { ok: false, issues } : { ok: true, scenarios: out };
}

/** The active scenario. */
export function activeScenario(global: LockationConfig, scenarios: Scenario[], state: LockationState): Scenario | undefined {
  const id = state.scenario.activeId;
  if (!global.scenarios.enabled || !id) return undefined;
  return scenarios.find((s) => s.id === id);
}

/** The configuration the rules run with right now: the active scenario, else the base (or nothing but the globals). */
export function scenarioConfig(global: LockationConfig, scenarios: Scenario[], state: LockationState): LockationConfig {
  if (!global.scenarios.enabled) return global;
  const sc = activeScenario(global, scenarios, state);
  const base = sc ? withScenario(global, sc) : global.scenarios.useBase ? global : { ...global, zones: [], rules: { ...RulesSchema.parse({}), toy: global.rules.toy } };
  return withSetupTracking(base, scenarios);
}

/** Does this scenario use background tracking (OwnTracks)? */
export const scenarioNeedsTracking = (sc: Scenario) => sc.config.tracking.enabled;

/** OwnTracks is set up and has sent a location since (needed before a scenario with tracking is drawn). */
export const trackingReady = (state: LockationState) => !!state.tracking.deviceUser && !!state.tracking.verifiedAt && (!state.tracking.pairedAt || state.tracking.verifiedAt >= state.tracking.pairedAt);

/**
 * Some scenario uses background tracking, but the rules that apply now do not: keep tracking on without penalties
 * (settings of the first such scenario), so OwnTracks can be set up before that scenario and keeps reporting.
 */
function withSetupTracking(c: LockationConfig, scenarios: Scenario[]): LockationConfig {
  if (c.tracking.enabled) return c;
  const src = scenarios.find(scenarioNeedsTracking);
  if (!src) return c;
  const { warnBeforeMinutes: _w, ...t } = src.config.tracking;
  return { ...c, tracking: { ...t, enabled: true, checkins: 'both', onHeartbeatMissed: [] } };
}

/** Weighted draw; never the previous / active scenario again when there is another one. */
export function drawScenario(scenarios: Scenario[], state: LockationState, rng: () => number): Scenario | undefined {
  const avoid = new Set([state.scenario.activeId, state.scenario.lastId].filter(Boolean) as string[]);
  const pool = scenarios.filter((s) => !avoid.has(s.id));
  const from = pool.length ? pool : scenarios;
  const total = from.reduce((a, s) => a + s.weight, 0);
  let r = rng() * total;
  for (const s of from) {
    r -= s.weight;
    if (r < 0) return s;
  }
  return from[from.length - 1];
}

/** What of the current rule set still runs and would be cut off by a switch (hunt, mission, surprise hold). */
export function scenarioBusy(config: LockationConfig, state: LockationState): string | undefined {
  if (config.rules.hunt.enabled && (state.hunt.status === 'active' || state.hunt.status === 'paused') && state.hunt.startedAt) return 'the scavenger hunt is running';
  if (state.mission.active) return 'a surprise mission is running';
  if (Object.values(state.surprise.zones).some((z) => z.active)) return 'a surprise zone holds the wearer';
  return undefined;
}

const list = (cs: Consequence[]) => cs.map(describeConsequence).join(', ');

// ---------- the wearer confirms the places (without their roles) ----------

/** A place of a scenario as the wearer sees it before confirming: name, position, radius – no role. */
export interface ScenarioPlace {
  key: string;
  name: string;
  lat: number;
  lng: number;
  radiusM: number;
}

const placeKey = (p: { lat: number; lng: number; radiusM: number }) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)},${Math.round(p.radiusM)}`;

/** Zones and hunt checkpoints of a configuration (name, position, radius – no roles). */
export function configPlaces(c: Pick<LockationConfig, 'zones' | 'rules'>): ScenarioPlace[] {
  return [...c.zones, ...c.rules.hunt.checkpoints].map((p) => ({ key: placeKey(p), name: p.name, lat: p.lat, lng: p.lng, radiusM: p.radiusM }));
}

/** Zones and hunt checkpoints of one scenario. */
export function scenarioPlaces(sc: Scenario): ScenarioPlace[] {
  return configPlaces(sc.config);
}

/** Every place the wearer has to confirm: of all scenarios and – when sealed (F29) – of the lock's own setup. */
export function allPlacesToConfirm(global: LockationConfig, scenarios: Scenario[]): ScenarioPlace[] {
  const seen = new Map<string, ScenarioPlace>();
  const list = [...(global.seal.enabled ? configPlaces(global) : []), ...(global.scenarios.enabled ? allScenarioPlaces(scenarios) : [])];
  for (const p of list) if (!seen.has(p.key)) seen.set(p.key, p);
  return [...seen.values()];
}

/**
 * The wearer confirms all places (scenarios, and the lock's own when sealed). With "at the start", the first scenario
 * that is ready is drawn right away.
 */
export function confirmAllPlaces(global: LockationConfig, scenarios: Scenario[], prev: LockationState, selfLock: boolean, ctx: EvalContext): EvalResult {
  const rng = ctx.rng ?? Math.random;
  const state: LockationState = { ...prev, scenario: { ...prev.scenario, confirmedPlaces: allPlacesToConfirm(global, scenarios).map((p) => p.key), placesConfirmedAt: ctx.now.toISOString() } };
  const events = ['📍 The wearer confirmed the places.'];
  const notices: Notice[] = [{ audience: 'keyholder', kind: 'scenario', title: 'Lockation: places confirmed', message: 'The wearer confirmed the places of the lock.', priority: 'default', key: `scenario:places:${ctx.now.toISOString()}` }];
  if (global.scenarios.enabled && !state.scenario.activeId && !state.scenario.history.length && global.scenarios.triggers.atStart) {
    const pool = drawableScenarios(scenarios, state, selfLock, global.scenarios.trackingFirst);
    const first = pool.length ? drawScenario(pool, state, rng) : undefined;
    if (first) {
      const r = switchScenario(global, scenarios, state, first.id, 'start', ctx);
      planScenarioTriggers(global, r.state, ctx.now, rng);
      return { ...r, events: [...events, ...r.events], notices: [...notices, ...r.notices] };
    }
  }
  return { state, consequences: [], events, notices };
}

/** All places of all scenarios, each once. */
export function allScenarioPlaces(scenarios: Scenario[]): ScenarioPlace[] {
  const seen = new Map<string, ScenarioPlace>();
  for (const sc of scenarios) for (const p of scenarioPlaces(sc)) if (!seen.has(p.key)) seen.set(p.key, p);
  return [...seen.values()];
}

/** Places (of the lock, when sealed, and of the scenarios) the wearer has not confirmed yet; self-locks: none. */
export function unconfirmedPlaces(global: LockationConfig, scenarios: Scenario[], state: LockationState, selfLock: boolean): ScenarioPlace[] {
  if (selfLock) return [];
  const ok = new Set(state.scenario.confirmedPlaces);
  return allPlacesToConfirm(global, scenarios).filter((p) => !ok.has(p.key));
}

/** Places of the scenarios the wearer has not confirmed yet (self-locks: none – the wearer made them). */
export function unconfirmedScenarioPlaces(scenarios: Scenario[], state: LockationState, selfLock: boolean): ScenarioPlace[] {
  if (selfLock) return [];
  const ok = new Set(state.scenario.confirmedPlaces);
  return allScenarioPlaces(scenarios).filter((p) => !ok.has(p.key));
}

/**
 * Scenarios that may be drawn: all their places are confirmed (not needed on self-locks) and, if they use background
 * tracking, OwnTracks is set up and has sent a location. With `trackingFirst` (default) nothing at all is drawn before
 * that, as soon as any scenario uses tracking.
 */
export function drawableScenarios(scenarios: Scenario[], state: LockationState, selfLock: boolean, trackingFirst = true): Scenario[] {
  const ok = new Set(state.scenario.confirmedPlaces);
  const tracking = trackingReady(state);
  if (trackingFirst && !tracking && scenarios.some(scenarioNeedsTracking)) return [];
  return scenarios.filter((sc) => (selfLock || scenarioPlaces(sc).every((p) => ok.has(p.key))) && (tracking || !scenarioNeedsTracking(sc)));
}

export class ScenarioBlocked extends Error {}
/** The viewer may not do this (e.g. the wearer picking a scenario). */
export class ScenarioNotAllowed extends Error {}

/**
 * Switch to scenario `toId` (or to the base / nothing with `null`). The rules start fresh (deadlines, hunt, missions,
 * surprise zones, travel periods, toy actions that keep running); connection, tracking, toys, counters and the lock
 * start stay. Throws `ScenarioBlocked` while something runs and `whileBusy` is `block`.
 */
export function switchScenario(
  global: LockationConfig,
  scenarios: Scenario[],
  prev: LockationState,
  toId: string | null,
  by: ScenarioTrigger,
  ctx: EvalContext,
  opts: { giveUp?: boolean } = {},
): EvalResult {
  const now = ctx.now;
  const S = global.scenarios;
  const oldConfig = scenarioConfig(global, scenarios, prev);
  const old = activeScenario(global, scenarios, prev);
  const next = toId ? scenarios.find((s) => s.id === toId) : undefined;
  if (toId && !next) throw new ScenarioBlocked(`Unknown scenario "${toId}".`);
  // At the lock start nothing runs yet (an auto-started hunt of the base has just been created).
  // Giving up always works: what still runs simply ends with the scenario.
  const busy = by === 'start' || opts.giveUp ? undefined : scenarioBusy(oldConfig, prev);
  if (busy && S.whileBusy === 'block') throw new ScenarioBlocked(`The scenario cannot change now – ${busy}.`);

  const consequences: PlannedConsequence[] = [];
  const events: string[] = [];
  const notices: Notice[] = [];
  const key = `${ctx.sessionId}:scenario:${now.toISOString()}`;
  const add = (source: string, cs: Consequence[]) => cs.forEach((c, i) => consequences.push({ consequence: c, source, idempotencyKey: `${key}:${source}:${i}` }));
  if (old && opts.giveUp) {
    add('scenario.onGiveUp', old.onGiveUp);
    events.push(`🏳 The wearer gave up the scenario "${old.name}"${old.onGiveUp.length ? `: ${list(old.onGiveUp)}` : ''}.`);
    notices.push({ audience: 'keyholder', kind: 'scenario', title: 'Lockation: scenario given up', message: `The wearer gave up "${old.name}"${old.onGiveUp.length ? ` – ${list(old.onGiveUp)}` : ''}.`, priority: 'default', key: `scenario:giveup:${now.toISOString()}` });
  } else if (old) {
    add('scenario.onEnd', old.onEnd);
    events.push(`🎲 Scenario "${old.name}" ended${old.onEnd.length ? `: ${list(old.onEnd)}` : ''}.`);
  }
  if (busy) {
    add('scenario.onForcedEnd', S.onForcedEnd);
    events.push(`Ended because the scenario changed: ${busy}${S.onForcedEnd.length ? ` – ${list(S.onForcedEnd)}` : ''}.`);
  }

  // Fresh rule state for the new rule set; global parts carry over.
  const state = { ...prev, scenario: { ...prev.scenario } };
  state.scenario.lastId = prev.scenario.activeId ?? prev.scenario.lastId;
  state.scenario.activeId = next?.id;
  state.scenario.since = now.toISOString();
  state.scenario.endsAt = next?.timerMinutes ? new Date(now.getTime() + next.timerMinutes * MINUTE).toISOString() : undefined;
  const last = state.scenario.history.at(-1);
  const history = [...state.scenario.history];
  if (last && !last.endedAt) history[history.length - 1] = { ...last, endedAt: now.toISOString(), ...(opts.giveUp ? { gaveUp: true } : {}) };
  if (next) history.push({ id: next.id, name: next.name, at: now.toISOString(), by });
  state.scenario.history = history.slice(-50);
  const newConfig = scenarioConfig(global, scenarios, state);
  const fresh = initialState(newConfig, now);
  const zoneIds = new Set(newConfig.zones.map((z) => z.id));
  const result: LockationState = {
    ...fresh,
    startedAt: prev.startedAt,
    lastAttemptAt: prev.lastAttemptAt,
    lastAccepted: prev.lastAccepted,
    privacyOverride: prev.privacyOverride,
    presence: Object.fromEntries(Object.entries(prev.presence).filter(([id]) => zoneIds.has(id))),
    tracking: { ...prev.tracking, nextHeartbeat: fresh.tracking.nextHeartbeat ?? prev.tracking.nextHeartbeat },
    toy: { ...prev.toy, kept: {} },
    travel: { ...fresh.travel, day: prev.travel.day, motion: prev.travel.motion, foot: { ...fresh.travel.foot, totalKm: prev.travel.foot.totalKm }, vehicle: { ...fresh.travel.vehicle, totalKm: prev.travel.vehicle.totalKm } },
    nextLiveVerification: prev.nextLiveVerification,
    rulesChanged: prev.rulesChanged,
    freezeUntil: prev.freezeUntil,
    checkinCount: prev.checkinCount,
    acceptedCount: prev.acceptedCount,
    scenario: state.scenario,
  };
  // Keep the trigger times running.
  result.scenario.nextScheduledAt = prev.scenario.nextScheduledAt;
  result.scenario.nextRandomAt = prev.scenario.nextRandomAt;

  if (next) {
    add('scenario.onStart', next.onStart);
    const until = next.timerMinutes ? ` for ${fmtMinutes(next.timerMinutes)}` : '';
    events.push(`🎲 Scenario "${next.icon ? `${next.icon} ` : ''}${next.name}" drawn ${BY[by]}${until}${next.onStart.length ? `: ${list(next.onStart)}` : ''}.`);
    notices.push({
      audience: 'wearer',
      title: `🎲 New scenario: ${next.icon ? `${next.icon} ` : ''}${next.name}`,
      message: `${next.description ?? (next.mystery ? 'A mystery – the rules are secret.' : 'Open Lockation to see the rules.')}${until ? ` Lasts${until}.` : ''}`,
      priority: 'high',
      key: `scenario:${now.toISOString()}`,
    });
    notices.push({ audience: 'keyholder', kind: 'scenario', title: 'Lockation: new scenario', message: `"${next.name}" was drawn ${BY[by]}.`, priority: 'default', key: `scenario:${now.toISOString()}` });
  } else {
    events.push(S.useBase ? '🎲 Back to the base rules.' : '🎲 No scenario active.');
    notices.push({ audience: 'wearer', title: '🎲 Scenario over', message: S.useBase ? 'The base rules apply again.' : 'No scenario is active right now.', priority: 'default', key: `scenario:${now.toISOString()}` });
  }
  return { state: result, consequences, events, notices };
}

const fmtMinutes = (m: number) => (m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'}` : m % 60 === 0 ? `${m / 60} h` : `${m} min`);

/** Next daily time (HH:MM, lock timezone) after `from`. */
function nextDaily(time: string, tz: string, from: Date): Date {
  const p = localParts(from, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  const mins = parseHHMM(time);
  for (let add = 0; add < 3; add++) {
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day + add));
    const t = zonedWallTimeToUtc(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`, tz);
    if (t && t.getTime() > from.getTime()) return t;
  }
  return new Date(from.getTime() + 24 * 60 * MINUTE);
}

/** Set the next scheduled / random trigger times when missing (after a draw or a skip, from `from`). */
export function planScenarioTriggers(global: LockationConfig, state: LockationState, from: Date, rng: () => number, force = false) {
  const T = global.scenarios.triggers;
  const sc = state.scenario;
  if (T.schedule.enabled && (force || !sc.nextScheduledAt)) {
    sc.nextScheduledAt = (T.schedule.mode === 'daily' ? nextDaily(T.schedule.time, global.timezone, from) : new Date(from.getTime() + T.schedule.everyHours * 60 * MINUTE)).toISOString();
  }
  if (!T.schedule.enabled) sc.nextScheduledAt = undefined;
  if (T.random.enabled && (force || !sc.nextRandomAt)) sc.nextRandomAt = new Date(from.getTime() + T.random.everyMinutes * (0.5 + rng()) * MINUTE).toISOString();
  if (!T.random.enabled) sc.nextRandomAt = undefined;
}

/** Times at which the cron has to look at the scenarios. */
export function scenarioDueTimes(global: LockationConfig, state: LockationState): number[] {
  if (!global.scenarios.enabled) return [];
  const sc = state.scenario;
  return [sc.endsAt, sc.nextScheduledAt, sc.nextRandomAt].filter(Boolean).map((x) => Date.parse(x!));
}

/**
 * Cron: a timer that ran out, a scheduled or a random draw. Returns the switch (or only updated trigger times), or
 * undefined when nothing is due. A draw that cannot replace the active scenario is skipped (not caught up); a timer
 * that cannot end now is retried in 5 minutes.
 */
export function evaluateScenarioTick(global: LockationConfig, scenarios: Scenario[], prev: LockationState, ctx: EvalContext, selfLock = false): EvalResult | undefined {
  if (!global.scenarios.enabled || !scenarios.length) return undefined;
  const now = ctx.now;
  const rng = ctx.rng ?? Math.random;
  const sc = prev.scenario;
  const due = (x?: string) => !!x && Date.parse(x) <= now.getTime();
  const timer = due(sc.endsAt);
  const scheduled = due(sc.nextScheduledAt);
  const random = due(sc.nextRandomAt);
  const missing = (global.scenarios.triggers.schedule.enabled && !sc.nextScheduledAt) || (global.scenarios.triggers.random.enabled && !sc.nextRandomAt);
  // "At the start": the first scenario waited for the confirmation / the tracking setup – draw it as soon as possible.
  const first = global.scenarios.triggers.atStart && !sc.activeId && !sc.history.length && drawableScenarios(scenarios, prev, selfLock, global.scenarios.trackingFirst).length > 0;
  if (first) {
    const r = switchScenario(global, scenarios, prev, drawScenario(drawableScenarios(scenarios, prev, selfLock, global.scenarios.trackingFirst), prev, rng)!.id, 'start', ctx);
    // a scheduled / random draw due at the same time is used up by this one
    if (scheduled) r.state.scenario.nextScheduledAt = undefined;
    if (random) r.state.scenario.nextRandomAt = undefined;
    planScenarioTriggers(global, r.state, now, rng);
    return r;
  }
  if (!timer && !scheduled && !random && !missing) return undefined;
  const state: LockationState = { ...prev, scenario: { ...prev.scenario } };
  if (scheduled) state.scenario.nextScheduledAt = undefined;
  if (random) state.scenario.nextRandomAt = undefined;
  const events: string[] = [];
  let result: EvalResult | undefined;
  const by: ScenarioTrigger | undefined = timer ? 'timer' : scheduled ? 'schedule' : random ? 'random' : undefined;
  if (by) {
    const toBase = timer && global.scenarios.afterTimer === 'base' && !scheduled && !random;
    const pool = drawableScenarios(scenarios, state, selfLock, global.scenarios.trackingFirst);
    const next = toBase || !pool.length ? null : (drawScenario(pool, state, rng)?.id ?? null);
    try {
      if (!next && !toBase && !state.scenario.activeId) throw new ScenarioBlocked('The scenario cannot change now – the wearer has not confirmed the places (or set up background tracking) yet.');
      result = switchScenario(global, scenarios, state, next, by, ctx);
    } catch (e) {
      if (!(e instanceof ScenarioBlocked)) throw e;
      if (timer) state.scenario.endsAt = new Date(now.getTime() + 5 * MINUTE).toISOString();
      events.push(`🎲 Scenario draw ${BY[by]} skipped: ${e.message.replace(/^The scenario cannot change now – /, '')}.`);
    }
  }
  const out = result ?? { state, consequences: [], events, notices: [] };
  planScenarioTriggers(global, out.state, now, rng);
  return out;
}

/** Who may do what with the scenarios right now. */
export type ScenarioAction = { type: 'draw' } | { type: 'pick'; id: string } | { type: 'end' } | { type: 'confirmPlaces' } | { type: 'giveUp' };

export function allowedScenarioActions(global: LockationConfig, state: LockationState, role: 'wearer' | 'keyholder', selfLock: boolean, scenarios: Scenario[] = []): ScenarioAction['type'][] {
  if (!global.scenarios.enabled) return [];
  const T = global.scenarios.triggers;
  const out: ScenarioAction['type'][] = [];
  if (role === 'wearer' && unconfirmedPlaces(global, scenarios, state, selfLock).length) out.push('confirmPlaces');
  const drawable = drawableScenarios(scenarios, state, selfLock, global.scenarios.trackingFirst).length > 0;
  // Self-locks: the wearer is their own keyholder, but picking would defeat the randomness – only drawing, like a wearer.
  if (role === 'keyholder' && !selfLock && T.keyholder) {
    if (drawable) out.push('draw', 'pick');
    if (state.scenario.activeId) out.push('end');
  } else if (role === 'wearer' && T.wearer && !state.scenario.activeId && drawable) out.push('draw');
  // Giving up: always on self-locks, otherwise when the keyholder allows it.
  if (role === 'wearer' && state.scenario.activeId && (selfLock || global.scenarios.wearerCanGiveUp)) out.push('giveUp');
  return out;
}

/** The keyholder (or the wearer, if allowed) draws / picks / ends a scenario; the wearer confirms the places. */
export function applyScenarioAction(
  global: LockationConfig,
  scenarios: Scenario[],
  prev: LockationState,
  action: ScenarioAction,
  role: 'wearer' | 'keyholder',
  selfLock: boolean,
  ctx: EvalContext,
): EvalResult {
  // Drawing would be allowed, but no scenario is confirmed yet: say so (instead of "not allowed").
  const T = global.scenarios.triggers;
  const mayDraw = global.scenarios.enabled && (role === 'keyholder' ? T.keyholder && !selfLock : T.wearer);
  if ((action.type === 'draw' || action.type === 'pick') && mayDraw && scenarios.length && !drawableScenarios(scenarios, prev, selfLock, global.scenarios.trackingFirst).length) {
    throw new ScenarioBlocked(unconfirmedScenarioPlaces(scenarios, prev, selfLock).length ? 'The wearer has not confirmed the places of the scenarios yet.' : 'The scenarios use background tracking – the wearer has to set up OwnTracks first.');
  }
  if (!allowedScenarioActions(global, prev, role, selfLock, scenarios).includes(action.type)) {
    throw new ScenarioNotAllowed(role === 'wearer' ? 'Only the keyholder can do this (or no scenario may be drawn right now).' : 'Drawing scenarios by the keyholder is switched off for this lock.');
  }
  const rng = ctx.rng ?? Math.random;
  if (action.type === 'confirmPlaces') return confirmAllPlaces(global, scenarios, prev, selfLock, ctx);
  if (action.type === 'giveUp') {
    // Like a timer that ran out: the next scenario, or back to the normal setup.
    const pool = drawableScenarios(scenarios, prev, selfLock, global.scenarios.trackingFirst);
    const next = global.scenarios.afterTimer === 'draw' && pool.length ? (drawScenario(pool, prev, rng)?.id ?? null) : null;
    const r = switchScenario(global, scenarios, prev, next, 'giveUp', ctx, { giveUp: true });
    planScenarioTriggers(global, r.state, ctx.now, rng);
    return r;
  }
  if (!scenarios.length) throw new ScenarioBlocked('There are no scenarios.');
  const pool = drawableScenarios(scenarios, prev, selfLock, global.scenarios.trackingFirst);
  if (action.type === 'pick' && !pool.some((s) => s.id === action.id)) {
    const sc = scenarios.find((s) => s.id === action.id);
    throw new ScenarioBlocked(sc && scenarioNeedsTracking(sc) && !trackingReady(prev) ? `"${sc.name}" uses background tracking – the wearer has to set up OwnTracks first.` : 'The wearer has not confirmed the places of this scenario yet.');
  }
  if (action.type === 'draw' && !pool.length) throw new ScenarioBlocked('The wearer has not confirmed the places yet.');
  const by: ScenarioTrigger = role === 'keyholder' ? 'keyholder' : 'wearer';
  const to = action.type === 'end' ? null : action.type === 'pick' ? action.id : (drawScenario(pool, prev, rng)?.id ?? null);
  const r = switchScenario(global, scenarios, prev, to, by, ctx);
  planScenarioTriggers(global, r.state, ctx.now, rng);
  return r;
}

// ---------- files: single settings files and scenario packs ----------

/** A scenario pack: all scenarios of a lock in one file (for the next lock). */
export interface ScenarioPack {
  lockationScenarioPack: 1;
  scenarios: unknown[];
}

export function scenarioPack(scenarios: Scenario[]): ScenarioPack {
  return { lockationScenarioPack: 1, scenarios };
}

/** One scenario as a settings file again (to edit in the normal setup), with its name and description in `meta`. */
export function scenarioFile(sc: Scenario): Record<string, unknown> {
  const { disclaimer: _d, scenarios: _s, ...rest } = sc.config;
  return { ...rest, meta: { name: sc.name, ...(sc.description ? { description: sc.description } : {}) } };
}

/** "Gym day.json" → "Gym day"; exported default names become "Scenario". */
function nameFromFile(fileName: string): string {
  const n = fileName.replace(/\.json$/i, '').replace(/[_-]+/g, ' ').trim();
  return (!n || /^lockation config( \(\d+\))?$/i.test(n) ? 'Scenario' : n).slice(0, 60);
}

/**
 * Read an imported file: a settings file (→ one scenario, named after the file) or a scenario pack (→ its scenarios).
 * New ids are given, so the same file can be imported twice.
 */
export function readScenarioFile(text: string, fileName: string, newId: () => string): { ok: true; scenarios: Scenario[] } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: `${fileName}: not a settings file (not JSON).` };
  }
  const meta = (raw && typeof raw === 'object' ? (raw as { meta?: { name?: unknown; description?: unknown } }).meta : undefined) ?? {};
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const single = { name: str(meta.name, 60) ?? nameFromFile(fileName), ...(str(meta.description, 500) ? { description: str(meta.description, 500) } : {}), config: raw };
  const items = raw && typeof raw === 'object' && 'lockationScenarioPack' in raw ? ((raw as ScenarioPack).scenarios ?? []) : [single];
  const r = parseScenarios((Array.isArray(items) ? items : []).map((x) => ({ ...(x as object), id: newId() })));
  if (!r.ok) return { ok: false, error: `${fileName}: ${r.issues.slice(0, 3).map((i) => `${i.path.replace(/^scenarios\.\d+\.(config\.)?/, '')}: ${i.message}`).join('; ')}` };
  return { ok: true, scenarios: r.scenarios };
}

/** Short preview of a scenario's settings file, e.g. "3 zones: ⏱ Home · ⛔ Bar · 🏆 Gym · 🚶 travel · 🧭 hunt (3)". */
export function summarizeScenario(c: LockationConfig): string {
  const icon = (roles: string[]) => (roles.includes('forbidden') ? '⛔' : roles.includes('required') ? '⏱' : roles.includes('reward') ? '🏆' : roles.includes('surprise') ? '🎁' : '·');
  const parts: string[] = [];
  if (c.zones.length) parts.push(`${c.zones.length} zone${c.zones.length === 1 ? '' : 's'}: ${c.zones.map((z) => `${icon(z.roles)} ${z.name}`).join(' · ')}`);
  if (c.rules.travel.enabled) parts.push('🚶 travel');
  if (c.rules.hunt.enabled) parts.push(`🧭 hunt (${c.rules.hunt.checkpoints.length})`);
  if (c.rules.mission.enabled) parts.push('🎯 missions');
  if (c.rules.toy.enabled) parts.push('🎮 toys');
  if (c.tracking.enabled) parts.push('📡 tracking');
  return parts.join(' · ') || 'no zones, no rules';
}
