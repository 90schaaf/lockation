/**
 * The rule engine. Pure functions: (config, state, input, context) → result.
 * No I/O; the worker / demo backend apply the planned consequences and deliver the notices.
 */
import {
  type Checkpoint,
  type SurpriseOutcome,
  forbiddenTimings,
  type KeyholderNotifyKind,
  type LockationConfig,
  matchModeOf,
  missionTargets,
  TRAVEL_MODES,
  type TravelMode,
  type Zone,
  zonesWithRole,
  stayWindowsOf,
} from './config.js';
import { scenarioDueTimes } from './scenarios.js';
import { evalTease, teaseDueTimes, teaseEffect } from './tease.js';
import { leashEffect, updateLeash } from './leash.js';
import { guideEffect, missionTargetPlace, updateGuide } from './guide.js';
import { escalationDueTimes } from './escalation.js';
import { countInPeriod, type LimitPeriod, nextBoundary, PERIOD_TEXT, periodKey, pushCapped } from './periods.js';
import { canRequestMission, countMissionSuccess, missionGoalsDueTimes, missionsCapped, rollMissionGoals } from './mission-goals.js';
import { applyKeyHuntAction, evalKeyHuntFix, evalKeyHuntTick, type KeyHuntAction, keyHuntDueTimes } from './keyhunt.js';
import { type DesiredToyEffect, type KeptToyEffect, targetsOverlap, type ToyConsequence } from './toys.js';
import { appliesAt, type Consequence, describeConsequence, formatDuration, scaleConsequence } from './consequences.js';
import { distanceBand, haversineM, isInside, roundCoord } from './geo.js';
import {
  cloneState,
  computeDeadline,
  effectivePrivacy,
  type LockationState,
  nextHeartbeatFrom,
  type RequiredSlot,
  requiredSlots,
  syncSlots,
  type VisitState,
} from './state.js';
import { activeWindowStart, adjustForQuietHours, dayKey, formatLocalTime, isInQuietHours, MINUTE, nextWindowStart, windowInstances } from './time.js';

export interface Fix {
  lat: number;
  lng: number;
  /** Accuracy radius in metres (68 % confidence, as reported by the browser). */
  accuracy: number;
  /** Epoch ms when the device obtained the fix. */
  timestamp: number;
  /** Speed measured by the device (GPS), km/h – OwnTracks `vel`. */
  speedKmh?: number;
}

export type CheckinPurpose = 'general' | 'hunt';
export type ObservationSource = 'manual' | 'tracked';

export interface EvalContext {
  now: Date;
  sessionId: string;
  /** Unique id of this evaluation (check-in id or tick id); used for idempotency keys. */
  evalId: string;
  /** Random number generator in [0, 1). Injected for deterministic tests. */
  rng?: () => number;
  /** F35 – the lock: a self-lock? when Chaster's timer ends. */
  lock?: { selfLock: boolean; endsAt?: Date };
}

export interface PlannedConsequence {
  consequence: Consequence;
  /** Which rule produced it, e.g. `required.onMissed`. */
  source: string;
  idempotencyKey: string;
  /** The situation that triggered it (F27 "keep running": entering / leaving these zones). */
  context?: TriggerContext;
}

/** Entering (or being inside) / leaving (or being outside) these zones. */
export interface TriggerContext {
  kind: 'enter' | 'leave';
  zoneIds: string[];
}

/**
 * A push notification (ntfy) produced by an evaluation. Wearer notices are warnings; keyholder notices are filtered
 * by `config.notifications.keyholder[kind]` and combined per evaluation by the worker. Texts never contain coordinates.
 */
export interface Notice {
  audience: 'wearer' | 'keyholder';
  /** Keyholder switch the notice belongs to (keyholder notices only). */
  kind?: KeyholderNotifyKind;
  title: string;
  message: string;
  priority: 'default' | 'high';
  /** Stable key (dedupe/rate limit), e.g. `forbidden:bar:<since>:warn:0`. */
  key: string;
  zoneId?: string;
}

export type RejectReason = 'rate_limited' | 'stale_fix' | 'future_fix' | 'poor_accuracy' | 'implausible_speed' | 'out_of_order' | 'manual_disabled';

export interface CheckinRecord {
  id: string;
  at: string;
  outcome: 'accepted' | 'rejected';
  reason?: RejectReason;
  accuracy: number;
  lat?: number;
  lng?: number;
  purpose: CheckinPurpose;
  /** `tracked` = background update from OwnTracks (F14). Missing = manual check-in. */
  source?: ObservationSource;
  zones: string[];
  events: string[];
  flagged?: 'implausible_speed';
  consequences: { type: Consequence['type']; source: string; description: string; ok?: boolean; error?: string }[];
}

export interface EvalResult {
  state: LockationState;
  consequences: PlannedConsequence[];
  events: string[];
  notices: Notice[];
}

export interface CheckinResult extends EvalResult {
  record: CheckinRecord;
}

export interface TrackedInput {
  fix?: Fix;
  /** OwnTracks region transition, resolved by the caller to a zone or a hunt checkpoint. */
  transition?: { event: 'enter' | 'leave'; zoneId?: string; checkpointId?: string; at: number };
  /** The wearer sent this location manually (OwnTracks ↑, trigger "u") – completes the tracking setup. */
  manual?: boolean;
}

export interface TrackedResult extends CheckinResult {
  /** Whether this observation is worth recording in history / logs. */
  notable: boolean;
}

/** Sources whose consequences count as a penalty (keyholder "penalty applied" notification). */
const PENALTY_SOURCES = new Set([
  'travel.required.onMissed',
  'travel.forbidden.onDetected',
  'required.onMissed',
  'required.onOutside',
  'required.onOutsideDuringWindow',
  'forbidden.onEnter',
  'tracking.onHeartbeatMissed',
  'hunt.onWrong',
  'hunt.onTimeout',
  'hunt.onAbort',
  'mission.onFail',
  'surprise.onEarlyLeave',
  'antiCheat.implausible',
]);

export class Planner {
  readonly list: PlannedConsequence[] = [];
  readonly events: string[] = [];
  readonly notices: Notice[] = [];
  constructor(private readonly ctx: EvalContext) {}

  add(source: string, consequences: Consequence[], factor = 1, keySuffix = '', context?: TriggerContext) {
    for (const c of consequences) {
      const idx = this.list.length;
      this.list.push({
        consequence: scaleConsequence(c, factor),
        source,
        idempotencyKey: `${this.ctx.sessionId}:${this.ctx.evalId}${keySuffix}:${idx}`,
        ...(context ? { context } : {}),
      });
    }
  }

  /** Add with an idempotency key that is stable across retries (cron, repeated observations). */
  addStable(source: string, consequences: Consequence[], stableKey: string, context?: TriggerContext) {
    consequences.forEach((c, i) => {
      this.list.push({ consequence: c, source, idempotencyKey: `${this.ctx.sessionId}:${stableKey}:${i}`, ...(context ? { context } : {}) });
    });
  }

  event(msg: string) {
    this.events.push(msg);
  }

  notify(n: Omit<Notice, 'priority'> & { priority?: Notice['priority'] }) {
    this.notices.push({ priority: 'default', ...n });
  }

  /** Keyholder notices derived from the planned consequences (penalties, verification pictures). */
  finish(): Notice[] {
    const penalties = this.list.filter((p) => PENALTY_SOURCES.has(p.source));
    if (penalties.length) {
      this.notify({
        audience: 'keyholder',
        kind: 'penalty',
        title: 'Lockation: penalty applied',
        message: `${penalties.map((p) => describeConsequence(p.consequence)).join(', ')}.`,
        key: `penalty:${penalties[0]!.idempotencyKey}`,
      });
    }
    const vp = this.list.find((p) => p.consequence.type === 'verification_picture');
    if (vp) {
      this.notify({ audience: 'keyholder', kind: 'verification', title: 'Lockation: verification picture', message: 'A verification picture was requested from the wearer.', key: `vp:${vp.idempotencyKey}` });
    }
    return this.notices;
  }
}

const msSince = (iso: string | undefined, now: Date) => (iso ? now.getTime() - Date.parse(iso) : Infinity);
const list = (cs: Consequence[]) => (cs.length ? cs.map(describeConsequence).join(', ') : 'nothing');

function zonesById(config: LockationConfig): Map<string, Zone> {
  return new Map(config.zones.map((z) => [z.id, z]));
}

/** F8 – timestamp, accuracy and rate checks for manual check-ins. Returns a reject reason or undefined. */
export function preCheck(config: LockationConfig, state: LockationState, fix: Fix, now: Date): RejectReason | undefined {
  const ac = config.antiCheat;
  if (state.lastAccepted && msSince(state.lastAccepted.at, now) < ac.minIntervalSeconds * 1000) return 'rate_limited';
  const age = now.getTime() - fix.timestamp;
  if (age > ac.maxFixAgeSeconds * 1000) return 'stale_fix';
  if (age < -30_000) return 'future_fix';
  if (!(fix.accuracy >= 0) || fix.accuracy > ac.maxAccuracyM) return 'poor_accuracy';
  return undefined;
}

/** F14 – checks for background positions (queued positions are allowed, rate limit is not applied). */
export function preCheckTracked(config: LockationConfig, state: LockationState, fix: Fix, now: Date): RejectReason | undefined {
  if (state.lastAccepted && fix.timestamp < Date.parse(state.lastAccepted.at)) return 'out_of_order';
  const age = now.getTime() - fix.timestamp;
  if (age > config.tracking.maxDelayMinutes * MINUTE) return 'stale_fix';
  if (age < -30_000) return 'future_fix';
  if (!(fix.accuracy >= 0) || fix.accuracy > config.antiCheat.maxAccuracyM) return 'poor_accuracy';
  return undefined;
}

/** F8 – speed plausibility relative to the last accepted fix. Returns km/h (0 when not computable). */
export function impliedSpeedKmh(state: LockationState, fix: Fix): number {
  const prev = state.lastAccepted;
  if (!prev) return 0;
  const dt = Math.max(1, (fix.timestamp - Date.parse(prev.at)) / 1000);
  const d = Math.max(0, haversineM(prev, fix) - prev.accuracy - fix.accuracy);
  return (d / dt) * 3.6;
}

function newRecord(config: LockationConfig, state: LockationState, id: string, at: Date, fix: Fix | undefined, purpose: CheckinPurpose, events: string[]): CheckinRecord {
  const record: CheckinRecord = {
    id,
    at: at.toISOString(),
    outcome: 'accepted',
    accuracy: fix ? Math.round(fix.accuracy) : 0,
    purpose,
    zones: [],
    events,
    consequences: [],
  };
  if (fix && effectivePrivacy(config, state) === 'exact') {
    record.lat = fix.lat;
    record.lng = fix.lng;
  }
  return record;
}

function storeLastAccepted(config: LockationConfig, state: LockationState, fix: Fix, now: Date) {
  const exact = effectivePrivacy(config, state) === 'exact';
  const p = exact ? { lat: fix.lat, lng: fix.lng } : { lat: roundCoord(fix.lat), lng: roundCoord(fix.lng) };
  state.lastAccepted = { ...p, accuracy: Math.round(fix.accuracy), at: new Date(Math.min(fix.timestamp, now.getTime())).toISOString() };
  updateLeash(config, state, fix, now); // F31 – from the exact fix; only the level is kept
  updateGuide(config, state, fix, now); // F32
}


export function evaluateCheckin(
  config: LockationConfig,
  prevState: LockationState,
  fix: Fix,
  ctx: EvalContext,
  purpose: CheckinPurpose = 'general',
): CheckinResult {
  const state = cloneState(prevState);
  const plan = new Planner(ctx);
  const now = ctx.now;
  syncSlots(config, state, now);
  ensureRoute(config, state, ctx.rng ?? Math.random);
  state.checkinCount += 1;
  state.lastAttemptAt = now.toISOString();
  const record = newRecord(config, state, ctx.evalId, now, fix, purpose, plan.events);

  const reject = (reason: RejectReason, message: string): CheckinResult => {
    record.outcome = 'rejected';
    record.reason = reason;
    plan.event(message);
    finalizeRecord(record, plan.list);
    return { state, consequences: plan.list, events: plan.events, notices: plan.finish(), record };
  };

  const pre = preCheck(config, state, fix, now);
  if (pre === 'rate_limited') return reject(pre, `Too many check-ins – wait ${config.antiCheat.minIntervalSeconds}s between check-ins.`);
  if (pre === 'stale_fix') return reject(pre, 'The GPS position is outdated. Please try again.');
  if (pre === 'future_fix') return reject(pre, 'The GPS timestamp is in the future. Check your device clock.');
  if (pre === 'poor_accuracy') {
    return reject(pre, `GPS accuracy too low (±${Math.round(fix.accuracy)} m, needs ±${config.antiCheat.maxAccuracyM} m). Go outside or wait a moment.`);
  }

  // Speed plausibility
  let countDistance = true;
  const speed = impliedSpeedKmh(state, fix);
  if (speed > config.antiCheat.maxSpeedKmh) {
    record.flagged = 'implausible_speed';
    const mode = config.antiCheat.onImplausible;
    const msg = `Implausible movement detected (~${Math.round(speed)} km/h since last check-in).`;
    if (mode === 'reject') return reject('implausible_speed', msg);
    if (mode === 'reject_and_penalize') {
      plan.add('antiCheat.implausible', config.antiCheat.implausibleConsequences);
      return reject('implausible_speed', msg);
    }
    plan.event(`${msg} A verification picture is requested.`);
    plan.add('antiCheat.implausible', [{ type: 'verification_picture' }]);
    countDistance = false;
  }

  // ---- accepted ----
  state.acceptedCount += 1;
  runRules(config, state, fix, now, ctx, plan, record, { source: 'manual', purpose, countDistance });

  // Verification picture (F8) – manual check-ins only
  const vp = config.antiCheat.verificationPicture;
  const rng = ctx.rng ?? Math.random;
  const alreadyRequested = plan.list.some((p) => p.consequence.type === 'verification_picture');
  if (!alreadyRequested && (vp === 'always' || (vp === 'random' && rng() < config.antiCheat.verificationProbability))) {
    plan.event('A verification picture was requested for this check-in.');
    plan.add('antiCheat.verification', [{ type: 'verification_picture' }]);
  }

  if (!plan.events.length) plan.event(record.zones.length ? `Checked in at ${record.zones.join(', ')}.` : 'Checked in (no zone).');
  storeLastAccepted(config, state, fix, now);
  releaseFreezeHold(config, state, now, plan);
  trackFreeze(state, plan.list, now);
  finalizeRecord(record, plan.list);
  return { state, consequences: plan.list, events: plan.events, notices: plan.finish(), record };
}

