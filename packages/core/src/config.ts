/**
 * Lock configuration schema (stored as the Chaster extension `config`).
 *
 * Version 2: zones carry roles (required and/or reward, or forbidden, or neutral) and per-zone settings; required zones
 * can have "must stay inside" windows; forbidden zones escalate with warnings. (Version 1 was dropped before the beta –
 * there is no migration.)
 */
import { z } from 'zod';
import { ConsequenceListSchema, type Consequence } from './consequences.js';
import { TOY_SHAPES, ToyTargetSchema } from './toys.js';
import { CountLimitSchema, KmLimitSchema } from './periods.js';
import { windowInstances } from './time.js';

export const CONFIG_VERSION = 2;
export const MIN_RADIUS_M = 20;
/** Below this radius the config editor warns that indoor GPS may be less precise than the zone. */
export const SMALL_RADIUS_HINT_M = 100;
/** Max. zones + hunt checkpoints per lock (iOS monitors at most 20 regions per app → everything can be synced to OwnTracks). */
export const MAX_PLACES = 20;
export const MAX_RADIUS_M = 50_000;
export const MAX_WINDOWS = 10;

const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);
const radiusM = z.number().min(MIN_RADIUS_M).max(MAX_RADIUS_M);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM');
const minutes = (max: number) => z.number().int().min(0).max(max);

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** A daily time window in the lock timezone; may cross midnight (it then belongs to the day it starts). */
export const WindowSchema = z.object({
  start: hhmm,
  end: hhmm,
  /** Days on which the window starts. Missing/empty = every day. */
  days: z.array(z.enum(WEEKDAYS)).max(7).optional(),
});
export type TimeWindow = z.infer<typeof WindowSchema>;

export const MatchModeSchema = z.enum(['lenient', 'strict']);
export const ZoneRoleSchema = z.enum(['required', 'reward', 'forbidden', 'surprise']);
export type ZoneRole = z.infer<typeof ZoneRoleSchema>;

/** F17 – the keyholder confirmed that a flagged place is intentionally hard to reach. */
export const ReachabilityAckSchema = z.object({
  reasons: z.array(z.string().min(1).max(60)).min(1).max(10),
  at: z.string().max(40),
});

/** ✋ How a required zone takes part in manual check-ins (see `requiredSlots`). */
export const ZONE_MANUAL = ['global', 'own', 'none'] as const;
export type ZoneManual = (typeof ZONE_MANUAL)[number];

const ZoneRequiredSchema = z
  .object({
    /**
     * ✋ Manual check-ins (the wearer taps "Check in" here): `global` = one of the places of the global rule (one shared
     * deadline), `own` = an own rule with its own deadline, `none` = no manual check-ins here.
     */
    manual: z.enum(ZONE_MANUAL).default('global'),
    /** Own rule (`manual: own`) – unset values come from the global rule. */
    intervalMinutes: z.number().int().min(1).max(43_200).optional(),
    graceMinutes: minutes(1440).optional(),
    warnBeforeMinutes: z.number().int().min(5).max(1440).optional(),
    /** Own rule: active hours (the deadline clock only runs inside; empty = around the clock; unset = the global ones). */
    hours: z.array(WindowSchema).max(MAX_WINDOWS).optional(),
    blockUnlock: z.boolean().optional(),
    /** Own rule: its consequences (the global rule's don't apply to it). */
    onMissed: ConsequenceListSchema,
    onSuccess: ConsequenceListSchema,
    /** 📡 "Must stay inside" windows – checked automatically on every location (needs background tracking). */
    stayWindows: z.array(WindowSchema).max(MAX_WINDOWS).default([]),
    /** Arrive within N minutes after a window starts (0 = no time to arrive; unset = the global value). */
    arriveWithinMinutes: z.number().int().min(0).max(240).optional(),
    /** Push N minutes before a window starts (0 = none; unset = the global value). */
    remindBeforeMinutes: z.number().int().min(0).max(240).optional(),
    onOutsideDuringWindow: ConsequenceListSchema,
    /** Inside N minutes in a row during a window → `onInsideDuringWindow` (0 = on arrival; unset = the global value). */
    insideMinutes: z.number().int().min(0).max(1440).optional(),
    /** Added to the global "inside during a window" consequences (e.g. unfreeze). */
    onInsideDuringWindow: ConsequenceListSchema,
  })
  .default({});

/** Forbidden-zone escalation timings. `null` switches a warning off; `undefined` (per zone) inherits the rule value. */
const nullableMinutes = (max: number) => minutes(max).nullable();

const ZoneForbiddenSchema = z
  .object({
    /** Forbidden only during these windows. Empty = always forbidden. */
    windows: z.array(WindowSchema).max(MAX_WINDOWS).default([]),
    firstWarningAfterMinutes: nullableMinutes(1440).optional(),
    firstPenaltyAfterMinutes: minutes(1440).optional(),
    repeatEveryMinutes: z.number().int().min(5).max(10_080).optional(),
    repeatWarningAfterMinutes: nullableMinutes(10_080).optional(),
    /** Extra punishment for this zone, applied after the rule's common list at every penalty. */
    onEnter: ConsequenceListSchema,
  })
  .default({});

const ZoneRewardSchema = z
  .object({
    cooldownMinutes: minutes(10_080).optional(),
    /** At most N rewards in this zone per period (unset = only the rule's overall limit). */
    atMost: CountLimitSchema(1, 1000).optional(),
    dwellMinutes: minutes(1440).optional(),
    onEnter: ConsequenceListSchema,
  })
  .default({});

/**
 * F26 – one possible outcome of a surprise zone. On entering, one outcome is drawn (by weight). It may hold the wearer
 * inside: `stay` = released after `holdMinutes`, `keyholder` = released by the keyholder (at the latest after `holdMinutes`).
 */
export const SurpriseOutcomeSchema = z.object({
  id,
  /** Shown to the wearer when it happens, e.g. "Treasure!" or "Trap – stay 20 minutes". */
  label: z.string().min(1).max(80),
  weight: z.number().int().min(1).max(100).default(1),
  onEnter: ConsequenceListSchema,
  hold: z.enum(['none', 'stay', 'keyholder']).default('none'),
  holdMinutes: z.number().int().min(1).max(1440).optional(),
  onReleased: ConsequenceListSchema,
  onEarlyLeave: ConsequenceListSchema,
});
export type SurpriseOutcome = z.infer<typeof SurpriseOutcomeSchema>;

const ZoneSurpriseSchema = z
  .object({
    /** `once`: only the first visit counts; `repeat`: every visit after the cooldown draws again. */
    visits: z.enum(['once', 'repeat']).default('once'),
    cooldownMinutes: minutes(10_080).default(60),
    outcomes: z.array(SurpriseOutcomeSchema).max(10).default([]),
  })
  .default({});

/** Actions when entering / leaving a zone – independent of the zone's role (neutral zones too). */
const ZoneActionsSchema = z
  .object({
    onEnter: ConsequenceListSchema,
    onLeave: ConsequenceListSchema,
    /** "On leave" only after at least this long inside (e.g. 45 min at the gym). */
    minStayMinutes: minutes(1440).default(0),
    /** Minimum time between two runs of the same action. */
    cooldownMinutes: minutes(10_080).default(0),
  })
  .default({});

/** F31 – the invisible leash: outside the zone a toy runs, stronger with the distance. */
const ZoneLeashSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Nothing up to this distance from the zone's edge. */
    startM: z.number().int().min(0).max(50_000).default(200),
    /** The maximum intensity from this distance on. */
    maxM: z.number().int().min(10).max(100_000).default(2000),
    intensity: z.object({ min: z.number().int().min(0).max(100).default(10), max: z.number().int().min(0).max(100).default(70) }).default({}),
    target: ToyTargetSchema.default({ bodyPart: 'all' }),
    shape: z.enum(TOY_SHAPES).default('wave'),
    /** Only in these time windows (empty = always). */
    windows: z.array(WindowSchema).max(MAX_WINDOWS).default([]),
  })
  .default({});

export const ZoneSchema = z.object({
  id,
  name: z.string().min(1).max(60),
  lat,
  lng,
  radiusM,
  /** Empty = neutral. `forbidden` excludes every other role. */
  roles: z.array(ZoneRoleSchema).max(2).default([]),
  /** Overrides the lock-wide match mode. */
  matchMode: MatchModeSchema.optional(),
  required: ZoneRequiredSchema,
  forbidden: ZoneForbiddenSchema,
  reward: ZoneRewardSchema,
  surprise: ZoneSurpriseSchema,
  actions: ZoneActionsSchema,
  /** F31 – leash zone. */
  leash: ZoneLeashSchema,
  /** F31 – the leash rests while the wearer is inside (e.g. work). */
  free: z.boolean().default(false),
  reachabilityAck: ReachabilityAckSchema.optional(),
});
export type Zone = z.infer<typeof ZoneSchema>;


