/**
 * F30 – random teasing sessions: "at least / at most N per hour · day · week · lock", at random times within the active
 * hours (patterns change every minute; *build* rises to the maximum; *denial* rises and stops abruptly before the end).
 * Not inside excluded zones, not while a toy punishment runs (it is more important), only while toys are connected;
 * in a vehicle only with the "the wearer never drives" confirmation. Pure: the engine calls `evalTease` on every tick, the toy layer asks
 * `teaseEffect` what should run now.
 */
import type { LockationConfig } from './config.js';
import type { Notice } from './engine.js';
import type { LockationState } from './state.js';
import { countInPeriod, type LimitPeriod, nextBoundary, periodBounds, periodKey, pushCapped } from './periods.js';
import { formatLocalTime, MINUTE, windowInstances } from './time.js';
import { TOY_SHAPES, type DesiredToyEffect, type ToyShape } from './toys.js';

export const TEASE_SOURCE = 'tease';
/** A start that has to wait (vehicle, excluded zone, no toys) is retried after this long. */
const RETRY_MINUTES = 5;

/** Deterministic number in [0, 1) for a session and a step (so retries and renewals agree). */
function hash01(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  return (h % 100_000) / 100_000;
}

/** The active hours as windows (empty = all day). */
function activeWindows(config: LockationConfig) {
  const a = config.rules.toy.tease.activeHours;
  return a.start === a.end ? [] : [{ start: a.start, end: a.end }];
}

/** Active time [start, end) intervals between two instants. */
function activeIntervals(config: LockationConfig, from: number, to: number): [number, number][] {
  const w = activeWindows(config);
  if (!w.length) return to > from ? [[from, to]] : [];
  return windowInstances(w, from, to, config.timezone)
    .map(([s, e]) => [Math.max(s, from), Math.min(e, to)] as [number, number])
    .filter(([s, e]) => e > s);
}

const total = (ivs: [number, number][]) => ivs.reduce((a, [s, e]) => a + e - s, 0);

/**
 * The plan is made per period of the "at least" row (else of the "at most" row); "per lock" is planned day by day
 * (until the timer end when it is known).
 */
function planPeriod(config: LockationConfig): LimitPeriod {
  const T = config.rules.toy.tease;
  return T.atLeast?.per ?? T.atMost?.per ?? 'day';
}

function planKeyOf(config: LockationConfig, now: Date): string {
  const per = planPeriod(config);
  return per === 'lock' ? `lock:${periodKey('day', now, config.timezone)}` : periodKey(per, now, config.timezone);
}

/** End of the current plan period. */
function planEnd(config: LockationConfig, now: Date): number {
  const per = planPeriod(config);
  return nextBoundary(per === 'lock' ? 'day' : per, now, config.timezone)!.getTime();
}

/**
 * Plan the sessions of the current period: a random number between the limits (fewer in a partial period), at random
 * times within the active hours of the rest of the period, at least one session length apart.
 */
