/** Engine state, stored in Chaster session data under `lockation`. */
import { z } from 'zod';
import { KeptToyEffectSchema, MAX_TOYS, RunningToyEffectSchema, ToySchema } from './toys.js';
import type { Consequence } from './consequences.js';
import { type LockationConfig, zonesWithRole } from './config.js';
import { adjustForQuietHours, isInQuietHours, MINUTE } from './time.js';

const iso = z.string();

const TravelModeStateSchema = z
  .object({
    totalKm: z.number().default(0),
    kmToday: z.number().default(0),
    pendingKm: z.number().default(0),
    /** Required distance: current period (index from the lock start) and its kilometres; `done` = no further period. */
    period: z.object({ index: z.number().int().default(0), km: z.number().default(0), done: z.boolean().default(false) }).default({}),
    /** Forbidden mode detected since; penalties applied so far. */
    violation: z.object({ since: iso, penalties: z.number().int().default(0) }).optional(),
  })
  .default({});

/** One required check-in deadline ("slot"): `*` = anywhere, else a zone id. */
const SlotSchema = z.object({
  lastValidAt: iso.optional(),
  nextDeadline: iso.optional(),
  missedCount: z.number().default(0),
  /** A deadline was missed and no valid check-in has happened since (recovery → onSuccess once). */
  missedSinceValid: z.boolean().optional(),
  /** Deadline for which the "check-in due soon" warning was sent. */
  warnedFor: iso.optional(),
});
export type SlotState = z.infer<typeof SlotSchema>;

/** A stay in a forbidden zone with its escalation progress. */
const VisitSchema = z.object({
  /** Start of the counted stay (entry, or window start if the wearer was already inside). */
  since: iso,
  lastInside: iso,
  /** Set when the wearer has clearly left; a re-entry within `repeatEvery` continues the visit. */
  leftAt: iso.optional(),
  penalties: z.number().int().default(0),
  lastPenaltyAt: iso.optional(),
  /** Number of the last warning step sent (0 = first warning, n = warning after the n-th penalty). */
  warnedStep: z.number().int().default(-1),
});
export type VisitState = z.infer<typeof VisitSchema>;