/** F14 – evaluate a background observation (OwnTracks location or transition). */
export function evaluateTracked(config: LockationConfig, prevState: LockationState, input: TrackedInput, ctx: EvalContext): TrackedResult {
  const state = cloneState(prevState);
  const plan = new Planner(ctx);
  const now = ctx.now;
  syncSlots(config, state, now);
  ensureRoute(config, state, ctx.rng ?? Math.random);
  const fix = input.fix;
  const at = new Date(Math.min(fix?.timestamp ?? input.transition?.at ?? now.getTime(), now.getTime()));

  // Every authenticated message proves the device is alive (heartbeat).
  const verified = !!state.tracking.verifiedAt && (!state.tracking.pairedAt || state.tracking.verifiedAt >= state.tracking.pairedAt);
  state.tracking.lastSeenAt = now.toISOString();
  state.tracking.trackedCount += 1;
  if (config.tracking.enabled) {
    state.tracking.nextHeartbeat = nextHeartbeatFrom(config, now).toISOString();
    if (!verified && input.manual) {
      state.tracking.verifiedAt = now.toISOString();
      plan.event('Background tracking set up – first location sent manually from OwnTracks.');
      plan.notify({ audience: 'keyholder', kind: 'tracking', title: 'Lockation: tracking connected', message: 'The wearer completed the background tracking setup.', key: `tracking:connected:${state.tracking.pairedAt ?? ''}` });
    }
  }

  const record = newRecord(config, state, ctx.evalId, at, fix, 'general', plan.events);
  record.source = 'tracked';
  const presenceBefore = Object.keys(state.presence).sort().join(',');
  const huntBefore = `${state.hunt.index}:${state.hunt.status}`;

  const reject = (reason: RejectReason, message: string): TrackedResult => {
    record.outcome = 'rejected';
    record.reason = reason;
    plan.event(message);
    finalizeRecord(record, plan.list);
    return { state, consequences: plan.list, events: plan.events, notices: plan.finish(), record, notable: plan.notices.length > 0 };
  };

  if (fix) {
    const pre = preCheckTracked(config, state, fix, now);
    if (pre) return reject(pre, `Background update ignored (${pre.replace(/_/g, ' ')}).`);
    const speed = impliedSpeedKmh(state, fix);
    if (speed > config.antiCheat.maxSpeedKmh) {
      record.flagged = 'implausible_speed';
      return reject('implausible_speed', `Background update ignored – implausible movement (~${Math.round(speed)} km/h).`);
    }
  } else if (now.getTime() - at.getTime() > config.tracking.maxDelayMinutes * MINUTE) {
    return reject('stale_fix', 'Background update ignored (stale fix).');
  }

  const t = input.transition;
  const forced = t?.zoneId ? { event: t.event, zoneId: t.zoneId } : undefined;
  const forcedCheckpoint = t?.checkpointId && t.event === 'enter' ? t.checkpointId : undefined;
  const ro: RuleOpts = { source: 'tracked', purpose: 'general', countDistance: true, forced, forcedCheckpoint };
  runRules(config, state, fix, at, ctx, plan, record, ro);
  evalTravelRules(config, state, now, plan);
  if (fix) storeLastAccepted(config, state, fix, now);

  const presenceAfter = Object.keys(state.presence).sort().join(',');
  const notable = !!ro.travelSwitched || plan.list.length > 0 || plan.notices.length > 0 || presenceAfter !== presenceBefore || huntBefore !== `${state.hunt.index}:${state.hunt.status}`;
  if (presenceAfter !== presenceBefore) {
    const names = zonesById(config);
    const was = new Set(presenceBefore ? presenceBefore.split(',') : []);
    const is = new Set(presenceAfter ? presenceAfter.split(',') : []);
    for (const id of is) if (!was.has(id)) plan.event(`Entered "${names.get(id)?.name ?? id}".`);
    for (const id of was) if (!is.has(id)) plan.event(`Left "${names.get(id)?.name ?? id}".`);
  }
  releaseFreezeHold(config, state, now, plan);
  if (!plan.events.length) plan.event(record.zones.length ? `Background update: in ${record.zones.join(', ')}.` : 'Background update.');

  trackFreeze(state, plan.list, now);
  finalizeRecord(record, plan.list);
  return { state, consequences: plan.list, events: plan.events, notices: plan.finish(), record, notable };
}

interface RuleOpts {
  source: ObservationSource;
  purpose: CheckinPurpose;
  countDistance: boolean;
  /** Out: the travel mode switched to / from vehicle (makes the location notable). */
  travelSwitched?: boolean;
  forced?: { event: 'enter' | 'leave'; zoneId: string };
  forcedCheckpoint?: string;
}

interface LeftZone {
  id: string;
  since: string;
  /** End of the stay (leave transition time or last observation inside). */
  end: number;
  durationMs: number;
}

/** Evaluate all location rules for an accepted observation at time `at`. */
function runRules(config: LockationConfig, state: LockationState, fix: Fix | undefined, at: Date, ctx: EvalContext, plan: Planner, record: CheckinRecord, o: RuleOpts) {
  const rctx: EvalContext = { ...ctx, now: at };
  const zones = zonesById(config);
  const inside = new Set(fix ? config.zones.filter((z) => isInside(fix, z, matchModeOf(config, z))).map((z) => z.id) : []);
  if (o.forced?.event === 'enter') inside.add(o.forced.zoneId);
  if (o.forced?.event === 'leave') inside.delete(o.forced.zoneId);
  record.zones = config.zones.filter((z) => inside.has(z.id)).map((z) => z.name);

  const presentBefore = new Set(Object.keys(state.presence));
  const left = updatePresence(config, state, fix, inside, at, o.forced);
  const entered = Object.keys(state.presence).filter((id) => !presentBefore.has(id));
  evalZoneActions(config, state, entered, left, rctx, plan);
  evalSurprise(config, state, entered, left, rctx, plan);

  evalHunt(config, state, fix, rctx, plan, o.source === 'manual' ? o.purpose : 'general', o.forcedCheckpoint);
  evalRequired(config, state, inside, rctx, plan, o.source);
  if (fix || o.forced) evalStayWindows(config, state, inside, rctx, plan);
  evalStayInside(config, state, ctx.now, plan);
  evalForbidden(config, state, inside, left, zones, rctx, plan, o.source, ctx.now);
  evalReward(config, state, inside, left, zones, rctx, plan, o.source);
  evalMission(config, state, inside, fix, rctx, plan);
  if (fix) evalKeyHuntFix(config, state, fix, rctx, plan); // F35
  if (fix && o.countDistance && o.source === 'tracked') o.travelSwitched = evalTravelMotion(config, state, fix, at, plan);
}

/**
 * F14 – presence with hysteresis. Entering needs `inside`; leaving needs the position to be
 * clearly outside (distance − accuracy > radius) or an explicit leave transition.
 */
function updatePresence(config: LockationConfig, state: LockationState, fix: Fix | undefined, inside: Set<string>, at: Date, forced?: RuleOpts['forced']): LeftZone[] {
  const atIso = at.toISOString();
  for (const id of inside) {
    const p = state.presence[id];
    if (p) p.lastSeen = atIso;
    else state.presence[id] = { since: atIso, lastSeen: atIso };
  }
  const left: LeftZone[] = [];
  for (const [id, p] of Object.entries(state.presence)) {
    if (inside.has(id)) continue;
    const zone = config.zones.find((z) => z.id === id);
    const forcedLeave = forced?.event === 'leave' && forced.zoneId === id;
    let out: boolean;
    if (!zone || forcedLeave) out = true;
    else if (!fix) out = false;
    else out = haversineM(fix, zone) - fix.accuracy > zone.radiusM;
    if (!out) continue;
    // A transition tells us the exact leave time; otherwise only the last observation inside is certain.
    const end = forcedLeave ? at.getTime() : Date.parse(p.lastSeen);
    left.push({ id, since: p.since, end, durationMs: Math.max(0, end - Date.parse(p.since)) });
    delete state.presence[id];
  }
  return left;
}

function finalizeRecord(record: CheckinRecord, list: PlannedConsequence[]) {
  record.consequences = list.map((p) => ({
    type: p.consequence.type,
    source: p.source,
    description: describeConsequence(p.consequence),
  }));
}

// ---------- zone actions (enter / leave) ----------
function evalZoneActions(config: LockationConfig, state: LockationState, entered: string[], left: LeftZone[], ctx: EvalContext, plan: Planner) {
  for (const z of config.zones) {
    const a = z.actions;
    if (!a.onEnter.length && !a.onLeave.length) continue;
    const mark = (state.zoneActions[z.id] ??= {});
    const cooldown = a.cooldownMinutes * MINUTE;
    if (a.onEnter.length && entered.includes(z.id) && msSince(mark.lastEnter, ctx.now) >= cooldown) {
      mark.lastEnter = ctx.now.toISOString();
      plan.addStable('zone.onEnter', a.onEnter, `zone-enter:${z.id}:${state.presence[z.id]?.since ?? ctx.now.toISOString()}`, { kind: 'enter', zoneIds: [z.id] });
      plan.event(`Entered "${z.name}": ${list(a.onEnter)}.`);
    }
    const l = left.find((x) => x.id === z.id);
    if (a.onLeave.length && l && l.durationMs >= a.minStayMinutes * MINUTE && msSince(mark.lastLeave, ctx.now) >= cooldown) {
      mark.lastLeave = ctx.now.toISOString();
      plan.addStable('zone.onLeave', a.onLeave, `zone-leave:${z.id}:${l.since}`, { kind: 'leave', zoneIds: [z.id] });
      plan.event(`Left "${z.name}" after ${Math.round(l.durationMs / MINUTE)} min: ${list(a.onLeave)}.`);
    }
  }
}

// ---------- F6 hunt ----------

/**
 * The checkpoints of this hunt in hunt order: the drawn random route, or all checkpoints. Before a random route is drawn
 * the hunt has no checkpoints yet.
 */
export function huntRoute(config: LockationConfig, state: LockationState): Checkpoint[] {
  const h = config.rules.hunt;
  if (!h.random.enabled) return h.checkpoints;
  if (!state.hunt.route) return [];
  const byId = new Map(h.checkpoints.map((c) => [c.id, c]));
  return state.hunt.route.map((id) => byId.get(id)).filter((c): c is Checkpoint => !!c);
}

/** Number of checkpoints the hunt will have (random route: drawn length, or the range before the draw). */
export function huntTotal(config: LockationConfig, state: LockationState): number {
  const h = config.rules.hunt;
  return h.random.enabled && !state.hunt.route ? h.random.max : huntRoute(config, state).length;
}

/** Draw the random route once the hunt is running (uses the evaluation's random generator). */
function ensureRoute(config: LockationConfig, state: LockationState, rng: () => number) {
  const h = config.rules.hunt;
  if (!h.enabled || !h.random.enabled || state.hunt.route || !['active', 'paused'].includes(state.hunt.status)) return;
  const pool = [...h.checkpoints];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  const min = Math.min(h.random.min, pool.length);
  const max = Math.min(Math.max(h.random.max, min), pool.length);
  const n = min + Math.floor(rng() * (max - min + 1));
  state.hunt.route = pool.slice(0, n).map((c) => c.id);
}

/** Checkpoints the wearer may see (and that may be synced to OwnTracks), with their status. */
export function visibleCheckpoints(config: LockationConfig, state: LockationState): { cp: Checkpoint; index: number; status: 'found' | 'current' | 'open' | 'upcoming' }[] {
  const h = config.rules.hunt;
  if (!h.enabled) return [];
  if (state.hunt.status === 'not_started') return [];
  const found = new Set(state.hunt.found);
  const all = huntRoute(config, state).map((cp, index) => {
    let status: 'found' | 'current' | 'open' | 'upcoming';
    if (h.order === 'any') status = found.has(cp.id) ? 'found' : 'open';
    else status = index < state.hunt.index ? 'found' : index === state.hunt.index ? 'current' : 'upcoming';
    return { cp, index, status };
  });
  if (h.reveal === 'all') return all;
  if (state.hunt.status !== 'active') return [];
  if (h.order === 'any') return all.filter((c) => c.status === 'open');
  return all.filter((c) => c.status === 'current');
}

function evalHunt(config: LockationConfig, state: LockationState, fix: Fix | undefined, ctx: EvalContext, plan: Planner, purpose: CheckinPurpose, forcedCheckpoint?: string) {
  const hunt = config.rules.hunt;
  if (!hunt.enabled || state.hunt.status !== 'active') return;
  const isIn = (cp: Checkpoint) => cp.id === forcedCheckpoint || (!!fix && isInside(fix, cp, matchModeOf(config, cp)));
  const route = huntRoute(config, state);
  const total = route.length;
  if (!total) return;
  const complete = () => {
    state.hunt.status = 'completed';
    plan.event(`Scavenger hunt completed – all ${total} checkpoints found!`);
    plan.add('hunt.onComplete', hunt.onComplete);
    plan.notify({ audience: 'keyholder', kind: 'hunt', title: 'Lockation: hunt completed', message: `All ${total} checkpoints found.`, key: 'hunt:completed' });
  };
  const found = (cp: Checkpoint, n: number) => {
    plan.add('hunt.onCheckpoint', hunt.onCheckpoint, 1, `:cp:${cp.id}`);
    plan.notify({ audience: 'keyholder', kind: 'hunt', title: 'Lockation: checkpoint found', message: `Checkpoint ${n}/${total} "${cp.name}" found.`, key: `hunt:${cp.id}` });
  };

  if (hunt.order === 'any') {
    const done = new Set(state.hunt.found);
    const hits = route.filter((cp) => !done.has(cp.id) && isIn(cp));
    for (const cp of hits) {
      state.hunt.found.push(cp.id);
      found(cp, state.hunt.found.length);
    }
    state.hunt.index = state.hunt.found.length;
    if (hits.length) {
      state.hunt.lastDistanceBand = undefined;
      if (state.hunt.found.length >= total) complete();
      else plan.event(`Checkpoint${hits.length > 1 ? 's' : ''} ${hits.map((c) => `"${c.name}"`).join(', ')} found (${state.hunt.found.length}/${total}).`);
      return;
    }
  } else {
    const target = route[state.hunt.index];
    if (!target) return;
    if (isIn(target)) {
      state.hunt.index += 1;
      state.hunt.lastDistanceBand = undefined;
      found(target, state.hunt.index);
      if (state.hunt.index >= total) complete();
      else plan.event(`Checkpoint ${state.hunt.index}/${total} found! Next hint unlocked.`);
      return;
    }
  }

  // Wrong guesses: only an explicit manual hunt guess, never with all targets visible.
  if (purpose !== 'hunt' || hunt.reveal === 'all' || !fix) return;
  const open = hunt.order === 'any' ? route.filter((c) => !state.hunt.found.includes(c.id)) : [route[state.hunt.index]!];
  const nearest = Math.min(...open.map((c) => haversineM(fix, c)));
  const band = distanceBand(nearest);
  state.hunt.lastDistanceBand = band;
  const coolingDown = msSince(state.hunt.lastWrongAt, ctx.now) < hunt.wrongCooldownMinutes * MINUTE;
  if (!coolingDown) {
    state.hunt.lastWrongAt = ctx.now.toISOString();
    plan.add('hunt.onWrong', hunt.onWrong);
    plan.event(hunt.reveal === 'hint' || hunt.reveal === 'toy' ? 'Wrong place for the next checkpoint.' : `Wrong place – the checkpoint is ${band} away.`);
  } else {
    plan.event(hunt.reveal === 'hint' || hunt.reveal === 'toy' ? 'Still not the right place.' : `Still not there – ${band} away.`);
  }
}