export const CheckpointSchema = z.object({
  id,
  name: z.string().min(1).max(60),
  lat,
  lng,
  radiusM,
  hint: z.string().max(500).default(''),
  matchMode: MatchModeSchema.optional(),
  reachabilityAck: ReachabilityAckSchema.optional(),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;

const RequiredRuleSchema = z
  .object({
    enabled: z.boolean().default(false),
    /**
     * ✋ Manual check-ins on/off (all of them – also zones with an own rule). The values below are the global rule: one
     * deadline, met by a tap in any zone that follows it (`manual: global`), and the defaults of own rules.
     */
    manual: z.boolean().default(false),
    /** 📡 "Stay inside" windows on/off (the zones' windows are kept but ignored while off). */
    stay: z.boolean().default(false),
    intervalMinutes: z.number().int().min(1).max(43_200).default(240),
    graceMinutes: minutes(1440).default(5),
    /** Optional warning N minutes before a deadline. */
    warnBeforeMinutes: z.number().int().min(5).max(1440).optional(),
    /** Active hours: the deadline clock only runs inside (empty = around the clock). */
    hours: z.array(WindowSchema).max(MAX_WINDOWS).default([]),
    /** While a check-in of this rule is overdue, the wearer cannot unlock. */
    blockUnlock: z.boolean().default(false),
    onSuccess: ConsequenceListSchema,
    /** A manual check-in outside every zone that takes part in manual check-ins. */
    onOutside: ConsequenceListSchema,
    onMissed: ConsequenceListSchema,
    // 📡 "Must stay inside" windows (automatic) – defaults for all zones.
    /** Arrive within N minutes after a window starts (unset = none). */
    arriveWithinMinutes: z.number().int().min(1).max(240).optional(),
    /** Push N minutes before a window starts (unset = none). */
    remindBeforeMinutes: z.number().int().min(1).max(240).optional(),
    onOutsideDuringWindow: ConsequenceListSchema,
    windowCooldownMinutes: minutes(10_080).default(10),
    /** Inside N minutes in a row during a window → `onInsideDuringWindow`, once per window (0 = on arrival). */
    insideMinutes: minutes(1440).default(30),
    /** E.g. unfreeze or remove time – the reward for staying inside. */
    onInsideDuringWindow: ConsequenceListSchema,
  })
  .default({});

const ForbiddenRuleSchema = z
  .object({
    enabled: z.boolean().default(false),
    firstWarningAfterMinutes: nullableMinutes(1440).default(2),
    firstPenaltyAfterMinutes: minutes(1440).default(5),
    repeatEveryMinutes: z.number().int().min(5).max(10_080).default(5),
    repeatWarningAfterMinutes: nullableMinutes(10_080).default(1),
    onEnter: ConsequenceListSchema,
  })
  .default({});

const RewardRuleSchema = z
  .object({
    enabled: z.boolean().default(false),
    cooldownMinutes: minutes(10_080).default(180),
    /** Overall cap across all reward zones per period (zones may have their own, lower caps). */
    atMost: CountLimitSchema(1, 1000).default({ count: 1, per: 'day' }),
    /** Minutes of continuous presence required before the reward (0 = immediately). */
    dwellMinutes: minutes(1440).default(0),
    onEnter: ConsequenceListSchema,
  })
  .default({});

export const TrackingSchema = z
  .object({
    enabled: z.boolean().default(true),
    heartbeatMinutes: z.number().int().min(15).max(10_080).default(20),
    onHeartbeatMissed: ConsequenceListSchema,
    maxDelayMinutes: z.number().int().min(1).max(10_080).default(120),
    /** OwnTracks monitoring mode provisioned on pairing. `auto` → move if heartbeat < 60 min or forbidden zones exist. */
    owntracksMode: z.enum(['auto', 'move', 'significant']).default('auto'),
    /** No missing-signal penalties or warnings during these hours. */
    quietHours: z.object({ start: hhmm, end: hhmm }).optional(),
    /** Warn the wearer N minutes before a missing-signal penalty (10 ≤ N < heartbeatMinutes). */
    warnBeforeMinutes: z.number().int().min(10).max(10_079).optional(),
  })
  .default({});

/** F5 – travel modes: on foot (walking, running) and vehicle (bike, bus, car, train, …). */
export const TRAVEL_MODES = ['foot', 'vehicle'] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];

const TravelModeRuleSchema = z
  .object({
    /** Counter: every full `stepKm` in this mode, `onStep` applies. */
    goals: z
      .object({
        enabled: z.boolean().default(false),
        stepKm: z.number().min(0.1).max(1000).default(1),
        /** At most this distance per period counts towards the goals (unset = no limit). */
        cap: KmLimitSchema.optional(),
        onStep: ConsequenceListSchema,
      })
      .default({}),
    /** At least `km` in this mode per hour / day / week (calendar; the first, partial period is not checked) or per lock (blocks unlocking). */
    required: z
      .object({
        enabled: z.boolean().default(false),
        km: z.number().min(0.1).max(10_000).default(5),
        per: z.enum(['hour', 'day', 'week', 'lock']).default('day'),
        onMissed: ConsequenceListSchema,
        /** Time consequences scaled by the missing kilometres (rounded up). */
        perMissingKm: z.boolean().default(false),
      })
      .default({}),
    /** This mode is not allowed: warning (grace), then penalties repeating while it lasts. */
    forbidden: z
      .object({
        enabled: z.boolean().default(false),
        graceMinutes: z.number().int().min(0).max(60).default(0),
        repeatEveryMinutes: z.number().int().min(5).max(1440).default(15),
        onDetected: ConsequenceListSchema,
        allowedWindows: z.array(WindowSchema).max(MAX_WINDOWS).default([]),
        /** Allowed up to this distance per period (unset = never allowed). */
        allowance: KmLimitSchema.optional(),
      })
      .default({}),
  })
  .default({});
export type TravelModeRule = z.infer<typeof TravelModeRuleSchema>;

const TravelRuleSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Faster than this = vehicle (bikes included). */
    vehicleKmh: z.number().min(8).max(60).default(15),
    /** Slow this long after a vehicle = on foot again (bus stops and jams stay "vehicle"). */
    backOnFootMinutes: z.number().int().min(1).max(30).default(3),
    foot: TravelModeRuleSchema,
    vehicle: TravelModeRuleSchema,
  })
  .default({});

/** F32 – a toy guides the wearer to a target (hot / cold). */
export const ToyGuideSchema = z
  .object({
    target: ToyTargetSchema.default({ bodyPart: 'all' }),
    shape: z.enum(TOY_SHAPES).default('wave'),
    /** Nothing beyond this distance from the target's edge … */
    startM: z.number().int().min(20).max(50_000).default(2000),
    /** … the maximum within this distance. */
    maxM: z.number().int().min(0).max(10_000).default(50),
    intensity: z.object({ min: z.number().int().min(0).max(100).default(10), max: z.number().int().min(0).max(100).default(80) }).default({}),
    /** closer: stronger the closer; farther: the opposite – the target is the calm spot. */
    direction: z.enum(['closer', 'farther']).default('closer'),
    showDistance: z.enum(['none', 'band', 'metres']).default('none'),
  })
  .default({});
export type ToyGuide = z.infer<typeof ToyGuideSchema>;

