/**
 * F35 – the key hunt: unlocking is blocked from the lock start until the wearer has found the key – a target that
 * appears when Chaster's timer runs out (or after N hours, at a time, at a random time, or when the keyholder starts it).
 * The target is a random zone, a random point (snapped to a map place in range) or a map place; it is revealed by a
 * shrinking circle, the distance, the direction, the toy (hot / cold) or hints. Time limit with a penalty and a new
 * target, "can't reach – new target" at a cost, optional verification picture on arrival, a night window. The wearer may
 * give up (counts as failed: the `onFail` consequences; unlocking is no longer blocked).
 */
import type { LockationConfig } from './config.js';
import { describeConsequence } from './consequences.js';
import type { EvalContext, Planner } from './engine.js';
import { distanceBand, haversineM, isInside } from './geo.js';
import type { LockationState } from './state.js';
import { adjustForQuietHours, formatLocalTime, HOUR, isInQuietHours, MINUTE } from './time.js';

export type KeyHuntAction = 'start' | 'newTarget' | 'giveUp';
export class KeyHuntError extends Error {}

type Target = NonNullable<LockationState['keyHunt']['target']>;

const M_PER_DEG = 111_195;
const offset = (p: { lat: number; lng: number }, dNorthM: number, dEastM: number) => ({
  lat: p.lat + dNorthM / M_PER_DEG,
  lng: p.lng + dEastM / (M_PER_DEG * Math.cos((p.lat * Math.PI) / 180)),
});

/** Where the target is drawn around: the home zone, or the last position (falls back to home). */
function origin(config: LockationConfig, state: LockationState): { lat: number; lng: number } | undefined {
  const K = config.keyHunt;
  const home = config.zones.find((z) => z.id === K.target.homeZoneId) ?? config.zones.find((z) => !z.roles.includes('forbidden')) ?? config.zones[0];
  if (K.target.from === 'position' && state.lastAccepted) return state.lastAccepted;
  return home ?? state.lastAccepted;
}

/** Draw a target (never the previous one when there is a choice). */
export function drawKeyTarget(config: LockationConfig, state: LockationState, rng: () => number): Target | undefined {
  const K = config.keyHunt;
  const o = origin(config, state);
  const prev = state.keyHunt.target;
  const minM = K.target.minKm * 1000;
  const maxM = Math.max(K.target.maxKm * 1000, minM + 100);
  const inRing = (p: { lat: number; lng: number }) => !o || (haversineM(o, p) >= minM && haversineM(o, p) <= maxM);
  const pick = <T>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
  const places = config.rules.mission.mapPlaces.places;
  if (K.target.source === 'zones') {
    const pool = config.zones.filter((z) => !z.roles.includes('forbidden') && (!K.target.zoneIds.length || K.target.zoneIds.includes(z.id)));
    const fresh = pool.filter((z) => z.id !== prev?.zoneId);
    const z = pick(fresh.length ? fresh : pool);
    return z ? { lat: z.lat, lng: z.lng, radiusM: z.radiusM, name: z.name, zoneId: z.id } : undefined;
  }
  if (K.target.source === 'mapPlaces' || places.length) {
    const ring = places.filter((p) => inRing(p) && p.id !== prev?.placeId);
    const pool = ring.length ? ring : K.target.source === 'mapPlaces' ? places.filter((p) => p.id !== prev?.placeId) : [];
    const p = pick(pool);
    if (p) return { lat: p.lat, lng: p.lng, radiusM: K.radiusM, ...(K.target.source === 'mapPlaces' ? { name: p.name } : {}), placeId: p.id };
    if (K.target.source === 'mapPlaces') return undefined;
  }
  if (!o) return undefined;
  const d = Math.sqrt(minM * minM + rng() * (maxM * maxM - minM * minM));
  const a = rng() * 2 * Math.PI;
  const p = offset(o, d * Math.cos(a), d * Math.sin(a));
  return { lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6, radiusM: K.radiusM };
}