export const LockationStateSchema = z.object({
  v: z.literal(2).default(2),
  startedAt: iso,
  lastAttemptAt: iso.optional(),
  lastAccepted: z.object({ lat: z.number(), lng: z.number(), accuracy: z.number(), at: iso }).optional(),
  privacyOverride: z.literal('zone_only').optional(),
  required: z
    .object({
      slots: z.record(SlotSchema).default({}),
      /** Last time the "must stay inside" window rule was applied (cooldown). */
      windowLastTriggered: iso.optional(),
    })
    .default({}),
  forbidden: z.object({ visits: z.record(VisitSchema).default({}) }).default({}),
  reward: z
    .object({
      lastTriggered: z.record(iso).default({}),
      day: z.string().default(''),
      countToday: z.number().default(0),
      countByZone: z.record(z.number()).default({}),
    })
    .default({}),
  /** F5 – travel: mode detection (anchor = last counted point) and the counters per mode. */
  travel: z
    .object({
      day: z.string().default(''),
      motion: z
        .object({
          mode: z.enum(['still', 'foot', 'vehicle']).default('still'),
          since: iso.optional(),
          lastAt: iso.optional(),
          /** Exact also in zone-only mode (F9 exception: distances / vehicle detection need it); never shown. */
          anchor: z.object({ lat: z.number(), lng: z.number(), at: iso, acc: z.number() }).optional(),
          /** A first fast location, not yet confirmed as vehicle (a GPS outlier if the next one comes back). */
          candidate: z.object({ lat: z.number(), lng: z.number(), at: iso, acc: z.number() }).optional(),
          /** In a vehicle: slow since (back on foot after `backOnFootMinutes`). */
          slowSince: iso.optional(),
        })
        .default({}),
      foot: TravelModeStateSchema,
      vehicle: TravelModeStateSchema,
    })
    .default({}),
  hunt: z
    .object({
      /** Sequence mode: index of the current checkpoint. Any-order mode: equals `found.length`. */
      index: z.number().int().default(0),
      found: z.array(z.string()).default([]),
      /** Random route (checkpoint ids in hunt order), drawn when a randomized hunt starts. */
      route: z.array(z.string()).optional(),
      /** not_started → active ⇄ paused → completed | failed (timeout, wearer abort) | aborted (keyholder). */
      status: z.enum(['not_started', 'active', 'paused', 'completed', 'failed', 'aborted']).default('active'),
      startedAt: iso.optional(),
      pausedAt: iso.optional(),
      /** Total paused time (ms) – extends the time limit. */
      pausedMs: z.number().default(0),
      lastWrongAt: iso.optional(),
      lastDistanceBand: z.string().optional(),
    })
    .default({}),
  /** F25 – surprise missions. */
  mission: z
    .object({
      active: z
        .object({
          id: z.string(),
          /** '' for a secret spot (F32 – `point`). */
          zoneId: z.string(),
          /** F34: a map place has a name and its id. */
          point: z.object({ lat: z.number(), lng: z.number(), radiusM: z.number(), name: z.string().optional(), placeId: z.string().optional() }).optional(),
          /** F34 – stay: when the wearer arrived (reset when leaving early). */
          arrivedAt: iso.optional(),
          issuedAt: iso,
          dueAt: iso,
          by: z.enum(['random', 'keyholder']),
          warned: z.boolean().default(false),
        })
        .optional(),
      /** When the next random mission comes (within the active hours). */
      nextRandomAt: iso.optional(),
      declineDay: z.string().default(''),
      declinesToday: z.number().default(0),
      succeeded: z.number().default(0),
      failed: z.number().default(0),
      declined: z.number().default(0),
      last: z.object({ zoneId: z.string(), placeId: z.string().optional(), name: z.string().optional(), outcome: z.enum(['success', 'failed', 'declined', 'cancelled']), at: iso }).optional(),
      /** Mission goals: accomplished missions in the current day / week (lock timezone); `…Full` = not the lock's first. */
      goals: z
        .object({ day: z.string().default(''), dayDone: z.number().int().default(0), dayFull: z.boolean().default(false), week: z.string().default(''), weekDone: z.number().int().default(0), weekFull: z.boolean().default(false) })
        .default({}),
    })
    .default({}),
  /** F27 – connected toys (the Webhook ID is never stored here – only by the adapter). */
  toy: z
    .object({
      connectedAt: iso.optional(),
      verifiedAt: iso.optional(),
      disclaimerVersion: z.number().int().optional(),
      toys: z.array(ToySchema).max(MAX_TOYS).default([]),
      emergencyStops: z.number().default(0),
      /** Toy actions that keep running until their situation ends (by id). */
      kept: z.record(KeptToyEffectSchema).default({}),
      /** Effects running now, per toy channel (renewed before they end by themselves). */
      running: z.record(RunningToyEffectSchema).default({}),
      /** F32 – the toy guide: the target key, the level and (if shown) the distance at the last location. */
      guide: z.object({ key: z.string(), level: z.number().int(), at: iso, distance: z.string().optional() }).optional(),
      /** F31 – the leash: the nearest active leash zone and the level at the last location (no position). */
      leash: z.object({ zoneId: z.string(), level: z.number().int(), at: iso }).optional(),
      /** F30 – teasing: the next start, today's count, the running session. */
      tease: z
        .object({
          nextAt: iso.optional(),
          warnedFor: iso.optional(),
          day: z.string().default(''),
          count: z.number().int().default(0),
          session: z.object({ id: z.string(), startedAt: iso, endsAt: iso, style: z.enum(['random', 'build', 'denial']) }).optional(),
        })
        .default({}),
    })
    .default({}),
  /** F26 – surprise zones: visits, last outcome and a running hold (stay / keyholder release). */
  surprise: z
    .object({
      zones: z
        .record(
          z.object({
            visits: z.number().default(0),
            lastAt: iso.optional(),
            lastOutcome: z.string().optional(),
            active: z.object({ outcomeId: z.string(), since: iso, until: iso, mode: z.enum(['stay', 'keyholder']) }).optional(),
          }),
        )
        .default({}),
    })
    .default({}),
  /** Last run of the enter / leave actions per zone (cooldown). */
  zoneActions: z.record(z.object({ lastEnter: iso.optional(), lastLeave: iso.optional() })).default({}),
  /** F14 – zones the wearer is currently in (since = first seen, lastSeen = latest observation inside). */
  presence: z.record(z.object({ since: iso, lastSeen: iso })).default({}),
  tracking: z
    .object({
      deviceUser: z.string().optional(),
      pairedAt: iso.optional(),
      lastSeenAt: iso.optional(),
      nextHeartbeat: iso.optional(),
      missedCount: z.number().default(0),
      waypointsHash: z.string().optional(),
      trackedCount: z.number().default(0),
      /** OwnTracks monitoring mode last sent to the phone (1 significant, 2 move). */
      monitoring: z.number().int().optional(),
      /** OwnTracks report interval (s) last sent to the phone. */
      locatorInterval: z.number().int().optional(),
      /** Heartbeat deadline for which the missing-signal warning was sent. */
      warnedFor: iso.optional(),
      /** First manual send (OwnTracks ↑) after pairing – completes the setup. */
      verifiedAt: iso.optional(),
    })
    .default({}),
  /** Live-only locks: next random verification picture. */
  nextLiveVerification: iso.optional(),
  /** Summary of the last configuration change during the lock, shown to the wearer until acknowledged. */
  rulesChanged: z.object({ at: iso, summary: z.array(z.string()).max(50) }).optional(),
  freezeUntil: iso.optional(),
  /** F29 – sealed rules: peeking at the settings. */
  seal: z.object({ peekUntil: iso.optional(), peeks: z.number().int().default(0) }).default({}),
  /** F35 – the key hunt. */
  keyHunt: z
    .object({
      status: z.enum(['waiting', 'active', 'found', 'givenUp']).default('waiting'),
      startAt: iso.optional(),
      startedAt: iso.optional(),
      target: z.object({ lat: z.number(), lng: z.number(), radiusM: z.number(), name: z.string().optional(), zoneId: z.string().optional(), placeId: z.string().optional() }).optional(),
      targetAt: iso.optional(),
      /** Offset of the shrinking circle's centre from the key (metres, at the start). */
      circleOffset: z.object({ north: z.number(), east: z.number() }).optional(),
      dueAt: iso.optional(),
      /** Distance / direction / hint at the last location (never the position). */
      lastHint: z.string().optional(),
      failures: z.number().int().default(0),
      rerolls: z.number().int().default(0),
      foundAt: iso.optional(),
      /** The wearer gave up (counts as failed). */
      givenUpAt: iso.optional(),
    })
    .default({}),
  /** F33 – the intensity curve: level, the last time step, violations towards the next level. */
  escalation: z
    .object({ level: z.number().int().min(1).default(1), stepAt: iso.optional(), violations: z.number().int().default(0), lastPenaltyAt: iso.optional(), changedAt: iso.optional() })
    .default({}),
  /** F28 – random scenarios: the active one, the next trigger times and the recent draws. */
  scenario: z
    .object({
      activeId: z.string().optional(),
      since: iso.optional(),
      endsAt: iso.optional(),
      /** The previous scenario (weighted draws never repeat it right away). */
      lastId: z.string().optional(),
      nextScheduledAt: iso.optional(),
      nextRandomAt: iso.optional(),
      /** Places of the scenarios the wearer confirmed (position keys) – only those scenarios are drawn. */
      confirmedPlaces: z.array(z.string()).max(1000).default([]),
      placesConfirmedAt: iso.optional(),
      history: z.array(z.object({ id: z.string(), name: z.string(), at: iso, endedAt: iso.optional(), by: z.string(), gaveUp: z.boolean().optional() })).max(50).default([]),
    })
    .default({}),
  checkinCount: z.number().default(0),
  acceptedCount: z.number().default(0),
});