export function planTeasing(config: LockationConfig, state: LockationState, now: Date, rng: () => number, lockEndsAt?: Date) {
  const T = config.rules.toy.tease;
  const st = state.toy.tease;
  const tz = config.timezone;
  const per = planPeriod(config);
  const lockStart = new Date(state.startedAt);
  const t = now.getTime();
  st.planKey = planKeyOf(config, now);
  st.warnedFor = undefined;
  st.plan = [];
  const end = planEnd(config, now);
  let need: number;
  if (per === 'lock') {
    // day by day: the rest of the minimum spread over the days left (one a day when the end is unknown)
    const done = st.starts.filter((x) => Date.parse(x) >= lockStart.getTime()).length;
    const minLeft = Math.max(0, (T.atLeast?.per === 'lock' ? T.atLeast.count : 0) - done);
    const maxLeft = T.atMost?.per === 'lock' ? Math.max(0, T.atMost.count - done) : Infinity;
    const daysLeft = lockEndsAt && lockEndsAt.getTime() > t ? Math.max(1, Math.ceil((lockEndsAt.getTime() - t) / (24 * 60 * MINUTE))) : undefined;
    need = Math.min(maxLeft, daysLeft ? Math.ceil(minLeft / daysLeft) : minLeft > 0 ? 1 : 0);
    if (!need && maxLeft > 0 && maxLeft !== Infinity && rng() < 0.3) need = 1; // now and then an extra one
  } else {
    const b = periodBounds(per, now, tz);
    const min = T.atLeast?.per === per ? T.atLeast.count : T.atMost ? Math.min(1, T.atMost.count) : 0;
    const max = T.atMost?.per === per ? T.atMost.count : min + 1;
    let n = min + Math.floor(rng() * (Math.max(min, max) - min + 1));
    // a period that already started (lock start, settings changed): only its share of the active time
    const whole = total(activeIntervals(config, b.start.getTime(), end));
    const left = total(activeIntervals(config, t, end));
    if (whole > 0 && left < whole) n = Math.round((n * left) / whole);
    need = Math.max(0, n - countInPeriod(st.starts, per, now, tz, lockStart));
  }
  const ivs = activeIntervals(config, t, end);
  const free = total(ivs);
  if (!need || free <= 0) return;
  // random points over the active time, sorted, at least one session (+ 5 min) apart
  const gap = (T.maxMinutes + 5) * MINUTE;
  const at = (offset: number) => {
    let rest = offset;
    for (const [s, e] of ivs) {
      if (rest < e - s) return s + rest;
      rest -= e - s;
    }
    return ivs[ivs.length - 1]![1];
  };
  const points = Array.from({ length: need }, () => at(rng() * free)).sort((a, b) => a - b);
  for (let i = 1; i < points.length; i++) points[i] = Math.max(points[i]!, points[i - 1]! + gap);
  // whole minutes – the server checks once a minute
  st.plan = points.map((x) => Math.floor(x / MINUTE) * MINUTE).filter((x) => x < end && x >= t - MINUTE).map((x) => new Date(x).toISOString());
}

/** What the teasing session wants on the toys right now (or nothing). */
export function teaseEffect(config: LockationConfig, state: LockationState, now: Date): DesiredToyEffect | undefined {
  const T = config.rules.toy.tease;
  const s = state.toy.tease.session;
  if (!config.rules.toy.enabled || !T.enabled || !s) return undefined;
  const start = Date.parse(s.startedAt);
  const end = Date.parse(s.endsAt);
  const t = now.getTime();
  if (t < start || t >= end) return undefined;
  const progress = (t - start) / (end - start);
  const step = Math.floor((t - start) / MINUTE);
  const lo = T.intensity.min;
  const hi = T.intensity.max;
  let shape: ToyShape;
  let level: number;
  if (s.style === 'build' || s.style === 'denial') {
    // denial: rises – and stops abruptly somewhere between 60 and 90 % of the session
    if (s.style === 'denial' && progress >= 0.6 + 0.3 * hash01(`${s.id}:stop`)) return undefined;
    shape = step % 3 === 2 ? 'pulse' : 'wave';
    level = Math.round(lo + (hi - lo) * Math.min(1, progress / (s.style === 'denial' ? 0.85 : 1)));
  } else {
    shape = TOY_SHAPES[Math.floor(hash01(`${s.id}:${step}:shape`) * TOY_SHAPES.length)]!;
    level = Math.round(lo + (hi - lo) * hash01(`${s.id}:${step}:level`));
  }
  const tens = Math.round(level / 10) * 10; // steps of 10 % – fewer commands to the toys
  return { source: TEASE_SOURCE, label: 'teasing session', effect: { target: T.target, shape, intensity: Math.max(lo, Math.min(hi, tens)) } };
}

/** Why a due session can't start now (it is retried a bit later). */
export interface TeaseBlockers {
  /** A toy punishment (or the leash) runs – it is more important than teasing. */
  punished?: boolean;
  /** The wearer is in a vehicle and toys pause there (the "never drives" confirmation is missing). */
  vehicle?: boolean;
  /** The lock's timer end (for "per lock"). */
  lockEndsAt?: Date;
}

