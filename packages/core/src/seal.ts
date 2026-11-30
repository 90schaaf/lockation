/**
 * F29 – sealed rules. The wearer sees no rules and no causes – only what something costs, what they have to do
 * (deadlines, targets, hints) and warnings. The places are confirmed first; nothing applies before. On self-locks the
 * settings page is closed during the lock – "peek" opens it for 15 minutes at a cost.
 */
import { type LockationConfig, RulesSchema, type Scenario } from './config.js';
import { describeConsequence, type Consequence } from './consequences.js';
import type { EvalContext, EvalResult, PlannedConsequence } from './engine.js';
import { configPlaces, scenarioConfig } from './scenarios.js';
import { escalatedConfig } from './escalation.js';
import type { LockationState } from './state.js';
import { MINUTE } from './time.js';

/** How long a peek keeps the settings page open. */
export const PEEK_MINUTES = 15;

/**
 * The configuration the rules run with: the active scenario (F28) – and nothing at all while the lock is sealed and the
 * wearer has not confirmed the places yet (self-locks: no confirmation, the wearer made them).
 */
export function effectiveConfig(global: LockationConfig, scenarios: Scenario[], state: LockationState, selfLock: boolean): LockationConfig {
  // F33 – the escalation settings are the lock's own; the level scales the active rules
  const c = escalatedConfig({ ...scenarioConfig(global, scenarios, state), escalation: global.escalation }, state.escalation.level);
  if (!global.seal.enabled || selfLock) return c;
  const ok = new Set(state.scenario.confirmedPlaces);
  if (configPlaces(c).every((p) => ok.has(p.key))) return c;
  return { ...c, zones: [], rules: { ...RulesSchema.parse({}), toy: c.rules.toy } };
}

/** May the wearer open the settings page right now? (Sealed: only during a peek.) */
export function settingsOpenForWearer(global: LockationConfig, state: LockationState, now: Date): boolean {
  return !global.seal.enabled || (!!state.seal.peekUntil && Date.parse(state.seal.peekUntil) > now.getTime());
}

export class SealError extends Error {}

/** The wearer peeks at the sealed rules: the settings page opens for 15 minutes, the peek's cost applies. */
export function peekAtRules(global: LockationConfig, prev: LockationState, ctx: EvalContext): EvalResult {
  if (!global.seal.enabled) throw new SealError('This lock is not sealed.');
  if (!global.seal.peek.allowed) throw new SealError('Peeking is not allowed for this lock.');
  const now = ctx.now;
  const until = new Date(now.getTime() + PEEK_MINUTES * MINUTE).toISOString();
  const state: LockationState = { ...prev, seal: { ...prev.seal, peekUntil: until, peeks: prev.seal.peeks + 1 } };
  const cost = global.seal.peek.cost;
  const consequences: PlannedConsequence[] = cost.map((c, i) => ({ consequence: c, source: 'seal.peek', idempotencyKey: `${ctx.sessionId}:peek:${now.toISOString()}:${i}` }));
  const what = cost.length ? cost.map(describeConsequence).join(', ') : 'nothing';
  return {
    state,
    consequences,
    events: [`🔏 The wearer peeked at the sealed rules (settings open for ${PEEK_MINUTES} min) – ${what}.`],
    notices: [{ audience: 'keyholder', kind: 'penalty', title: 'Lockation: the wearer peeked', message: `The wearer opened the sealed rules for ${PEEK_MINUTES} minutes – ${what}.`, priority: 'default', key: `seal:peek:${now.toISOString()}` }],
  };
}

/** The log line of a sealed lock: what it costs, not why. */
export function sealedLine(consequences: Consequence[]): string {
  return consequences.length ? `🔏 A sealed rule was triggered: ${consequences.map(describeConsequence).join(', ')}.` : '🔏 Location recorded.';
}
