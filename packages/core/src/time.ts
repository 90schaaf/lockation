/** Timezone aware helpers based on Intl (available in browsers and Cloudflare Workers). */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

export function localParts(date: Date, tz: string): LocalParts {
  const out: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year!,
    month: out.month!,
    day: out.day!,
    hour: out.hour! % 24,
    minute: out.minute!,
    second: out.second!,
  };
}

/** Calendar day key (YYYY-MM-DD) in the given timezone. */
export function dayKey(date: Date, tz: string): string {
  const p = localParts(date, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function parseHHMM(v: string): number {
  const [h, m] = v.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function isInQuietHours(date: Date, quiet: { start: string; end: string }, tz: string): boolean {
  const p = localParts(date, tz);
  const m = p.hour * 60 + p.minute;
  const s = parseHHMM(quiet.start);
  const e = parseHHMM(quiet.end);
  if (s === e) return false;
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/**
 * If `date` falls into the quiet window, move it to the end of that window.
 * (DST transitions inside the window may shift the result by up to one hour – acceptable.)
 */
export function adjustForQuietHours(date: Date, quiet: { start: string; end: string } | undefined, tz: string): Date {
  if (!quiet || !isInQuietHours(date, quiet, tz)) return date;
  const p = localParts(date, tz);
  const m = p.hour * 60 + p.minute;
  const e = parseHHMM(quiet.end);
  const deltaMin = (e - m + 1440) % 1440;
  const subMinuteMs = p.second * 1000 + date.getUTCMilliseconds();
  return new Date(date.getTime() + deltaMin * MINUTE - subMinuteMs);
}

export function formatLocalTime(date: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const weekdayFormatters = new Map<string, Intl.DateTimeFormat>();

/** Weekday in the timezone, 0 = Monday … 6 = Sunday. */
export function weekdayIndex(date: Date, tz: string): number {
  let f = weekdayFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' });
    weekdayFormatters.set(tz, f);
  }
  const map: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  return map[f.format(date)] ?? 0;
}

export interface WindowLike {
  start: string;
  end: string;
  days?: readonly string[];
}

/**
 * Start instant of the window instance active at `at`, or undefined if none is active.
 * Windows may cross midnight; such a window belongs to the day it starts (`days` filter).
 * `start === end` means a 24 h window. If several windows overlap, the latest start wins.
 */
export function activeWindowStart(windows: readonly WindowLike[], at: Date, tz: string): Date | undefined {
  if (!windows.length) return undefined;
  const p = localParts(at, tz);
  const m = p.hour * 60 + p.minute;
  const base = at.getTime() - (p.second * 1000 + at.getUTCMilliseconds());
  const wd = weekdayIndex(at, tz);
  let best: number | undefined;
  for (const w of windows) {
    const s = parseHHMM(w.start);
    const e = parseHHMM(w.end);
    const duration = (e - s + 1440) % 1440 || 1440;
    const candidates: [number, number][] = [];
    if (m >= s) candidates.push([m - s, wd]);
    candidates.push([m + 1440 - s, (wd + 6) % 7]);
    for (const [elapsed, day] of candidates) {
      if (elapsed >= duration) continue;
      if (w.days?.length && !w.days.includes(WEEKDAY_KEYS[day]!)) continue;
      const start = base - elapsed * MINUTE;
      if (best === undefined || start > best) best = start;
    }
  }
  return best === undefined ? undefined : new Date(best);
}

export function formatWindow(w: WindowLike): string {
  const days = w.days?.length && w.days.length < 7 ? ` (${w.days.map((d) => d[0]!.toUpperCase() + d.slice(1)).join(', ')})` : '';
  return `${w.start}–${w.end}${days}`;
}

/**
 * Wall-clock time in a timezone ("YYYY-MM-DDTHH:mm", as from <input type="datetime-local">) → UTC instant.
 * Uses the zone's offset at that moment (DST aware; for a non-existent/ambiguous hour the first match wins).
 */
export function zonedWallTimeToUtc(local: string, tz: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m) return undefined;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes converge for every real offset (also across DST changes).
  let t = asUtc;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(t), tz);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    t += asUtc - shown;
  }
  return new Date(t);
}

/** UTC instant → wall-clock "YYYY-MM-DDTHH:mm" in a timezone (for <input type="datetime-local">). */
export function utcToZonedWallTime(iso: string, tz: string): string {
  const p = localParts(new Date(iso), tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

// ---------- active hours (time windows) as intervals ----------

const DAY = 24 * HOUR;

/** The window instances (merged, sorted [start, end) in ms) that overlap [fromMs, toMs). */
export function windowInstances(windows: readonly WindowLike[], fromMs: number, toMs: number, tz: string): [number, number][] {
  const out: [number, number][] = [];
  if (!windows.length) return out;
  const p = localParts(new Date(fromMs), tz);
  const days = Math.ceil((toMs - fromMs) / DAY) + 2;
  for (let k = -1; k <= days; k++) {
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day + k));
    const date = d.toISOString().slice(0, 10);
    const wd = (d.getUTCDay() + 6) % 7; // 0 = Monday
    for (const w of windows) {
      if (w.days?.length && !w.days.includes(WEEKDAY_KEYS[wd]!)) continue;
      const start = zonedWallTimeToUtc(`${date}T${w.start}`, tz)?.getTime();
      if (start === undefined) continue;
      const s = parseHHMM(w.start);
      const e = parseHHMM(w.end);
      const end = start + ((e - s + 1440) % 1440 || 1440) * MINUTE;
      if (end > fromMs && start < toMs) out.push([start, end]);
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const iv of out) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }
  return merged;
}

/**
 * `from` plus `minutes` of *active* time: the clock only runs inside the windows (empty = always). E.g. "every 2 h,
 * 08:00–22:00" after a check-in at 21:00 → due at 09:00 the next day.
 */
export function addActiveMinutes(from: Date, minutes: number, windows: readonly WindowLike[], tz: string): Date {
  if (!windows.length) return new Date(from.getTime() + minutes * MINUTE);
  let left = minutes * MINUTE;
  let cur = from.getTime();
  for (let chunk = 0; chunk < 60; chunk++) {
    const to = cur + 14 * DAY;
    for (const [s, e] of windowInstances(windows, cur, to, tz)) {
      const a = Math.max(s, cur);
      if (e <= a) continue;
      if (e - a >= left) return new Date(a + left);
      left -= e - a;
      cur = e;
    }
    cur = to;
  }
  return new Date(from.getTime() + minutes * MINUTE); // windows that (almost) never occur
}

/** The start of the next window after `after` (undefined if none within ~2 weeks). */
export function nextWindowStart(windows: readonly WindowLike[], after: Date, tz: string): Date | undefined {
  const t = after.getTime();
  const next = windowInstances(windows, t, t + 15 * DAY, tz).find(([s]) => s > t);
  return next ? new Date(next[0]) : undefined;
}
