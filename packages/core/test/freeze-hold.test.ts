import { describe, expect, it } from 'vitest';
import { evaluateTick, evaluateTracked, initialState, nextDueAt, type LockationConfig, type LockationState } from '../src/index.js';
import { BAR, HOME, T0, cfg, fixAt, minutes, types } from './helpers.js';

// 2026-06-01: Zurich = UTC+2. The bar is forbidden 20:00–23:00 local (18:00–21:00 UTC).
const evening = new Date('2026-06-01T18:00:00Z');
const config = (freeze: Record<string, unknown> = { until: 'leave' }, windows = [{ start: '20:00', end: '23:00' }]) =>
  cfg({
    version: 2,
    zones: [
      { id: 'home', name: 'Home', ...HOME, radiusM: 100, roles: [] },
      { id: 'bar', name: 'Bar', ...BAR, radiusM: 100, roles: ['forbidden'], forbidden: { windows } },
    ],
    tracking: { enabled: true, heartbeatMinutes: 600 },
    rules: { forbidden: { enabled: true, firstWarningAfterMinutes: null, firstPenaltyAfterMinutes: 0, repeatEveryMinutes: 15, onEnter: [{ type: 'freeze', ...freeze }] } },
  });

class Run {
  state: LockationState;
  n = 0;
  constructor(public config: LockationConfig) {
    this.state = initialState(config, T0);
  }
  at(p: { lat: number; lng: number }, t: Date) {
    const r = evaluateTracked(this.config, this.state, { fix: fixAt(p, t) }, { now: t, sessionId: 's1', evalId: `t${++this.n}` });
    this.state = r.state;
    return r;
  }
  tick(t: Date) {
    const r = evaluateTick(this.config, this.state, { now: t, sessionId: 's1', evalId: `k${++this.n}` });
    this.state = r.state;
    return r;
  }
}
const frozenBy = (r: { consequences: { consequence: { type: string } }[] }) => types(r).filter((t) => t === 'freeze' || t === 'unfreeze');

describe('❄️ freeze until leaving (forbidden zone)', () => {
  it('frozen inside during the forbidden time, unfrozen right when leaving', () => {
    const r = new Run(config());
    const a = r.at(BAR, minutes(evening, 10));
    const b = r.tick(minutes(evening, 11));
    expect([...frozenBy(a), ...frozenBy(b)]).toEqual(['freeze']);
    expect(r.state.freezeHold?.zoneIds).toEqual(['bar']);
    const left = r.at(HOME, minutes(evening, 40));
    expect(frozenBy(left)).toEqual(['unfreeze']);
    expect(left.events.join(' ')).toContain('Left "Bar" – unfrozen.');
    expect(r.state.freezeHold).toBeUndefined();
  });

  it('unfrozen when the forbidden time ends while still inside; the cron wakes for it', () => {
    const c = config();
    const r = new Run(c);
    r.at(BAR, minutes(evening, 150)); // 22:30 local
    r.tick(minutes(evening, 151));
    expect(r.state.freezeHold).toBeDefined();
    expect(nextDueAt(c, r.state, minutes(evening, 160))!.getTime()).toBeLessThanOrEqual(minutes(evening, 180).getTime());
    expect(frozenBy(r.tick(minutes(evening, 179)))).not.toContain('unfreeze');
    const end = r.tick(minutes(evening, 180)); // 23:00 local
    expect(frozenBy(end)).toEqual(['unfreeze']);
    expect(end.events.join(' ')).toContain('forbidden time of "Bar" ended');
  });

  it('outside the forbidden time nothing happens; "at the latest" ends it; a plain freeze stays', () => {
    const day = new Run(config());
    expect(frozenBy(day.at(BAR, new Date('2026-06-01T10:00:00Z')))).toEqual([]);

    const latest = new Run(config({ until: 'leave', durationMinutes: 10 })); // at the latest 10 min (repeat: every 15)
    latest.at(BAR, minutes(evening, 10));
    latest.tick(minutes(evening, 11));
    expect(frozenBy(latest.tick(minutes(evening, 21)))).toEqual(['unfreeze']); // still inside, but 10 min are over
    expect(latest.state.freezeHold).toBeUndefined();

    const plain = new Run(config({}));
    plain.at(BAR, minutes(evening, 10));
    plain.tick(minutes(evening, 11));
    expect(frozenBy(plain.at(HOME, minutes(evening, 40)))).toEqual([]); // stays frozen
    expect(plain.state.freezeHold).toBeUndefined();
  });
});