/** The circle shown at `now`: shrinks from `startM` to `endM`, always containing the key (its centre is offset). */
export function keyCircle(config: LockationConfig, state: LockationState, now: Date): { lat: number; lng: number; radiusM: number } | undefined {
  const K = config.keyHunt;
  const k = state.keyHunt;
  if (k.status !== 'active' || !k.target || !k.targetAt) return undefined;
  const c = K.circle;
  const f = Math.min(1, Math.max(0, (now.getTime() - Date.parse(k.targetAt)) / (c.shrinkMinutes * MINUTE)));
  const r = c.startM - (c.startM - c.endM) * f;
  const span = c.startM - c.endM || 1;
  const kk = (r - c.endM) / span; // 1 … 0: the centre moves onto the key
  const ctr = offset(k.target, (k.circleOffset?.north ?? 0) * kk, (k.circleOffset?.east ?? 0) * kk);
  return { lat: Math.round(ctr.lat * 1e5) / 1e5, lng: Math.round(ctr.lng * 1e5) / 1e5, radiusM: Math.round(r) };
}

/** When the hunt is planned to start (undefined for "timer end" and "keyholder"). */
function plannedStart(config: LockationConfig, state: LockationState, rng: () => number): Date | undefined {
  const K = config.keyHunt;
  const lockStart = Date.parse(state.startedAt);
  let at: Date | undefined;
  if (K.start.mode === 'after') at = new Date(lockStart + (K.start.afterHours ?? 24) * HOUR);
  else if (K.start.mode === 'at' && K.start.at) at = new Date(K.start.at);
  else if (K.start.mode === 'random') {
    const from = K.start.randomFromHours ?? 12;
    const to = Math.max(K.start.randomToHours ?? 48, from);
    at = new Date(lockStart + (from + rng() * (to - from)) * HOUR);
  }
  return at;
}

const night = (config: LockationConfig) => config.keyHunt.night;

function begin(config: LockationConfig, state: LockationState, ctx: EvalContext, plan: Planner, why: string) {
  const rng = ctx.rng ?? Math.random;
  const target = drawKeyTarget(config, state, rng);
  if (!target) {
    plan.event('🔑 The key hunt cannot start – no target can be drawn (add zones / map places, or a first location).');
    return;
  }
  const k = state.keyHunt;
  k.status = 'active';
  k.startedAt = ctx.now.toISOString();
  setTarget(config, state, target, ctx);
  plan.event(`🔑 The key hunt starts (${why})! Find the key to unlock.`);
  plan.notify({ audience: 'wearer', title: '🔑 Find your key', message: `The key hunt has started – the key is hidden ${revealText(config)}.${k.dueAt ? ` Find it by ${formatLocalTime(new Date(k.dueAt), config.timezone)}.` : ''}`, priority: 'high', key: `keyhunt:start:${k.startedAt}` });
  plan.notify({ audience: 'keyholder', kind: 'hunt', title: 'Lockation: key hunt started', message: `The wearer has to find the key now (${why}).`, priority: 'default', key: `keyhunt:start:${k.startedAt}` });
}

function setTarget(config: LockationConfig, state: LockationState, target: Target, ctx: EvalContext) {
  const K = config.keyHunt;
  const k = state.keyHunt;
  const rng = ctx.rng ?? Math.random;
  k.target = target;
  k.targetAt = ctx.now.toISOString();
  const span = Math.max(0, K.circle.startM - K.circle.endM) * 0.9;
  const d = span * Math.sqrt(rng());
  const a = rng() * 2 * Math.PI;
  k.circleOffset = { north: Math.round(d * Math.cos(a)), east: Math.round(d * Math.sin(a)) };
  k.dueAt = K.timeLimitMinutes ? new Date(ctx.now.getTime() + K.timeLimitMinutes * MINUTE).toISOString() : undefined;
  k.lastHint = undefined;
  state.toy.guide = undefined;
}

function revealText(config: LockationConfig): string {
  switch (config.keyHunt.reveal) {
    case 'circle':
      return 'inside a circle on the map that shrinks over time';
    case 'distance':
      return '– you see how far away it is';
    case 'direction':
      return '– you see in which direction it is';
    case 'toy':
      return '– your toy guides you (hot / cold)';
    case 'hints':
      return '– follow the hints';
  }
}