// ---------- F2 required ----------

function slotValid(slot: RequiredSlot, inside: Set<string>): boolean {
  return slot.zoneIds.some((id) => inside.has(id));
}

function evalRequired(config: LockationConfig, state: LockationState, inside: Set<string>, ctx: EvalContext, plan: Planner, source: ObservationSource) {
  const r = config.rules.required;
  if (!r.enabled) return;
  const slots = requiredSlots(config);
  if (!slots.length) return;
  // ✋ Only manual check-ins count – background locations never meet a check-in deadline.
  if (source !== 'manual') return;
  const done: string[] = [];
  for (const slot of slots) {
    const s = state.required.slots[slot.key];
    if (!s || !slotValid(slot, inside)) continue;
    s.lastValidAt = ctx.now.toISOString();
    s.nextDeadline = computeDeadline(config, ctx.now, slot).toISOString();
    s.missedSinceValid = undefined;
    plan.add('required.onSuccess', slot.onSuccess, 1, `:req:${slot.key}`);
    done.push(slot.name);
  }
  if (done.length) {
    plan.event(`Required check-in done (${done.join(', ')}).`);
    plan.notify({ audience: 'keyholder', kind: 'requiredDone', title: 'Lockation: check-in done', message: `Required check-in done (${done.join(', ')}).`, key: `required:done:${ctx.evalId}` });
  }
  if (!slots.some((s) => slotValid(s, inside))) {
    plan.add('required.onOutside', r.onOutside, 1, '', { kind: 'leave', zoneIds: slots.flatMap((s) => s.zoneIds) });
    plan.event(`Checked in outside the check-in zones (${slots.map((s) => s.name).join(', ')}).`);
  }
}

/** Former curfew: during an active "must stay inside" window, being outside all such zones is penalised (cooldown). */
function evalStayWindows(config: LockationConfig, state: LockationState, inside: Set<string>, ctx: EvalContext, plan: Planner) {
  const r = config.rules.required;
  if (!r.enabled) return;
  // A window counts once its time to arrive is over (zone value, else the global one).
  const active = zonesWithRole(config, 'required').filter((z) => {
    const windows = stayWindowsOf(config, z);
    const start = windows.length ? activeWindowStart(windows, ctx.now, config.timezone) : undefined;
    return !!start && ctx.now.getTime() >= start.getTime() + (z.required.arriveWithinMinutes ?? r.arriveWithinMinutes ?? 0) * MINUTE;
  });
  if (!active.length) return;
  // Hysteresis: a zone the wearer is still "present" in counts as inside.
  if (active.some((z) => inside.has(z.id) || state.presence[z.id])) return;
  if (msSince(state.required.windowLastTriggered, ctx.now) < r.windowCooldownMinutes * MINUTE) return;
  state.required.windowLastTriggered = ctx.now.toISOString();
  plan.add('required.onOutsideDuringWindow', [...r.onOutsideDuringWindow, ...active.flatMap((z) => z.required.onOutsideDuringWindow)], 1, ':window', { kind: 'leave', zoneIds: active.map((z) => z.id) });
  plan.event(`Outside ${active.map((z) => `"${z.name}"`).join(' / ')} during a "must stay inside" window!`);
}

/** When a zone's "inside N minutes during the window" consequence is due (undefined = not now / already given). */
function stayInsideDue(config: LockationConfig, state: LockationState, z: Zone, now: Date): { at: number; start: Date; minutes: number; consequences: Consequence[] } | undefined {
  const r = config.rules.required;
  if (!r.enabled) return undefined;
  const windows = stayWindowsOf(config, z);
  const consequences = [...r.onInsideDuringWindow, ...z.required.onInsideDuringWindow];
  const p = state.presence[z.id];
  if (!windows.length || !consequences.length || !p) return undefined;
  const start = activeWindowStart(windows, now, config.timezone);
  if (!start || state.required.windowInside[z.id] === start.toISOString()) return undefined;
  const minutes = z.required.insideMinutes ?? r.insideMinutes;
  // counted from arriving (or the window start, if already inside); leaving resets it
  return { at: Math.max(Date.parse(p.since), start.getTime()) + minutes * MINUTE, start, minutes, consequences };
}

/** 📡 Stayed inside N minutes during a stay window → its consequence (e.g. unfreeze), once per window and zone. */
function evalStayInside(config: LockationConfig, state: LockationState, now: Date, plan: Planner) {
  for (const z of zonesWithRole(config, 'required')) {
    const due = stayInsideDue(config, state, z, now);
    if (!due || now.getTime() < due.at) continue;
    state.required.windowInside[z.id] = due.start.toISOString();
    plan.addStable('required.onInsideDuringWindow', due.consequences, `inside:${z.id}:${due.start.toISOString()}`);
    const what = due.minutes ? `${due.minutes} min inside "${z.name}"` : `Arrived in "${z.name}"`;
    plan.event(`${what} during its stay-inside window.`);
    plan.notify({ audience: 'keyholder', kind: 'requiredDone', title: 'Lockation: stayed inside', message: `${what} during its stay-inside window.`, key: `required:inside:${z.id}:${due.start.toISOString()}` });
  }
}

// ---------- F3 forbidden (escalation timeline) ----------

const FORBIDDEN_MAX_STEPS = 24;

function forbiddenWindowStart(config: LockationConfig, z: Zone, at: Date): Date | undefined | 'always' {
  if (!z.forbidden.windows.length) return 'always';
  return activeWindowStart(z.forbidden.windows, at, config.timezone);
}

function penaltyDue(visit: VisitState, n: number, firstPenalty: number, repeatEvery: number): number {
  return Date.parse(visit.since) + (firstPenalty + (n - 1) * repeatEvery) * MINUTE;
}

/**
 * Apply all penalties of a visit that are due up to `upTo`, and the warning of the current step if it is due and the
 * next penalty is still ahead. Warnings are only sent when `upTo` is the real "now" (`allowWarn`).
 */
function advanceVisit(config: LockationConfig, z: Zone, visit: VisitState, upTo: number, plan: Planner, allowWarn: boolean) {
  const T = forbiddenTimings(config, z);
  const rule = config.rules.forbidden;
  let steps = 0;
  while (steps < FORBIDDEN_MAX_STEPS) {
    const n = visit.penalties + 1;
    const due = penaltyDue(visit, n, T.firstPenalty, T.repeatEvery);
    if (due > upTo) break;
    const consequences = [...rule.onEnter, ...z.forbidden.onEnter].filter((c) => appliesAt(c, n));
    plan.addStable('forbidden.onEnter', consequences, `forbidden:${z.id}:${visit.since}:${n}`, { kind: 'enter', zoneIds: [z.id] });
    const mins = Math.round((due - Date.parse(visit.since)) / MINUTE);
    plan.event(`Inside forbidden zone "${z.name}" for ${mins} min – penalty ${n}${consequences.length ? `: ${list(consequences)}` : ''}.`);
    if (n === 1 && T.firstWarning === null) {
      plan.notify({ audience: 'keyholder', kind: 'forbiddenEntered', title: 'Lockation: forbidden zone', message: `The wearer is in the forbidden zone "${z.name}".`, key: `forbidden:${z.id}:${visit.since}:entered`, zoneId: z.id });
    }
    visit.penalties = n;
    visit.lastPenaltyAt = new Date(due).toISOString();
    steps += 1;
  }
  if (!allowWarn) return;
  const step = visit.penalties;
  if (visit.warnedStep >= step) return;
  const offset = step === 0 ? T.firstWarning : T.repeatWarning;
  if (offset === null) return;
  const base = step === 0 ? Date.parse(visit.since) : Date.parse(visit.lastPenaltyAt!);
  const warnAt = base + offset * MINUTE;
  const next = penaltyDue(visit, step + 1, T.firstPenalty, T.repeatEvery);
  if (upTo < warnAt || upTo >= next) return;
  visit.warnedStep = step;
  const left = Math.max(1, Math.round((next - upTo) / MINUTE));
  const consequences = [...rule.onEnter, ...z.forbidden.onEnter].filter((c) => appliesAt(c, step + 1));
  const what = consequences.length ? list(consequences) : 'a penalty';
  plan.notify({
    audience: 'wearer',
    title: step === 0 ? `Forbidden zone "${z.name}"` : `Still inside "${z.name}"`,
    message: step === 0 ? `You are in the forbidden zone "${z.name}" – leave within ${left} min or: ${what}.` : `Still inside "${z.name}" – next penalty in ${left} min: ${what}.`,
    priority: 'high',
    key: `forbidden:${z.id}:${visit.since}:warn:${step}`,
    zoneId: z.id,
  });
  plan.event(step === 0 ? `Warning: inside forbidden zone "${z.name}" – penalty in ${left} min.` : `Warning: still inside "${z.name}" – next penalty in ${left} min.`);
  if (step === 0) {
    plan.notify({ audience: 'keyholder', kind: 'forbiddenEntered', title: 'Lockation: forbidden zone', message: `The wearer entered the forbidden zone "${z.name}".`, key: `forbidden:${z.id}:${visit.since}:entered`, zoneId: z.id });
  }
}

function evalForbidden(config: LockationConfig, state: LockationState, inside: Set<string>, left: LeftZone[], zones: Map<string, Zone>, ctx: EvalContext, plan: Planner, source: ObservationSource, realNow: Date) {
  const f = config.rules.forbidden;
  if (!f.enabled) return;
  const at = ctx.now.getTime();
  for (const z of zonesWithRole(config, 'forbidden')) {
    const T = forbiddenTimings(config, z);
    const ws = forbiddenWindowStart(config, z, ctx.now);
    let visit = state.forbidden.visits[z.id];
    if (ws === undefined) {
      // Not forbidden right now (outside its windows): an ongoing visit ends without further penalties.
      if (visit) delete state.forbidden.visits[z.id];
      continue;
    }
    const windowStart = ws === 'always' ? undefined : ws.getTime();

    // Forbidden zones always run with background tracking (validated): escalation timeline based on presence.
    const p = state.presence[z.id];
    const l = left.find((x) => x.id === z.id);
    if (p) {
      if (visit?.leftAt && at - Date.parse(visit.leftAt) >= T.repeatEvery * MINUTE) visit = undefined; // long gone → new visit
      if (!visit) {
        let since = Date.parse(p.since);
        if (windowStart !== undefined) since = Math.max(since, windowStart);
        visit = state.forbidden.visits[z.id] = { since: new Date(since).toISOString(), lastInside: ctx.now.toISOString(), penalties: 0, warnedStep: -1 };
      }
      visit.leftAt = undefined;
      visit.lastInside = ctx.now.toISOString();
      advanceVisit(config, z, visit, at, plan, at >= realNow.getTime() - MINUTE);
    } else if (visit && !visit.leftAt) {
      const end = l ? l.end : Date.parse(visit.lastInside);
      advanceVisit(config, z, visit, end, plan, false);
      visit.leftAt = new Date(end).toISOString();
      plan.event(`Left forbidden zone "${z.name}"${visit.penalties ? ` after ${visit.penalties} penalt${visit.penalties === 1 ? 'y' : 'ies'}` : ''}.`);
    }
    if (visit?.leftAt && at - Date.parse(visit.leftAt) >= T.repeatEvery * MINUTE) delete state.forbidden.visits[z.id];
  }
  void zones;
}

/** Cron part of the forbidden timeline: keep escalating while the wearer is (still believed to be) inside. */
function tickForbidden(config: LockationConfig, state: LockationState, now: Date, plan: Planner) {
  if (!config.rules.forbidden.enabled || !config.tracking.enabled) return;
  const fresh = config.tracking.heartbeatMinutes * MINUTE;
  for (const z of zonesWithRole(config, 'forbidden')) {
    const visit = state.forbidden.visits[z.id];
    if (!visit) continue;
    const T = forbiddenTimings(config, z);
    if (visit.leftAt) {
      if (now.getTime() - Date.parse(visit.leftAt) >= T.repeatEvery * MINUTE) delete state.forbidden.visits[z.id];
      continue;
    }
    if (forbiddenWindowStart(config, z, now) === undefined) {
      delete state.forbidden.visits[z.id];
      continue;
    }
    const p = state.presence[z.id];
    if (!p) continue;
    // "Still inside" is assumed only while the last location inside is fresh; afterwards the missing-signal rule applies.
    const limit = Math.min(now.getTime(), Date.parse(p.lastSeen) + fresh);
    advanceVisit(config, z, visit, limit, plan, limit === now.getTime());
  }
}

// ---------- F4 reward ----------
function evalReward(config: LockationConfig, state: LockationState, inside: Set<string>, left: LeftZone[], zones: Map<string, Zone>, ctx: EvalContext, plan: Planner, source: ObservationSource) {
  const r = config.rules.reward;
  if (!r.enabled) return;
  const tz = config.timezone;
  const lockStart = new Date(state.startedAt);
  for (const z of zonesWithRole(config, 'reward')) {
    const id = z.id;
    const name = z.name;
    const dwell = (z.reward.dwellMinutes ?? r.dwellMinutes) * MINUTE;
    const cooldown = (z.reward.cooldownMinutes ?? r.cooldownMinutes) * MINUTE;
    const p = state.presence[id];
    const l = left.find((x) => x.id === id);
    const isIn = inside.has(id) && !!p;
    if (!isIn && !(l && dwell > 0)) continue;
    const since = isIn ? p!.since : l!.since;
    const duration = isIn ? ctx.now.getTime() - Date.parse(p!.since) : l!.durationMs;
    if (dwell > 0) {
      if (state.reward.lastTriggered[id] && state.reward.lastTriggered[id]! >= since) continue; // already rewarded this visit
      if (duration < dwell) {
        if (isIn && source === 'manual') plan.event(`Reward zone "${name}": stay ${Math.ceil((dwell - duration) / MINUTE)} more min to earn the reward.`);
        continue;
      }
    }
    const overall = countInPeriod(state.reward.times, r.atMost.per, ctx.now, tz, lockStart) >= r.atMost.count;
    const zoneCap = z.reward.atMost;
    const zoneFull = !!zoneCap && countInPeriod(state.reward.timesByZone[id] ?? [], zoneCap.per, ctx.now, tz, lockStart) >= zoneCap.count;
    if (overall || zoneFull) {
      const l = overall ? r.atMost : zoneCap!;
      if (source === 'manual') plan.event(`Reward zone "${name}": limit of ${l.count} ${PERIOD_TEXT[l.per].per} reached.`);
      continue;
    }
    if (msSince(state.reward.lastTriggered[id], ctx.now) < cooldown) {
      if (source === 'manual') plan.event(`Reward zone "${name}": still cooling down.`);
      continue;
    }
    state.reward.lastTriggered[id] = ctx.now.toISOString();
    pushCapped(state.reward.times, ctx.now.toISOString());
    pushCapped((state.reward.timesByZone[id] ??= []), ctx.now.toISOString(), 200);
    const consequences = [...r.onEnter, ...z.reward.onEnter];
    plan.add('reward.onEnter', consequences, 1, `:r:${id}`, { kind: 'enter', zoneIds: [id] });
    plan.event(`Reward zone "${name}" reached!`);
    plan.notify({ audience: 'keyholder', kind: 'reward', title: 'Lockation: reward earned', message: `Reward zone "${name}": ${list(consequences)}.`, key: `reward:${id}:${ctx.now.toISOString()}`, zoneId: id });
  }
  void zones;
}

