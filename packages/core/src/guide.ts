/**
 * F32 – hot / cold with toys: the current hunt checkpoint (reveal `toy`) or the mission target (`guideByToy`) guides
 * the wearer's toy. `closer`: stronger the closer (nothing beyond `startM`, the maximum within `maxM`); `farther`: the
 * opposite – the target is the calm spot. Updated with every accepted location; only the level (and, if shown, the
 * distance) is kept. Paused in a vehicle (toy layer).
 */
import type { LockationConfig, ToyGuide } from './config.js';
import { distanceBand, haversineM } from './geo.js';
import type { LockationState } from './state.js';
import type { DesiredToyEffect } from './toys.js';

export const GUIDE_SOURCE = 'guide';

interface GuideTarget {
  key: string;
  places: { lat: number; lng: number; radiusM: number }[];
  guide: ToyGuide;
  what: string;
}

/** The mission target: a zone or a random point (F32 "secret spot"). */
export function missionTargetPlace(config: LockationConfig, state: LockationState) {
  const a = state.mission.active;
  if (!a) return undefined;
  if (a.point) return { ...a.point, name: a.point.name ?? 'a secret spot' };
  const z = config.zones.find((x) => x.id === a.zoneId);
  return z ? { name: z.name, lat: z.lat, lng: z.lng, radiusM: z.radiusM } : undefined;
}

/** What guides the toy right now (a mission before a hunt). */
function guideTarget(config: LockationConfig, state: LockationState): GuideTarget | undefined {
  if (!config.rules.toy.enabled) return undefined;
  const k = state.keyHunt;
  if (config.keyHunt.enabled && config.keyHunt.reveal === 'toy' && k.status === 'active' && k.target) return { key: `key:${k.targetAt}`, places: [k.target], guide: config.keyHunt.toyGuide, what: 'the key' };
  const m = config.rules.mission;
  const a = state.mission.active;
  if (m.enabled && m.guideByToy && a) {
    const p = missionTargetPlace(config, state);
    if (p) return { key: `mission:${a.id}`, places: [p], guide: m.toyGuide, what: 'the mission target' };
  }
  const h = config.rules.hunt;
  if (h.enabled && h.reveal === 'toy' && state.hunt.status === 'active') {
    const byId = new Map(h.checkpoints.map((c) => [c.id, c]));
    const route = h.random.enabled ? (state.hunt.route ?? []).map((id) => byId.get(id)).filter((c) => !!c) : h.checkpoints;
    const open = h.order === 'any' ? route.filter((c) => !state.hunt.found.includes(c.id)) : route.slice(state.hunt.index, state.hunt.index + 1);
    if (open.length) return { key: `hunt:${state.hunt.index}`, places: open, guide: h.toyGuide, what: 'the next checkpoint' };
  }
  return undefined;
}

/** Intensity for a distance from the target's edge (0 = nothing). */
export function guideLevel(g: ToyGuide, distM: number): number {
  const far = Math.max(g.startM, g.maxM + 1);
  const near = Math.min(g.maxM, far - 1);
  // f = 0 at `startM` (far) … 1 at `maxM` (near)
  const f = distM >= far ? 0 : distM <= near ? 1 : (far - distM) / (far - near);
  const x = g.direction === 'closer' ? f : 1 - f;
  if (x <= 0) return 0;
  const lv = g.intensity.min + (g.intensity.max - g.intensity.min) * x;
  return Math.max(g.intensity.min, Math.min(g.intensity.max, Math.round(lv / 10) * 10));
}

/** After an accepted location (and after the hunt / mission rules ran): the level towards the current target. */
export function updateGuide(config: LockationConfig, state: LockationState, fix: { lat: number; lng: number; accuracy: number }, now: Date) {
  const t = guideTarget(config, state);
  if (!t) {
    state.toy.guide = undefined;
    return;
  }
  const dist = Math.max(0, Math.min(...t.places.map((p) => haversineM(fix, p) - p.radiusM)));
  const show = t.guide.showDistance;
  state.toy.guide = {
    key: t.key,
    level: guideLevel(t.guide, dist),
    at: now.toISOString(),
    ...(show === 'metres' ? { distance: dist < 1000 ? `${Math.round(dist / 10) * 10} m` : `${(dist / 1000).toFixed(1)} km` } : show === 'band' ? { distance: distanceBand(dist) } : {}),
  };
}

/** What the guide wants on the toys right now (or nothing). */
export function guideEffect(config: LockationConfig, state: LockationState): DesiredToyEffect | undefined {
  const g = state.toy.guide;
  const t = guideTarget(config, state);
  if (!g || !t || g.key !== t.key || g.level <= 0) return undefined;
  return { source: `${GUIDE_SOURCE}:${t.key}`, label: `guide to ${t.what}`, effect: { target: t.guide.target, shape: t.guide.shape, intensity: g.level } };
}

/** For the views: "follow your toy" and the distance (if shown) – only for the current target. */
export function guideStatus(config: LockationConfig, state: LockationState): { text: string; distance?: string } | undefined {
  const t = guideTarget(config, state);
  if (!t) return undefined;
  const g = state.toy.guide?.key === t.key ? state.toy.guide : undefined;
  return {
    text: t.guide.direction === 'closer' ? `🎮 Follow your toy to ${t.what} – the closer, the stronger.` : `🎮 Find the calm spot – your toy calms down near ${t.what}.`,
    ...(g?.distance ? { distance: g.distance } : {}),
  };
}