export type LockationState = z.infer<typeof LockationStateSchema>;

// ---------- required slots ----------

export interface RequiredSlot {
  key: string;
  /** Display name ("anywhere", a zone name, or "Home or Work"). */
  name: string;
  /** Zones that satisfy the slot; `null` = anywhere. */
  zoneIds: string[] | null;
  intervalMinutes: number;
  graceMinutes: number;
  onMissed: Consequence[];
  onSuccess: Consequence[];
}

export const ANYWHERE_SLOT = '*';

export function requiredSlots(config: LockationConfig): RequiredSlot[] {
  const r = config.rules.required;
  if (!r.enabled) return [];
  const out: RequiredSlot[] = [];
  if (r.anywhere) {
    out.push({ key: ANYWHERE_SLOT, name: 'anywhere', zoneIds: null, intervalMinutes: r.intervalMinutes, graceMinutes: r.graceMinutes, onMissed: r.onMissed, onSuccess: r.onSuccess });
  }
  const zones = zonesWithRole(config, 'required').filter((z) => z.required.intervalCheckins);
  for (const z of zones) {
    out.push({
      key: z.id,
      name: z.name,
      zoneIds: [z.id],
      intervalMinutes: z.required.intervalMinutes ?? r.intervalMinutes,
      graceMinutes: z.required.graceMinutes ?? r.graceMinutes,
      onMissed: [...r.onMissed, ...z.required.onMissed],
      onSuccess: [...r.onSuccess, ...z.required.onSuccess],
    });
  }
  return out;
}