/** Cron: start the hunt when due; the time limit. */
export function evalKeyHuntTick(config: LockationConfig, state: LockationState, ctx: EvalContext, plan: Planner, lock: { selfLock: boolean; endsAt?: Date }) {
  const K = config.keyHunt;
  if (!K.enabled) return;
  const k = state.keyHunt;
  const now = ctx.now;
  const rng = ctx.rng ?? Math.random;
  if (k.status === 'waiting') {
    const mode = K.start.mode === 'keyholder' && lock.selfLock ? 'timerEnd' : K.start.mode; // no keyholder on a self-lock
    if (mode === 'keyholder') return;
    if (mode !== 'timerEnd' && !k.startAt) {
      const at = plannedStart(config, state, rng);
      if (at) k.startAt = (isInQuietHours(at, night(config), config.timezone) ? adjustForQuietHours(at, night(config), config.timezone) : at).toISOString();
    }
    const due = mode === 'timerEnd' ? lock.endsAt && now >= lock.endsAt : k.startAt && now.getTime() >= Date.parse(k.startAt);
    if (!due) return;
    if (isInQuietHours(now, night(config), config.timezone)) {
      k.startAt = adjustForQuietHours(now, night(config), config.timezone).toISOString(); // after the night
      return;
    }
    begin(config, state, ctx, plan, mode === 'timerEnd' ? "the lock's timer ran out" : 'its time has come');
    return;
  }
  if (k.status === 'active' && k.dueAt && now.getTime() >= Date.parse(k.dueAt)) {
    plan.add('keyHunt.onFail', K.onFail, 1, `:fail:${k.dueAt}`);
    k.failures += 1;
    const what = K.onFail.length ? `: ${K.onFail.map(describeConsequence).join(', ')}` : '';
    if (K.newTargetOnFail) {
      const t = drawKeyTarget(config, state, rng);
      if (t) setTarget(config, state, t, ctx);
      else k.dueAt = undefined;
      plan.event(`🔑 Not found in time${what} – the key moved to a new place.`);
    } else {
      k.dueAt = undefined;
      plan.event(`🔑 Not found in time${what} – keep searching.`);
    }
    plan.notify({ audience: 'wearer', title: '🔑 Time is up', message: K.newTargetOnFail ? 'The key moved to a new place.' : 'Keep searching for the key.', priority: 'high', key: `keyhunt:fail:${now.toISOString()}` });
  }
}

const DIRS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
function direction(from: { lat: number; lng: number }, to: { lat: number; lng: number }): string {
  const y = (to.lat - from.lat) * M_PER_DEG;
  const x = (to.lng - from.lng) * M_PER_DEG * Math.cos((from.lat * Math.PI) / 180);
  const deg = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
  return DIRS[Math.round(deg / 45) % 8]!;
}

/** An accepted location: found? Otherwise the distance / direction hint (only these are kept, never the position). */
export function evalKeyHuntFix(config: LockationConfig, state: LockationState, fix: { lat: number; lng: number; accuracy: number }, ctx: EvalContext, plan: Planner) {
  const K = config.keyHunt;
  const k = state.keyHunt;
  if (!K.enabled || k.status !== 'active' || !k.target) return;
  if (isInside(fix, k.target, 'lenient')) {
    k.status = 'found';
    k.foundAt = ctx.now.toISOString();
    k.lastHint = undefined;
    state.toy.guide = undefined;
    if (K.picture) plan.add('keyHunt.picture', [{ type: 'verification_picture' }], 1, ':found');
    plan.event(`🔑 The key is found${k.target.name ? ` at "${k.target.name}"` : ''} – the lock can be unlocked now.`);
    plan.notify({ audience: 'wearer', title: '🔑 Key found!', message: 'You found the key – you can unlock now.', priority: 'high', key: 'keyhunt:found' });
    plan.notify({ audience: 'keyholder', kind: 'hunt', title: 'Lockation: key found', message: 'The wearer found the key – unlocking is possible now.', priority: 'default', key: 'keyhunt:found' });
    return;
  }
  const dist = Math.max(0, haversineM(fix, k.target) - k.target.radiusM);
  const dm = dist < 1000 ? `${Math.round(dist / 10) * 10} m` : `${(dist / 1000).toFixed(1)} km`;
  if (K.reveal === 'distance') k.lastHint = `${dm} away`;
  else if (K.reveal === 'direction') k.lastHint = `to the ${direction(fix, k.target)}, ${distanceBand(dist)}`;
  else if (K.reveal === 'hints') k.lastHint = `${k.target.name ? `At a place called "${k.target.name}" – ` : ''}${distanceBand(dist)} away`;
}

