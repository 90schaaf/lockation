import {
  evaluateCheckin,
  evaluateTick,
  evaluateTracked,
  initialState,
  parseConfig,
  type CheckinPurpose,
  type Fix,
  type LockationConfig,
  type LockationConfigInput,
  type LockationState,
} from '../src/index.js';
import { fromCompactFixture } from './fixtures.js';

export const HOME = { lat: 47.3769, lng: 8.5417 }; // Zürich HB
export const GYM = { lat: 47.3667, lng: 8.55 }; // ~1.3 km away
export const BAR = { lat: 47.39, lng: 8.515 }; // ~2.5 km away
export const BERN = { lat: 46.948, lng: 7.4474 };
export const NEW_YORK = { lat: 40.7128, lng: -74.006 };

export const T0 = new Date('2026-06-01T10:00:00Z');

/** Move a point north by `m` metres. */
export function north(p: { lat: number; lng: number }, m: number) {
  return { lat: p.lat + m / 111_195, lng: p.lng };
}

/**
 * The rule tests were written against these values (the product defaults changed on 2026-11-30). A test that sets a
 * value itself wins; the defaults themselves are tested in config.test.ts.
 */
export const TEST_BASELINE = {
  tracking: { enabled: false, maxDelayMinutes: 1440 },
  privacy: { coordinates: 'zone_only' },
  rules: {
    required: { intervalMinutes: 240, windowCooldownMinutes: 60 },
    forbidden: { firstPenaltyAfterMinutes: 10 },
    reward: { cooldownMinutes: 720 },
    hunt: { wearerCanAbort: false, wrongCooldownMinutes: 10 },
    mission: { random: { everyMinutes: 240 } },
  },
  scenarios: { triggers: { wearer: false } },
};

/** Deep merge: values of `b` win; arrays are replaced. */
export function merge(a: unknown, b: unknown): unknown {
  if (b === undefined) return a;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return b;
  const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  for (const [k, v] of Object.entries(b as Record<string, unknown>)) out[k] = merge(out[k], v);
  return out;
}

/** Accepts the current shape or the compact fixture shape of older tests (see fixtures.ts). */
export function cfg(input: Record<string, unknown> | LockationConfigInput): LockationConfig {
  const merged = merge(TEST_BASELINE, fromCompactFixture({ timezone: 'Europe/Zurich', ...(input as Record<string, unknown>) })) as Record<string, any>;
  // Since 2026-12-01 forbidden zones need background tracking – tests that don't say otherwise get it.
  const explicitTracking = (input as Record<string, any>).tracking?.enabled !== undefined;
  if (!explicitTracking && merged.rules?.forbidden?.enabled && (merged.zones ?? []).some((z: any) => z.roles?.includes('forbidden'))) merged.tracking = { ...merged.tracking, enabled: true };
  const res = parseConfig(merged);
  if (!res.ok) throw new Error(JSON.stringify(res.issues));
  return res.config;
}

export function fixAt(p: { lat: number; lng: number }, at: Date, accuracy = 10): Fix {
  return { ...p, accuracy, timestamp: at.getTime() };
}

export const minutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

/** Run a sequence of check-ins, returning the last result and the state. */
export class Sim {
  state: LockationState;
  n = 0;
  constructor(
    public config: LockationConfig,
    start = T0,
  ) {
    this.state = initialState(config, start);
  }
  checkin(p: { lat: number; lng: number }, at: Date, opts: { accuracy?: number; purpose?: CheckinPurpose; rng?: () => number } = {}) {
    const res = evaluateCheckin(
      this.config,
      this.state,
      fixAt(p, at, opts.accuracy ?? 10),
      { now: at, sessionId: 's1', evalId: `c${++this.n}`, rng: opts.rng ?? (() => 0.99) },
      opts.purpose ?? 'general',
    );
    this.state = res.state;
    return res;
  }
  /** A background (OwnTracks) location. */
  track(p: { lat: number; lng: number }, at: Date, opts: { accuracy?: number; speedKmh?: number } = {}) {
    const fix: Fix = { ...fixAt(p, at, opts.accuracy ?? 10), ...(opts.speedKmh !== undefined ? { speedKmh: opts.speedKmh } : {}) };
    const res = evaluateTracked(this.config, this.state, { fix }, { now: at, sessionId: 's1', evalId: `t${++this.n}`, rng: () => 0.99 });
    this.state = res.state;
    return res;
  }
  tick(at: Date) {
    const res = evaluateTick(this.config, this.state, { now: at, sessionId: 's1', evalId: `k${++this.n}`, rng: () => 0.99 });
    this.state = res.state;
    return res;
  }
}

export const zones = {
  home: { id: 'home', name: 'Home', ...HOME, radiusM: 100 },
  gym: { id: 'gym', name: 'Gym', ...GYM, radiusM: 100 },
  bar: { id: 'bar', name: 'Bar', ...BAR, radiusM: 150 },
};

export const types = (r: { consequences: { consequence: { type: string } }[] }) => r.consequences.map((c) => c.consequence.type);

/** First required slot of a state (v1 tests had a single deadline). */
export const slot0 = (s: LockationState) => Object.values(s.required.slots)[0]!;