// ---------- F5 travel ----------
/** Start of the current rule set: the active scenario's start (F28), otherwise the lock start. */
export function rulesStart(state: LockationState): number {
  return Date.parse(state.scenario.since ?? state.startedAt);
}

// ---------- F5 travel: on foot / by vehicle ----------

/** Locations worse than this are ignored for travel. */
export const TRAVEL_MAX_ACCURACY_M = 50;
/**
 * A location counts only once it is at least this far from the last counted point – or both accuracy radii doubled
 * (the reported accuracy is a 68 % radius; doubled ≈ 95 %), whichever is more.
 */
export const TRAVEL_MIN_STEP_M = 50;
/** An older last counted point cannot verify the stretch (bus?) – it is not counted. */
export const TRAVEL_MAX_GAP_MINUTES = 15;
/** Two fast locations in a row at least this far from the last counted point confirm a vehicle (an outlier never does). */
export const VEHICLE_CONFIRM_M = 200;
/** Slower counted stretches are drift. */
export const FOOT_MIN_KMH = 1;

const MODE_TEXT: Record<TravelMode, { icon: string; on: string }> = { foot: { icon: '🚶', on: 'on foot' }, vehicle: { icon: '🚗', on: 'by vehicle' } };

const KM_PERIODS = ['hour', 'day', 'week'] as const;

/** Kilometres of a mode in the current period (lock = total). */
function kmIn(state: LockationState, mode: TravelMode, per: LimitPeriod): number {
  const ms = state.travel[mode];
  return per === 'lock' ? ms.totalKm : ms[per].km;
}

/**
 * New hour / day / week: the finished full period of the required distance is checked (missed → consequences, scaled
 * per missing km); then the counters start again.
 */
function rollTravelPeriods(config: LockationConfig, state: LockationState, at: Date, plan?: Planner) {
  const tz = config.timezone;
  for (const m of TRAVEL_MODES) {
    const ms = state.travel[m];
    const r = config.rules.travel[m].required;
    for (const per of KM_PERIODS) {
      const key = periodKey(per, at, tz);
      const p = ms[per];
      if (p.key === key) continue;
      if (plan && p.key && p.full && config.rules.travel.enabled && r.enabled && r.per === per) {
        const missing = r.km - p.km;
        const what = `${r.km} km ${MODE_TEXT[m].on}`;
        if (missing > 1e-9) {
          const factor = r.perMissingKm ? Math.ceil(missing - 1e-9) : 1;
          const cons = r.onMissed.map((c) => scaleConsequence(c, factor));
          plan.addStable('travel.required.onMissed', cons, `travel-req:${m}:${p.key}`);
          plan.event(`${MODE_TEXT[m].icon} Required ${what} ${PERIOD_TEXT[per].per} missed (${p.km.toFixed(2)} km)${cons.length ? `: ${list(cons)}` : ''}.`);
          plan.notify({ audience: 'keyholder', kind: 'requiredMissed', title: 'Lockation: required distance missed', message: `The wearer did ${p.km.toFixed(2)} of ${what} (${PERIOD_TEXT[per].noun} ${p.key.replace(/^w/, 'from ')}).`, key: `travel-req:${m}:${p.key}` });
        }
      }
      ms[per] = { key, km: 0, full: !!p.key };
    }
  }
}

/** Count `km` for a mode: totals, today, the required period and the goals (steps). */
/** Mode detection runs for the travel rules and for toy control (toys may pause in a vehicle). */
export function motionNeeded(config: LockationConfig): boolean {
  return config.rules.travel.enabled || (config.rules.toy.enabled && config.tracking.enabled);
}

/** F27 – the wearer is in a vehicle right now. */
export function inVehicle(state: LockationState): boolean {
  return state.travel.motion.mode === 'vehicle';
}

/** Toys pause in a vehicle – unless the keyholder confirmed that the wearer never drives or cycles. */
export function toysPausedInVehicle(config: LockationConfig, state: LockationState): boolean {
  return inVehicle(state) && !config.rules.toy.wearerNeverDrives;
}

function addTravelKm(config: LockationConfig, state: LockationState, mode: TravelMode, km: number, at: Date, plan: Planner) {
  if (!config.rules.travel.enabled) return; // only the mode is needed (toys)
  const rule = config.rules.travel[mode];
  const ms = state.travel[mode];
  rollTravelPeriods(config, state, at, plan);
  const r = rule.required;
  const before = kmIn(state, mode, r.per);
  const capBefore = rule.goals.cap ? kmIn(state, mode, rule.goals.cap.per) : 0;
  ms.totalKm += km;
  for (const per of KM_PERIODS) ms[per].km += km;
  plan.event(`${MODE_TEXT[mode].icon} ${km.toFixed(2)} km ${MODE_TEXT[mode].on} (total ${ms.totalKm.toFixed(2)} km).`);
  if (r.enabled && before < r.km && before + km >= r.km) plan.event(`${MODE_TEXT[mode].icon} Required ${r.km} km ${MODE_TEXT[mode].on} reached ${PERIOD_TEXT[r.per].this}.`);
  const g = rule.goals;
  if (!g.enabled) return;
  const forGoal = g.cap ? Math.min(km, Math.max(0, g.cap.km - capBefore)) : km;
  if (forGoal <= 0) return;
  ms.pendingKm += forGoal;
  const steps = Math.floor(ms.pendingKm / g.stepKm + 1e-9);
  ms.pendingKm = Math.max(0, ms.pendingKm - steps * g.stepKm);
  if (steps > 0) {
    plan.add('travel.onStep', g.onStep, steps, `:travel:${mode}`);
    plan.event(`${steps} travel goal${steps > 1 ? 's' : ''} of ${g.stepKm} km ${MODE_TEXT[mode].on} reached.`);
  }
}

/**
 * F5 – one background location: filter GPS noise, detect the mode (still / on foot / vehicle) and count the distance.
 * Pure on `state`; returns whether the mode switched to or from "vehicle" (makes the location notable).
 */
function evalTravelMotion(config: LockationConfig, state: LockationState, fix: Fix, at: Date, plan: Planner): boolean {
  const t = config.rules.travel;
  // The mode is also needed when only toy control is on (F27: toys pause in a vehicle without the confirmation).
  if (!motionNeeded(config)) return false;
  rollTravelPeriods(config, state, at, plan);
  const mo = state.travel.motion;
  const before = mo.mode;
  if (fix.accuracy > TRAVEL_MAX_ACCURACY_M) return false;
  const now = at.getTime();
  const a = mo.anchor;
  if (a && now <= Date.parse(a.at)) return false; // an older location (queued) – already past it
  mo.lastAt = at.toISOString();
  const point = { lat: fix.lat, lng: fix.lng, at: at.toISOString(), acc: fix.accuracy };
  const setMode = (m: LockationState['travel']['motion']['mode']) => {
    if (mo.mode === m) return;
    if (m === 'vehicle') plan.event(`🚗 Vehicle detected (faster than ${t.vehicleKmh} km/h).`);
    else if (mo.mode === 'vehicle' && m === 'foot') plan.event('🚶 On foot again.');
    else if (mo.mode === 'vehicle') plan.event('🧍 Out of the vehicle (standing still).');
    mo.mode = m;
    mo.since = at.toISOString();
  };
  const switched = () => (before === 'vehicle') !== (mo.mode === 'vehicle');
  const kmh = (from: { lat: number; lng: number; at: string }) => {
    const sec = (now - Date.parse(from.at)) / 1000;
    return sec > 0 ? Math.max((haversineM(from, fix) / sec) * 3.6, fix.speedKmh ?? 0) : 0;
  };
  const backOnFoot = t.backOnFootMinutes * MINUTE;
  if (!a) {
    mo.anchor = point;
    return false;
  }
  const dt = now - Date.parse(a.at);
  if (dt > TRAVEL_MAX_GAP_MINUTES * MINUTE) {
    plan.event(`Travel: no usable location for ${Math.round(dt / MINUTE)} min – that stretch is not counted.`);
    mo.anchor = point;
    mo.candidate = undefined;
    mo.slowSince = undefined;
    setMode('still');
    return switched();
  }
  const d = haversineM(a, fix);
  if (d < Math.max(TRAVEL_MIN_STEP_M, 2 * (a.acc + fix.accuracy))) {
    // Within the GPS noise: not moved (a fast candidate came back – it was an outlier).
    mo.candidate = undefined;
    if (mo.mode === 'vehicle') {
      mo.slowSince ??= a.at;
      if (now - Date.parse(mo.slowSince) >= backOnFoot) {
        mo.slowSince = undefined;
        setMode('still');
      }
    } else if (mo.mode === 'foot' && dt >= backOnFoot) setMode('still');
    return switched();
  }
  const km = d / 1000;
  if (kmh(a) > t.vehicleKmh) {
    mo.slowSince = undefined;
    if (mo.mode === 'vehicle') {
      mo.anchor = point;
      addTravelKm(config, state, 'vehicle', km, at, plan);
      return switched();
    }
    // Not yet a vehicle: a first fast location is only a candidate (the counted point stays). Confirmed when the next
    // location is fast again and at least VEHICLE_CONFIRM_M away – an outlier that jumps back never is.
    const c = mo.candidate;
    if (c && kmh(c) > t.vehicleKmh && d >= VEHICLE_CONFIRM_M) {
      mo.candidate = undefined;
      mo.anchor = point;
      setMode('vehicle');
      addTravelKm(config, state, 'vehicle', km, at, plan);
    } else mo.candidate = point;
    return switched();
  }
  mo.candidate = undefined; // slow from the counted point: a pending fast candidate was an outlier
  mo.anchor = point;
  if (mo.mode === 'vehicle') {
    // Slow in a vehicle (bus stop, jam, station): still the vehicle – until slow long enough.
    mo.slowSince ??= a.at;
    if (now - Date.parse(mo.slowSince) < backOnFoot) {
      addTravelKm(config, state, 'vehicle', km, at, plan);
      return switched();
    }
    mo.slowSince = undefined;
    setMode('foot');
  }
  if ((d / (dt / 1000)) * 3.6 < FOOT_MIN_KMH) return switched(); // drift
  setMode('foot');
  addTravelKm(config, state, 'foot', km, at, plan);
  return switched();
}

/** Forbidden mode (e.g. vehicle): warn (grace), then penalise and repeat while it lasts; allowed windows / allowance. */
function evalForbiddenMode(config: LockationConfig, state: LockationState, mode: TravelMode, now: Date, plan: Planner) {
  const f = config.rules.travel[mode].forbidden;
  const ms = state.travel[mode];
  const text = MODE_TEXT[mode];
  if (!config.rules.travel.enabled || !f.enabled) {
    ms.violation = undefined;
    return;
  }
  const inWindow = f.allowedWindows.length > 0 && !!activeWindowStart(f.allowedWindows, now, config.timezone);
  const overAllowance = !f.allowance || kmIn(state, mode, f.allowance.per) > f.allowance.km;
  const active = state.travel.motion.mode === mode && !inWindow && overAllowance;
  if (!active) {
    if (ms.violation) plan.event(`${text.icon} No longer ${text.on}.`);
    ms.violation = undefined;
    return;
  }
  const nowIso = now.toISOString();
  if (!ms.violation) {
    ms.violation = { since: nowIso, penalties: 0 };
    const label = mode === 'vehicle' ? 'Vehicle' : 'Moving on foot';
    plan.event(`${text.icon} ${label} – not allowed${f.graceMinutes ? ` (${f.graceMinutes} min to stop)` : ''}.`);
    if (f.graceMinutes) {
      plan.notify({
        audience: 'wearer',
        title: mode === 'vehicle' ? '🚗 Vehicle detected' : '🚶 Moving on foot',
        message: `${mode === 'vehicle' ? 'Travelling by vehicle' : 'Moving on foot'} is not allowed. Stop within ${f.graceMinutes} min, otherwise: ${list(f.onDetected)}.`,
        priority: 'high',
        key: `travel-forb:${mode}:${nowIso}`,
      });
    }
    plan.notify({ audience: 'keyholder', kind: 'travelMode', title: `Lockation: ${mode === 'vehicle' ? 'vehicle' : 'movement on foot'} detected`, message: `The wearer is ${text.on} (not allowed)${f.graceMinutes ? ` – ${f.graceMinutes} min grace` : ''}.`, key: `travel-forb:${mode}:${nowIso}` });
  }
  const v = ms.violation;
  const since = Date.parse(v.since);
  for (let steps = 0; steps < 10; steps++) {
    const due = since + f.graceMinutes * MINUTE + v.penalties * f.repeatEveryMinutes * MINUTE;
    if (due > now.getTime()) break;
    const n = v.penalties + 1;
    const cons = f.onDetected.filter((c) => appliesAt(c, n));
    plan.addStable('travel.forbidden.onDetected', cons, `travel-forb:${mode}:${v.since}:${n}`);
    plan.event(`${text.icon} Still ${text.on} – penalty ${n}${cons.length ? `: ${list(cons)}` : ''}.`);
    v.penalties = n;
  }
}

/** Time-based travel rules (after every observation and on every tick): staleness, required periods, forbidden modes. */
function evalTravelRules(config: LockationConfig, state: LockationState, now: Date, plan: Planner) {
  if (!motionNeeded(config)) return;
  const mo = state.travel.motion;
  if (mo.mode !== 'still' && mo.lastAt && now.getTime() - Date.parse(mo.lastAt) > TRAVEL_MAX_GAP_MINUTES * MINUTE) {
    mo.mode = 'still';
    mo.since = now.toISOString();
    mo.candidate = undefined;
    mo.slowSince = undefined;
  }
  if (!config.rules.travel.enabled) return;
  rollTravelPeriods(config, state, now, plan);
  for (const m of TRAVEL_MODES) evalForbiddenMode(config, state, m, now, plan);
}

