/**
 * Mission goals: a lower and / or upper limit of accomplished missions per day, per week (Monday–Sunday) and per lock
 * (lock timezone).
 *
 * - **Minimum per day / week:** when the period ends below it, `onShortfall` applies once per missing mission. The
 *   period the lock started in is not checked (it was not a full day / week).
 * - **Minimum per lock:** unlocking is blocked until it is reached.
 * - **Maximum:** once reached in a period, no more random missions (and no wearer requests) in that period. Missions
 *   the keyholder sends and dares (a penalty) still come.
 * - **Requests:** while a minimum is not reached, the wearer may ask for a mission now ("🎯 Give me a mission").
 *
 * Only accomplished missions count (failed, declined and cancelled ones don't).
 */
import type { LockationConfig } from './config.js';
import type { Planner } from './engine.js';
import type { LockationState } from './state.js';
import { dayKey, localParts, weekdayIndex, zonedWallTimeToUtc } from './time.js';

const DAY_MS = 86_400_000;
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** The Monday (YYYY-MM-DD) of the week `date` is in (lock timezone). */
export function weekKey(date: Date, tz: string): string {
  const p = localParts(date, tz);
  return iso(p.year, p.month, p.day - weekdayIndex(date, tz));
}

/** Midnight (lock timezone) after `date`, and the Monday midnight after `date`. */
function nextBoundaries(date: Date, tz: string): { day: number; week: number } {
  const p = localParts(date, tz);
  const at = (days: number) => zonedWallTimeToUtc(`${iso(p.year, p.month, p.day + days)}T00:00`, tz)?.getTime() ?? date.getTime() + days * DAY_MS;
  return { day: at(1), week: at(7 - weekdayIndex(date, tz)) };
}

type Limit = { min?: number; max?: number };
const has = (l: Limit) => l.min !== undefined || l.max !== undefined;

export function missionGoalsActive(config: LockationConfig): boolean {
  const G = config.rules.mission.goals;
  return config.rules.mission.enabled && (has(G.perDay) || has(G.perWeek) || has(G.perSession));
}

/**
 * Starts a new day / week when the calendar moved on; a finished full period below its minimum gets `onShortfall`
 * (once per missing mission). Without a planner (no consequences possible) the shortfall is skipped.
 */
export function rollMissionGoals(config: LockationConfig, state: LockationState, now: Date, plan?: Planner) {
  const G = config.rules.mission.goals;
  const g = state.mission.goals;
  const tz = config.timezone;
  const day = dayKey(now, tz);
  const week = weekKey(now, tz);
  const check = (scope: 'day' | 'week', key: string, done: number, full: boolean, min?: number) => {
    if (!plan || !full || !config.rules.mission.enabled || min === undefined || done >= min) return;
    const missing = min - done;
    plan.add('mission.goals.onShortfall', G.onShortfall, missing, `:goal:${scope}:${key}`);
    const what = `${done} of at least ${min} mission${min === 1 ? '' : 's'} ${scope === 'day' ? `on ${key}` : `in the week of ${key}`}`;
    plan.event(`🎯 Mission goal missed – ${what}${G.onShortfall.length ? ` (${missing} × penalty)` : ''}.`);
    plan.notify({ audience: 'wearer', title: '🎯 Mission goal missed', message: `You accomplished ${what}.`, priority: 'default', key: `mission:goal:${scope}:${key}` });
    plan.notify({ audience: 'keyholder', kind: 'mission', title: 'Lockation: mission goal missed', message: `The wearer accomplished ${what}.`, key: `mission:goal:${scope}:${key}` });
  };
  if (g.day !== day) {
    if (g.day) check('day', g.day, g.dayDone, g.dayFull, G.perDay.min);
    g.dayFull = !!g.day; // the first day of the lock is not a full one
    g.day = day;
    g.dayDone = 0;
  }
  if (g.week !== week) {
    if (g.week) check('week', g.week, g.weekDone, g.weekFull, G.perWeek.min);
    g.weekFull = !!g.week;
    g.week = week;
    g.weekDone = 0;
  }
}