const HuntRuleSchema = z
  .object({
    enabled: z.boolean().default(false),
    checkpoints: z.array(CheckpointSchema).max(MAX_PLACES).default([]),
    /** `all` = hint + all checkpoints pinned on the map (wrong guesses are disabled). */
    /** `toy` (F32) = hints plus a toy guide to the next checkpoint. */
    reveal: z.enum(['all', 'hint', 'distance', 'map', 'toy']).default('all'),
    toyGuide: ToyGuideSchema,
    order: z.enum(['sequence', 'any']).default('sequence'),
    /**
     * Random route: when the hunt starts, between `min` and `max` of the checkpoints (the pool) are drawn in random order.
     * Nobody knows the route in advance – this makes hunts possible on self-locks.
     */
    random: z
      .object({ enabled: z.boolean().default(false), min: z.number().int().min(1).max(MAX_PLACES).default(2), max: z.number().int().min(1).max(MAX_PLACES).default(4) })
      .default({}),
    wrongCooldownMinutes: minutes(1440).default(5),
    timeLimitMinutes: z.number().int().min(10).max(525_600).optional(),
    blockUnlockUntilComplete: z.boolean().default(false),
    /** How the hunt starts: with the lock, by the wearer, by the keyholder, or at a scheduled time. Keyholder can always force-start. */
    start: z.enum(['auto', 'wearer', 'keyholder', 'scheduled']).default('auto'),
    /** Scheduled start: absolute time (ISO) … */
    startAt: z.string().max(40).optional(),
    /** … or minutes after the lock started. */
    startAfterMinutes: z.number().int().min(0).max(525_600).optional(),
    /** Who may pause and resume a running hunt. A pause stops the time limit; checkpoints don't count while paused. */
    pauseBy: z.enum(['nobody', 'keyholder', 'both']).default('keyholder'),
    /** The wearer may abort the hunt (counts as failed and applies `onAbort`). The keyholder can always abort without consequences. */
    wearerCanAbort: z.boolean().default(true),
    onAbort: ConsequenceListSchema,
    onCheckpoint: ConsequenceListSchema,
    onWrong: ConsequenceListSchema,
    onComplete: ConsequenceListSchema,
    onTimeout: ConsequenceListSchema,
  })
  .default({});

export const AntiCheatSchema = z
  .object({
    maxAccuracyM: z.number().min(10).max(500).default(100),
    maxFixAgeSeconds: z.number().int().min(10).max(3600).default(120),
    maxSpeedKmh: z.number().min(5).max(1200).default(200),
    onImplausible: z.enum(['reject', 'reject_and_penalize', 'accept_and_verify']).default('reject'),
    implausibleConsequences: ConsequenceListSchema,
    verificationPicture: z.enum(['never', 'always', 'random']).default('never'),
    verificationProbability: z.number().min(0).max(1).default(0.2),
    minIntervalSeconds: z.number().int().min(0).max(86_400).default(60),
    /** Live-tracking-only locks: request a verification picture at random, on average every N hours. */
    liveVerificationEveryHours: z.number().int().min(1).max(168).optional(),
  })
  .default({});
export type AntiCheat = z.infer<typeof AntiCheatSchema>;

export const PrivacySchema = z
  .object({ coordinates: z.enum(['zone_only', 'exact']).default('exact') })
  .default({});
export type CoordinatePrivacy = 'zone_only' | 'exact';

/**
 * F25 – surprise missions: "be at zone X within N minutes". Targets are never forbidden zones. Random missions come on
 * average every `everyMinutes` (±50 %) and only within the active hours; the keyholder can also send one by hand.
 */
export const MissionRuleSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Possible target zones (ids). Empty = every zone that is not forbidden. */
    zoneIds: z.array(z.string()).max(MAX_PLACES).default([]),
    /** Time to get there. */
    leadMinutes: z.number().int().min(5).max(720).default(45),
    random: z
      .object({
        enabled: z.boolean().default(true),
        everyMinutes: z.number().int().min(5).max(10_080).default(40),
        /** Random missions only start within these hours (lock timezone). Same start and end = all day. */
        activeHours: z.object({ start: hhmm, end: hhmm }).default({ start: '09:00', end: '21:00' }),
      })
      .default({}),
    /** Zones closer than this to the last known position are not picked for random missions. */
    minDistanceM: z.number().int().min(0).max(100_000).default(300),
    keyholderCanSend: z.boolean().default(true),
    /** Missions the wearer may decline without penalty ("can't right now"), per period (0 = never). */
    declines: CountLimitSchema(0, 100).default({ count: 1, per: 'day' }),
    /** Reminder before the mission ends (0 = none). */
    warnBeforeMinutes: z.number().int().min(0).max(120).default(10),
    onSuccess: ConsequenceListSchema,
    onFail: ConsequenceListSchema,
    /** F32 – the toy guides the wearer to the mission target. */
    guideByToy: z.boolean().default(false),
    toyGuide: ToyGuideSchema,
    /** F34 – places from OpenStreetMap (loaded once on the settings page) as mission targets – geo dares. */
    mapPlaces: z
      .object({
        enabled: z.boolean().default(false),
        /** The search area (the centre of a zone the keyholder picked + radius) – kept to load the list again. */
        area: z.object({ lat, lng, radiusKm: z.number().min(0.5).max(20).default(3) }).optional(),
        categories: z.array(z.string().max(30)).max(30).default(['park', 'cafe', 'viewpoint']),
        places: z.array(z.object({ id: z.string().max(40), name: z.string().min(1).max(80), lat, lng, category: z.string().max(30), /** own arrival radius (else `radiusM`) */ radiusM: z.number().int().min(20).max(300).optional() })).max(100).default([]),
        /** Arrival radius around a place. */
        radiusM: z.number().int().min(20).max(300).default(60),
        /** Share of random missions that go to a map place (always one when there is nothing else). */
        chancePercent: z.number().int().min(0).max(100).default(50),
        /** Stay at the place this long (0 = arriving is enough). */
        stayMinutes: z.number().int().min(0).max(120).default(0),
        /** Ask for a verification picture on arrival. */
        verificationPicture: z.boolean().default(false),
      })
      .default({}),
    /** F32 – "secret spot" missions: a random point within N km of the wearer (seek – with the toy guide hidden). */
    randomPoint: z
      .object({
        enabled: z.boolean().default(false),
        withinKm: z.number().min(0.2).max(50).default(2),
        radiusM: z.number().int().min(20).max(500).default(50),
        /** Share of random missions that go to a random point (the rest to zones; always one when there are no zones). */
        chancePercent: z.number().int().min(0).max(100).default(50),
        /** The wearer can't reach the point: a new one – at this cost. */
        onNewTarget: ConsequenceListSchema,
      })
      .default({}),
    /** Lower / upper limits of accomplished missions per day, week (Mon–Sun) and lock (see mission-goals.ts). */
    goals: z
      .object({
        /** At least N accomplished missions per period ("per lock" blocks unlocking until reached). */
        atLeast: CountLimitSchema(1, 1000).optional(),
        /** At most N per period: then no more random missions / requests. */
        atMost: CountLimitSchema(1, 1000).optional(),
        /** A day / week ends below its minimum: applied once per missing mission. */
        onShortfall: ConsequenceListSchema,
        /** While a minimum is not reached, the wearer may ask for a mission now. */
        wearerCanRequest: z.boolean().default(true),
      })
      .default({}),
  })
  .default({});

/** F27 – toy control via XToys: toy consequences need it enabled; the wearer's emergency stop can be punished. */
/** F30 – random teasing sessions on the wearer's toys. */
const TeaseSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** At least / at most N sessions per period – spread at random times within the active hours. */
    atLeast: CountLimitSchema(1, 500).optional(),
    atMost: CountLimitSchema(1, 500).optional(),
    activeHours: z.object({ start: hhmm, end: hhmm }).default({ start: '09:00', end: '21:00' }),
    /** No session while the wearer is inside one of these zones (e.g. work). */
    excludeZoneIds: z.array(z.string()).max(MAX_PLACES).default([]),
    minMinutes: z.number().int().min(1).max(120).default(5),
    maxMinutes: z.number().int().min(1).max(120).default(15),
    target: ToyTargetSchema.default({ bodyPart: 'all' }),
    intensity: z.object({ min: z.number().int().min(0).max(100).default(20), max: z.number().int().min(0).max(100).default(70) }).default({}),
    /** random: patterns change every minute; build: rises to the maximum; denial: rises and stops before the end. */
    style: z.enum(['random', 'build', 'denial']).default('random'),
    /** Push to the wearer … minutes before (0 = no warning). */
    warnMinutes: z.number().int().min(0).max(60).default(0),
  })
  .default({ atLeast: { count: 2, per: 'day' }, atMost: { count: 4, per: 'day' } });

export const ToyRuleSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Applied when the wearer disconnects the toys (emergency stop). Optional (empty = free). */
    onEmergencyStop: ConsequenceListSchema,
    tease: TeaseSchema,
    /**
     * Confirmed: "the wearer never drives or cycles while toys are connected" – then toys also run in a vehicle (bus,
     * train, as a passenger). Needed to save with toy control on; without it toys pause in a vehicle.
     */
    wearerNeverDrives: z.boolean().default(false),
  })
  .default({});

/** F26 – surprise zones (per-zone outcomes live in `zone.surprise`). */
export const SurpriseRuleSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Show the wearer the possible outcomes of each zone (not which one comes). */
    showPossible: z.boolean().default(false),
  })
  .default({});