/** Next times the travel rules need an evaluation without a new location. */
function travelDueTimes(config: LockationConfig, state: LockationState, now: Date): number[] {
  const t = config.rules.travel;
  if (!motionNeeded(config)) return [];
  const out: number[] = [];
  const mo = state.travel.motion;
  if (mo.mode !== 'still' && mo.lastAt) out.push(Date.parse(mo.lastAt) + TRAVEL_MAX_GAP_MINUTES * MINUTE + MINUTE);
  if (!t.enabled) return out;
  for (const m of TRAVEL_MODES) {
    const r = t[m].required;
    if (r.enabled && r.per !== 'lock') out.push(nextBoundary(r.per, now, config.timezone)!.getTime());
    const f = t[m].forbidden;
    const v = state.travel[m].violation;
    if (f.enabled && v) out.push(Date.parse(v.since) + f.graceMinutes * MINUTE + v.penalties * f.repeatEveryMinutes * MINUTE);
  }
  return out;
}

/** End of the current required period of a mode (for the view; none for "per lock"). */
export function travelPeriodEnd(config: LockationConfig, _state: LockationState, mode: TravelMode, now: Date): Date | undefined {
  const r = config.rules.travel[mode].required;
  if (!r.enabled || r.per === 'lock') return undefined;
  return nextBoundary(r.per, now, config.timezone);
}

/** Kilometres done in the current required period (for the view). */
export function travelRequiredDone(config: LockationConfig, state: LockationState, mode: TravelMode, now: Date): number {
  const r = config.rules.travel[mode].required;
  if (r.per === 'lock') return state.travel[mode].totalKm;
  const p = state.travel[mode][r.per];
  return p.key === periodKey(r.per, now, config.timezone) ? p.km : 0;
}

/** "At least … km per lock" blocks unlocking until reached. */
export function travelBlocks(config: LockationConfig, state: LockationState): string[] {
  if (!config.rules.travel.enabled) return [];
  return TRAVEL_MODES.flatMap((m) => {
    const r = config.rules.travel[m].required;
    if (!r.enabled || r.per !== 'lock' || state.travel[m].totalKm >= r.km) return [];
    return [`${(r.km - state.travel[m].totalKm).toFixed(1)} more km ${MODE_TEXT[m].on} required (at least ${r.km} km per lock).`];
  });
}

/** Track timed freezes and "until leaving" freezes so the tick / the next location can unfreeze them. */
function trackFreeze(state: LockationState, list: PlannedConsequence[], now: Date) {
  for (const p of list) {
    const c = p.consequence;
    if (c.type === 'freeze') {
      if (c.durationMinutes) {
        const until = now.getTime() + c.durationMinutes * MINUTE;
        if (!state.freezeUntil || Date.parse(state.freezeUntil) < until) state.freezeUntil = new Date(until).toISOString();
      }
      // "until leaving" needs the zone that caused it (a zone entered / a forbidden zone); elsewhere it is a plain freeze
      if (c.until === 'leave' && p.context?.kind === 'enter' && p.context.zoneIds.length) {
        const forbidden = p.source.startsWith('forbidden.');
        const keep = state.freezeHold && state.freezeHold.forbidden === forbidden ? state.freezeHold : undefined;
        state.freezeHold = { zoneIds: [...new Set([...(keep?.zoneIds ?? []), ...p.context.zoneIds])], forbidden, since: keep?.since ?? now.toISOString() };
      }
    } else if (c.type === 'unfreeze') {
      state.freezeUntil = undefined;
      state.freezeHold = undefined;
    }
  }
}

/** Is the zone forbidden right now (role, rule on, inside its forbidden times)? */
function forbiddenNow(config: LockationConfig, z: Zone, now: Date): boolean {
  return config.rules.forbidden.enabled && z.roles.includes('forbidden') && forbiddenWindowStart(config, z, now) !== undefined;
}

/** End of the current forbidden time of a zone (undefined = always forbidden / not forbidden now). */
function forbiddenEnds(config: LockationConfig, z: Zone, now: Date): number | undefined {
  if (!z.forbidden.windows.length) return undefined;
  const t = now.getTime();
  return windowInstances(z.forbidden.windows, t - 2 * 1440 * MINUTE, t + 2 * 1440 * MINUTE, config.timezone).find(([s, e]) => s <= t && t < e)?.[1];
}

/** "Freeze until leaving": unfreeze once the wearer is out of the zone(s) – or, for a forbidden zone, its forbidden time ended. */
function releaseFreezeHold(config: LockationConfig, state: LockationState, now: Date, plan: Planner) {
  const h = state.freezeHold;
  if (!h) return;
  const still = h.zoneIds.some((id) => {
    const z = config.zones.find((x) => x.id === id);
    return !!z && !!state.presence[id] && (!h.forbidden || forbiddenNow(config, z, now));
  });
  if (still) return;
  plan.addStable('freeze.released', [{ type: 'unfreeze' }], `unfreeze-hold:${h.since}`);
  const names = h.zoneIds.map((id) => `"${config.zones.find((z) => z.id === id)?.name ?? id}"`).join(' / ');
  const ended = h.zoneIds.some((id) => state.presence[id]);
  plan.event(ended ? `The forbidden time of ${names} ended – unfrozen.` : `Left ${names} – unfrozen.`);
  state.freezeHold = undefined;
  state.freezeUntil = undefined;
}

// ---------- heartbeat helpers ----------

export const MAX_MISSED_PER_TICK = 10;

/** Cron evaluation: deadlines, warnings, heartbeat, forbidden escalation, timed freezes, hunt timeout, random verification. */
export function evaluateTick(config: LockationConfig, prevState: LockationState, ctx: EvalContext): EvalResult {
  const state = cloneState(prevState);
  const plan = new Planner(ctx);
  const now = ctx.now;
  syncSlots(config, state, now);
  ensureRoute(config, state, ctx.rng ?? Math.random);

  // F2 required: warnings before deadlines, then missed deadlines (per slot)
  const r = config.rules.required;
  for (const slot of requiredSlots(config)) {
    const s = state.required.slots[slot.key];
    if (!s?.nextDeadline) continue;
    const dl = Date.parse(s.nextDeadline);
    if (slot.warnBeforeMinutes && now.getTime() >= dl - slot.warnBeforeMinutes * MINUTE && now.getTime() < dl && s.warnedFor !== s.nextDeadline) {
      s.warnedFor = s.nextDeadline;
      const left = Math.max(1, Math.round((dl - now.getTime()) / MINUTE));
      plan.notify({
        audience: 'wearer',
        title: 'Check-in due soon',
        message: `Check in at "${slot.name}" within ${left} min (by ${formatLocalTime(new Date(dl), config.timezone)}). Missed: ${list(slot.onMissed)}.`,
        priority: 'high',
        key: `required:${slot.key}:warn:${s.nextDeadline}`,
      });
      plan.event(`Warning: check-in at "${slot.name}" due in ${left} min.`);
    }
    let n = 0;
    while (n < MAX_MISSED_PER_TICK) {
      const deadline: Date = new Date(s.nextDeadline!);
      if (now.getTime() < deadline.getTime() + slot.graceMinutes * MINUTE) break;
      // Key on slot + deadline → idempotent across retried ticks.
      s.missedCount += 1;
      plan.addStable('required.onMissed', slot.onMissed.filter((c) => appliesAt(c, s.missedCount)), `missed:${slot.key}:${deadline.toISOString()}`);
      s.missedSinceValid = true;
      plan.event(`Check-in at "${slot.name}" missed (due ${formatLocalTime(deadline, config.timezone)}).`);
      plan.notify({ audience: 'keyholder', kind: 'requiredMissed', title: 'Lockation: check-in missed', message: `Check-in at "${slot.name}" missed.`, key: `missed:${slot.key}:${deadline.toISOString()}` });
      s.nextDeadline = computeDeadline(config, deadline, slot).toISOString();
      n += 1;
    }
  }

  // 📡 Stay windows: remind the wearer before a window starts (zone value, else the global one; skipped when inside)
  if (r.enabled) {
    for (const z of zonesWithRole(config, 'required')) {
      const remind = z.required.remindBeforeMinutes ?? r.remindBeforeMinutes ?? 0;
      if (!remind || !stayWindowsOf(config, z).length) continue;
      const start = nextWindowStart(stayWindowsOf(config, z), now, config.timezone);
      if (!start || now.getTime() < start.getTime() - remind * MINUTE || state.required.windowReminders[z.id] === start.toISOString()) continue;
      state.required.windowReminders[z.id] = start.toISOString();
      if (state.presence[z.id]) continue;
      const arrive = z.required.arriveWithinMinutes ?? r.arriveWithinMinutes ?? 0;
      plan.notify({
        audience: 'wearer',
        title: `Be in "${z.name}" soon`,
        message: `From ${formatLocalTime(start, config.timezone)} you must stay inside "${z.name}"${arrive ? ` (be there within ${arrive} min)` : ''}.`,
        priority: 'high',
        key: `required:${z.id}:remind:${start.toISOString()}`,
      });
    }
  }

  // 📡 Stay windows: inside long enough → its consequence (also when no new location comes in)
  evalStayInside(config, state, now, plan);

  // F14 heartbeat (with quiet hours and warning)
  const tr = config.tracking;
  if (tr.enabled) {
    const hb = tr.heartbeatMinutes * MINUTE;
    if (!state.tracking.nextHeartbeat) state.tracking.nextHeartbeat = nextHeartbeatFrom(config, now).toISOString();
    let due = new Date(state.tracking.nextHeartbeat);
    if (tr.quietHours && isInQuietHours(due, tr.quietHours, config.timezone)) {
      due = new Date(adjustForQuietHours(due, tr.quietHours, config.timezone).getTime() + hb);
      state.tracking.nextHeartbeat = due.toISOString();
    }
    const quietNow = !!tr.quietHours && isInQuietHours(now, tr.quietHours, config.timezone);
    if (tr.warnBeforeMinutes && !quietNow && now.getTime() >= due.getTime() - tr.warnBeforeMinutes * MINUTE && now.getTime() < due.getTime() && state.tracking.warnedFor !== state.tracking.nextHeartbeat) {
      state.tracking.warnedFor = state.tracking.nextHeartbeat;
      const left = Math.max(1, Math.round((due.getTime() - now.getTime()) / MINUTE));
      plan.notify({
        audience: 'wearer',
        title: 'No location from your phone',
        message: `${state.tracking.lastSeenAt ? `No location since ${formatLocalTime(new Date(state.tracking.lastSeenAt), config.timezone)}` : 'Background tracking is not set up'} – open OwnTracks, otherwise in ${left} min: ${list(tr.onHeartbeatMissed)}.`,
        priority: 'high',
        key: `heartbeat:warn:${state.tracking.nextHeartbeat}`,
      });
      plan.event(`Warning: no location from the phone – missing-signal penalty in ${left} min.`);
    }
    let n = 0;
    while (n < MAX_MISSED_PER_TICK) {
      due = new Date(state.tracking.nextHeartbeat!);
      if (now.getTime() < due.getTime()) break;
      state.tracking.missedCount += 1;
      plan.addStable('tracking.onHeartbeatMissed', tr.onHeartbeatMissed.filter((c) => appliesAt(c, state.tracking.missedCount)), `heartbeat:${due.toISOString()}`);
      const msg = state.tracking.lastSeenAt ? `No background location received since ${formatLocalTime(new Date(state.tracking.lastSeenAt), config.timezone)}.` : 'Background tracking has not been set up.';
      plan.event(msg);
      plan.notify({ audience: 'keyholder', kind: 'tracking', title: 'Lockation: no signal', message: msg, key: `heartbeat:${due.toISOString()}` });
      let next = new Date(due.getTime() + hb);
      if (tr.quietHours && isInQuietHours(next, tr.quietHours, config.timezone)) next = new Date(adjustForQuietHours(next, tr.quietHours, config.timezone).getTime() + hb);
      state.tracking.nextHeartbeat = next.toISOString();
      n += 1;
    }
  }

  // F3 forbidden escalation while inside
  tickForbidden(config, state, now, plan);

  // "Freeze until leaving": the forbidden time may end while the wearer is still there
  releaseFreezeHold(config, state, now, plan);

  // Timed freeze (also the "at the latest" of a freeze until leaving)
  if (state.freezeUntil && now.getTime() >= Date.parse(state.freezeUntil)) {
    plan.addStable('freeze.expired', [{ type: 'unfreeze' }], `unfreeze:${state.freezeUntil}`);
    plan.event('Timed freeze ended.');
    state.freezeUntil = undefined;
    state.freezeHold = undefined;
  }

  // F6 hunt: scheduled start, then timeout (paused time extends the limit)
  const h = config.rules.hunt;
  if (h.enabled && state.hunt.status === 'not_started' && h.start === 'scheduled') {
    const at = huntScheduledStart(config, state);
    if (at && now.getTime() >= at.getTime()) {
      startHunt(state, now);
      ensureRoute(config, state, ctx.rng ?? Math.random);
      plan.event('Scavenger hunt started (scheduled).');
      plan.notify({ audience: 'wearer', title: 'Scavenger hunt started', message: 'Your scavenger hunt has started – open Lockation for the first checkpoint.', priority: 'high', key: 'hunt:started' });
      plan.notify({ audience: 'keyholder', kind: 'hunt', title: 'Lockation: hunt started', message: 'The scheduled scavenger hunt has started.', key: 'hunt:started' });
    }
  }
  const huntDeadline = huntDeadlineOf(config, state);
  if (h.enabled && huntDeadline && state.hunt.status === 'active') {
    if (now.getTime() >= huntDeadline.getTime()) {
      state.hunt.status = 'failed';
      plan.addStable('hunt.onTimeout', h.onTimeout, 'hunt-timeout');
      plan.event('Scavenger hunt time limit exceeded.');
      plan.notify({ audience: 'keyholder', kind: 'hunt', title: 'Lockation: hunt failed', message: 'The scavenger hunt time limit was exceeded.', key: 'hunt:failed' });
    }
  }

  // F26 surprise zones: release holds that are over
  tickSurprise(config, state, now, plan);

  // F25 surprise missions: end overdue ones, remind, start random ones
  tickMission(config, state, ctx, plan);
  evalKeyHuntTick(config, state, ctx, plan, ctx.lock ?? { selfLock: false }); // F35

  // Background tracking: random verification pictures
  const every = config.antiCheat.liveVerificationEveryHours;
  if (config.tracking.enabled && every) {
    const rng = ctx.rng ?? Math.random;
    const schedule = (from: number) => new Date(from + every * 60 * MINUTE * (0.5 + rng())).toISOString();
    if (!state.nextLiveVerification) state.nextLiveVerification = schedule(now.getTime());
    else if (now.getTime() >= Date.parse(state.nextLiveVerification)) {
      plan.addStable('antiCheat.verification', [{ type: 'verification_picture' }], `live-vp:${state.nextLiveVerification}`);
      plan.event('Random verification picture requested.');
      state.nextLiveVerification = schedule(now.getTime());
    }
  }

  evalTravelRules(config, state, now, plan);
  // F30 – teasing sessions
  const te = evalTease(config, state, now, ctx.rng ?? Math.random, {
    punished: toyPunishments(config, state, now).length > 0,
    vehicle: toysPausedInVehicle(config, state),
    ...(ctx.lock?.endsAt ? { lockEndsAt: ctx.lock.endsAt } : {}),
  });
  for (const e of te.events) plan.event(e);
  for (const n of te.notices) plan.notify(n);
  trackFreeze(state, plan.list.filter((p) => p.source !== 'freeze.expired'), now);
  return { state, consequences: plan.list, events: plan.events, notices: plan.finish() };
}