export function computeDeadline(config: LockationConfig, from: Date, slot?: Pick<RequiredSlot, 'intervalMinutes'>): Date {
  const r = config.rules.required;
  const interval = slot?.intervalMinutes ?? r.intervalMinutes;
  return adjustForQuietHours(new Date(from.getTime() + interval * MINUTE), r.quietHours, config.timezone);
}

/** Add missing slots (deadline from `from`) and drop slots that are no longer configured. Mutates `state`. */
export function syncSlots(config: LockationConfig, state: LockationState, from: Date) {
  const slots = requiredSlots(config);
  const keys = new Set(slots.map((s) => s.key));
  for (const k of Object.keys(state.required.slots)) if (!keys.has(k)) delete state.required.slots[k];
  for (const s of slots) {
    if (!state.required.slots[s.key]) state.required.slots[s.key] = { missedCount: 0, nextDeadline: computeDeadline(config, from, s).toISOString() };
  }
}

/** Earliest deadline over all slots (for the lock page action and the unlock blocker). */
export function earliestDeadline(state: LockationState): { key: string; deadline: Date } | undefined {
  let best: { key: string; deadline: Date } | undefined;
  for (const [key, s] of Object.entries(state.required.slots)) {
    if (!s.nextDeadline) continue;
    const d = new Date(s.nextDeadline);
    if (!best || d < best.deadline) best = { key, deadline: d };
  }
  return best;
}

/** Next missing-signal deadline after `from`; deadlines inside quiet hours move to their end + one full period. */
export function nextHeartbeatFrom(config: LockationConfig, from: Date): Date {
  const tr = config.tracking;
  const hb = tr.heartbeatMinutes * MINUTE;
  const due = new Date(from.getTime() + hb);
  if (tr.quietHours && isInQuietHours(due, tr.quietHours, config.timezone)) {
    return new Date(adjustForQuietHours(due, tr.quietHours, config.timezone).getTime() + hb);
  }
  return due;
}

// ---------- lifecycle ----------

export function initialState(config: LockationConfig, startedAt: Date): LockationState {
  const state = LockationStateSchema.parse({ startedAt: startedAt.toISOString() });
  if (config.rules.hunt.start === 'auto') state.hunt.startedAt = startedAt.toISOString();
  else state.hunt.status = 'not_started';
  syncSlots(config, state, startedAt);
  if (config.tracking.enabled) {
    state.tracking.nextHeartbeat = nextHeartbeatFrom(config, startedAt).toISOString();
  }
  return state;
}

/** Parse stored state; returns a fresh state when missing or corrupt. Slots are synced to the config. */
export function loadState(raw: unknown, config: LockationConfig, fallbackStart: Date, now: Date = fallbackStart): LockationState {
  const res = LockationStateSchema.safeParse(raw);
  const state = res.success ? res.data : initialState(config, fallbackStart);
  syncSlots(config, state, now);
  return state;
}

export function effectivePrivacy(config: LockationConfig, state: LockationState) {
  return state.privacyOverride ?? config.privacy.coordinates;
}

export function cloneState(s: LockationState): LockationState {
  return JSON.parse(JSON.stringify(s)) as LockationState;
}
