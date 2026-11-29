/**
 * F30 – random teasing sessions: at random times within the active hours a toy session starts (patterns change every
 * minute; *build* rises to the maximum; *denial* rises and stops abruptly before the end). Not in a vehicle, not inside
 * excluded zones, only while toys are connected. Pure: the engine calls `evalTease` on every tick, the toy layer asks
 * `teaseEffect` what should run now.
 */
import type { LockationConfig } from './config.js';
import type { Notice } from './engine.js';
import type { LockationState } from './state.js';
import { adjustForQuietHours, dayKey, formatLocalTime, MINUTE } from './time.js';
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

/** Active hours as "quiet hours inverted": a time outside them moves to the next start. */
function intoActiveHours(config: LockationConfig, at: Date): Date {
  const a = config.rules.toy.tease.activeHours;
  if (a.start === a.end) return at;
  return adjustForQuietHours(at, { start: a.end, end: a.start }, config.timezone);
}

/** Plan the next session from `from`: average interval ± 50 %, inside the active hours. */
export function planNextTease(config: LockationConfig, state: LockationState, from: Date, rng: () => number) {
  const T = config.rules.toy.tease;
  const next = new Date(from.getTime() + T.everyMinutes * (0.5 + rng()) * MINUTE);
  state.toy.tease.nextAt = intoActiveHours(config, next).toISOString();
  state.toy.tease.warnedFor = undefined;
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

/**
 * Cron: end a finished session, warn before the next one, start it when due (or retry later when the wearer is in a
 * vehicle, inside an excluded zone or has no toys connected). Mutates `state`, returns log lines and pushes.
 */
export function evalTease(config: LockationConfig, state: LockationState, now: Date, rng: () => number): { events: string[]; notices: Notice[] } {
  const T = config.rules.toy.tease;
  const st = state.toy.tease;
  const events: string[] = [];
  const notices: Notice[] = [];
  if (!config.rules.toy.enabled || !T.enabled) {
    st.session = undefined;
    st.nextAt = undefined;
    return { events, notices };
  }
  const t = now.getTime();
  const today = dayKey(now, config.timezone);
  if (st.day !== today) {
    st.day = today;
    st.count = 0;
  }
  if (st.session && t >= Date.parse(st.session.endsAt)) {
    events.push('😈 Teasing session over.');
    st.session = undefined;
    planNextTease(config, state, now, rng);
  }
  if (st.session) return { events, notices };
  if (!st.nextAt) planNextTease(config, state, now, rng);
  const due = Date.parse(st.nextAt!);
  if (T.warnMinutes > 0 && st.warnedFor !== st.nextAt && t >= due - T.warnMinutes * MINUTE && t < due) {
    st.warnedFor = st.nextAt;
    notices.push({ audience: 'wearer', title: '😈 Teasing ahead', message: `A teasing session starts at about ${formatLocalTime(new Date(due), config.timezone)}.`, priority: 'high', key: `tease:warn:${st.nextAt}` });
  }
  if (t < due) return { events, notices };
  const inExcluded = T.excludeZoneIds.some((id) => state.presence[id]);
  const vehicle = state.travel.motion.mode === 'vehicle';
  const toys = !!state.toy.connectedAt && state.toy.toys.length > 0;
  if (st.count >= T.maxPerDay) {
    // today's sessions are used up – the next one comes tomorrow
    planNextTease(config, state, new Date(t + 12 * 60 * MINUTE), rng);
    return { events, notices };
  }
  if (vehicle || inExcluded || !toys) {
    st.nextAt = new Date(t + RETRY_MINUTES * MINUTE).toISOString(); // try again a bit later
    return { events, notices };
  }
  const minutes = T.minMinutes + Math.round((T.maxMinutes - T.minMinutes) * rng());
  st.session = { id: `t${t.toString(36)}`, startedAt: now.toISOString(), endsAt: new Date(t + minutes * MINUTE).toISOString(), style: T.style };
  st.count += 1;
  st.nextAt = undefined;
  events.push(`😈 Teasing session (${minutes} min).`);
  return { events, notices };
}

/** Next times the cron has to look at the teasing (warning, start, each minute of a session, its end). */
export function teaseDueTimes(config: LockationConfig, state: LockationState, now: Date): number[] {
  const T = config.rules.toy.tease;
  if (!config.rules.toy.enabled || !T.enabled) return [];
  const st = state.toy.tease;
  if (st.session) return [Math.min(Date.parse(st.session.endsAt), now.getTime() + MINUTE)];
  if (!st.nextAt) return [now.getTime() + MINUTE];
  const due = Date.parse(st.nextAt);
  return T.warnMinutes > 0 && st.warnedFor !== st.nextAt ? [due - T.warnMinutes * MINUTE, due] : [due];
}
