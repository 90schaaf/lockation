/**
 * F33 – the intensity curve: the lock has a level 1 … max. It rises every `everyHours` of lock time and / or every
 * `everyViolations` penalties, and optionally falls one level after `cleanHoursDown` hours without a penalty. Per level
 * +`stepPercent`: the rules run with an *escalated* copy of the settings (`escalatedConfig`) – time penalties larger,
 * toy intensities higher, random missions / teasing more often, deadlines shorter, required distances longer.
 */
import type { LockationConfig } from './config.js';
import type { Consequence } from './consequences.js';
import type { Notice, PlannedConsequence } from './engine.js';
import type { LockationState } from './state.js';
import { HOUR } from './time.js';

/** Sources whose consequences count as a violation (penalty) for the curve. */
const VIOLATION_SOURCE = /^(required\.on(Missed|Outside|OutsideDuringWindow)|forbidden\.onEnter|tracking\.onHeartbeatMissed|hunt\.on(Wrong|Timeout|Abort)|mission\.onFail|surprise\.onEarlyLeave|travel\.(required\.onMissed|forbidden\.onDetected))/;

export function escalationFactor(config: LockationConfig, level: number): number {
  const E = config.escalation;
  return E.enabled ? 1 + (Math.max(1, Math.min(level, E.maxLevel)) - 1) * (E.stepPercent / 100) : 1;
}

const up = (v: number, f: number, max = Number.MAX_SAFE_INTEGER) => Math.min(max, Math.round(v * f));
const down = (v: number, f: number, min: number) => Math.max(min, Math.round(v / f));

function scaleConsequence(c: Consequence, f: number, penalties: boolean, toys: boolean): Consequence {
  if (penalties && c.type === 'add_time') return { ...c, seconds: up(c.seconds, f) };
  if (toys && c.type === 'toy') {
    if ((c.action === 'play' || c.action === 'shock') && c.intensity !== undefined) return { ...c, intensity: up(c.intensity, f, 100) };
    if (c.action === 'intensity' && c.delta !== undefined && c.delta > 0) return { ...c, delta: up(c.delta, f, 100) };
  }
  return c;
}

const CONSEQUENCE_TYPES = new Set(['add_time', 'remove_time', 'freeze', 'unfreeze', 'pillory', 'log', 'task', 'verification_picture', 'toy', 'command', 'dare']);

/** Every consequence list in the settings (zone actions, surprise outcomes, rules …), scaled in place. */
function scaleAllLists(node: unknown, f: number, penalties: boolean, toys: boolean): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const x = node[i];
      if (x && typeof x === 'object' && CONSEQUENCE_TYPES.has((x as { type?: string }).type ?? '')) node[i] = scaleConsequence(x as Consequence, f, penalties, toys);
      else scaleAllLists(x, f, penalties, toys);
    }
  } else if (node && typeof node === 'object') {
    for (const v of Object.values(node)) scaleAllLists(v, f, penalties, toys);
  }
}

/** The settings the rules run with at a level (the stored settings stay as they are). */
export function escalatedConfig(config: LockationConfig, level: number): LockationConfig {
  const f = escalationFactor(config, level);
  if (f === 1) return config;
  const A = config.escalation.applies;
  const c: LockationConfig = structuredClone(config);
  const R = c.rules;
  if (A.penalties || A.toys) scaleAllLists({ zones: c.zones, rules: R, seal: c.seal }, f, A.penalties, A.toys);
  if (A.toys) {
    const t = R.toy.tease;
    t.intensity = { min: up(t.intensity.min, f, 100), max: up(t.intensity.max, f, 100) };
    for (const z of c.zones) z.leash.intensity = { min: up(z.leash.intensity.min, f, 100), max: up(z.leash.intensity.max, f, 100) };
    for (const g of [R.hunt.toyGuide, R.mission.toyGuide]) g.intensity = { min: up(g.intensity.min, f, 100), max: up(g.intensity.max, f, 100) };
  }
  if (A.missions) {
    R.mission.random.everyMinutes = down(R.mission.random.everyMinutes, f, 5);
    // more teasing: the counts per period rise
    const t = R.toy.tease;
    if (t.atLeast) t.atLeast = { ...t.atLeast, count: Math.min(500, Math.round(t.atLeast.count * f)) };
    if (t.atMost) t.atMost = { ...t.atMost, count: Math.min(500, Math.round(t.atMost.count * f)) };
  }
  if (A.deadlines) {
    R.required.intervalMinutes = down(R.required.intervalMinutes, f, 1);
    const F = R.forbidden;
    if (F.firstWarningAfterMinutes !== null) F.firstWarningAfterMinutes = down(F.firstWarningAfterMinutes, f, 0);
    F.firstPenaltyAfterMinutes = down(F.firstPenaltyAfterMinutes, f, 0);
    F.repeatEveryMinutes = down(F.repeatEveryMinutes, f, 5);
    for (const z of c.zones) {
      if (z.required.intervalMinutes !== undefined) z.required.intervalMinutes = down(z.required.intervalMinutes, f, 1);
      if (z.forbidden.firstWarningAfterMinutes !== undefined && z.forbidden.firstWarningAfterMinutes !== null) z.forbidden.firstWarningAfterMinutes = down(z.forbidden.firstWarningAfterMinutes, f, 0);
      if (z.forbidden.firstPenaltyAfterMinutes !== undefined) z.forbidden.firstPenaltyAfterMinutes = down(z.forbidden.firstPenaltyAfterMinutes, f, 0);
      if (z.forbidden.repeatEveryMinutes !== undefined) z.forbidden.repeatEveryMinutes = down(z.forbidden.repeatEveryMinutes, f, 5);
    }
  }
  if (A.travel) for (const m of ['foot', 'vehicle'] as const) R.travel[m].required.km = Math.min(10_000, Math.round(R.travel[m].required.km * f * 10) / 10);
  return c;
}