/** Whether the tick would do anything (used by the worker to skip writes). */
export function tickIsNoop(result: EvalResult): boolean {
  return result.consequences.length === 0 && result.events.length === 0 && result.notices.length === 0;
}

/**
 * Next instant at which a tick has something to do (penalty, warning, unfreeze, …), or undefined.
 * The worker indexes sessions by this time so the 1-minute cron only touches sessions that are due.
 */
export function nextDueAt(config: LockationConfig, state: LockationState, now: Date): Date | undefined {
  const times: number[] = [];
  const push = (t: number | undefined) => {
    if (t !== undefined && Number.isFinite(t)) times.push(t);
  };
  const r = config.rules.required;
  for (const slot of requiredSlots(config)) {
    const s = state.required.slots[slot.key];
    if (!s?.nextDeadline) continue;
    const dl = Date.parse(s.nextDeadline);
    push(dl + slot.graceMinutes * MINUTE);
    if (slot.warnBeforeMinutes && s.warnedFor !== s.nextDeadline) push(dl - slot.warnBeforeMinutes * MINUTE);
  }
  if (r.enabled) {
    for (const z of zonesWithRole(config, 'required')) {
      const remind = z.required.remindBeforeMinutes ?? r.remindBeforeMinutes ?? 0;
      if (!remind || !stayWindowsOf(config, z).length) continue;
      const start = nextWindowStart(stayWindowsOf(config, z), now, config.timezone);
      if (start && state.required.windowReminders[z.id] !== start.toISOString()) push(start.getTime() - remind * MINUTE);
    }
    for (const z of zonesWithRole(config, 'required')) push(stayInsideDue(config, state, z, now)?.at);
  }
  const tr = config.tracking;
  if (tr.enabled && state.tracking.nextHeartbeat) {
    const due = Date.parse(state.tracking.nextHeartbeat);
    push(due);
    if (tr.warnBeforeMinutes && state.tracking.warnedFor !== state.tracking.nextHeartbeat) push(due - tr.warnBeforeMinutes * MINUTE);
  }
  if (config.rules.forbidden.enabled && tr.enabled) {
    for (const z of zonesWithRole(config, 'forbidden')) {
      const v = state.forbidden.visits[z.id];
      if (!v) continue;
      const T = forbiddenTimings(config, z);
      if (v.leftAt) {
        push(Date.parse(v.leftAt) + T.repeatEvery * MINUTE);
        continue;
      }
      const next = penaltyDue(v, v.penalties + 1, T.firstPenalty, T.repeatEvery);
      push(next);
      const offset = v.penalties === 0 ? T.firstWarning : T.repeatWarning;
      if (offset !== null && v.warnedStep < v.penalties) {
        push((v.penalties === 0 ? Date.parse(v.since) : Date.parse(v.lastPenaltyAt!)) + offset * MINUTE);
      }
    }
  }
  if (state.freezeUntil) push(Date.parse(state.freezeUntil));
  if (state.freezeHold?.forbidden) {
    for (const id of state.freezeHold.zoneIds) {
      const z = config.zones.find((x) => x.id === id);
      if (z) push(forbiddenEnds(config, z, now));
    }
  }
  const h = config.rules.hunt;
  if (h.enabled && state.hunt.status === 'active') push(huntDeadlineOf(config, state)?.getTime());
  if (h.enabled && state.hunt.status === 'not_started' && h.start === 'scheduled') push(huntScheduledStart(config, state)?.getTime());
  if (state.nextLiveVerification) push(Date.parse(state.nextLiveVerification));
  if (config.rules.surprise.enabled) for (const st of Object.values(state.surprise.zones)) if (st.active) push(Date.parse(st.active.until));
  for (const r of Object.values(state.toy.running)) push(Date.parse(r.resumeAt ?? r.refreshAt));
  for (const k of Object.values(state.toy.kept)) if (k.endsAt) push(Date.parse(k.endsAt));
  for (const x of travelDueTimes(config, state, now)) push(x);
  for (const x of scenarioDueTimes(config, state)) push(x);
  for (const x of teaseDueTimes(config, state, now)) push(x);
  for (const x of escalationDueTimes(config, state)) push(x);
  for (const x of keyHuntDueTimes(config, state, now)) push(x);
  for (const x of missionGoalsDueTimes(config, state, now)) push(x);
  const m = config.rules.mission;
  if (m.enabled) {
    const a = state.mission.active;
    if (a) {
      push(Date.parse(a.dueAt) + missionGraceMs(config));
      if (m.warnBeforeMinutes && !a.warned) push(Date.parse(a.dueAt) - m.warnBeforeMinutes * MINUTE);
    } else if (m.random.enabled) push(state.mission.nextRandomAt ? Date.parse(state.mission.nextRandomAt) : now.getTime());
  }
  if (!times.length) return undefined;
  return new Date(Math.max(now.getTime(), Math.min(...times)));
}

// ---------- hunt control (start / pause / resume / abort) ----------

export type HuntAction = 'start' | 'pause' | 'resume' | 'abort';
export type Actor = 'wearer' | 'keyholder';

export class HuntActionError extends Error {}

function startHunt(state: LockationState, at: Date) {
  state.hunt.status = 'active';
  state.hunt.startedAt = at.toISOString();
  state.hunt.pausedAt = undefined;
  state.hunt.pausedMs = 0;
}

/** Scheduled start time (absolute, or minutes after the lock start). */
export function huntScheduledStart(config: LockationConfig, state: LockationState): Date | undefined {
  const h = config.rules.hunt;
  if (h.start !== 'scheduled') return undefined;
  if (h.startAt && Number.isFinite(Date.parse(h.startAt))) return new Date(h.startAt);
  if (h.startAfterMinutes !== undefined) return new Date(rulesStart(state) + h.startAfterMinutes * MINUTE);
  return undefined;
}

/** Time-limit deadline of a running hunt, extended by the paused time. Undefined while paused / not running. */
export function huntDeadlineOf(config: LockationConfig, state: LockationState): Date | undefined {
  const h = config.rules.hunt;
  if (!h.timeLimitMinutes || state.hunt.status !== 'active') return undefined;
  const start = Date.parse(state.hunt.startedAt ?? state.startedAt);
  return new Date(start + h.timeLimitMinutes * MINUTE + (state.hunt.pausedMs ?? 0));
}

/** Which hunt actions an actor may perform right now. */
/**
 * On self-locks the wearer is their own keyholder: they act as the wearer (no penalty-free abort), but may always start.
 */
export function allowedHuntActions(config: LockationConfig, state: LockationState, actor: Actor, selfLock = false): HuntAction[] {
  const h = config.rules.hunt;
  if (!h.enabled) return [];
  const s = state.hunt.status;
  const out: HuntAction[] = [];
  if (s === 'not_started' && (actor === 'keyholder' || h.start === 'wearer' || selfLock)) out.push('start');
  const mayPause = h.pauseBy === 'both' || (h.pauseBy === 'keyholder' && actor === 'keyholder');
  if (s === 'active' && mayPause) out.push('pause');
  if (s === 'paused' && mayPause) out.push('resume');
  if ((s === 'not_started' || s === 'active' || s === 'paused') && (actor === 'keyholder' || h.wearerCanAbort)) out.push('abort');
  return out;
}

/** Apply a hunt action. Throws `HuntActionError` if the actor may not do it. */
export function applyHuntAction(config: LockationConfig, prevState: LockationState, action: HuntAction, actor: Actor, ctx: EvalContext, selfLock = false): EvalResult {
  if (!allowedHuntActions(config, prevState, actor, selfLock).includes(action)) {
    throw new HuntActionError(`The ${actor} cannot ${action} the hunt right now.`);
  }
  const state = cloneState(prevState);
  const plan = new Planner(ctx);
  const now = ctx.now;
  const h = config.rules.hunt;
  const who = actor === 'keyholder' ? 'The keyholder' : 'The wearer';
  const other: Notice['audience'] = actor === 'keyholder' ? 'wearer' : 'keyholder';
  const tell = (title: string, message: string) =>
    plan.notify(other === 'keyholder' ? { audience: 'keyholder', kind: 'hunt', title: `Lockation: ${title.toLowerCase()}`, message, key: `hunt:${action}:${now.toISOString()}` } : { audience: 'wearer', title, message, priority: 'high', key: `hunt:${action}:${now.toISOString()}` });

  switch (action) {
    case 'start':
      startHunt(state, now);
      ensureRoute(config, state, ctx.rng ?? Math.random);
      plan.event(`${who} started the scavenger hunt${actor === 'keyholder' && h.start !== 'keyholder' ? ' (forced)' : ''}.`);
      tell('Hunt started', `${who} started the scavenger hunt.`);
      break;
    case 'pause':
      state.hunt.status = 'paused';
      state.hunt.pausedAt = now.toISOString();
      plan.event(`${who} paused the scavenger hunt.`);
      tell('Hunt paused', `${who} paused the scavenger hunt – the time limit is stopped.`);
      break;
    case 'resume': {
      const since = state.hunt.pausedAt ? Date.parse(state.hunt.pausedAt) : now.getTime();
      state.hunt.pausedMs = (state.hunt.pausedMs ?? 0) + Math.max(0, now.getTime() - since);
      state.hunt.pausedAt = undefined;
      state.hunt.status = 'active';
      plan.event(`${who} resumed the scavenger hunt.`);
      tell('Hunt resumed', `${who} resumed the scavenger hunt.`);
      break;
    }
    case 'abort':
      state.hunt.pausedAt = undefined;
      if (actor === 'keyholder') {
        state.hunt.status = 'aborted';
        plan.event('The keyholder ended the scavenger hunt (no consequences).');
        tell('Hunt ended', 'The keyholder ended the scavenger hunt.');
      } else {
        state.hunt.status = 'failed';
        plan.addStable('hunt.onAbort', h.onAbort, `hunt-abort:${now.toISOString()}`);
        plan.event(`The wearer gave up the scavenger hunt${h.onAbort.length ? ` – ${list(h.onAbort)}` : ''}.`);
        tell('Hunt aborted', `The wearer gave up the scavenger hunt${h.onAbort.length ? `: ${list(h.onAbort)}` : ''}.`);
      }
      break;
  }
  trackFreeze(state, plan.list, now);
  return { state, consequences: plan.list, events: plan.events, notices: plan.finish() };
}

// ---------- F25 surprise missions ----------

export type MissionActionType = 'send' | 'decline' | 'cancel' | 'newTarget' | 'request';
export type MissionAction = { type: 'send'; zoneId: string; minutes?: number } | { type: 'decline' } | { type: 'cancel' } | { type: 'newTarget' } | { type: 'request' };
export class MissionActionError extends Error {}

/** Late background locations (taken in time, delivered a bit later) still count: the mission fails after this grace. */
export function missionGraceMs(config: LockationConfig): number {
  return (config.tracking.enabled ? 5 : 1) * MINUTE;
}

/** Random missions start only within the active hours = outside these "quiet" hours. */
const missionQuiet = (config: LockationConfig) => ({ start: config.rules.mission.random.activeHours.end, end: config.rules.mission.random.activeHours.start });

function scheduleRandomMission(config: LockationConfig, state: LockationState, from: Date, rng: () => number) {
  const m = config.rules.mission;
  if (!m.enabled || !m.random.enabled) {
    state.mission.nextRandomAt = undefined;
    return;
  }
  let at = new Date(from.getTime() + m.random.everyMinutes * MINUTE * (0.5 + rng()));
  const quiet = missionQuiet(config);
  if (isInQuietHours(at, quiet, config.timezone)) at = new Date(adjustForQuietHours(at, quiet, config.timezone).getTime() + Math.floor(rng() * 60) * MINUTE);
  state.mission.nextRandomAt = at.toISOString();
}

/** Penalty-free declines left today (lock timezone). */
export function missionDeclinesLeft(config: LockationConfig, state: LockationState, now: Date): number {
  const d = config.rules.mission.declines;
  const used = countInPeriod(state.mission.declineTimes, d.per, now, config.timezone, new Date(state.startedAt));
  return Math.max(0, d.count - used);
}

/**
 * Zones a random mission may pick right now: the mission targets (never forbidden) without the zones the wearer is in
 * or close to; the previous target only if nothing else is left.
 */
export function missionCandidates(config: LockationConfig, state: LockationState): Zone[] {
  const m = config.rules.mission;
  const here = state.lastAccepted;
  const far = missionTargets(config).filter((z) => !state.presence[z.id] && !(here && haversineM(here, z) - z.radiusM < m.minDistanceM));
  const fresh = far.filter((z) => z.id !== state.mission.last?.zoneId);
  return fresh.length ? fresh : far;
}

/** F32 – a random point within `withinKm` of the last position (at least the mission's minimum distance away). */
export function randomMissionPoint(config: LockationConfig, state: LockationState, rng: () => number): { lat: number; lng: number; radiusM: number } | undefined {
  const m = config.rules.mission;
  const here = state.lastAccepted;
  if (!m.randomPoint.enabled || !here) return undefined;
  const maxM = m.randomPoint.withinKm * 1000;
  const minM = Math.min(m.minDistanceM, maxM * 0.8);
  // F34 – snapped to a public place of the map list when one is in range (still secret: no name)
  const near = m.mapPlaces.places.filter((p) => {
    const d = haversineM(here, p);
    return d >= minM && d <= maxM && p.id !== state.mission.active?.point?.placeId;
  });
  if (near.length) {
    const p = near[Math.floor(rng() * near.length)]!;
    return { lat: p.lat, lng: p.lng, radiusM: m.randomPoint.radiusM };
  }
  const d = Math.sqrt(minM * minM + rng() * (maxM * maxM - minM * minM)); // uniform over the ring
  const a = rng() * 2 * Math.PI;
  const lat = here.lat + (d * Math.cos(a)) / 111_195;
  const lng = here.lng + (d * Math.sin(a)) / (111_195 * Math.cos((here.lat * Math.PI) / 180));
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, radiusM: m.randomPoint.radiusM };
}

/** F34 – map places a random mission / dare may pick: not near the wearer, not the previous one. */
export function mapPlaceCandidates(config: LockationConfig, state: LockationState) {
  const m = config.rules.mission;
  if (!m.mapPlaces.enabled) return [];
  const here = state.lastAccepted;
  const far = m.mapPlaces.places.filter((p) => !(here && haversineM(here, p) < m.minDistanceM + m.mapPlaces.radiusM));
  const fresh = far.filter((p) => p.id !== state.mission.last?.placeId);
  return fresh.length ? fresh : far;
}

const placeTarget = (config: LockationConfig, p: { id: string; name: string; lat: number; lng: number; radiusM?: number }) => ({ lat: p.lat, lng: p.lng, radiusM: p.radiusM ?? config.rules.mission.mapPlaces.radiusM, name: p.name, placeId: p.id });

