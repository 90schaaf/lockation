/**
 * F28 – random scenarios: up to 30 full rule sets per lock (model A). Lockation draws one, it applies for a while, the
 * next one follows. The scenarios are stored by the worker (D1), not in the Chaster configuration; the configuration
 * holds the global settings, the lock's own zones / rules ("Base") and `scenarios` (settings + set reference).
 *
 * Everything here is pure: the caller (app service) loads the scenarios, computes the effective configuration and
 * applies the switch results like any other evaluation.
 */
import { type ConfigIssue, type LockationConfig, MAX_SCENARIOS, parseConfig, resolvePlaces, RulesSchema, type Scenario, ScenarioSchema } from './config.js';
import { describeConsequence, type Consequence } from './consequences.js';
import type { EvalContext, EvalResult, Notice, PlannedConsequence } from './engine.js';
import { initialState, type LockationState } from './state.js';
import { localParts, MINUTE, parseHHMM, zonedWallTimeToUtc } from './time.js';

export type ScenarioTrigger = 'start' | 'schedule' | 'random' | 'keyholder' | 'wearer' | 'timer' | 'wheel';

const BY: Record<ScenarioTrigger, string> = {
  start: 'at the lock start',
  schedule: 'on schedule',
  random: 'at random',
  keyholder: 'by the keyholder',
  wearer: 'by the wearer',
  timer: 'after the timer',
  wheel: 'by the wheel of fortune',
};

/** The rule set of a scenario on top of the global settings (the global toy control always wins). */
export function withScenario(global: LockationConfig, sc: Pick<Scenario, 'zones' | 'rules'>): LockationConfig {
  // Shared places (F28) get their name, position and radius from the library.
  return resolvePlaces({ ...global, zones: sc.zones, rules: { ...sc.rules, toy: global.rules.toy } });
}

/** Validate a scenario list against the global settings. Issue paths start with `scenarios.<index>`. */
export function parseScenarios(raw: unknown, global: LockationConfig): { ok: true; scenarios: Scenario[] } | { ok: false; issues: ConfigIssue[] } {
  if (raw === undefined || raw === null) return { ok: true, scenarios: [] };
  if (!Array.isArray(raw)) return { ok: false, issues: [{ path: 'scenarios', message: 'expected a list of scenarios' }] };
  if (raw.length > MAX_SCENARIOS) return { ok: false, issues: [{ path: 'scenarios', message: `at most ${MAX_SCENARIOS} scenarios` }] };
  const issues: ConfigIssue[] = [];
  const out: Scenario[] = [];
  const ids = new Set<string>();
  raw.forEach((r, i) => {
    const res = ScenarioSchema.safeParse(r);
    if (!res.success) {
      for (const x of res.error.issues) issues.push({ path: ['scenarios', i, ...x.path].join('.'), message: x.message });
      return;
    }
    if (ids.has(res.data.id)) issues.push({ path: `scenarios.${i}.id`, message: `duplicate scenario id "${res.data.id}"` });
    ids.add(res.data.id);
    // The rules of a scenario must be valid together with the global settings, like a configuration.
    const merged = parseConfig({ ...withScenario(global, res.data), scenarios: { ...global.scenarios, enabled: false } });
    if (!merged.ok) for (const x of merged.issues) issues.push({ path: `scenarios.${i}.${x.path}`, message: x.message });
    out.push(res.data);
  });
  return issues.length ? { ok: false, issues } : { ok: true, scenarios: out };
}

/** The active scenario (the snapshot from its start when edits are kept back). */
export function activeScenario(global: LockationConfig, scenarios: Scenario[], state: LockationState): Scenario | undefined {
  const id = state.scenario.activeId;
  if (!global.scenarios.enabled || !id) return undefined;
  if (global.scenarios.editActive === 'keep' && state.scenario.snapshot) {
    const snap = ScenarioSchema.safeParse(state.scenario.snapshot);
    if (snap.success && snap.data.id === id) return snap.data;
  }
  return scenarios.find((s) => s.id === id);
}