/** Keyholder: start now (not on self-locks); wearer: can't reach – new target (at a cost), give up (counts as failed). */
export function allowedKeyHuntActions(config: LockationConfig, state: LockationState, role: 'wearer' | 'keyholder', selfLock: boolean): KeyHuntAction[] {
  const K = config.keyHunt;
  if (!K.enabled) return [];
  const out: KeyHuntAction[] = [];
  if (role === 'keyholder' && !selfLock && state.keyHunt.status === 'waiting') out.push('start');
  if (role === 'wearer' && state.keyHunt.status === 'active' && K.reroll.allowed) out.push('newTarget');
  if (role === 'wearer' && state.keyHunt.status === 'active' && K.wearerCanGiveUp) out.push('giveUp');
  return out;
}

export function applyKeyHuntAction(config: LockationConfig, state: LockationState, action: KeyHuntAction, role: 'wearer' | 'keyholder', selfLock: boolean, ctx: EvalContext, plan: Planner) {
  if (!allowedKeyHuntActions(config, state, role, selfLock).includes(action)) throw new KeyHuntError(`The ${role} cannot do that now.`);
  if (action === 'start') {
    begin(config, state, ctx, plan, 'started by the keyholder');
    return;
  }
  if (action === 'giveUp') {
    const K = config.keyHunt;
    const k = state.keyHunt;
    k.status = 'givenUp';
    k.givenUpAt = ctx.now.toISOString();
    k.failures += 1;
    k.dueAt = undefined;
    k.lastHint = undefined;
    state.toy.guide = undefined;
    const what = K.onFail.length ? `: ${K.onFail.map(describeConsequence).join(', ')}` : '';
    plan.add('keyHunt.onFail', K.onFail, 1, ':giveup');
    plan.event(`🏳 The wearer gave up the key hunt – it counts as failed${what}. Unlocking is no longer blocked by it.`);
    plan.notify({ audience: 'keyholder', kind: 'hunt', title: 'Lockation: key hunt given up', message: `The wearer gave up the key hunt (counts as failed${what ? ` – ${K.onFail.map(describeConsequence).join(', ')}` : ''}).`, priority: 'default', key: 'keyhunt:giveup' });
    return;
  }
  const t = drawKeyTarget(config, state, ctx.rng ?? Math.random);
  if (!t) throw new KeyHuntError('No new target can be drawn right now.');
  setTarget(config, state, t, ctx);
  state.keyHunt.rerolls += 1;
  plan.add('keyHunt.reroll', config.keyHunt.reroll.cost, 1, `:reroll:${ctx.now.toISOString()}`);
  plan.event("🔑 The wearer couldn't reach the key – it moved to a new place.");
  plan.notify({ audience: 'keyholder', kind: 'hunt', title: 'Lockation: key moved', message: "The wearer couldn't reach the key and asked for a new place.", priority: 'default', key: `keyhunt:reroll:${ctx.now.toISOString()}` });
}

/** The key hunt blocks unlocking until the key is found (or the wearer gave up). */
export function keyHuntBlocks(config: LockationConfig, state: LockationState): string | undefined {
  if (!config.keyHunt.enabled || state.keyHunt.status === 'found' || state.keyHunt.status === 'givenUp') return undefined;
  return state.keyHunt.status === 'active' ? 'The key has not been found yet (key hunt).' : 'The key hunt has not started yet – the key must be found before unlocking.';
}

/** Cron wake-ups: the planned start, the time limit. */
export function keyHuntDueTimes(config: LockationConfig, state: LockationState, now: Date): number[] {
  const K = config.keyHunt;
  if (!K.enabled) return [];
  const k = state.keyHunt;
  if (k.status === 'waiting') return k.startAt ? [Date.parse(k.startAt)] : K.start.mode === 'timerEnd' || K.start.mode === 'keyholder' ? [] : [now.getTime() + MINUTE];
  return k.status === 'active' && k.dueAt ? [Date.parse(k.dueAt)] : [];
}