/** Keyholder notification switches (ntfy). */
export const KeyholderNotifySchema = z
  .object({
    penalty: z.boolean().default(true),
    forbiddenEntered: z.boolean().default(true),
    tracking: z.boolean().default(true),
    requiredMissed: z.boolean().default(true),
    requiredDone: z.boolean().default(false),
    hunt: z.boolean().default(true),
    mission: z.boolean().default(true),
    surprise: z.boolean().default(true),
    toys: z.boolean().default(true),
    /** F28 – a scenario was drawn / ended. */
    scenario: z.boolean().default(true),
    reward: z.boolean().default(false),
    verification: z.boolean().default(true),
    /** F5 – a forbidden travel mode (e.g. vehicle) was detected. */
    travelMode: z.boolean().default(true),
  })
  .default({});
export type KeyholderNotifyKind = keyof z.infer<typeof KeyholderNotifySchema>;

/** All rules of a lock (or of one scenario, F28). `toy` is global – a scenario's own `toy` is ignored. */
export const RulesSchema = z
  .object({
    required: RequiredRuleSchema,
    forbidden: ForbiddenRuleSchema,
    reward: RewardRuleSchema,
    travel: TravelRuleSchema,
    hunt: HuntRuleSchema,
    mission: MissionRuleSchema,
    surprise: SurpriseRuleSchema,
    toy: ToyRuleSchema,
  })
  .default({});
export type Rules = z.infer<typeof RulesSchema>;

/** F28 – random scenarios: at most this many per lock. */
export const MAX_SCENARIOS = 30;

/** F28 – the scenario settings of the lock (the scenarios themselves are stored by the worker, see `set`). */
export const ScenarioSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Reference to the stored scenario set (written by the worker on save). */
    set: z.object({ id: z.string().min(1).max(64), version: z.number().int().min(0) }).optional(),
    /** The lock's own setup ("Base") applies while no scenario is active. Off = no zones and rules then. */
    useBase: z.boolean().default(true),
    triggers: z
      .object({
        atStart: z.boolean().default(true),
        schedule: z
          .object({
            enabled: z.boolean().default(false),
            /** `daily` at `time` (lock timezone), or every `everyHours` from the lock start. */
            mode: z.enum(['daily', 'hours']).default('daily'),
            time: hhmm.default('08:00'),
            everyHours: z.number().int().min(1).max(720).default(24),
          })
          .default({}),
        random: z.object({ enabled: z.boolean().default(false), everyMinutes: z.number().int().min(15).max(10_080).default(480) }).default({}),
        keyholder: z.boolean().default(true),
        /** The wearer may draw the next scenario while none is active. */
        wearer: z.boolean().default(true),
      })
      .default({}),
    /** When a scenario's timer runs out: draw the next one, or back to the base. */
    afterTimer: z.enum(['draw', 'base']).default('draw'),
    /** Something of the old scenario still runs (hunt, mission, surprise hold): block the switch, or end it. */
    whileBusy: z.enum(['block', 'end']).default('block'),
    /** Applied when a switch ends something that was still running (`whileBusy: end`). */
    onForcedEnd: ConsequenceListSchema,
    /** A scenario uses background tracking: no scenario at all is drawn before OwnTracks is set up (safe default). */
    trackingFirst: z.boolean().default(true),
    /** The wearer may give up the active scenario (self-locks: always). */
    wearerCanGiveUp: z.boolean().default(false),
  })
  .default({});
export type ScenarioSettings = z.infer<typeof ScenarioSettingsSchema>;

/**
 * F28 – one scenario: a complete settings file (exported from a normal setup) plus name, weight, timer and visibility.
 * While it is active, its whole configuration applies – except what is the same for the whole lock: timezone, privacy,
 * disclaimer and the scenario settings (taken from the lock).
 */
export const ScenarioSchema = z.object({
  id,
  name: z.string().min(1).max(60),
  icon: z.string().max(8).optional(),
  description: z.string().max(500).optional(),
  weight: z.number().int().min(1).max(100).default(1),
  /** Ends after this long (then: next draw or base). */
  timerMinutes: z.number().int().min(5).max(43_200).optional(),
  /** The wearer sees the rules of the scenario. */
  showRules: z.boolean().default(true),
  /** Mystery: rules hidden, zones shown without their roles. */
  mystery: z.boolean().default(false),
  onStart: ConsequenceListSchema,
  onEnd: ConsequenceListSchema,
  /** When the wearer gives it up (instead of `onEnd`). */
  onGiveUp: ConsequenceListSchema,
  /** The settings file (validated like a configuration). */
  config: z.lazy((): z.ZodType<LockationConfig, z.ZodTypeDef, unknown> => z.preprocess(migrateConfig, LockationConfigSchema)),
});
export type Scenario = z.infer<typeof ScenarioSchema>;
export type ScenarioInput = z.input<typeof ScenarioSchema>;

