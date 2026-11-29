import { describe, expect, it } from 'vitest';
import { escalatedConfig, initialState, type PlannedConsequence, updateEscalation } from '../src/index.js';
import { cfg, minutes, T0, zones } from './helpers.js';

const base = (esc: Record<string, unknown> = {}) =>
  cfg({
    zones: [zones.home, zones.bar],
    rules: {
      required: { enabled: true, intervalMinutes: 60, zoneIds: ['home'] },
      forbidden: { enabled: true, zoneIds: ['bar'], firstPenaltyAfterMinutes: 10, onEnter: [{ type: 'add_time', seconds: 3600 }, { type: 'remove_time', seconds: 600 }] },
      toy: { enabled: true },
      mission: { enabled: true, zoneIds: ['home'], random: { everyMinutes: 60 } },
    },
    escalation: { enabled: true, stepPercent: 25, maxLevel: 3, everyHours: 24, everyViolations: 2, ...esc },
  });
const penalty = (n: number): PlannedConsequence[] => Array.from({ length: n }, (_, i) => ({ consequence: { type: 'add_time', seconds: 60 }, source: 'forbidden.onEnter', idempotencyKey: `k${i}` }));

describe('F33 intensity curve', () => {
  it('escalatedConfig: longer time penalties, shorter deadlines, more frequent missions – level 1 unchanged', () => {
    const c = base();
    expect(escalatedConfig(c, 1)).toBe(c);
    const e = escalatedConfig(c, 3); // +50 %
    expect(e.rules.forbidden.onEnter).toEqual([{ type: 'add_time', seconds: 5400 }, { type: 'remove_time', seconds: 600 }]);
    expect(e.rules.forbidden.firstPenaltyAfterMinutes).toBe(Math.round(c.rules.forbidden.firstPenaltyAfterMinutes / 1.5));
    expect(e.rules.required.intervalMinutes).toBe(40);
    expect(e.rules.mission.random.everyMinutes).toBe(40);
    expect(c.rules.required.intervalMinutes).toBe(60); // the stored settings stay
    const only = escalatedConfig(base({ applies: { penalties: false, toys: false, missions: false, deadlines: true, travel: false } }), 3);
    expect(only.rules.forbidden.onEnter[0]).toEqual({ type: 'add_time', seconds: 3600 });
  });

  it('level: every 2 penalties and every 24 h, capped; one down after a clean stretch', () => {
    const c = base({ cleanHoursDown: 12 });
    let s = initialState(c, T0);
    let r = updateEscalation(c, s, penalty(1), minutes(T0, 10));
    expect(r.state.escalation).toMatchObject({ level: 1, violations: 1 });
    r = updateEscalation(c, r.state, penalty(1), minutes(T0, 20));
    expect(r.state.escalation.level).toBe(2);
    expect(r.events).toEqual(['📈 Level 2 of 3 – the rules get stricter.']);
    s = r.state;
    // 12 h clean → down
    r = updateEscalation(c, s, [], minutes(T0, 20 + 12 * 60));
    expect(r.state.escalation.level).toBe(1);
    // 24 h of lock time → up, and at most the maximum
    r = updateEscalation(c, r.state, [], minutes(T0, 24 * 60));
    expect(r.state.escalation.level).toBe(2);
    r = updateEscalation(c, r.state, penalty(10), minutes(T0, 24 * 60 + 1));
    expect(r.state.escalation.level).toBe(3);
  });
});