/** An accomplished mission counts towards today, this week and the lock. */
export function countMissionSuccess(config: LockationConfig, state: LockationState, now: Date) {
  rollMissionGoals(config, state, now);
  state.mission.goals.dayDone += 1;
  state.mission.goals.weekDone += 1;
}

export interface MissionGoalStatus {
  day?: { done: number; min?: number; max?: number };
  week?: { done: number; min?: number; max?: number };
  session?: { done: number; min?: number; max?: number };
  /** A maximum is reached: no more random missions / requests in this period. */
  capped?: 'day' | 'week' | 'session';
  /** Missions still needed for the closest minimum (0 = every minimum reached). */
  needed: number;
}

export function missionGoalStatus(config: LockationConfig, state: LockationState, now: Date): MissionGoalStatus {
  const G = config.rules.mission.goals;
  const g = state.mission.goals;
  const tz = config.timezone;
  const dayDone = g.day === dayKey(now, tz) ? g.dayDone : 0;
  const weekDone = g.week === weekKey(now, tz) ? g.weekDone : 0;
  const sessionDone = state.mission.succeeded;
  const out: MissionGoalStatus = { needed: 0 };
  const scopes = [
    ['day', G.perDay, dayDone],
    ['week', G.perWeek, weekDone],
    ['session', G.perSession, sessionDone],
  ] as const;
  for (const [scope, l, done] of scopes) {
    if (!has(l)) continue;
    out[scope] = { done, ...(l.min !== undefined ? { min: l.min } : {}), ...(l.max !== undefined ? { max: l.max } : {}) };
    if (l.max !== undefined && done >= l.max && !out.capped) out.capped = scope;
    if (l.min !== undefined && done < l.min) out.needed = out.needed ? Math.min(out.needed, l.min - done) : l.min - done;
  }
  return out;
}

/** No random missions / requests while a maximum is reached. */
export function missionsCapped(config: LockationConfig, state: LockationState, now: Date): boolean {
  return missionGoalsActive(config) && !!missionGoalStatus(config, state, now).capped;
}

/** The wearer may ask for a mission now: a minimum is not reached, no maximum is. */
export function canRequestMission(config: LockationConfig, state: LockationState, now: Date): boolean {
  if (!missionGoalsActive(config) || !config.rules.mission.goals.wearerCanRequest) return false;
  const s = missionGoalStatus(config, state, now);
  return s.needed > 0 && !s.capped;
}

/** The minimum per lock blocks unlocking until it is reached. */
export function missionGoalsBlock(config: LockationConfig, state: LockationState): string | undefined {
  const min = config.rules.mission.goals.perSession.min;
  if (!config.rules.mission.enabled || min === undefined || state.mission.succeeded >= min) return undefined;
  const left = min - state.mission.succeeded;
  return `${left} more surprise mission${left === 1 ? '' : 's'} must be accomplished (at least ${min} per lock).`;
}

/** Cron wake-ups: the next midnight / Monday when a daily / weekly minimum has to be checked. */
export function missionGoalsDueTimes(config: LockationConfig, state: LockationState, now: Date): number[] {
  const G = config.rules.mission.goals;
  if (!config.rules.mission.enabled) return [];
  const b = nextBoundaries(now, config.timezone);
  const out: number[] = [];
  if (G.perDay.min !== undefined || G.perDay.max !== undefined) out.push(b.day);
  if (G.perWeek.min !== undefined || G.perWeek.max !== undefined) out.push(b.week);
  return out;
}

/** Human text for the rule summary, e.g. "at least 2 per day, at most 5 per week". */
export function missionGoalsText(config: LockationConfig): string | undefined {
  const G = config.rules.mission.goals;
  const parts: string[] = [];
  const one = (l: Limit, what: string) => {
    if (l.min !== undefined && l.max !== undefined) parts.push(l.min === l.max ? `exactly ${l.min} ${what}` : `${l.min}–${l.max} ${what}`);
    else if (l.min !== undefined) parts.push(`at least ${l.min} ${what}`);
    else if (l.max !== undefined) parts.push(`at most ${l.max} ${what}`);
  };
  one(G.perDay, 'per day');
  one(G.perWeek, 'per week');
  one(G.perSession, 'per lock');
  return parts.length ? parts.join(', ') : undefined;
}
