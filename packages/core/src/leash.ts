/**
 * F31 – the invisible leash: outside every leash zone a toy runs, stronger the farther the wearer is from the nearest
 * leash zone's edge (0 below `startM`, the maximum from `maxM`, steps of 10 %). Paused inside a zone marked `free`,
 * outside the leash windows and in a vehicle (F27, in the toy layer). The level is computed from each accepted location
 * (the exact fix, also with "zones only" privacy) and only the level is kept.
 */
import type { LockationConfig, Zone } from './config.js';
import { haversineM } from './geo.js';
import type { LockationState } from './state.js';
import { activeWindowStart } from './time.js';
import type { DesiredToyEffect } from './toys.js';

export const LEASH_SOURCE = 'leash';

function leashZones(config: LockationConfig): Zone[] {
  return config.rules.toy.enabled ? config.zones.filter((z) => z.leash.enabled) : [];
}

function windowOpen(config: LockationConfig, z: Zone, now: Date): boolean {
  return !z.leash.windows.length || !!activeWindowStart(z.leash.windows, now, config.timezone);
}

/** Intensity for a distance outside a zone's edge (0 = nothing). */
export function leashLevel(z: Zone, outsideM: number): number {
  const L = z.leash;
  if (outsideM < L.startM) return 0;
  const f = L.maxM <= L.startM ? 1 : Math.min(1, (outsideM - L.startM) / (L.maxM - L.startM));
  return Math.max(L.intensity.min, Math.min(L.intensity.max, Math.round((L.intensity.min + (L.intensity.max - L.intensity.min) * f) / 10) * 10));
}

/** After an accepted location: the nearest active leash zone and the level (the GPS accuracy counts in the wearer's favour). */
export function updateLeash(config: LockationConfig, state: LockationState, fix: { lat: number; lng: number; accuracy: number }, now: Date) {
  const zones = leashZones(config).filter((z) => windowOpen(config, z, now));
  if (!zones.length) {
    state.toy.leash = undefined;
    return;
  }
  let best: { z: Zone; outside: number } | undefined;
  for (const z of zones) {
    const outside = Math.max(0, haversineM(fix, z) - z.radiusM - fix.accuracy);
    if (!best || outside < best.outside) best = { z, outside };
  }
  state.toy.leash = { zoneId: best!.z.id, level: leashLevel(best!.z, best!.outside), at: now.toISOString() };
}

/** What the leash wants on the toys right now (or nothing). */
export function leashEffect(config: LockationConfig, state: LockationState, now: Date): DesiredToyEffect | undefined {
  const l = state.toy.leash;
  if (!l || l.level <= 0) return undefined;
  const z = leashZones(config).find((x) => x.id === l.zoneId);
  if (!z || !windowOpen(config, z, now)) return undefined;
  if (config.zones.some((f) => f.free && state.presence[f.id])) return undefined;
  return { source: `${LEASH_SOURCE}:${z.id}`, label: `leash to "${z.name}"`, effect: { target: z.leash.target, shape: z.leash.shape, intensity: l.level } };
}

/** The rules line for the leash zones. */
export function leashLines(config: LockationConfig): string[] {
  const out = leashZones(config).map(
    (z) =>
      `🔗 Leash to ${z.name}: outside it, your toy starts ${fmtM(z.leash.startM)} from the edge and reaches ${z.leash.intensity.max} % at ${fmtM(z.leash.maxM)}${z.leash.windows.length ? ' (only in its time windows)' : ''}.`,
  );
  const free = config.zones.filter((z) => z.free).map((z) => z.name);
  if (out.length && free.length) out.push(`🔗 The leash rests while you are in ${free.join(', ')}.`);
  return out;
}

const fmtM = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m % 1000 ? 1 : 0)} km` : `${m} m`);