/** The target's name for messages (a zone, or "a secret spot"). */
const missionName = (config: LockationConfig, state: LockationState) => missionTargetPlace(config, state)?.name ?? 'the target';

type MissionPoint = { lat: number; lng: number; radiusM: number; name?: string; placeId?: string };

function startMission(config: LockationConfig, state: LockationState, target: Zone | MissionPoint, by: 'random' | 'keyholder', minutes: number, now: Date, plan: Planner) {
  const m = config.rules.mission;
  const id = now.toISOString();
  const due = new Date(now.getTime() + minutes * MINUTE);
  const at = formatLocalTime(due, config.timezone);
  const zone = 'id' in target ? target : undefined;
  const pt = zone ? undefined : (target as MissionPoint);
  state.mission.active = { id, zoneId: zone?.id ?? '', ...(pt ? { point: { ...pt } } : {}), issuedAt: now.toISOString(), dueAt: due.toISOString(), by, warned: false };
  state.mission.nextRandomAt = undefined;
  const named = zone?.name ?? pt?.name;
  const where = named ? `"${named}"` : m.guideByToy ? 'a secret spot (follow your toy)' : 'a secret spot (see the map)';
  const stay = pt?.placeId && m.mapPlaces.stayMinutes ? ` and stay ${m.mapPlaces.stayMinutes} min` : '';
  plan.event(`Surprise mission${by === 'keyholder' ? ' from the keyholder' : ''}: be at ${where} by ${at}${stay}.`);
  const decline = missionDeclinesLeft(config, state, now) ? " Can't right now? You can decline it in Lockation." : '';
  plan.notify({
    audience: 'wearer',
    title: '🎯 Surprise mission',
    message: `Be at ${where} by ${at} (${minutes} min)${stay}. In time: ${list(m.onSuccess)}. Too late: ${list(m.onFail)}.${decline}`,
    priority: 'high',
    key: `mission:${id}:start`,
  });
  if (by === 'random') {
    plan.notify({ audience: 'keyholder', kind: 'mission', title: 'Lockation: surprise mission', message: `The wearer was sent to ${named ? `"${named}"` : 'a secret spot'} (by ${at}).`, key: `mission:${id}:start` });
  }
}

/** Random missions: a zone or (F32) a secret spot. */
function pickMissionTarget(config: LockationConfig, state: LockationState, rng: () => number): Zone | MissionPoint | undefined {
  const candidates = missionCandidates(config, state);
  const mp = config.rules.mission.mapPlaces;
  const places = mapPlaceCandidates(config, state);
  if (places.length && (!candidates.length && !config.rules.mission.randomPoint.enabled ? true : rng() * 100 < mp.chancePercent)) return placeTarget(config, places[Math.floor(rng() * places.length)]!);
  const rp = config.rules.mission.randomPoint;
  if (rp.enabled && (!candidates.length || rng() * 100 < rp.chancePercent)) {
    const p = randomMissionPoint(config, state, rng);
    if (p) return p;
  }
  return candidates.length ? candidates[Math.floor(rng() * candidates.length)]! : undefined;
}

function endMission(config: LockationConfig, state: LockationState, outcome: 'success' | 'failed' | 'declined' | 'cancelled', at: Date, rng: () => number) {
  const a = state.mission.active!;
  state.mission.last = { zoneId: a.zoneId, ...(a.point?.placeId ? { placeId: a.point.placeId } : {}), ...(a.point?.name ? { name: a.point.name } : {}), outcome, at: at.toISOString() };
  state.mission.active = undefined;
  if (outcome === 'success') {
    state.mission.succeeded += 1;
    countMissionSuccess(config, state, at);
  }
  if (outcome === 'failed') state.mission.failed += 1;
  if (outcome === 'declined') state.mission.declined += 1;
  scheduleRandomMission(config, state, at, rng);
}

/** An accepted observation inside the target zone before the deadline completes the mission. */
function evalMission(config: LockationConfig, state: LockationState, inside: Set<string>, fix: Fix | undefined, ctx: EvalContext, plan: Planner) {
  const m = config.rules.mission;
  if (m.enabled) rollMissionGoals(config, state, ctx.now, plan);
  const a = state.mission.active;
  if (!m.enabled || !a) return;
  const arrived = a.point ? !!fix && isInside(fix, a.point, matchModeOf(config, {})) : inside.has(a.zoneId);
  const t = ctx.now.getTime();
  // F34 – stay at a map place: arrival by the deadline, then N minutes there (leaving resets it)
  const stay = a.point?.placeId ? m.mapPlaces.stayMinutes : 0;
  if (!arrived) {
    if (a.arrivedAt && (fix || !a.point)) {
      a.arrivedAt = undefined;
      plan.event(`Left ${missionName(config, state)} too early – the stay starts again on return.`);
    }
    return;
  }
  if (t < Date.parse(a.issuedAt)) return;
  if (stay) {
    if (!a.arrivedAt) {
      if (t > Date.parse(a.dueAt)) return;
      a.arrivedAt = ctx.now.toISOString();
      plan.event(`Arrived at ${missionName(config, state)} – now stay ${stay} min.`);
      if (m.mapPlaces.verificationPicture) plan.add('mission.verification', [{ type: 'verification_picture' }], 1, `:arrive:${a.id}`);
      return;
    }
    if (t - Date.parse(a.arrivedAt) < stay * MINUTE) return;
  } else {
    if (t > Date.parse(a.dueAt)) return;
    if (a.point?.placeId && m.mapPlaces.verificationPicture) plan.add('mission.verification', [{ type: 'verification_picture' }], 1, `:arrive:${a.id}`);
  }
  const name = missionName(config, state);
  plan.addStable('mission.onSuccess', m.onSuccess, `mission:${a.id}:success`);
  plan.event(`Surprise mission accomplished – arrived at "${name}" in time${m.onSuccess.length ? `: ${list(m.onSuccess)}` : ''}.`);
  plan.notify({ audience: 'wearer', title: '🎯 Mission accomplished', message: `You made it to "${name}" in time${m.onSuccess.length ? `: ${list(m.onSuccess)}` : ''}.`, key: `mission:${a.id}:success` });
  plan.notify({ audience: 'keyholder', kind: 'mission', title: 'Lockation: mission accomplished', message: `The wearer reached "${name}" in time.`, key: `mission:${a.id}:success` });
  endMission(config, state, 'success', ctx.now, ctx.rng ?? Math.random);
}

function tickMission(config: LockationConfig, state: LockationState, ctx: EvalContext, plan: Planner) {
  const m = config.rules.mission;
  const now = ctx.now;
  const rng = ctx.rng ?? Math.random;
  if (!m.enabled) {
    state.mission.active = undefined;
    state.mission.nextRandomAt = undefined;
    return;
  }
  rollMissionGoals(config, state, now, plan);
  const a = state.mission.active;
  if (a) {
    const z = config.zones.find((x) => x.id === a.zoneId);
    const zone = a.point ? { name: 'the secret spot' } : z;
    const due = Date.parse(a.dueAt);
    if (!zone || (z && z.roles.includes('forbidden'))) {
      plan.event('Surprise mission cancelled – its zone was changed.');
      endMission(config, state, 'cancelled', now, rng);
    } else if (a.arrivedAt && a.point?.placeId && m.mapPlaces.stayMinutes && now.getTime() >= Date.parse(a.arrivedAt) + m.mapPlaces.stayMinutes * MINUTE) {
      // F34 – the stay is over (no new location needed): success
      evalMission(config, state, new Set(), { lat: a.point.lat, lng: a.point.lng, accuracy: 0, timestamp: now.getTime() }, ctx, plan);
    } else if (now.getTime() >= due + missionGraceMs(config) && !a.arrivedAt) {
      plan.addStable('mission.onFail', m.onFail, `mission:${a.id}:fail`);
      plan.event(`Surprise mission failed – not at "${zone.name}" in time${m.onFail.length ? `: ${list(m.onFail)}` : ''}.`);
      plan.notify({ audience: 'wearer', title: '🎯 Mission failed', message: `You didn't reach "${zone.name}" in time${m.onFail.length ? `: ${list(m.onFail)}` : ''}.`, key: `mission:${a.id}:fail` });
      plan.notify({ audience: 'keyholder', kind: 'mission', title: 'Lockation: mission failed', message: `The wearer didn't reach "${zone.name}" in time.`, key: `mission:${a.id}:fail` });
      endMission(config, state, 'failed', now, rng);
    } else if (m.warnBeforeMinutes && !a.warned && now.getTime() >= due - m.warnBeforeMinutes * MINUTE && now.getTime() < due) {
      a.warned = true;
      const left = Math.max(1, Math.round((due - now.getTime()) / MINUTE));
      plan.notify({ audience: 'wearer', title: '🎯 Mission ends soon', message: `${left} min left to reach "${zone.name}". Too late: ${list(m.onFail)}.`, priority: 'high', key: `mission:${a.id}:warn` });
    }
  }
  if (state.mission.active || !m.random.enabled) return;
  if (!state.mission.nextRandomAt) {
    scheduleRandomMission(config, state, now, rng);
    return;
  }
  if (now.getTime() < Date.parse(state.mission.nextRandomAt)) return;
  const quiet = missionQuiet(config);
  // a maximum of the mission goals is reached: no random mission in this period
  const target = isInQuietHours(now, quiet, config.timezone) || missionsCapped(config, state, now) ? undefined : pickMissionTarget(config, state, rng);
  if (!target) {
    scheduleRandomMission(config, state, now, rng);
    return;
  }
  startMission(config, state, target, 'random', m.leadMinutes, now, plan);
}

/** Which mission actions an actor may perform right now. */
export function allowedMissionActions(config: LockationConfig, state: LockationState, actor: Actor, now: Date, selfLock = false): MissionActionType[] {
  const m = config.rules.mission;
  if (!m.enabled) return [];
  const a = state.mission.active;
  const out: MissionActionType[] = [];
  if (actor === 'keyholder' && !selfLock && !a && m.keyholderCanSend) out.push('send');
  if (actor === 'wearer' && a && missionDeclinesLeft(config, state, now) > 0) out.push('decline');
  if (actor === 'keyholder' && !selfLock && a) out.push('cancel');
  if (actor === 'wearer' && a?.point && !a.point.placeId && state.lastAccepted) out.push('newTarget'); // F32 – can't reach the secret spot
  if (actor === 'wearer' && !a && canRequestMission(config, state, now)) out.push('request'); // mission goals: a minimum is not reached
  return out;
}

/** Keyholder sends / cancels a mission, the wearer declines one. Throws `MissionActionError` if not allowed. */
export function applyMissionAction(config: LockationConfig, prevState: LockationState, action: MissionAction, actor: Actor, ctx: EvalContext, selfLock = false): EvalResult {
  const now = ctx.now;
  if (!allowedMissionActions(config, prevState, actor, now, selfLock).includes(action.type)) {
    throw new MissionActionError(`The ${actor} cannot ${action.type} a surprise mission right now.`);
  }
  const state = cloneState(prevState);
  const plan = new Planner(ctx);
  const m = config.rules.mission;
  const rng = ctx.rng ?? Math.random;
  rollMissionGoals(config, state, now, plan);
  switch (action.type) {
    case 'request': {
      const target = pickMissionTarget(config, state, rng);
      if (!target) throw new MissionActionError('No mission target is available right now (too close to all of them?).');
      startMission(config, state, target, 'random', m.leadMinutes, now, plan);
      plan.events[plan.events.length - 1] = plan.events[plan.events.length - 1]!.replace('Surprise mission:', 'Surprise mission (asked for by the wearer):');
      break;
    }
    case 'send': {
      const place = action.zoneId.startsWith('place:') && m.mapPlaces.enabled ? m.mapPlaces.places.find((p) => `place:${p.id}` === action.zoneId) : undefined;
      const zone = place ? placeTarget(config, place) : missionTargets(config).find((z) => z.id === action.zoneId);
      if (!zone) throw new MissionActionError('Pick one of the mission zones or map places (forbidden zones cannot be mission targets).');
      const minutes = action.minutes ?? m.leadMinutes;
      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 720) throw new MissionActionError('The time to get there must be 5–720 minutes.');
      startMission(config, state, zone, 'keyholder', minutes, now, plan);
      break;
    }
    case 'newTarget': {
      const a = state.mission.active!;
      const p = randomMissionPoint(config, state, rng);
      if (!p) throw new MissionActionError('No new spot can be drawn right now.');
      a.point = p;
      state.toy.guide = undefined;
      plan.add('mission.onNewTarget', m.randomPoint.onNewTarget, 1, `:new:${now.toISOString()}`);
      plan.event(`The wearer couldn't reach the secret spot – a new one was drawn${m.randomPoint.onNewTarget.length ? `: ${list(m.randomPoint.onNewTarget)}` : ''}.`);
      plan.notify({ audience: 'keyholder', kind: 'mission', title: 'Lockation: new secret spot', message: `The wearer couldn't reach the secret spot – a new one was drawn${m.randomPoint.onNewTarget.length ? ` (${list(m.randomPoint.onNewTarget)})` : ''}.`, key: `mission:${a.id}:new:${now.toISOString()}` });
      break;
    }
    case 'decline': {
      const a = state.mission.active!;
      const name = missionName(config, state);
      pushCapped(state.mission.declineTimes, now.toISOString(), 200);
      plan.event(`The wearer declined the surprise mission to "${name}" (no penalty).`);
      plan.notify({ audience: 'keyholder', kind: 'mission', title: 'Lockation: mission declined', message: `The wearer can't go to "${name}" right now and declined the mission.`, key: `mission:${a.id}:declined` });
      endMission(config, state, 'declined', now, rng);
      break;
    }
    case 'cancel': {
      const a = state.mission.active!;
      plan.event('The keyholder cancelled the surprise mission.');
      plan.notify({ audience: 'wearer', title: '🎯 Mission cancelled', message: 'The keyholder cancelled your surprise mission.', key: `mission:${a.id}:cancelled` });
      endMission(config, state, 'cancelled', now, rng);
      break;
    }
  }
  trackFreeze(state, plan.list, now);
  return { state, consequences: plan.list, events: plan.events, notices: plan.finish() };
}

/** F35 – keyholder starts the key hunt / wearer asks for a new target. Throws `KeyHuntError`. */
export function keyHuntAction(config: LockationConfig, prevState: LockationState, action: KeyHuntAction, role: Actor, selfLock: boolean, ctx: EvalContext): EvalResult {
  const state = cloneState(prevState);
  const plan = new Planner(ctx);
  applyKeyHuntAction(config, state, action, role, selfLock, ctx, plan);
  return { state, consequences: plan.list, events: plan.events, notices: plan.finish() };
}

