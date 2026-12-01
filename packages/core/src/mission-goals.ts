/**
 * Mission goals: "at least N per [unit]" and / or "at most N per [unit]" accomplished missions (hour / day / week by
 * the calendar in the lock timezone, or the whole lock).
 *
 * - **At least … per hour / day / week:** when the period ends below it, `onShortfall` applies once per missing mission.
 *   The period the lock started in is not checked (it was not a full one).
 * - **At least … per lock:** unlocking is blocked until it is reached.
 * - **At most:** once reached in a period, no more random missions (and no wearer requests) in that period. Missions the
 *   keyholder sends and dares (a penalty) still come.
 * - **Requests:** while the minimum is not reached, the wearer may ask for a mission now ("🎯 Give me a mission").
 *
 * Only accomplished missions count (failed, declined and cancelled ones don't).
 */
import type { LockationConfig } from './config.js';
import type { Planner } from './engine.js';
import { type CountLimit, countInPeriod, limitText, nextBoundary, PERIOD_TEXT, periodKey, pushCapped } from './periods.js';
import type { LockationState } from './state.js';


export function missionGoalsActive(config: LockationConfig): boolean {
  const G = config.rules.mission.goals;
  return config.rules.mission.enabled && !!(G.atLeast || G.atMost);
}

const lockStart = (state: LockationState) => new Date(state.startedAt);

/** Accomplished missions in the current period of a limit. */
function doneIn(state: LockationState, l: CountLimit, now: Date, tz: string): number {
  return l.per === 'lock' ? state.mission.succeeded : countInPeriod(state.mission.goals.done, l.per, now, tz, lockStart(state));
}

/**
 * A new period of the "at least" row: the finished one (if it was a full period) below its minimum gets `onShortfall`
 * once per missing mission. Without a planner (no consequences possible) the shortfall is skipped.
 */
export function rollMissionGoals(config: LockationConfig, state: LockationState, now: Date, plan?: Planner) {
  const G = config.rules.mission.goals;
  const L = G.atLeast;
  const g = state.mission.goals;
  if (!config.rules.mission.enabled || !L || L.per === 'lock') return;
  const tz = config.timezone;
  const key = periodKey(L.per, now, tz);
  if (g.key === key) return;
  if (plan && g.key && g.full) {
    const done = g.done.filter((t) => periodKey(L.per, new Date(t), tz) === g.key).length;
    if (done < L.count) {
      const missing = L.count - done;
      const what = `${done} of at least ${L.count} mission${L.count === 1 ? '' : 's'} (${PERIOD_TEXT[L.per].noun} ${g.key.replace(/^w/, 'from ')})`;
      plan.add('mission.goals.onShortfall', G.onShortfall, missing, `:goal:${L.per}:${g.key}`);
      plan.event(`🎯 Mission goal missed – ${what}${G.onShortfall.length ? ` (${missing} × penalty)` : ''}.`);
      plan.notify({ audience: 'wearer', title: '🎯 Mission goal missed', message: `You accomplished ${what}.`, priority: 'default', key: `mission:goal:${L.per}:${g.key}` });
      plan.notify({ audience: 'keyholder', kind: 'mission', title: 'Lockation: mission goal missed', message: `The wearer accomplished ${what}.`, key: `mission:goal:${L.per}:${g.key}` });
    }
  }
  g.full = !!g.key; // the period the lock started in is not a full one
  g.key = key;
}

/** An accomplished mission counts towards the limits. */
export function countMissionSuccess(config: LockationConfig, state: LockationState, now: Date) {
  rollMissionGoals(config, state, now);
  pushCapped(state.mission.goals.done, now.toISOString());
}

export interface MissionGoalStatus {
  atLeast?: { count: number; per: CountLimit['per']; done: number };
  atMost?: { count: number; per: CountLimit['per']; done: number };
  /** The maximum is reached: no more random missions / requests in this period. */
  capped: boolean;
  /** Missions still needed for the minimum (0 = reached). */
  needed: number;
}

export function missionGoalStatus(config: LockationConfig, state: LockationState, now: Date): MissionGoalStatus {
  const G = config.rules.mission.goals;
  const tz = config.timezone;
  const out: MissionGoalStatus = { capped: false, needed: 0 };
  if (G.atLeast) {
    const done = doneIn(state, G.atLeast, now, tz);
    out.atLeast = { ...G.atLeast, done };
    out.needed = Math.max(0, G.atLeast.count - done);
  }
  if (G.atMost) {
    const done = doneIn(state, G.atMost, now, tz);
    out.atMost = { ...G.atMost, done };
    out.capped = done >= G.atMost.count;
  }
  return out;
}

/** No random missions / requests while the maximum is reached. */
export function missionsCapped(config: LockationConfig, state: LockationState, now: Date): boolean {
  return missionGoalsActive(config) && missionGoalStatus(config, state, now).capped;
}

/** The wearer may ask for a mission now: the minimum is not reached, the maximum is not. */
export function canRequestMission(config: LockationConfig, state: LockationState, now: Date): boolean {
  if (!missionGoalsActive(config) || !config.rules.mission.goals.wearerCanRequest) return false;
  const s = missionGoalStatus(config, state, now);
  return s.needed > 0 && !s.capped;
}

/** "At least … per lock" blocks unlocking until it is reached. */
export function missionGoalsBlock(config: LockationConfig, state: LockationState): string | undefined {
  const L = config.rules.mission.goals.atLeast;
  if (!config.rules.mission.enabled || !L || L.per !== 'lock' || state.mission.succeeded >= L.count) return undefined;
  const left = L.count - state.mission.succeeded;
  return `${left} more surprise mission${left === 1 ? '' : 's'} must be accomplished (at least ${L.count} per lock).`;
}

/** Cron wake-ups: the end of the current period of the "at least" row. */
export function missionGoalsDueTimes(config: LockationConfig, _state: LockationState, now: Date): number[] {
  const L = config.rules.mission.goals.atLeast;
  if (!config.rules.mission.enabled || !L || L.per === 'lock') return [];
  const b = nextBoundary(L.per, now, config.timezone);
  return b ? [b.getTime()] : [];
}

/** "at least 2 per day, at most 5 per week". */
export function missionGoalsText(config: LockationConfig): string | undefined {
  const G = config.rules.mission.goals;
  const parts = [...(G.atLeast ? [`at least ${limitText(G.atLeast)}`] : []), ...(G.atMost ? [`at most ${limitText(G.atMost)}`] : [])];
  return parts.length ? parts.join(', ') : undefined;
}