export const LockationConfigSchema = z
  .object({
    version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
    timezone: z.string().min(1).max(64).default('UTC'),
    matchMode: MatchModeSchema.default('lenient'),
    zones: z.array(ZoneSchema).max(MAX_PLACES).default([]),
    rules: RulesSchema,
    scenarios: ScenarioSettingsSchema,
    tracking: TrackingSchema,
    antiCheat: AntiCheatSchema,
    privacy: PrivacySchema,
    notifications: z.object({ keyholder: KeyholderNotifySchema }).default({}),
    /** Keyholder accepted the disclaimer (checked on save, not on read – old configs stay readable). */
    disclaimer: z.object({ version: z.number().int().min(1), acceptedAt: z.string().max(40) }).optional(),
    /** F35 – the key hunt: unlocking is blocked until the wearer has found the key. */
    keyHunt: z
      .object({
        enabled: z.boolean().default(false),
        start: z
          .object({
            mode: z.enum(['timerEnd', 'after', 'at', 'random', 'keyholder']).default('timerEnd'),
            afterHours: z.number().min(0).max(8760).optional(),
            at: z.string().max(40).optional(),
            randomFromHours: z.number().min(0).max(8760).optional(),
            randomToHours: z.number().min(0).max(8760).optional(),
          })
          .default({}),
        target: z
          .object({
            source: z.enum(['zones', 'random', 'mapPlaces']).default('random'),
            /** Zones the key may be in (empty = every zone that is not forbidden). */
            zoneIds: z.array(z.string()).max(MAX_PLACES).default([]),
            minKm: z.number().min(0).max(50).default(0.5),
            maxKm: z.number().min(0.2).max(50).default(3),
            from: z.enum(['home', 'position']).default('home'),
            /** Home (default: the first zone that is not forbidden). */
            homeZoneId: z.string().optional(),
          })
          .default({}),
        /** Arrival radius of a random point / map place. */
        radiusM: z.number().int().min(20).max(300).default(50),
        reveal: z.enum(['circle', 'distance', 'direction', 'toy', 'hints']).default('circle'),
        circle: z.object({ startM: z.number().int().min(100).max(20_000).default(2000), endM: z.number().int().min(20).max(5000).default(150), shrinkMinutes: z.number().int().min(5).max(1440).default(60) }).default({}),
        toyGuide: ToyGuideSchema,
        timeLimitMinutes: z.number().int().min(10).max(1440).optional(),
        onFail: ConsequenceListSchema,
        newTargetOnFail: z.boolean().default(true),
        /** Verification picture on arrival. */
        picture: z.boolean().default(false),
        reroll: z.object({ allowed: z.boolean().default(true), cost: ConsequenceListSchema }).default({}),
        /** The wearer may give up the running hunt: counts as failed (`onFail`), unlocking is no longer blocked. */
        wearerCanGiveUp: z.boolean().default(true),
        /** No start inside this window (moves to its end). */
        night: z.object({ start: hhmm, end: hhmm }).default({ start: '22:00', end: '07:00' }),
      })
      .default({}),
    /** F33 – the intensity curve: the rules get stricter level by level. */
    escalation: z
      .object({
        enabled: z.boolean().default(false),
        driver: z.enum(['time', 'violations', 'both']).default('both'),
        everyHours: z.number().int().min(1).max(8760).default(24),
        everyViolations: z.number().int().min(1).max(100).default(3),
        /** Per level: +… % (time penalties, toy intensities, frequency, deadlines, distances). */
        stepPercent: z.number().int().min(5).max(100).default(20),
        maxLevel: z.number().int().min(2).max(10).default(5),
        /** One level down after this many hours without a penalty (empty = never). */
        cleanHoursDown: z.number().int().min(1).max(8760).optional(),
        applies: z
          .object({
            penalties: z.boolean().default(true),
            toys: z.boolean().default(true),
            missions: z.boolean().default(true),
            deadlines: z.boolean().default(true),
            travel: z.boolean().default(true),
          })
          .default({}),
      })
      .default({}),
    /** F29 – sealed rules: the wearer sees no rules or causes (only costs, deadlines, targets, warnings). */
    seal: z
      .object({
        enabled: z.boolean().default(false),
        /** The wearer may open the settings for 15 minutes – at a cost. */
        peek: z.object({ allowed: z.boolean().default(false), cost: ConsequenceListSchema }).default({}),
      })
      .default({}),
    /** F28 – name and description of a scenario file (scenario builder); ignored by a normal lock. */
    meta: z.object({ name: z.string().max(60).optional(), description: z.string().max(500).optional() }).optional(),
  })
  .superRefine((cfg, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const places = cfg.zones.length + cfg.rules.hunt.checkpoints.length;
    if (places > MAX_PLACES) issue(['zones'], `at most ${MAX_PLACES} zones and hunt checkpoints in total (currently ${places})`);
    if (!isValidTimezone(cfg.timezone)) issue(['timezone'], `unknown timezone "${cfg.timezone}"`);

    const ids = new Set<string>();
    cfg.zones.forEach((z, i) => {
      if (ids.has(z.id)) issue(['zones', i, 'id'], `duplicate zone id "${z.id}"`);
      ids.add(z.id);
      if (new Set(z.roles).size !== z.roles.length) issue(['zones', i, 'roles'], 'duplicate role');
      // Several roles (2026-12-01): required / reward / surprise combine freely; forbidden only with required, and only
      // at set times that never overlap the zone's stay-inside windows (inside and outside at once is impossible).
      if (z.roles.includes('forbidden') && z.roles.some((r) => r !== 'forbidden' && r !== 'required')) issue(['zones', i, 'roles'], 'a forbidden zone can only also be a required zone');
      if (z.roles.includes('forbidden') && z.roles.includes('required')) {
        if (!z.forbidden.windows.length) issue(['zones', i, 'forbidden', 'windows'], 'a zone that is also required can only be forbidden at set times – add the forbidden times');
        else if (windowsOverlap(z.forbidden.windows, z.required.stayWindows, cfg.timezone)) issue(['zones', i, 'forbidden', 'windows'], 'the forbidden times overlap the stay-inside times of this zone');
      }
      if (z.roles.includes('surprise') && cfg.rules.surprise.enabled) {
        if (!z.surprise.outcomes.length) issue(['zones', i, 'surprise', 'outcomes'], `add at least one possible outcome to "${z.name}"`);
        z.surprise.outcomes.forEach((o, j) => {
          if (o.hold !== 'none' && !o.holdMinutes) issue(['zones', i, 'surprise', 'outcomes', j, 'holdMinutes'], o.hold === 'stay' ? 'how long must the wearer stay?' : 'set the latest release time (needed e.g. on self-locks)');
        });
      }
      const f = forbiddenTimings(cfg, z);
      const ownTimings = ['firstWarningAfterMinutes', 'firstPenaltyAfterMinutes', 'repeatEveryMinutes', 'repeatWarningAfterMinutes'].some((k) => z.forbidden[k as keyof typeof z.forbidden] !== undefined);
      // Inherited timings are validated once at rule level; only zones with own values report here.
      if (z.roles.includes('forbidden') && ownTimings) {
        if (f.firstWarning !== null && f.firstWarning >= f.firstPenalty) {
          issue(['zones', i, 'forbidden', 'firstWarningAfterMinutes'], 'the first warning must come before the first penalty');
        }
        if (f.repeatWarning !== null && f.repeatWarning >= f.repeatEvery) {
          issue(['zones', i, 'forbidden', 'repeatWarningAfterMinutes'], 'the repeat warning must come before the next penalty');
        }
      }
      if (z.roles.includes('required') && stayWindowsOf(cfg, z).length && !cfg.tracking.enabled) {
        issue(['zones', i, 'required', 'stayWindows'], '"must stay inside" windows need background tracking to be enabled');
      }
      if (z.roles.includes('required') && cfg.rules.required.manual && z.required.manual === 'own') {
        const iv = z.required.intervalMinutes ?? cfg.rules.required.intervalMinutes;
        if (iv < MIN_MANUAL_INTERVAL) issue(['zones', i, 'required', 'intervalMinutes'], `at least ${MIN_MANUAL_INTERVAL} min`);
        const warn = z.required.warnBeforeMinutes ?? cfg.rules.required.warnBeforeMinutes;
        if (warn !== undefined && warn >= iv) issue(['zones', i, 'required', 'warnBeforeMinutes'], 'the warning must be shorter than the check-in interval');
      }
    });

    const R = cfg.rules;
    const withRole = (r: ZoneRole) => cfg.zones.filter((z) => z.roles.includes(r));
    if (R.required.enabled && withRole('required').length === 0) issue(['rules', 'required', 'enabled'], 'mark at least one zone as required');
    if (R.forbidden.enabled && withRole('forbidden').length === 0) issue(['rules', 'forbidden', 'enabled'], 'mark at least one zone as forbidden');
    if (R.forbidden.enabled && withRole('forbidden').length && !cfg.tracking.enabled) {
      issue(['rules', 'forbidden', 'enabled'], 'forbidden zones need background tracking (only it notices entering a zone)');
    }
    if (R.reward.enabled && withRole('reward').length === 0) issue(['rules', 'reward', 'enabled'], 'mark at least one zone as reward zone');
    if (R.surprise.enabled && withRole('surprise').length === 0) issue(['rules', 'surprise', 'enabled'], 'mark at least one zone as surprise zone');
    if (R.forbidden.firstWarningAfterMinutes !== null && R.forbidden.firstWarningAfterMinutes >= R.forbidden.firstPenaltyAfterMinutes) {
      issue(['rules', 'forbidden', 'firstWarningAfterMinutes'], 'the first warning must come before the first penalty');
    }
    if (R.forbidden.repeatWarningAfterMinutes !== null && R.forbidden.repeatWarningAfterMinutes >= R.forbidden.repeatEveryMinutes) {
      issue(['rules', 'forbidden', 'repeatWarningAfterMinutes'], 'the repeat warning must come before the next penalty');
    }
    // Manual check-ins: at least 15 min apart.
    if (R.required.manual && R.required.intervalMinutes < MIN_MANUAL_INTERVAL) issue(['rules', 'required', 'intervalMinutes'], `at least ${MIN_MANUAL_INTERVAL} min`);
    if (R.required.manual && R.required.warnBeforeMinutes !== undefined && R.required.warnBeforeMinutes >= R.required.intervalMinutes) {
      issue(['rules', 'required', 'warnBeforeMinutes'], 'the warning must be shorter than the check-in interval');
    }
    const tr = cfg.tracking;
    if (tr.warnBeforeMinutes !== undefined && tr.warnBeforeMinutes >= tr.heartbeatMinutes) {
      issue(['tracking', 'warnBeforeMinutes'], 'the warning must come before the missing-signal penalty');
    }
    if (cfg.antiCheat.liveVerificationEveryHours !== undefined && !tr.enabled) {
      issue(['antiCheat', 'liveVerificationEveryHours'], 'random verification pictures need background tracking');
    }
    if (R.hunt.enabled && R.hunt.checkpoints.length === 0) issue(['rules', 'hunt', 'checkpoints'], 'add at least one checkpoint');
    if (R.travel.enabled) {
      if (!cfg.tracking.enabled) issue(['rules', 'travel', 'enabled'], 'travel needs background tracking (only background locations can tell walking from a vehicle)');
      if (!TRAVEL_MODES.some((m) => R.travel[m].goals.enabled || R.travel[m].required.enabled || R.travel[m].forbidden.enabled)) {
        issue(['rules', 'travel', 'enabled'], 'enable at least one goal, required distance or forbidden mode');
      }
    }
    if (R.toy.enabled) {
      if (R.toy.onEmergencyStop.some((c) => c.type === 'toy')) issue(['rules', 'toy', 'onEmergencyStop'], 'the emergency stop cannot trigger toy actions');
      cfg.zones.forEach((z, i) => {
        if (z.leash.enabled && z.leash.maxM <= z.leash.startM) issue(['zones', i, 'leash', 'maxM'], 'the maximum must be farther than the start');
        if (z.leash.enabled && z.leash.intensity.min > z.leash.intensity.max) issue(['zones', i, 'leash', 'intensity', 'max'], 'the maximum intensity must not be below the minimum');
      });
      if (R.mission.enabled && R.mission.guideByToy && R.mission.toyGuide.startM <= R.mission.toyGuide.maxM) issue(['rules', 'mission', 'toyGuide', 'startM'], 'the start must be farther than the maximum');
      if (R.hunt.enabled && R.hunt.reveal === 'toy' && R.hunt.toyGuide.startM <= R.hunt.toyGuide.maxM) issue(['rules', 'hunt', 'toyGuide', 'startM'], 'the start must be farther than the maximum');
      const te = R.toy.tease;
      if (cfg.keyHunt.enabled && cfg.keyHunt.reveal === 'toy' && cfg.keyHunt.toyGuide.startM <= cfg.keyHunt.toyGuide.maxM) issue(['keyHunt', 'toyGuide', 'startM'], 'the start must be farther than the maximum');
      if (te.enabled && te.minMinutes > te.maxMinutes) issue(['rules', 'toy', 'tease', 'maxMinutes'], 'the longest session must not be shorter than the shortest');
      if (te.enabled && te.intensity.min > te.intensity.max) issue(['rules', 'toy', 'tease', 'intensity', 'max'], 'the maximum intensity must not be below the minimum');
      if (te.enabled && !te.atLeast && !te.atMost) issue(['rules', 'toy', 'tease', 'atMost'], 'set how many sessions (at least and / or at most)');
      if (te.enabled) limitPairIssue(te.atLeast, te.atMost, ['rules', 'toy', 'tease', 'atMost'], issue);
      // "Keep running until leaving / back / released" needs background tracking to notice where the wearer is.
      if (!cfg.tracking.enabled) {
        walkToyConsequences(cfg, [], (c, path) => {
          if (c.action === 'play' && c.keep && c.keep.until !== 'time') issue(path, '"keep running until …" needs background tracking to notice where the wearer is');
        });
      }
    }
    const M = R.mission;
    if (M.enabled) {
      M.zoneIds.forEach((id, i) => {
        const z = cfg.zones.find((x) => x.id === id);
        if (!z) issue(['rules', 'mission', 'zoneIds', i], `unknown zone "${id}"`);
        else if (z.roles.includes('forbidden')) issue(['rules', 'mission', 'zoneIds', i], `"${z.name}" is forbidden and cannot be a mission target`);
      });
      if (!missionTargets(cfg).length && !R.mission.randomPoint.enabled && !(R.mission.mapPlaces.enabled && R.mission.mapPlaces.places.length)) issue(['rules', 'mission', 'enabled'], 'add at least one zone that is not forbidden as a mission target (or map places / secret spots)');
      if (!M.random.enabled && !M.keyholderCanSend) issue(['rules', 'mission', 'random', 'enabled'], 'enable random missions or let the keyholder send missions');
      if (M.warnBeforeMinutes >= M.leadMinutes) issue(['rules', 'mission', 'warnBeforeMinutes'], 'the reminder must come before the mission ends');
      const G = M.goals;
      limitPairIssue(G.atLeast, G.atMost, ['rules', 'mission', 'goals', 'atMost'], issue);
      const anyMin = !!G.atLeast;
      if (anyMin && !M.random.enabled && !G.wearerCanRequest && !M.keyholderCanSend) issue(['rules', 'mission', 'goals', 'wearerCanRequest'], 'a minimum needs a way to get missions: random missions, wearer requests or the keyholder');
    }
    const rnd = R.hunt.random;
    if (rnd.enabled) {
      if (rnd.min > rnd.max) issue(['rules', 'hunt', 'random', 'min'], 'the minimum cannot be larger than the maximum');
      if (R.hunt.enabled && rnd.max > R.hunt.checkpoints.length) {
        issue(['rules', 'hunt', 'random', 'max'], `add at least ${rnd.max} possible checkpoints (currently ${R.hunt.checkpoints.length}) or lower the maximum`);
      }
    }
    if (R.hunt.start === 'scheduled' && !R.hunt.startAt && R.hunt.startAfterMinutes === undefined) {
      issue(['rules', 'hunt', 'startAt'], 'set a start time or a delay after the lock start');
    }
    if (R.hunt.startAt !== undefined && !Number.isFinite(Date.parse(R.hunt.startAt))) issue(['rules', 'hunt', 'startAt'], 'invalid date/time');
    const cpIds = new Set<string>();
    R.hunt.checkpoints.forEach((c, i) => {
      if (cpIds.has(c.id)) issue(['rules', 'hunt', 'checkpoints', i, 'id'], `duplicate checkpoint id "${c.id}"`);
      cpIds.add(c.id);
    });
  });