/** F34 – the `dare` consequence: a mission to a random map place (or a mission target) now – not when one runs. */
export function startDare(config: LockationConfig, prevState: LockationState, minutes: number | undefined, ctx: EvalContext): EvalResult | undefined {
  const m = config.rules.mission;
  if (!m.enabled || prevState.mission.active) return undefined;
  const state = cloneState(prevState);
  const rng = ctx.rng ?? Math.random;
  rollMissionGoals(config, state, ctx.now);
  const places = mapPlaceCandidates(config, state);
  const target = places.length ? placeTarget(config, places[Math.floor(rng() * places.length)]!) : pickMissionTarget(config, state, rng);
  if (!target) return undefined;
  const plan = new Planner(ctx);
  startMission(config, state, target, 'random', minutes ?? m.leadMinutes, ctx.now, plan);
  return { state, consequences: plan.list, events: plan.events.map((e) => e.replace('Surprise mission', '🎯 Dare')), notices: plan.finish() };
}

/** Testing / demo: start a random mission now, ignoring the schedule and the active hours. */
export function startRandomMissionNow(config: LockationConfig, prevState: LockationState, ctx: EvalContext): EvalResult {
  const m = config.rules.mission;
  if (!m.enabled) throw new MissionActionError('Surprise missions are not enabled.');
  if (prevState.mission.active) throw new MissionActionError('A surprise mission is already running.');
  const state = cloneState(prevState);
  const target = pickMissionTarget(config, state, ctx.rng ?? Math.random);
  if (!target) throw new MissionActionError('No mission zone is far enough away right now.');
  const plan = new Planner(ctx);
  startMission(config, state, target, 'random', m.leadMinutes, ctx.now, plan);
  return { state, consequences: plan.list, events: plan.events, notices: plan.finish() };
}

// ---------- F26 surprise zones ----------

export type SurpriseAction = { type: 'release'; zoneId: string };
export class SurpriseActionError extends Error {}

function drawOutcome(outcomes: SurpriseOutcome[], rng: () => number): SurpriseOutcome | undefined {
  const total = outcomes.reduce((a, o) => a + o.weight, 0);
  let r = rng() * total;
  for (const o of outcomes) {
    r -= o.weight;
    if (r < 0) return o;
  }
  return outcomes[outcomes.length - 1];
}

const outcomeOf = (z: Zone, id: string) => z.surprise.outcomes.find((o) => o.id === id);

function releaseSurprise(z: Zone, o: SurpriseOutcome | undefined, st: LockationState['surprise']['zones'][string], by: 'time' | 'keyholder', plan: Planner) {
  const a = st.active!;
  st.active = undefined;
  const cons = o?.onReleased ?? [];
  plan.addStable('surprise.onReleased', cons, `surprise:${z.id}:${a.since}:released`, { kind: 'enter', zoneIds: [z.id] });
  plan.event(`Released from the surprise zone "${z.name}"${by === 'keyholder' ? ' by the keyholder' : ''}${cons.length ? `: ${list(cons)}` : ''}.`);
  plan.notify({ audience: 'wearer', title: '🎁 Released', message: `You may leave "${z.name}" now${cons.length ? ` – ${list(cons)}` : ''}.`, priority: 'high', key: `surprise:${z.id}:${a.since}:released` });
  if (by === 'time') plan.notify({ audience: 'keyholder', kind: 'surprise', title: 'Lockation: surprise zone', message: `The wearer stayed in "${z.name}" long enough and was released.`, key: `surprise:${z.id}:${a.since}:released` });
}

/** Entering draws an outcome (respecting once / repeat + cooldown); leaving during a hold is an early leave. */
function evalSurprise(config: LockationConfig, state: LockationState, entered: string[], left: LeftZone[], ctx: EvalContext, plan: Planner) {
  if (!config.rules.surprise.enabled) return;
  const now = ctx.now;
  for (const l of left) {
    const st = state.surprise.zones[l.id];
    const a = st?.active;
    const z = config.zones.find((x) => x.id === l.id);
    if (!a || !z) continue;
    const o = outcomeOf(z, a.outcomeId);
    if (l.end >= Date.parse(a.until)) {
      releaseSurprise(z, o, st, 'time', plan);
      continue;
    }
    st.active = undefined;
    const cons = o?.onEarlyLeave ?? [];
    plan.addStable('surprise.onEarlyLeave', cons, `surprise:${z.id}:${a.since}:early`, { kind: 'leave', zoneIds: [z.id] });
    plan.event(`Left the surprise zone "${z.name}" too early${cons.length ? `: ${list(cons)}` : ''}.`);
    plan.notify({ audience: 'wearer', title: '🎁 Left too early', message: `You left "${z.name}" before you were released${cons.length ? `: ${list(cons)}` : ''}.`, priority: 'high', key: `surprise:${z.id}:${a.since}:early` });
    plan.notify({ audience: 'keyholder', kind: 'surprise', title: 'Lockation: surprise zone left early', message: `The wearer left "${z.name}" before being released.`, key: `surprise:${z.id}:${a.since}:early` });
  }
  for (const id of entered) {
    const z = config.zones.find((x) => x.id === id);
    if (!z?.roles.includes('surprise') || !z.surprise.outcomes.length) continue;
    const st = (state.surprise.zones[id] ??= { visits: 0 });
    if (st.active) continue;
    if (z.surprise.visits === 'once' && st.visits > 0) continue;
    if (z.surprise.visits === 'repeat' && msSince(st.lastAt, now) < z.surprise.cooldownMinutes * MINUTE) continue;
    const o = drawOutcome(z.surprise.outcomes, ctx.rng ?? Math.random)!;
    const atIso = now.toISOString();
    st.visits += 1;
    st.lastAt = atIso;
    st.lastOutcome = o.label;
    plan.addStable('surprise.onEnter', o.onEnter, `surprise:${id}:${atIso}:enter`, { kind: 'enter', zoneIds: [id] });
    let hold = '';
    if (o.hold !== 'none' && o.holdMinutes) {
      const until = new Date(now.getTime() + o.holdMinutes * MINUTE);
      st.active = { outcomeId: o.id, since: atIso, until: until.toISOString(), mode: o.hold };
      const t = formatLocalTime(until, config.timezone);
      hold =
        o.hold === 'stay'
          ? ` Stay inside for ${formatDuration(o.holdMinutes * 60)} (until ${t}) to be released.`
          : ` Stay inside until the keyholder releases you (at the latest ${t}).`;
      if (o.onEarlyLeave.length) hold += ` Leaving early: ${list(o.onEarlyLeave)}.`;
    }
    plan.event(`Surprise zone "${z.name}": ${o.label}${o.onEnter.length ? ` – ${list(o.onEnter)}` : ''}.`);
    plan.notify({ audience: 'wearer', title: `🎁 Surprise: ${o.label}`, message: `"${z.name}"${o.onEnter.length ? `: ${list(o.onEnter)}.` : '.'}${hold}`, priority: 'high', key: `surprise:${id}:${atIso}:enter`, zoneId: id });
    plan.notify({ audience: 'keyholder', kind: 'surprise', title: 'Lockation: surprise zone', message: `The wearer entered "${z.name}": ${o.label}${o.onEnter.length ? ` (${list(o.onEnter)})` : ''}.`, key: `surprise:${id}:${atIso}:enter` });
  }
}

/** Holds end at their time while the wearer is still inside (leaving is detected by the next location). */
function tickSurprise(config: LockationConfig, state: LockationState, now: Date, plan: Planner) {
  for (const [id, st] of Object.entries(state.surprise.zones)) {
    if (!st.active) continue;
    const z = config.zones.find((x) => x.id === id);
    if (!config.rules.surprise.enabled || !z?.roles.includes('surprise')) {
      st.active = undefined;
      continue;
    }
    if (now.getTime() >= Date.parse(st.active.until)) releaseSurprise(z, outcomeOf(z, st.active.outcomeId), st, 'time', plan);
  }
}

/** Status of a surprise zone for the map: never visited, visited (repeatable), used up (once), or holding the wearer. */
export function surpriseStatus(z: Zone, state: LockationState): 'new' | 'visited' | 'used' | 'holding' {
  const st = state.surprise.zones[z.id];
  if (st?.active) return 'holding';
  if (!st?.visits) return 'new';
  return z.surprise.visits === 'once' ? 'used' : 'visited';
}

/** Keyholder releases the wearer from a surprise zone hold early. */
export function applySurpriseAction(config: LockationConfig, prevState: LockationState, action: SurpriseAction, actor: Actor, ctx: EvalContext, selfLock = false): EvalResult {
  if (actor !== 'keyholder' || selfLock) throw new SurpriseActionError('Only the keyholder can release the wearer from a surprise zone.');
  const z = config.zones.find((x) => x.id === action.zoneId);
  if (!z || !prevState.surprise.zones[z.id]?.active) throw new SurpriseActionError('The wearer is not held in this zone.');
  const state = cloneState(prevState);
  const plan = new Planner(ctx);
  const st = state.surprise.zones[z.id]!;
  releaseSurprise(z, outcomeOf(z, st.active!.outcomeId), st, 'keyholder', plan);
  trackFreeze(state, plan.list, ctx.now);
  return { state, consequences: plan.list, events: plan.events, notices: plan.finish() };
}

// ---------- F27 toy effects that run while a condition holds ----------

/** The "while inside" / "while outside the required zones" effects that should run now. */
/** Toy punishments that run right now: kept-running toy consequences and the leash (F31). */
export function toyPunishments(config: LockationConfig, state: LockationState, now: Date): DesiredToyEffect[] {
  if (!config.rules.toy.enabled) return [];
  const kept: DesiredToyEffect[] = Object.entries(state.toy.kept)
    .filter(([, k]) => !keptEnded(config, state, k, now))
    .map(([id, k]) => ({ source: id, label: k.label, effect: { target: k.target, shape: k.shape, intensity: k.level } }));
  const leash = leashEffect(config, state, now);
  return leash ? [...kept, leash] : kept;
}

/**
 * What should run on the toys: punishments (kept-running consequences, leash) come first; a teasing session (F30) only
 * while no punishment runs (its time keeps running meanwhile); hot / cold (F32) with punishments or alone.
 */
export function desiredToyEffects(config: LockationConfig, state: LockationState, now: Date): DesiredToyEffect[] {
  if (!config.rules.toy.enabled) return [];
  const punish = toyPunishments(config, state, now);
  const guide = guideEffect(config, state);
  if (punish.length) return guide ? [...punish, guide] : punish;
  const tease = teaseEffect(config, state, now);
  if (tease || state.toy.tease.session) return tease ? [tease] : [];
  return guide ? [guide] : [];
}

/** Has the situation of a kept-running toy action ended? */
function keptEnded(config: LockationConfig, state: LockationState, k: KeptToyEffect, now: Date): boolean {
  if (k.endsAt && now.getTime() >= Date.parse(k.endsAt)) return true;
  if (k.zoneIds.some((id) => !config.zones.some((z) => z.id === id))) return true; // zone removed
  if (k.until === 'leave') return !k.zoneIds.some((id) => state.presence[id]);
  if (k.until === 'return') return k.zoneIds.some((id) => state.presence[id]);
  if (k.until === 'released') return state.surprise.zones[k.zoneIds[0] ?? '']?.active?.since !== k.holdSince;
  return false;
}

/** Drop kept-running toy actions whose situation ended (all of them when toy control is off). Pure. */
export function pruneKeptToyEffects(config: LockationConfig, state: LockationState, now: Date): Record<string, KeptToyEffect> {
  const out: Record<string, KeptToyEffect> = {};
  if (!config.rules.toy.enabled) return out;
  for (const [id, k] of Object.entries(state.toy.kept)) if (!keptEnded(config, state, k, now)) out[id] = k;
  return out;
}

const zoneNames = (config: LockationConfig, ids: string[]) => ids.map((id) => `"${config.zones.find((z) => z.id === id)?.name ?? id}"`).join(' or ');

function hashKey(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * F27 – register the "keep running" toy actions of an evaluation in `state.toy.kept` (not stacked: the same rule,
 * zone(s), target and pattern run only once), apply intensity changes (they stick until the effect ends) and stops to
 * kept effects. Returns the new `kept` and the indexes of the consequences that are kept (the caller does not send those
 * as one-off actions). A `keep` whose ending does not fit the trigger falls back to a one-off `play`.
 */
export function keepToyConsequences(
  config: LockationConfig,
  state: LockationState,
  list: PlannedConsequence[],
  now: Date,
): { kept: Record<string, KeptToyEffect>; handled: Set<number> } {
  const kept: Record<string, KeptToyEffect> = { ...state.toy.kept };
  const handled = new Set<number>();
  if (!config.rules.toy.enabled) return { kept, handled };
  list.forEach((p, i) => {
    if (p.consequence.type !== 'toy') return;
    const c = p.consequence as ToyConsequence;
    if (c.action === 'play' && c.keep) {
      const k = c.keep;
      const ctx = p.context;
      const hold = ctx ? state.surprise.zones[ctx.zoneIds[0] ?? '']?.active : undefined;
      const fits =
        k.until === 'time' ||
        (k.until === 'leave' && ctx?.kind === 'enter') ||
        (k.until === 'return' && ctx?.kind === 'leave') ||
        (k.until === 'released' && ctx?.kind === 'enter' && p.source === 'surprise.onEnter' && !!hold);
      if (!fits || (k.until !== 'time' && !ctx?.zoneIds.length)) return;
      handled.add(i);
      const zoneIds = k.until === 'time' ? [] : ctx!.zoneIds;
      const id = `k${hashKey(JSON.stringify([p.source, zoneIds, c.target, c.shape ?? 'pulse', k.until]))}`;
      if (kept[id]) return; // already running – no stacking
      const minutes = k.until === 'time' ? (k.minutes ?? 30) : k.minutes;
      const endsAt = minutes ? new Date(now.getTime() + minutes * MINUTE) : undefined;
      const names = zoneNames(config, zoneIds);
      const label =
        k.until === 'leave'
          ? `until you leave ${names}`
          : k.until === 'return'
            ? `until you are back in ${names}`
            : k.until === 'released'
              ? `until you are released from ${names}`
              : `until ${formatLocalTime(endsAt!, config.timezone)}`;
      kept[id] = {
        label: k.until !== 'time' && endsAt ? `${label} (at the latest ${formatLocalTime(endsAt, config.timezone)})` : label,
        target: c.target,
        shape: c.shape ?? 'pulse',
        level: Math.max(0, Math.min(100, c.intensity ?? 50)),
        until: k.until,
        zoneIds,
        ...(k.until === 'released' ? { holdSince: hold!.since } : {}),
        startedAt: now.toISOString(),
        ...(endsAt ? { endsAt: endsAt.toISOString() } : {}),
      };
    } else if (c.action === 'intensity' || c.action === 'stop') {
      for (const [id, e] of Object.entries(kept)) {
        if (!targetsOverlap(c.target, e.target)) continue;
        if (c.action === 'stop') delete kept[id];
        else kept[id] = { ...e, level: Math.max(0, Math.min(100, c.delta !== undefined ? e.level + c.delta : (c.intensity ?? 50))) };
      }
    }
  });
  return { kept, handled };
}
