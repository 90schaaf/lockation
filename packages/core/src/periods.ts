/**
 * Count / distance limits per period – "at least / at most N per hour · day · week · lock". Periods follow the calendar
 * in the lock timezone (full hour, midnight, Monday 00:00); "lock" is the whole lock.
 */
import { z } from 'zod';
import { dayKey, localParts, weekdayIndex, zonedWallTimeToUtc } from './time.js';

export const LIMIT_PERIODS = ['hour', 'day', 'week', 'lock'] as const;
export type LimitPeriod = (typeof LIMIT_PERIODS)[number];
export const PeriodSchema = z.enum(LIMIT_PERIODS);

/** "N per period" (a count). */
export const CountLimitSchema = (min: number, max: number) => z.object({ count: z.number().int().min(min).max(max), per: PeriodSchema });
export type CountLimit = { count: number; per: LimitPeriod };
/** "N km per period" (a distance). */
export const KmLimitSchema = z.object({ km: z.number().min(0.1).max(10_000), per: PeriodSchema });
export type KmLimit = { km: number; per: LimitPeriod };

export const PERIOD_TEXT: Record<LimitPeriod, { per: string; this: string; noun: string }> = {
  hour: { per: 'per hour', this: 'this hour', noun: 'hour' },
  day: { per: 'per day', this: 'today', noun: 'day' },
  week: { per: 'per week', this: 'this week', noun: 'week' },
  lock: { per: 'per lock', this: 'this lock', noun: 'lock' },
};

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, '0');

/** The Monday (YYYY-MM-DD) of the week `date` is in (lock timezone). */
export function weekKey(date: Date, tz: string): string {
  const p = localParts(date, tz);
  return iso(p.year, p.month, p.day - weekdayIndex(date, tz));
}

/** Key of the period `at` falls in ("2026-06-01 14", "2026-06-01", Monday "2026-06-01", "lock"). */
export function periodKey(per: LimitPeriod, at: Date, tz: string): string {
  if (per === 'lock') return 'lock';
  if (per === 'week') return `w${weekKey(at, tz)}`;
  const d = dayKey(at, tz);
  return per === 'day' ? d : `${d} ${pad(localParts(at, tz).hour)}`;
}

/** Start and end of the period `at` falls in (lock: from the lock start, no end). */
export function periodBounds(per: LimitPeriod, at: Date, tz: string, lockStart?: Date): { start: Date; end?: Date } {
  if (per === 'lock') return { start: lockStart ?? at };
  const p = localParts(at, tz);
  const wall = (y: number, mo: number, d: number, h = 0) => zonedWallTimeToUtc(`${iso(y, mo, d)}T${pad(h)}:00`, tz) ?? at;
  if (per === 'hour') {
    const start = wall(p.year, p.month, p.day, p.hour);
    return { start, end: new Date(start.getTime() + 3_600_000) };
  }
  if (per === 'day') return { start: wall(p.year, p.month, p.day), end: wall(p.year, p.month, p.day + 1) };
  const back = weekdayIndex(at, tz);
  return { start: wall(p.year, p.month, p.day - back), end: wall(p.year, p.month, p.day - back + 7) };
}

/** The next period boundary after `at` (undefined for "lock"). */
export function nextBoundary(per: LimitPeriod, at: Date, tz: string): Date | undefined {
  return periodBounds(per, at, tz).end;
}

/** How many of the times fall into the period `now` is in. */
export function countInPeriod(times: readonly string[], per: LimitPeriod, now: Date, tz: string, lockStart?: Date): number {
  if (per === 'lock') return lockStart ? times.filter((t) => Date.parse(t) >= lockStart.getTime()).length : times.length;
  const key = periodKey(per, now, tz);
  return times.filter((t) => periodKey(per, new Date(t), tz) === key).length;
}

/** Keep a list of timestamps short (the newest `max`). */
export const pushCapped = (list: string[], at: string, max = 500) => {
  list.push(at);
  if (list.length > max) list.splice(0, list.length - max);
};

/** "2 per day", "at most 1 per hour". */
export const limitText = (l: CountLimit) => `${l.count} ${PERIOD_TEXT[l.per].per}`;