export type LockationConfig = z.infer<typeof LockationConfigSchema>;
export type LockationConfigInput = z.input<typeof LockationConfigSchema>;
export type HuntReveal = LockationConfig['rules']['hunt']['reveal'];

/** Bump when the disclaimer text changes materially – keyholders must accept again on the next save. */
export const DISCLAIMER_VERSION = 1;

export function disclaimerAccepted(config: Pick<LockationConfig, 'disclaimer'>): boolean {
  return (config.disclaimer?.version ?? 0) >= DISCLAIMER_VERSION;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function defaultConfig(timezone = 'UTC'): LockationConfig {
  return LockationConfigSchema.parse({ timezone });
}

export interface ConfigIssue {
  path: string;
  message: string;
}

export type ParseConfigResult = { ok: true; config: LockationConfig } | { ok: false; issues: ConfigIssue[] };

/** Parse unknown input (from Chaster or the config page) into a full config. */
export function parseConfig(input: unknown): ParseConfigResult {
  const res = LockationConfigSchema.safeParse(migrateConfig(input ?? {}));
  if (res.success) return { ok: true, config: res.data };
  return {
    ok: false,
    issues: res.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  };
}

export type LenientConfigResult =
  | { ok: true; config: LockationConfig; issues: ConfigIssue[]; dropped: string[] }
  | { ok: false; issues: ConfigIssue[] };

/**
 * Load a config even when some values are invalid (e.g. an imported settings file), so they can be fixed in the editor:
 * missing values get their defaults, given values are kept as they are – `issues` are the problems that remain (the
 * editor shows them on the fields), `dropped` the paths whose value had the wrong shape and fell back to the default.
 */
export function parseConfigLenient(input: unknown): LenientConfigResult {
  const strict = parseConfig(input);
  if (strict.ok) return { ...strict, issues: [], dropped: [] };
  const migrated = migrateConfig(input ?? {});
  if (!isObj(migrated)) return strict;
  const dropped: string[] = [];
  const filled = fillDefaults(LockationConfigSchema, migrated, [], dropped);
  const res = LockationConfigSchema.safeParse(filled);
  if (res.success) return { ok: true, config: res.data, issues: [], dropped };
  const issues = res.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  return { ok: true, config: filled as LockationConfig, issues, dropped };
}

/** Walk a value along its schema: fill in defaults, keep given values (even invalid ones) when they have the right shape. */
function fillDefaults(schema: z.ZodTypeAny, value: unknown, path: (string | number)[], dropped: string[]): unknown {
  const whole = schema.safeParse(value);
  if (whole.success) return whole.data;
  const def = schema._def as { typeName?: string } & Record<string, any>;
  /** the default – or, without one, an empty object / list with its own defaults */
  const fallback = (empty?: unknown): unknown => {
    const d = schema.safeParse(undefined);
    if (value !== undefined) dropped.push(path.join('.'));
    if (d.success) return d.data;
    return empty === undefined ? value : fillDefaults(schema, empty, path, []);
  };
  switch (def.typeName) {
    case z.ZodFirstPartyTypeKind.ZodDefault:
      return value === undefined ? def.defaultValue() : fillDefaults(def.innerType, value, path, dropped);
    case z.ZodFirstPartyTypeKind.ZodOptional:
    case z.ZodFirstPartyTypeKind.ZodNullable:
      return value === undefined || value === null ? value : fillDefaults(def.innerType, value, path, dropped);
    case z.ZodFirstPartyTypeKind.ZodEffects:
      // refinements are checked afterwards; preprocess runs first
      return fillDefaults(def.schema, def.effect?.type === 'preprocess' ? def.effect.transform(value, { addIssue: () => undefined, path }) : value, path, dropped);
    case z.ZodFirstPartyTypeKind.ZodLazy:
      return fillDefaults(def.getter(), value, path, dropped);
    case z.ZodFirstPartyTypeKind.ZodObject: {
      if (!isObj(value)) return fallback({});
      const shape = (schema as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
      const out: Record<string, unknown> = {};
      for (const [k, s] of Object.entries(shape)) {
        const v = fillDefaults(s, value[k], [...path, k], dropped);
        if (v !== undefined) out[k] = v;
      }
      if (def.unknownKeys === 'passthrough') for (const k of Object.keys(value)) if (!(k in shape)) out[k] = value[k];
      return out;
    }
    case z.ZodFirstPartyTypeKind.ZodArray:
      if (!Array.isArray(value)) return fallback([]);
      return value.map((v, i) => fillDefaults(def.type, v, [...path, i], dropped));
    case z.ZodFirstPartyTypeKind.ZodRecord:
      if (!isObj(value)) return fallback({});
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillDefaults(def.valueType, v, [...path, k], dropped)]));
    case z.ZodFirstPartyTypeKind.ZodDiscriminatedUnion: {
      const option = isObj(value) ? (schema as z.ZodDiscriminatedUnion<string, any>).optionsMap.get(value[def.discriminator] as any) : undefined;
      return option ? fillDefaults(option, value, path, dropped) : fallback();
    }
    case z.ZodFirstPartyTypeKind.ZodNumber:
      return typeof value === 'number' ? value : fallback();
    case z.ZodFirstPartyTypeKind.ZodString:
      return typeof value === 'string' ? value : fallback();
    case z.ZodFirstPartyTypeKind.ZodBoolean:
      return typeof value === 'boolean' ? value : fallback();
    case z.ZodFirstPartyTypeKind.ZodEnum:
    case z.ZodFirstPartyTypeKind.ZodLiteral:
      return typeof value === 'string' || typeof value === 'number' ? value : fallback();
    default:
      // unions, maps, … – keep the value; the validation reports it
      return value;
  }
}

