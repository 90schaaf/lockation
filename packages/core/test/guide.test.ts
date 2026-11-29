import { describe, expect, it } from 'vitest';
import { applyMissionAction, buildSessionView, desiredToyEffects, guideLevel, startRandomMissionNow, ToyGuideSchema } from '../src/index.js';
import { cfg, minutes, north, Sim, T0, zones } from './helpers.js';

const guideOf = (s: Sim, at: Date) => desiredToyEffects(s.config, s.state, at).find((d) => d.source.startsWith('guide'));
const view = (s: Sim, at: Date) => buildSessionView({ role: 'wearer', isSelfLock: false, config: s.config, state: s.state, history: [], now: at });

describe('F32 hot / cold with toys', () => {
  it('guideLevel: closer = stronger the closer; farther = the opposite; steps of 10 %', () => {
    const g = ToyGuideSchema.parse({ startM: 2000, maxM: 50, intensity: { min: 10, max: 80 } });
    expect([3000, 2000, 1025, 50, 0].map((d) => guideLevel(g, d))).toEqual([0, 0, 50, 80, 80]);
    const f = { ...g, direction: 'farther' as const };
    expect([3000, 1025, 50].map((d) => guideLevel(f, d))).toEqual([80, 50, 0]);
  });

  it('hunt reveal "toy": the next checkpoint guides the toy; the distance shown as asked; the next checkpoint takes over', () => {
    const cp1 = { id: 'c1', name: 'One', ...north(zones.home, 1500), radiusM: 50, hint: 'old oak' };
    const cp2 = { id: 'c2', name: 'Two', ...north(zones.home, 3000), radiusM: 50, hint: '' };
    const s = new Sim(cfg({ zones: [zones.home], rules: { toy: { enabled: true }, hunt: { enabled: true, reveal: 'toy', checkpoints: [cp1, cp2], toyGuide: { showDistance: 'metres' } } } }));
    s.checkin(zones.home, T0);
    expect(s.state.hunt.status).toBe('active');
    expect(guideOf(s, T0)?.effect.intensity).toBe(30); // 1450 m from the edge
    const v = view(s, T0).hunt!;
    expect(v.toyGuide).toEqual({ text: expect.stringContaining('Follow your toy'), distance: '1.5 km' });
    expect(v.checkpoints).toEqual([]);
    expect(v.hint).toBe('old oak');
    s.checkin(cp1, minutes(T0, 20));
    expect(s.state.hunt.index).toBe(1);
    expect(guideOf(s, minutes(T0, 20))?.source).toBe('guide:hunt:1'); // already towards checkpoint 2
  });

  it('secret spot missions: random point near the wearer, hidden when the toy guides; arrival; "new spot" at a cost', () => {
    const c = cfg({
      zones: [zones.home],
      rules: {
        toy: { enabled: true },
        mission: { enabled: true, zoneIds: [], minDistanceM: 300, guideByToy: true, randomPoint: { enabled: true, withinKm: 1, chancePercent: 100, onNewTarget: [{ type: 'add_time', seconds: 1800 }] } },
      },
    });
    const s = new Sim(c);
    s.checkin(zones.home, T0);
    const r = startRandomMissionNow(c, s.state, { now: minutes(T0, 1), sessionId: 's1', evalId: 'm1', rng: () => 0.25 });
    s.state = r.state;
    const a = s.state.mission.active!;
    expect(a.zoneId).toBe('');
    expect(a.point).toBeDefined();
    const mv = view(s, minutes(T0, 1)).mission!.active!;
    expect(mv).toMatchObject({ zoneName: 'a secret spot', secretSpot: true, newTargetCost: 'add 30m' });
    expect(mv.target).toBeUndefined(); // seek: guided by the toy only
    expect(r.events.join(' ')).toContain('a secret spot (follow your toy)');
    // a new spot at a cost
    const n = applyMissionAction(c, s.state, { type: 'newTarget' }, 'wearer', { now: minutes(T0, 2), sessionId: 's1', evalId: 'm2', rng: () => 0.7 });
    expect(n.consequences.map((x) => x.consequence)).toEqual([{ type: 'add_time', seconds: 1800 }]);
    expect(n.state.mission.active!.point).not.toEqual(a.point);
    s.state = n.state;
    // walk to it
    const p = s.state.mission.active!.point!;
    s.checkin({ lat: p.lat, lng: p.lng }, minutes(T0, 30));
    expect(s.state.mission.active).toBeUndefined();
    expect(s.state.mission.succeeded).toBe(1);
  });
});