/**
 * After every evaluation: count its penalties, step the level up by time / violations, or down after a clean stretch.
 * Mutates a copy, returns log lines and pushes for a level change.
 */
export function updateEscalation(config: LockationConfig, prev: LockationState, consequences: PlannedConsequence[], now: Date): { state: LockationState; events: string[]; notices: Notice[] } {
  const E = config.escalation;
  if (!E.enabled) return { state: prev, events: [], notices: [] };
  const e = { ...prev.escalation };
  const before = e.level;
  const t = now.getTime();
  const penalties = consequences.filter((c) => VIOLATION_SOURCE.test(c.source)).length;
  if (penalties) {
    e.lastPenaltyAt = now.toISOString();
    if (E.driver !== 'time') {
      e.violations += penalties;
      while (e.violations >= E.everyViolations) {
        e.violations -= E.everyViolations;
        e.level = Math.min(E.maxLevel, e.level + 1);
      }
    }
  }
  if (E.driver !== 'violations') {
    const anchor = Date.parse(e.stepAt ?? prev.startedAt);
    const steps = Math.floor((t - anchor) / (E.everyHours * HOUR));
    if (steps > 0) {
      e.level = Math.min(E.maxLevel, e.level + steps);
      e.stepAt = new Date(anchor + steps * E.everyHours * HOUR).toISOString();
    }
  }
  if (E.cleanHoursDown && e.level > 1 && !penalties) {
    const clean = Math.max(Date.parse(e.lastPenaltyAt ?? prev.startedAt), Date.parse(e.changedAt ?? prev.startedAt));
    if (t - clean >= E.cleanHoursDown * HOUR) e.level -= 1;
  }
  if (e.level === before && JSON.stringify(e) === JSON.stringify(prev.escalation)) return { state: prev, events: [], notices: [] };
  const events: string[] = [];
  const notices: Notice[] = [];
  if (e.level !== before) {
    e.changedAt = now.toISOString();
    const upwards = e.level > before;
    events.push(`📈 Level ${e.level} of ${E.maxLevel}${upwards ? ' – the rules get stricter' : ' – a clean stretch, one level down'}.`);
    notices.push({ audience: 'wearer', title: `📈 Level ${e.level} of ${E.maxLevel}`, message: upwards ? `The lock got stricter (+${(e.level - 1) * E.stepPercent} %).` : 'A clean stretch – one level down.', priority: 'default', key: `escalation:${e.level}:${now.toISOString()}` });
  }
  return { state: { ...prev, escalation: e }, events, notices };
}

/** When the next time step is due (so the cron wakes up for it). */
export function escalationDueTimes(config: LockationConfig, state: LockationState): number[] {
  const E = config.escalation;
  if (!E.enabled) return [];
  const out: number[] = [];
  if (E.driver !== 'violations' && state.escalation.level < E.maxLevel) out.push(Date.parse(state.escalation.stepAt ?? state.startedAt) + E.everyHours * HOUR);
  if (E.cleanHoursDown && state.escalation.level > 1) {
    out.push(Math.max(Date.parse(state.escalation.lastPenaltyAt ?? state.startedAt), Date.parse(state.escalation.changedAt ?? state.startedAt)) + E.cleanHoursDown * HOUR);
  }
  return out;
}