/**
 * Cron: end a finished session, plan the period, warn before the next session, start it when due – unless the maximum
 * is reached (dropped) or something blocks it (retried 5 min later: no toys, an excluded zone, a running punishment,
 * a vehicle without the confirmation). Mutates `state`, returns log lines and pushes.
 */
export function evalTease(config: LockationConfig, state: LockationState, now: Date, rng: () => number, blockers: TeaseBlockers = {}): { events: string[]; notices: Notice[] } {
  const T = config.rules.toy.tease;
  const st = state.toy.tease;
  const events: string[] = [];
  const notices: Notice[] = [];
  if (!config.rules.toy.enabled || !T.enabled) {
    st.session = undefined;
    st.plan = [];
    st.planKey = '';
    return { events, notices };
  }
  const t = now.getTime();
  if (st.session && t >= Date.parse(st.session.endsAt)) {
    events.push('😈 Teasing session over.');
    st.session = undefined;
  }
  if (st.session) return { events, notices };
  // a new period gets a new plan – but a session that was just due (end of the last period) still starts first
  const justDue = !!st.plan[0] && Date.parse(st.plan[0]) <= t && t - Date.parse(st.plan[0]) < RETRY_MINUTES * MINUTE;
  if (st.planKey !== planKeyOf(config, now) && !justDue) planTeasing(config, state, now, rng, blockers.lockEndsAt);
  const next = st.plan[0];
  if (!next) return { events, notices };
  const due = Date.parse(next);
  if (T.warnMinutes > 0 && st.warnedFor !== next && t >= due - T.warnMinutes * MINUTE && t < due) {
    st.warnedFor = next;
    notices.push({ audience: 'wearer', title: '😈 Teasing ahead', message: `A teasing session starts at about ${formatLocalTime(new Date(due), config.timezone)}.`, priority: 'high', key: `tease:warn:${next}` });
  }
  if (t < due) return { events, notices };
  const lockStart = new Date(state.startedAt);
  if (T.atMost && countInPeriod(st.starts, T.atMost.per, now, config.timezone, lockStart) >= T.atMost.count) {
    st.plan.shift(); // the maximum is reached – this one is dropped
    return { events, notices };
  }
  const inExcluded = T.excludeZoneIds.some((id) => state.presence[id]);
  const toys = !!state.toy.connectedAt && state.toy.toys.length > 0;
  if (blockers.vehicle || blockers.punished || inExcluded || !toys) {
    const retry = t + RETRY_MINUTES * MINUTE;
    if (retry < planEnd(config, now)) st.plan[0] = new Date(retry).toISOString();
    else st.plan.shift();
    return { events, notices };
  }
  const minutes = T.minMinutes + Math.round((T.maxMinutes - T.minMinutes) * rng());
  st.session = { id: `t${t.toString(36)}`, startedAt: now.toISOString(), endsAt: new Date(t + minutes * MINUTE).toISOString(), style: T.style };
  pushCapped(st.starts, now.toISOString(), 300);
  st.plan.shift();
  events.push(`😈 Teasing session (${minutes} min).`);
  return { events, notices };
}

/** Next times the cron has to look at the teasing (warning, start, each minute of a session, the next plan period). */
export function teaseDueTimes(config: LockationConfig, state: LockationState, now: Date): number[] {
  const T = config.rules.toy.tease;
  if (!config.rules.toy.enabled || !T.enabled) return [];
  const st = state.toy.tease;
  if (st.session) return [Math.min(Date.parse(st.session.endsAt), now.getTime() + MINUTE)];
  if (st.planKey !== planKeyOf(config, now)) return [now.getTime() + MINUTE];
  const out = [planEnd(config, now)];
  const next = st.plan[0];
  if (next) {
    const due = Date.parse(next);
    out.push(due);
    if (T.warnMinutes > 0 && st.warnedFor !== next) out.push(due - T.warnMinutes * MINUTE);
  }
  return out;
}