/** The configuration the rules run with right now: the active scenario, else the base (or nothing but the globals). */
export function scenarioConfig(global: LockationConfig, scenarios: Scenario[], state: LockationState): LockationConfig {
  if (!global.scenarios.enabled) return global;
  const sc = activeScenario(global, scenarios, state);
  if (sc) return withScenario(global, sc);
  if (global.scenarios.useBase) return global;
  return withScenario(global, { zones: [], rules: RulesSchema.parse({}) });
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
): EvalResult {
  const now = ctx.now;
  const S = global.scenarios;
  const oldConfig = scenarioConfig(global, scenarios, prev);
  const old = activeScenario(global, scenarios, prev);
  const next = toId ? scenarios.find((s) => s.id === toId) : undefined;
  if (toId && !next) throw new ScenarioBlocked(`Unknown scenario "${toId}".`);
  // At the lock start nothing runs yet (an auto-started hunt of the base has just been created).
  const busy = by === 'start' ? undefined : scenarioBusy(oldConfig, prev);
  if (busy && S.whileBusy === 'block') throw new ScenarioBlocked(`The scenario cannot change now – ${busy}.`);

  const consequences: PlannedConsequence[] = [];
  const events: string[] = [];
  const notices: Notice[] = [];
  const key = `${ctx.sessionId}:scenario:${now.toISOString()}`;
  const add = (source: string, cs: Consequence[]) => cs.forEach((c, i) => consequences.push({ consequence: c, source, idempotencyKey: `${key}:${source}:${i}` }));
  if (old) {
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
  state.scenario.snapshot = next && S.editActive === 'keep' ? next : undefined;
  const last = state.scenario.history.at(-1);
  const history = [...state.scenario.history];
  if (last && !last.endedAt) history[history.length - 1] = { ...last, endedAt: now.toISOString() };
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
export function evaluateScenarioTick(global: LockationConfig, scenarios: Scenario[], prev: LockationState, ctx: EvalContext): EvalResult | undefined {
  if (!global.scenarios.enabled || !scenarios.length) return undefined;
  const now = ctx.now;
  const rng = ctx.rng ?? Math.random;
  const sc = prev.scenario;
  const due = (x?: string) => !!x && Date.parse(x) <= now.getTime();
  const timer = due(sc.endsAt);
  const scheduled = due(sc.nextScheduledAt);
  const random = due(sc.nextRandomAt);
  const missing = (global.scenarios.triggers.schedule.enabled && !sc.nextScheduledAt) || (global.scenarios.triggers.random.enabled && !sc.nextRandomAt);
  if (!timer && !scheduled && !random && !missing) return undefined;
  const state: LockationState = { ...prev, scenario: { ...prev.scenario } };
  if (scheduled) state.scenario.nextScheduledAt = undefined;
  if (random) state.scenario.nextRandomAt = undefined;
  const events: string[] = [];
  let result: EvalResult | undefined;
  const by: ScenarioTrigger | undefined = timer ? 'timer' : scheduled ? 'schedule' : random ? 'random' : undefined;
  if (by) {
    const toBase = timer && global.scenarios.afterTimer === 'base' && !scheduled && !random;
    const next = toBase ? null : (drawScenario(scenarios, state, rng)?.id ?? null);
    try {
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
export type ScenarioAction = { type: 'draw' } | { type: 'pick'; id: string } | { type: 'end' };

export function allowedScenarioActions(global: LockationConfig, state: LockationState, role: 'wearer' | 'keyholder', selfLock: boolean): ScenarioAction['type'][] {
  if (!global.scenarios.enabled) return [];
  const T = global.scenarios.triggers;
  const out: ScenarioAction['type'][] = [];
  // Self-locks: the wearer is their own keyholder, but picking would defeat the randomness – only drawing, like a wearer.
  if (role === 'keyholder' && !selfLock && T.keyholder) out.push('draw', 'pick', 'end');
  else if (role === 'wearer' && T.wearer && !state.scenario.activeId) out.push('draw');
  return out;
}

/** The keyholder (or the wearer, if allowed) draws / picks / ends a scenario. */
export function applyScenarioAction(
  global: LockationConfig,
  scenarios: Scenario[],
  prev: LockationState,
  action: ScenarioAction,
  role: 'wearer' | 'keyholder',
  selfLock: boolean,
  ctx: EvalContext,
): EvalResult {
  if (!allowedScenarioActions(global, prev, role, selfLock).includes(action.type)) throw new ScenarioNotAllowed(role === 'wearer' ? 'Only the keyholder can do this (or no scenario may be drawn right now).' : 'Drawing scenarios by the keyholder is switched off for this lock.');
  if (!scenarios.length) throw new ScenarioBlocked('There are no scenarios.');
  const by: ScenarioTrigger = role === 'keyholder' ? 'keyholder' : 'wearer';
  const to = action.type === 'end' ? null : action.type === 'pick' ? action.id : (drawScenario(scenarios, prev, ctx.rng ?? Math.random)?.id ?? null);
  const r = switchScenario(global, scenarios, prev, to, by, ctx);
  planScenarioTriggers(global, r.state, ctx.now, ctx.rng ?? Math.random);
  return r;
}