/** F28 – a settings file as the configuration of a scenario: its own scenario settings and disclaimer are dropped. */
export function importableConfig(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  // The scenario's own name / description (`meta`) become the scenario's – they are not part of its rules.
  const { disclaimer: _d, scenarios: _s, meta: _m, ...rest } = raw as Record<string, unknown>;
  return rest;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Settings saved before the redesign of required zones (2026-12-01) load with the new meaning:
 * - "check in anywhere" is dropped; required "quiet hours" become the global rule's active hours (the opposite window);
 * - a zone's interval check-ins become an *own* manual rule (with the global + the zone's consequences), switched-off
 *   interval check-ins become "none";
 * - the tracking mode "background only" becomes "manual + background" (the field is gone);
 * - without the two switches: ✋ is on if the global rule was on or a zone has an own rule, 📡 if a zone has windows.
 */
export function migrateConfig(raw: unknown): unknown {
  return migrateLimits(migrateRequired(raw));
}

/**
 * Settings saved before the unified limits (2026-12-01) load with the closest equivalent: "… per day" values become
 * "at most / at least N per day"; travel "every N days" becomes per day / week (km scaled) and "first period only"
 * becomes per lock; teasing "on average every N min, at most M a day" becomes at least / at most per day.
 */
function migrateLimits(raw: unknown): unknown {
  if (!isObj(raw)) return raw;
  const json = JSON.stringify(raw);
  if (!/"(maxPerDay|declinesPerDay|perDay|perWeek|perSession|everyDays|dailyCapKm|allowanceKmPerDay)"/.test(json) && !/"tease":\{[^}]*"everyMinutes"/.test(json)) return raw;
  const out = JSON.parse(json) as Record<string, any>;
  const day = (n: number) => ({ count: n, per: 'day' });
  const R = isObj(out.rules) ? out.rules : undefined;
  // reward
  if (R && isObj(R.reward) && 'maxPerDay' in R.reward) {
    R.reward.atMost ??= day(Number(R.reward.maxPerDay));
    delete R.reward.maxPerDay;
  }
  for (const z of Array.isArray(out.zones) ? out.zones : []) {
    if (isObj(z) && isObj(z.reward) && 'maxPerDay' in z.reward) {
      if (typeof z.reward.maxPerDay === 'number') z.reward.atMost ??= day(z.reward.maxPerDay);
      delete z.reward.maxPerDay;
    }
  }
  // missions
  const M = R && isObj(R.mission) ? R.mission : undefined;
  if (M && 'declinesPerDay' in M) {
    M.declines ??= day(Number(M.declinesPerDay));
    delete M.declinesPerDay;
  }
  const G = M && isObj(M.goals) ? M.goals : undefined;
  if (G && ('perDay' in G || 'perWeek' in G || 'perSession' in G)) {
    const rows: [string, string][] = [['perDay', 'day'], ['perWeek', 'week'], ['perSession', 'lock']];
    const pick = (k: 'min' | 'max') => {
      for (const [key, per] of rows) if (isObj(G[key]) && typeof G[key][k] === 'number') return { count: G[key][k], per };
      return undefined;
    };
    const min = pick('min');
    const max = pick('max');
    if (min) G.atLeast ??= min;
    if (max) G.atMost ??= max;
    for (const [key] of rows) delete G[key];
  }
  // teasing
  const T = R && isObj(R.toy) && isObj(R.toy.tease) ? R.toy.tease : undefined;
  if (T && ('everyMinutes' in T || 'maxPerDay' in T)) {
    const a = isObj(T.activeHours) ? T.activeHours : { start: '09:00', end: '21:00' };
    const [sh, sm] = String(a.start).split(':').map(Number);
    const [eh, em] = String(a.end).split(':').map(Number);
    const active = ((eh! * 60 + em! - (sh! * 60 + sm!) + 1440) % 1440) || 1440;
    const maxPerDay = typeof T.maxPerDay === 'number' ? T.maxPerDay : 4;
    const every = typeof T.everyMinutes === 'number' ? T.everyMinutes : 180;
    if (!('atMost' in T)) T.atMost = day(maxPerDay);
    if (!('atLeast' in T)) T.atLeast = day(Math.max(1, Math.min(maxPerDay, Math.round(active / every))));
    delete T.everyMinutes;
    delete T.maxPerDay;
  }
  // travel
  const TR = R && isObj(R.travel) ? R.travel : undefined;
  for (const m of ['foot', 'vehicle']) {
    const t = TR && isObj(TR[m]) ? TR[m] : undefined;
    if (!t) continue;
    if (isObj(t.goals) && 'dailyCapKm' in t.goals) {
      if (typeof t.goals.dailyCapKm === 'number') t.goals.cap ??= { km: t.goals.dailyCapKm, per: 'day' };
      delete t.goals.dailyCapKm;
    }
    if (isObj(t.required) && ('everyDays' in t.required || 'repeat' in t.required)) {
      const n = typeof t.required.everyDays === 'number' ? t.required.everyDays : 1;
      const km = typeof t.required.km === 'number' ? t.required.km : 5;
      if (t.required.repeat === false) t.required.per = 'lock';
      else if (n >= 7) Object.assign(t.required, { per: 'week', km: Math.max(0.1, Math.round(((km * 7) / n) * 10) / 10) });
      else Object.assign(t.required, { per: 'day', km: Math.max(0.1, Math.round((km / n) * 10) / 10) });
      delete t.required.everyDays;
      delete t.required.repeat;
    }
    if (isObj(t.forbidden) && 'allowanceKmPerDay' in t.forbidden) {
      if (typeof t.forbidden.allowanceKmPerDay === 'number') t.forbidden.allowance ??= { km: t.forbidden.allowanceKmPerDay, per: 'day' };
      delete t.forbidden.allowanceKmPerDay;
    }
  }
  return out;
}

function migrateRequired(raw: unknown): unknown {
  if (!isObj(raw)) return raw;
  const rules = isObj(raw.rules) ? raw.rules : undefined;
  const req = rules && isObj(rules.required) ? rules.required : undefined;
  const zones = Array.isArray(raw.zones) ? raw.zones : undefined;
  const tracking = isObj(raw.tracking) ? raw.tracking : undefined;
  const legacyZone = zones?.some((z) => isObj(z) && isObj(z.required) && 'intervalCheckins' in z.required);
  const noSwitches = !!req && !('stay' in req);
  if (!(req && ('anywhere' in req || 'quietHours' in req)) && !legacyZone && !noSwitches && !(tracking && 'checkins' in tracking)) return raw;
  const out: Record<string, unknown> = { ...raw };
  if (req) {
    const { anywhere: _a, quietHours, ...rest } = req;
    const q = isObj(quietHours) ? quietHours : undefined;
    out.rules = { ...rules, required: { ...rest, ...(q && !('hours' in rest) ? { hours: [{ start: q.end, end: q.start }] } : {}) } };
  }
  if (zones && req && noSwitches) {
    // ✋ on when the global rule was on or a zone had (or gets) its own rule; 📡 on when a required zone has windows
    const zr = zones.filter((z): z is Record<string, unknown> & { required: Record<string, unknown> } => isObj(z) && isObj(z.required) && Array.isArray(z.roles) && z.roles.includes('required'));
    const own = zr.some((z) => z.required.manual === 'own' || ('intervalCheckins' in z.required && z.required.intervalCheckins !== false && !('manual' in z.required)));
    const stay = zr.some((z) => Array.isArray(z.required.stayWindows) && z.required.stayWindows.length > 0);
    const r = out.rules as Record<string, unknown>;
    r.required = { ...(r.required as Record<string, unknown>), manual: req.manual === true || own, stay };
  }
  if (zones) {
    const list = (v: unknown) => (Array.isArray(v) ? v : []);
    out.zones = zones.map((z) => {
      if (!isObj(z) || !isObj(z.required) || !('intervalCheckins' in z.required)) return z;
      const { intervalCheckins, ...r } = z.required;
      const own = intervalCheckins !== false;
      return {
        ...z,
        required: {
          ...r,
          manual: 'manual' in r ? r.manual : own ? 'own' : 'none',
          ...(own ? { onMissed: [...list(req?.onMissed), ...list(r.onMissed)], onSuccess: [...list(req?.onSuccess), ...list(r.onSuccess)] } : {}),
        },
      };
    });
  }
  if (tracking) {
    const { checkins: _c, ...t } = tracking;
    out.tracking = t;
  }
  return out;
}

/** Lenient variant for stored configs: falls back to defaults instead of failing hard. */
export function parseConfigOrDefault(input: unknown): LockationConfig {
  const res = parseConfig(input);
  return res.ok ? res.config : defaultConfig();
}

export function enabledRules(cfg: LockationConfig): string[] {
  return [
    ...(Object.keys(cfg.rules) as (keyof LockationConfig['rules'])[]).filter((k) => cfg.rules[k].enabled),
    ...(cfg.tracking.enabled ? ['tracking'] : []),
  ];
}

// ---------- helpers used by engine, view and UI ----------

/** Background locations count as required check-ins (whenever tracking is on). */
/** How many smaller periods fit into a bigger one (hour → day 24, day → week 7, …); undefined with "lock". */
const PERIOD_HOURS: Record<string, number | undefined> = { hour: 1, day: 24, week: 168, lock: undefined };

/** "At least" and "at most" must fit together (e.g. at least 2 per day vs. at most 10 per week). */
export function limitPairIssue(
  min: { count: number; per: string } | undefined,
  max: { count: number; per: string } | undefined,
  path: (string | number)[],
  issue: (path: (string | number)[], message: string) => void,
) {
  if (!min || !max) return;
  const a = PERIOD_HOURS[min.per];
  const b = PERIOD_HOURS[max.per];
  if (min.per === max.per) {
    if (min.count > max.count) issue(path, 'the maximum cannot be smaller than the minimum');
    return;
  }
  if (a === undefined || b === undefined) return;
  if (a < b && min.count * (b / a) > max.count) issue(path, `at least ${min.count} per ${min.per} needs at most ${min.count * (b / a)} or more per ${max.per}`);
  if (a > b && max.count * (a / b) < min.count) issue(path, `at most ${max.count} per ${max.per} allows only ${max.count * (a / b)} per ${min.per}`);
}

/** Do two sets of weekly windows overlap anywhere in a week (checked on a reference week, lock timezone)? */
export function windowsOverlap(a: readonly TimeWindow[], b: readonly TimeWindow[], tz: string): boolean {
  if (!a.length || !b.length) return false;
  const from = Date.UTC(2026, 5, 1); // a Monday
  const to = from + 8 * 86_400_000;
  const A = windowInstances(a, from, to, tz);
  const B = windowInstances(b, from, to, tz);
  return A.some(([s1, e1]) => B.some(([s2, e2]) => s1 < e2 && s2 < e1));
}

/** ✋ Manual check-ins are on. */
export function manualCheckinsOn(cfg: Pick<LockationConfig, 'rules'>): boolean {
  return cfg.rules.required.enabled && cfg.rules.required.manual;
}

/** 📡 The zone's "stay inside" windows – empty while the stay-inside rules are off (or the zone isn't required). */
export function stayWindowsOf(cfg: Pick<LockationConfig, 'rules'>, z: Zone): TimeWindow[] {
  const r = cfg.rules.required;
  return r.enabled && r.stay && z.roles.includes('required') ? z.required.stayWindows : [];
}

/** Smallest interval of a manual check-in rule (minutes). */
export const MIN_MANUAL_INTERVAL = 15;
export function minRequiredInterval(_cfg?: unknown): number {
  return MIN_MANUAL_INTERVAL;
}

/** Visit every toy consequence anywhere in the configuration (with its path). */
function walkToyConsequences(v: unknown, path: (string | number)[], fn: (c: Extract<Consequence, { type: 'toy' }>, path: (string | number)[]) => void) {
  if (Array.isArray(v)) v.forEach((x, i) => walkToyConsequences(x, [...path, i], fn));
  else if (v && typeof v === 'object') {
    if ((v as { type?: unknown }).type === 'toy') fn(v as Extract<Consequence, { type: 'toy' }>, path);
    else for (const [k, x] of Object.entries(v)) walkToyConsequences(x, [...path, k], fn);
  }
}

export function zonesWithRole(cfg: LockationConfig, role: ZoneRole): Zone[] {
  return cfg.zones.filter((z) => z.roles.includes(role));
}

/** The role a zone effectively plays (its role list filtered by the enabled rules). */
export function activeRoles(cfg: LockationConfig, z: Zone): ZoneRole[] {
  return z.roles.filter((r) => cfg.rules[r].enabled);
}

export function matchModeOf(cfg: LockationConfig, place: { matchMode?: 'lenient' | 'strict' }): 'lenient' | 'strict' {
  return place.matchMode ?? cfg.matchMode;
}

export interface ForbiddenTimings {
  firstWarning: number | null;
  firstPenalty: number;
  repeatEvery: number;
  repeatWarning: number | null;
}

export function forbiddenTimings(cfg: LockationConfig, z: Zone): ForbiddenTimings {
  const r = cfg.rules.forbidden;
  const f = z.forbidden;
  return {
    firstWarning: f.firstWarningAfterMinutes === undefined ? r.firstWarningAfterMinutes : f.firstWarningAfterMinutes,
    firstPenalty: f.firstPenaltyAfterMinutes ?? r.firstPenaltyAfterMinutes,
    repeatEvery: f.repeatEveryMinutes ?? r.repeatEveryMinutes,
    repeatWarning: f.repeatWarningAfterMinutes === undefined ? r.repeatWarningAfterMinutes : f.repeatWarningAfterMinutes,
  };
}

/**
 * OwnTracks report interval (seconds, move mode): half the shortest required interval when background locations count as
 * check-ins, between 120 s (every 2 min – e.g. for a 3-minute interval) and 300 s.
 */
export function owntracksLocatorInterval(_cfg: LockationConfig): number {
  // Manual check-ins don't depend on background locations any more – stay windows and forbidden zones are noticed on
  // movement (OwnTracks "move" mode) and by the regular reports.
  return 300;
}

/** Effective OwnTracks monitoring: 2 = move (frequent), 1 = significant (battery saving). */
export function owntracksMonitoring(cfg: LockationConfig): 1 | 2 {
  const m = cfg.tracking.owntracksMode;
  if (m === 'move') return 2;
  if (m === 'significant') return 1;
  const forbidden = cfg.rules.forbidden.enabled && zonesWithRole(cfg, 'forbidden').length > 0;
  // Travel needs frequent locations to tell walking from a vehicle.
  return cfg.tracking.heartbeatMinutes < 60 || forbidden || cfg.rules.travel.enabled || owntracksLocatorInterval(cfg) < 300 ? 2 : 1;
}

/** Zones a surprise mission may send the wearer to: the selected ones (or all), never forbidden zones. */
export function missionTargets(cfg: { zones: Zone[]; rules: { mission: { zoneIds: string[] } } }): Zone[] {
  const pick = cfg.rules.mission.zoneIds;
  return cfg.zones.filter((z) => !z.roles.includes('forbidden') && (!pick.length || pick.includes(z.id)));
}
