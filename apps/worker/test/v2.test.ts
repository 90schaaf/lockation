import { beforeEach, describe, expect, it } from 'vitest';
import { handleRequest, runCron, type Overrides } from '../src/index.js';
import { FakeChaster, FakeD1, FakeNtfy, makeEnv } from './fake-chaster.js';
import { parseConfig } from '@lockation/core';

const HOME = { lat: 47.3769, lng: 8.5417 };
const BAR = { lat: 47.39, lng: 8.515 };
const ACC = { version: 1, acceptedAt: '2026-06-01T00:00:00.000Z' };

const config = {
  version: 2,
  timezone: 'Europe/Zurich',
  zones: [
    { id: 'home', name: 'Home', ...HOME, radiusM: 100, roles: ['required'] },
    { id: 'bar', name: 'Bar', ...BAR, radiusM: 100, roles: ['forbidden'] },
  ],
  tracking: { enabled: true, heartbeatMinutes: 120, onHeartbeatMissed: [{ type: 'add_time', seconds: 1800 }] },
  rules: {
    required: { enabled: true, intervalMinutes: 480 },
    forbidden: { enabled: true, firstPenaltyAfterMinutes: 10, onEnter: [{ type: 'add_time', seconds: 3600 }] }, // 10 = former default
    hunt: { enabled: true, reveal: 'all', checkpoints: [{ id: 'c1', name: 'Fountain', lat: 47.4, lng: 8.6, radiusM: 60, hint: 'x' }] },
  },
};

let fake: FakeChaster;
let db: FakeD1;
let ntfy: FakeNtfy;
let env: ReturnType<typeof makeEnv>;
let now: Date;
let ids = 0;
const o = (): Overrides => ({ fetch: fake.fetch, ntfyFetch: ntfy.fetch, now: () => now, rng: () => 0.99, newId: () => `id${++ids}` });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  handleRequest(new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://user.github.io', ...headers }, body: JSON.stringify(body) }), env, o());
const basic = (u: string, p: string) => ({ Authorization: `Basic ${btoa(`${u}:${p}`)}` });
const loc = (p: { lat: number; lng: number }, at: Date) => ({ _type: 'location', lat: p.lat, lon: p.lng, acc: 10, tst: Math.floor(at.getTime() / 1000) });
const at = (m: number) => new Date(Date.parse('2026-06-01T10:30:00.000Z') + m * 60_000);

async function pair() {
  const r = await post('/api/tracking/pair', { mainToken: 'wearer-token' });
  expect(r.status).toBe(200);
  return (await r.json()) as { link: string; username: string; password: string };
}
async function subscribe(token: string) {
  const r = await post('/api/notify/setup', { mainToken: token });
  expect(r.status).toBe(200);
  return (await r.json()) as { topic: string; url: string; deepLink: string; view: any };
}

beforeEach(() => {
  fake = new FakeChaster();
  db = new FakeD1();
  ntfy = new FakeNtfy();
  env = makeEnv(db, { NTFY_TOKEN: 'ntfy-token' });
  now = at(0);
  ids = 0;
  fake.addSession('s1', config);
  fake.mainTokens.set('wearer-token', { role: 'wearer', sessionId: 's1' });
  fake.mainTokens.set('kh-token', { role: 'keyholder', sessionId: 's1' });
});

describe('notifications (ntfy)', () => {
  it('setup returns topic links; disabled without token', async () => {
    const s = await subscribe('wearer-token');
    expect(s.topic).toMatch(/^lockation-[A-Za-z0-9]{32}$/);
    expect(s.url).toBe(`https://ntfy.sh/${s.topic}`);
    expect(s.deepLink).toBe(`ntfy://ntfy.sh/${s.topic}`);
    expect(s.view.notifications).toEqual({ available: true, subscribed: true });
    expect(ntfy.sent[0]).toMatchObject({ topic: s.topic, title: '✅ Lockation test notification' });
    const stop = (await (await post('/api/notify/stop', { mainToken: 'wearer-token' })).json()) as any;
    expect(stop.notifications.subscribed).toBe(false);

    env = makeEnv(db);
    const off = await post('/api/notify/setup', { mainToken: 'wearer-token' });
    expect(off.status).toBe(503);
  });

  it('forbidden zone: wearer warning at 2′ and keyholder notice via the 1-minute cron, penalty at 10′', async () => {
    const p = await pair();
    const w = await subscribe('wearer-token');
    const k = await subscribe('kh-token');
    ntfy.sent = [];
    await post('/track/owntracks', loc(BAR, now), basic(p.username, p.password));
    expect(db.rows('due')).toHaveLength(1);
    expect(db.rows('due')[0]!.next_at).toBe(at(2).getTime());

    now = at(2);
    const r = await runCron(env, o(), 40, { full: false });
    expect(r).toMatchObject({ mode: 'due', processed: 1 });
    expect(ntfy.sent.map((m) => [m.topic, m.title])).toEqual([
      [w.topic, 'Forbidden zone "Bar"'],
      [k.topic, 'Lockation: forbidden zone'],
    ]);
    expect(ntfy.sent[0]!.priority).toBe(4);
    // the warning is also in the lock history
    expect(fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join('\n')).toMatch(/Warning: inside forbidden zone "Bar"/);

    await post('/track/owntracks', loc(BAR, at(9)), basic(p.username, p.password));
    now = at(10);
    ntfy.sent = [];
    await runCron(env, o(), 40, { full: false });
    expect(fake.actionCalls().map((c) => c.body.action)).toEqual([{ name: 'add_time', params: 3600 }]);
    expect(ntfy.sent.map((m) => m.title)).toEqual(['Lockation: penalty applied']);
    // same minute again → nothing twice
    await runCron(env, o(), 40, { full: false });
    expect(fake.actionCalls()).toHaveLength(1);
  });

  it('keyholder switches and self-locks suppress keyholder notices', async () => {
    fake.addSession('s1', { ...config, notifications: { keyholder: { forbiddenEntered: false } } });
    const p = await pair();
    await subscribe('kh-token');
    ntfy.sent = [];
    await post('/track/owntracks', loc(BAR, now), basic(p.username, p.password));
    now = at(2);
    await runCron(env, o(), 40, { full: false });
    expect(ntfy.sent).toHaveLength(0);
  });

  it('1-minute cron only touches due sessions; the 5th minute sweeps all', async () => {
    fake.addSession('s2', config);
    now = at(1);
    await runCron(env, o(), 40, { full: false });
    expect(fake.calls).toHaveLength(0);
    const full = await runCron(env, o(), 40, { full: true });
    expect(full).toMatchObject({ mode: 'full', processed: 2, done: true });
    expect(db.rows('due').length).toBe(2);
  });
});

describe('configuration changes during a running lock', () => {
  it('writes a history entry, notifies the wearer and shows "rules changed" until acknowledged', async () => {
    const w = await subscribe('wearer-token');
    ntfy.sent = [];
    fake.configTokens.set('cfg', { config, role: 'keyholder', sessionId: 's1' });
    const changed = { ...config, zones: [...config.zones, { id: 'casino', name: 'Casino', lat: 47.41, lng: 8.52, radiusM: 100, roles: ['forbidden'] }], disclaimer: ACC };
    const r = await post('/api/config/save', { configToken: 'cfg', config: changed });
    expect(r.status).toBe(200);
    const log = fake.calls.find((c) => c.path.endsWith('/logs/custom') && c.body.title === 'Lockation rules changed');
    expect(log?.body.description).toContain('Zone "Casino" added (forbidden, 100 m).');
    expect(ntfy.sent.map((m) => [m.topic, m.title])).toEqual([[w.topic, 'Lockation rules changed']]);
    const v = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(v.rulesChanged.summary).toContain('Zone "Casino" added (forbidden, 100 m).');
    expect((await post('/api/notice/ack', { mainToken: 'kh-token' })).status).toBe(403);
    const acked = (await (await post('/api/notice/ack', { mainToken: 'wearer-token' })).json()) as any;
    expect(acked.rulesChanged).toBeUndefined();
  });

  it('no notice when nothing relevant changed', async () => {
    fake.configTokens.set('cfg', { config, role: 'keyholder', sessionId: 's1' });
    await post('/api/config/save', { configToken: 'cfg', config: { ...config, disclaimer: ACC } });
    expect(fake.calls.some((c) => c.body?.title === 'Lockation rules changed')).toBe(false);
  });
});

describe('OwnTracks v2', () => {
  it('provisions the effective mode and pushes zones plus visible checkpoints', async () => {
    const p = await pair();
    const otrc = JSON.parse(atob(decodeURIComponent(p.link.split('inline=')[1]!)));
    expect(otrc.monitoring).toBe(2); // heartbeat 120 ≥ 60 but forbidden zones exist → move
    const first = (await (await post('/track/owntracks', loc(HOME, now), basic(p.username, p.password))).json()) as any[];
    expect(first[0].waypoints.waypoints.map((w: any) => w.desc)).toEqual(['Home', 'Bar', 'Hunt 1: Fountain']);
    expect(first).toHaveLength(1); // mode already matches the provisioned one
  });

  it('sends setConfiguration when the effective mode changes', async () => {
    const p = await pair();
    await post('/track/owntracks', loc(HOME, now), basic(p.username, p.password));
    const sess = fake.sessions.get('s1')!;
    sess.config = { ...config, tracking: { ...config.tracking, owntracksMode: 'significant' } };
    now = at(1);
    const res = (await (await post('/track/owntracks', loc(HOME, now), basic(p.username, p.password))).json()) as any[];
    expect(res).toContainEqual({ _type: 'cmd', action: 'setConfiguration', configuration: { _type: 'configuration', monitoring: 1, locatorInterval: 300 } });
  });
});

describe('session end', () => {
  it('delete webhook purges history, devices, topics and due entries', async () => {
    const p = await pair();
    await subscribe('wearer-token');
    await post('/track/owntracks', loc(BAR, now), basic(p.username, p.password));
    const auth = { Authorization: `Basic ${btoa('hook:secret')}` };
    await post('/webhook', { event: 'extension_session.deleted', data: { session: { sessionId: 's1' } } }, auth);
    for (const t of ['history', 'devices', 'topics', 'due', 'sent']) expect(db.rows(t).filter((r) => r.session_id === 's1')).toHaveLength(0);
  });
  it('the lock ends (unlocked): its data is deleted right away', async () => {
    const p = await pair();
    await subscribe('wearer-token');
    await post('/track/owntracks', loc(BAR, now), basic(p.username, p.password));
    expect(db.rows('devices').some((r) => r.session_id === 's1')).toBe(true);
    const sess = fake.sessions.get('s1')!;
    sess.lock.status = 'unlocked';
    const auth = { Authorization: `Basic ${btoa('hook:secret')}` };
    await post('/webhook', { event: 'extension_session.updated', data: { session: sess } }, auth);
    for (const t of ['history', 'devices', 'topics', 'due', 'sent']) expect(db.rows(t).filter((r) => r.session_id === 's1')).toHaveLength(0);
  });

  it('the daily cleanup deletes the data of locks that ended without a message (unlocked or gone)', async () => {
    const p = await pair();
    await subscribe('wearer-token');
    await post('/track/owntracks', loc(BAR, now), basic(p.username, p.password));
    db.db.prepare("INSERT INTO history (session_id, id, at, record) VALUES ('gone', 'h1', '2026-01-01T00:00:00Z', '{}')").run();
    fake.sessions.get('s1')!.lock.status = 'unlocked';
    await runCron(env, o(), 40, { full: true });
    expect(db.rows('history').filter((r) => r.session_id === 'gone')).toHaveLength(0); // 404 at Chaster
    expect(db.rows('devices').filter((r) => r.session_id === 's1')).toHaveLength(0); // unlocked
  });
});

describe('travel: forbidden vehicle over OwnTracks (F5)', () => {
  it('detects a bus ride (OwnTracks vel), warns the wearer, tells the keyholder and penalises after the grace period', async () => {
    fake.addSession('s1', {
      ...config,
      tracking: { ...(config as any).tracking, enabled: true },
      rules: { ...config.rules, travel: { enabled: true, vehicle: { forbidden: { enabled: true, graceMinutes: 5, repeatEveryMinutes: 10, onDetected: [{ type: 'add_time', seconds: 1800 }] } } } },
    } as any);
    const p = await pair();
    const w = await subscribe('wearer-token');
    const k = await subscribe('kh-token');
    ntfy.sent = [];
    const north = (m: number) => ({ lat: HOME.lat + m / 111_195, lng: HOME.lng });
    for (let i = 0; i <= 4; i++) {
      now = new Date(at(0).getTime() + i * 30_000);
      await post('/track/owntracks', { ...loc(north(i * 300), now), vel: 36 }, basic(p.username, p.password));
    }
    expect(ntfy.sent).toContainEqual(expect.objectContaining({ topic: w.topic, title: '🚗 Vehicle detected' }));
    now = at(3);
    await runCron(env, o(), 40, { full: false }); // keyholder notices go out with the cron
    expect(ntfy.sent.some((n: any) => n.topic === k.topic && /vehicle detected/i.test(n.title + n.message))).toBe(true);
    expect(fake.calls.some((c) => c.body?.action?.name === 'add_time')).toBe(false); // still in the grace period
    now = at(6.5);
    await post('/track/owntracks', { ...loc(north(4000), now), vel: 40 }, basic(p.username, p.password));
    expect(fake.calls.some((c) => c.body?.action?.name === 'add_time' && c.body?.action?.params === 1800)).toBe(true);
    const v = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(v.travel).toMatchObject({ mode: 'vehicle', modes: [{ mode: 'vehicle', forbidden: { active: true, penalties: 1 } }] });
  });
});

describe('random scenarios (F28)', () => {
  const scGlobal = { ...config, scenarios: { enabled: true, triggers: { atStart: true, keyholder: true } }, disclaimer: ACC };
  // scenarios = settings files exported from a normal setup
  const gym = { id: 'gym', name: 'Gym day', weight: 1, onStart: [{ type: 'add_time', seconds: 600 }], config: { tracking: { enabled: false }, zones: [{ id: 'gym', name: 'Gym', lat: 47.37, lng: 8.55, radiusM: 100, roles: ['reward'] }], rules: { reward: { enabled: true, onEnter: [{ type: 'remove_time', seconds: 1800 }] } } } };
  const house = { id: 'house', name: 'House arrest', mystery: true, config: { tracking: { enabled: false }, zones: [{ id: 'home', name: 'Home', ...HOME, radiusM: 100, roles: ['required'] }], rules: { required: { enabled: true, intervalMinutes: 60 } } } };

  it('stored in D1, a per-lock copy, the wearer confirms the places, then the first scenario starts', async () => {
    fake.configTokens.set('tpl', { config: {}, role: 'keyholder', sessionId: null });
    const r = await post('/api/config/save', { configToken: 'tpl', config: scGlobal, scenarios: [gym, house] });
    expect(r.status).toBe(200);
    const stored = fake.configTokens.get('tpl')!.config as any;
    expect(stored.scenarios.set).toEqual({ id: expect.any(String), version: 1 });
    expect(JSON.stringify(stored)).not.toContain('Gym day'); // not in the Chaster configuration
    expect(db.rows('scenario_sets')).toHaveLength(1);
    const g = (await (await post('/api/config/get', { configToken: 'tpl' })).json()) as any;
    expect(g.scenarios.map((s: any) => s.id)).toEqual(['gym', 'house']);
    const bad = await post('/api/config/save', { configToken: 'tpl', config: scGlobal, scenarios: [{ ...gym, config: { rules: { forbidden: { enabled: true } } } }] });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(await bad.json())).toContain('scenarios.0.config.rules.forbidden');

    // a lock starts from the template – nothing is drawn before the wearer confirms the places
    const s = fake.addSession('s9', stored);
    fake.mainTokens.set('kh9', { role: 'keyholder', sessionId: 's9' });
    fake.mainTokens.set('w9', { role: 'wearer', sessionId: 's9' });
    await post('/webhook', { payload: { event: 'extension_session.created', data: { session: s } } }, { Authorization: `Basic ${btoa('hook:secret')}` });
    expect(db.rows('session_scenarios')).toEqual([expect.objectContaining({ session_id: 's9' })]);
    let wv = (await (await post('/api/session', { mainToken: 'w9' })).json()) as any;
    expect(wv.scenario).toMatchObject({ base: true, placesConfirmed: false, actions: ['confirmPlaces'] });
    expect(wv.scenario.placesToConfirm.map((p: any) => p.name).sort()).toEqual(['Gym', 'Home']);
    expect(JSON.stringify(wv.scenario.placesToConfirm)).not.toMatch(/required|reward/);
    expect((await post('/api/scenario', { mainToken: 'kh9', action: { type: 'draw' } })).status).toBe(409); // not confirmed yet
    const cr = await post('/api/scenario', { mainToken: 'w9', action: { type: 'confirmPlaces' } });
    wv = (await cr.json()) as any;
    expect(wv.scenario.active).toMatchObject({ name: 'House arrest', mystery: true, rulesHidden: true }); // rng 0.99 → the last one
    expect(wv.zones.map((z: any) => z.kinds)).toEqual([[]]);
    const kv = (await (await post('/api/session', { mainToken: 'kh9' })).json()) as any;
    expect(kv.scenario).toMatchObject({ placesConfirmed: true, actions: ['draw', 'pick', 'end'] });

    // keyholder picks, wearer may not
    expect((await post('/api/scenario', { mainToken: 'w9', action: { type: 'pick', id: 'gym' } })).status).toBe(403);
    const p = (await (await post('/api/scenario', { mainToken: 'kh9', action: { type: 'pick', id: 'gym' } })).json()) as any;
    expect(p.scenario.active.name).toBe('Gym day');
    expect(fake.calls.some((c) => c.body?.action?.name === 'add_time' && c.body?.action?.params === 600)).toBe(true); // onStart
    expect(p.zones.map((z: any) => z.name)).toEqual(['Gym']);

    // replacing a file during the lock changes only the lock's copy, never the template's set
    fake.configTokens.set('run', { config: (fake.sessions.get('s9') as any).config, role: 'keyholder', sessionId: 's9' });
    expect((await post('/api/config/save', { configToken: 'run', config: scGlobal, scenarios: [{ ...gym, name: 'Gym day 2' }, house] })).status).toBe(200);
    expect(JSON.parse(db.rows('scenario_sets')[0]!.json as string)[0].name).toBe('Gym day');
    expect(JSON.parse(db.rows('session_scenarios')[0]!.json as string)[0].name).toBe('Gym day 2');
  });
});

describe('toys never run in a vehicle (F27)', () => {
  it('a one-off toy action is skipped in a vehicle; an effect that keeps running starts once out of it', async () => {
    const cfgV = {
      ...config,
      zones: [{ id: 'bar', name: 'Bar', ...BAR, radiusM: 100, actions: { onEnter: [{ type: 'toy', action: 'play', target: { bodyPart: 'all' }, shape: 'pulse', intensity: 50, seconds: 20 }, { type: 'toy', action: 'play', target: { bodyPart: 'all' }, shape: 'wave', intensity: 30, keep: { until: 'leave' } }] } }],
      rules: { toy: { enabled: true } }, // travel rules off – the mode is detected anyway
    };
    fake.addSession('s1', cfgV as any);
    const sent: string[] = [];
    const toyFetch = async (url: string) => {
      sent.push(url);
      return new Response('OK');
    };
    const postT = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      handleRequest(new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://user.github.io', ...headers }, body: JSON.stringify(body) }), env, { ...o(), toyFetch });
    await postT('/api/toy/connect', { mainToken: 'wearer-token', webhookId: 'HOOKV', toys: [{ id: 'vibe', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' }], disclaimerVersion: 3 });
    const p = (await (await postT('/api/tracking/pair', { mainToken: 'wearer-token' })).json()) as any;
    const south = (m: number) => ({ lat: BAR.lat - m / 111_195, lng: BAR.lng });
    // driving north into the bar at ~36 km/h
    for (let i = 0; i <= 4; i++) {
      now = new Date(at(0).getTime() + i * 30_000);
      await postT('/track/owntracks', { ...loc(south(1200 - i * 300), now), vel: 36 }, basic(p.username, p.password));
    }
    expect(sent.filter((u) => u.includes('cmd=play'))).toEqual([]);
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join('\n');
    expect(log).toMatch(/🎮 Skipped \(in a vehicle\)/);
    // standing in the bar: after 3 min out of the vehicle, the kept-running wave starts
    for (let i = 1; i <= 4; i++) {
      now = new Date(at(2).getTime() + i * 60_000);
      await postT('/track/owntracks', loc(BAR, now), basic(p.username, p.password));
    }
    expect(sent.some((u) => u.includes('cmd=play') && u.includes('shape=wave'))).toBe(true);
    expect(sent.some((u) => u.includes('shape=pulse'))).toBe(false); // the one-off pulse stays skipped
  });
});

describe('random teasing (F30)', () => {
  it('the cron starts a session on the connected toys, changes it and stops it at the end', async () => {
    const cfgT = { ...config, rules: { toy: { enabled: true, wearerNeverDrives: true, tease: { enabled: true, atLeast: { count: 1, per: 'hour' }, atMost: { count: 1, per: 'hour' }, activeHours: { start: '00:00', end: '00:00' }, minMinutes: 2, maxMinutes: 2, style: 'build' } } } };
    fake.addSession('s1', cfgT as any);
    const sent: string[] = [];
    const ov = { ...o(), toyFetch: async (url: string) => (sent.push(url), new Response('OK')) };
    await handleRequest(
      new Request('https://worker.test/api/toy/connect', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://user.github.io' }, body: JSON.stringify({ mainToken: 'wearer-token', webhookId: 'HOOKT', toys: [{ id: 'v', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' }], disclaimerVersion: 3 }) }),
      env,
      ov,
    );
    for (let m = 1; m <= 130; m++) {
      now = at(m);
      await runCron(env, ov, 40, { full: true });
    }
    const plays = sent.filter((u) => u.includes('cmd=play'));
    expect(plays.length).toBeGreaterThanOrEqual(1);
    expect(sent.slice(sent.indexOf(plays[0]!)).some((u) => u.includes('cmd=stop'))).toBe(true);
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join('\n');
    expect(log).toContain('😈 Teasing session (2 min).');
    expect(log).toContain('😈 Teasing session over.');
    expect(log).not.toContain('HOOKT');
  });
});

describe('invisible leash (F31)', () => {
  it('walking away from the leash zone makes the toy run stronger; back home it stops; the position is not stored', async () => {
    const cfgL = {
      ...config,
      privacy: { coordinates: 'zone_only' },
      zones: [{ id: 'home', name: 'Home', ...HOME, radiusM: 100, leash: { enabled: true, startM: 200, maxM: 2000, intensity: { min: 10, max: 70 } } }],
      rules: { toy: { enabled: true } },
    };
    fake.addSession('s1', cfgL as any);
    const sent: string[] = [];
    const ov = { ...o(), toyFetch: async (url: string) => (sent.push(url), new Response('OK')) };
    const postT = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      handleRequest(new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://user.github.io', ...headers }, body: JSON.stringify(body) }), env, ov);
    await postT('/api/toy/connect', { mainToken: 'wearer-token', webhookId: 'HOOKL', toys: [{ id: 'v', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' }], disclaimerVersion: 3 });
    const p = (await (await postT('/api/tracking/pair', { mainToken: 'wearer-token' })).json()) as any;
    const away = (m: number) => ({ lat: HOME.lat + m / 111_195, lng: HOME.lng });
    now = at(0);
    await postT('/track/owntracks', loc(HOME, now), basic(p.username, p.password));
    expect(sent).toEqual([]);
    now = at(20);
    await postT('/track/owntracks', loc(away(100 + 1100 + 10), now), basic(p.username, p.password));
    expect(sent.filter((u) => u.includes('cmd=play'))).toEqual([expect.stringContaining('level=40')]);
    now = at(45);
    await postT('/track/owntracks', loc(HOME, now), basic(p.username, p.password));
    expect(sent.at(-1)).toContain('cmd=stop');
    // the leash keeps only the level (no position); the lock history has no coordinates
    const leashState = (fake.sessions.get('s1')!.data as any).lockation.toy.leash;
    expect(Object.keys(leashState).sort()).toEqual(['at', 'level', 'zoneId']);
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join(' ');
    expect(log).not.toContain(String(away(1210).lat).slice(0, 7));
  });
});

describe('hot / cold with toys (F32)', () => {
  it('the next hunt checkpoint guides the toy; a secret-spot mission can be redrawn by the wearer', async () => {
    const cp = { id: 'c1', name: 'Oak', lat: HOME.lat + 1500 / 111_195, lng: HOME.lng, radiusM: 50, hint: 'old oak' };
    const cfgG = {
      ...config,
      zones: [{ id: 'home', name: 'Home', ...HOME, radiusM: 100 }],
      rules: {
        toy: { enabled: true },
        hunt: { enabled: true, reveal: 'toy', checkpoints: [cp] },
        mission: { enabled: true, random: { enabled: false }, guideByToy: true, randomPoint: { enabled: true, withinKm: 1, onNewTarget: [{ type: 'add_time', seconds: 900 }] } },
      },
    };
    fake.addSession('s1', cfgG as any);
    const sent: string[] = [];
    const ov = { ...o(), toyFetch: async (url: string) => (sent.push(url), new Response('OK')) };
    const postT = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      handleRequest(new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://user.github.io', ...headers }, body: JSON.stringify(body) }), env, ov);
    await postT('/api/toy/connect', { mainToken: 'wearer-token', webhookId: 'HOOKG', toys: [{ id: 'v', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' }], disclaimerVersion: 3 });
    const p = (await (await postT('/api/tracking/pair', { mainToken: 'wearer-token' })).json()) as any;
    now = at(0);
    await postT('/track/owntracks', loc(HOME, now), basic(p.username, p.password));
    expect(sent.filter((u) => u.includes('cmd=play'))).toEqual([expect.stringContaining('level=30')]);
    const wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.hunt.toyGuide.text).toContain('Follow your toy');
    expect(wv.hunt.checkpoints).toEqual([]);
    // the wearer cannot redraw a zone mission – only a secret spot (none running here)
    expect((await post('/api/mission', { mainToken: 'wearer-token', action: { type: 'newTarget' } })).status).toBe(403);
  });
});

describe('intensity curve (F33)', () => {
  it('two penalties raise the level; the next penalty is larger; the wearer sees the level', async () => {
    const cfgE = {
      ...config,
      zones: [{ id: 'bar', name: 'Bar', ...BAR, radiusM: 100, roles: ['forbidden'] }],
      rules: { forbidden: { enabled: true, firstWarningAfterMinutes: null, firstPenaltyAfterMinutes: 0, repeatWarningAfterMinutes: null, onEnter: [{ type: 'add_time', seconds: 3600 }] } },
      escalation: { enabled: true, driver: 'violations', everyViolations: 2, stepPercent: 50, maxLevel: 3 },
    };
    fake.addSession('s1', cfgE as any);
    const home = { lat: BAR.lat + 0.03, lng: BAR.lng };
    const visit = async (m: number) => {
      now = at(m);
      await post('/api/checkin', { mainToken: 'wearer-token', fix: { ...BAR, accuracy: 10, timestamp: now.getTime() }, purpose: 'general' });
      now = at(m + 30);
      await post('/api/checkin', { mainToken: 'wearer-token', fix: { ...home, accuracy: 10, timestamp: now.getTime() }, purpose: 'general' });
    };
    await visit(0);
    await visit(60);
    const added = () => fake.actionCalls().filter((c) => c.body.action.name === 'add_time').map((c) => c.body.action.params);
    expect(added()).toEqual([3600, 3600]);
    const wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.escalation).toEqual({ level: 2, max: 3, percent: 50 });
    await visit(120);
    expect(added()).toEqual([3600, 3600, 5400]);
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join(' ');
    expect(log).toContain('📈 Level 2 of 3');
  });
});

describe('geo dares (F34)', () => {
  it('a dare consequence sends the wearer to a map place – nothing goes to Chaster for it', async () => {
    const cfgD = {
      ...config,
      zones: [{ id: 'bar', name: 'Bar', ...BAR, radiusM: 100, roles: ['forbidden'] }],
      rules: {
        forbidden: { enabled: true, firstWarningAfterMinutes: null, firstPenaltyAfterMinutes: 0, repeatWarningAfterMinutes: null, onEnter: [{ type: 'dare', minutes: 30 }] },
        mission: { enabled: true, random: { enabled: false }, mapPlaces: { enabled: true, places: [{ id: 'w1', name: 'City Park', lat: BAR.lat + 0.02, lng: BAR.lng, category: 'park' }] } },
      },
    };
    fake.addSession('s1', cfgD as any);
    await post('/api/checkin', { mainToken: 'wearer-token', fix: { ...BAR, accuracy: 10, timestamp: now.getTime() }, purpose: 'general' });
    expect(fake.actionCalls()).toEqual([]);
    const wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.mission.active).toMatchObject({ zoneName: 'City Park', mapPlace: true });
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join(' ');
    expect(log).toContain('🎯 Dare: be at "City Park"');
  });
});

describe('key hunt (F35)', () => {
  it("blocks unlocking; starts when Chaster's timer ran out; the key is found on arrival and the blocker goes", async () => {
    const cfgK = {
      ...config,
      zones: [{ id: 'home', name: 'Home', ...HOME, radiusM: 100 }],
      rules: {},
      keyHunt: { enabled: true, reveal: 'distance', target: { source: 'random', minKm: 1, maxKm: 2 } },
    };
    const sess = fake.addSession('s1', cfgK as any);
    sess.lock.endDate = at(60).toISOString();
    const reasons = () => ((fake.sessions.get('s1') as any).metadata?.reasonsPreventingUnlocking ?? []) as string[];
    now = at(30);
    await runCron(env, o(), 40, { full: true });
    expect(reasons()).toEqual([expect.stringContaining('has not started yet')]);
    now = at(61);
    await runCron(env, o(), 40, { full: true });
    expect(reasons()).toEqual(['The key has not been found yet (key hunt).']);
    let wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.keyHunt).toMatchObject({ status: 'active' });
    expect(wv.keyHunt.target).toBeUndefined(); // the wearer never sees it
    const kv = (await (await post('/api/session', { mainToken: 'kh-token' })).json()) as any;
    const key = kv.keyHunt.target;
    expect(key.radiusM).toBe(50);
    now = at(90);
    await post('/api/checkin', { mainToken: 'wearer-token', fix: { lat: key.lat, lng: key.lng, accuracy: 10, timestamp: now.getTime() }, purpose: 'general' });
    wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.keyHunt.status).toBe('found');
    expect(reasons()).toEqual([]);
    expect((await post('/api/keyhunt', { mainToken: 'kh-token', action: 'start' })).status).toBe(403);
  });

  it('the wearer gives up: counts as failed, the blocker goes', async () => {
    const cfgK = {
      ...config,
      zones: [{ id: 'home', name: 'Home', ...HOME, radiusM: 100 }],
      rules: {},
      keyHunt: { enabled: true, start: { mode: 'keyholder' }, onFail: [{ type: 'add_time', seconds: 3600 }], target: { source: 'random', minKm: 1, maxKm: 2 } },
    };
    fake.addSession('s1', cfgK as any);
    const reasons = () => ((fake.sessions.get('s1') as any).metadata?.reasonsPreventingUnlocking ?? []) as string[];
    now = at(30);
    expect((await post('/api/keyhunt', { mainToken: 'wearer-token', action: 'giveUp' })).status).toBe(403); // not started yet
    expect((await post('/api/keyhunt', { mainToken: 'kh-token', action: 'start' })).status).toBe(200);
    let wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.keyHunt.actions).toContain('giveUp');
    expect(wv.keyHunt.giveUpCost).toBe('add 1h');
    const r = await post('/api/keyhunt', { mainToken: 'wearer-token', action: 'giveUp' });
    expect(r.status).toBe(200);
    wv = (await r.json()) as any;
    expect(wv.keyHunt.status).toBe('givenUp');
    await runCron(env, o(), 40, { full: true });
    expect(reasons()).toEqual([]);
  });
});

describe('sealed rules (F29)', () => {
  const sealed = {
    ...config,
    rules: { ...config.rules, forbidden: { enabled: true, firstWarningAfterMinutes: null, firstPenaltyAfterMinutes: 0, repeatWarningAfterMinutes: null, onEnter: [{ type: 'add_time', seconds: 3600 }] } },
    seal: { enabled: true, peek: { allowed: true, cost: [{ type: 'add_time', seconds: 7200 }] } },
    disclaimer: ACC,
  };
  const checkinAt = (p: { lat: number; lng: number }) => post('/api/checkin', { mainToken: 'wearer-token', fix: { lat: p.lat, lng: p.lng, accuracy: 10, timestamp: now.getTime() }, purpose: 'general' });
  const addTime = (s: number) => fake.calls.filter((c) => c.body?.action?.name === 'add_time' && c.body?.action?.params === s).length;

  it('nothing applies before the places are confirmed; the wearer sees no roles or causes; peek at a cost; the seal stays', async () => {
    fake.addSession('s1', sealed as any);
    let wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.seal).toMatchObject({ placesConfirmed: false, peek: { allowed: true, cost: 'add 2h' } });
    expect(wv.seal.placesToConfirm.map((p: any) => p.name).sort()).toEqual(['Bar', 'Fountain', 'Home']);
    expect(wv.rules.map((r: any) => r.rule)).toEqual(['seal']);
    expect(wv.zones).toEqual([]); // nothing applies yet – the places are in the confirmation
    // the forbidden bar does nothing yet
    await checkinAt(BAR);
    expect(addTime(3600)).toBe(0);
    wv = (await (await post('/api/seal', { mainToken: 'wearer-token', action: 'confirmPlaces' })).json()) as any;
    expect(wv.seal.placesConfirmed).toBe(true);
    expect(wv.zones.map((z: any) => [z.name, z.kinds])).toEqual([
      ['Home', []],
      ['Bar', []],
    ]); // zones without their roles
    now = at(10);
    await checkinAt(BAR);
    expect(addTime(3600)).toBe(1);
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join('\n');
    expect(log).toContain('🔏 A sealed rule was triggered: add 1h.');
    expect(log).not.toMatch(/forbidden/i);
    wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(JSON.stringify(wv.history)).not.toMatch(/forbidden/i);
    const kv = (await (await post('/api/session', { mainToken: 'kh-token' })).json()) as any;
    expect(kv.rules.map((r: any) => r.rule)).toContain('forbidden'); // the keyholder sees everything

    // the settings page: closed for the wearer – a peek opens it for 15 minutes (+2 h)
    fake.configTokens.set('w-cfg', { config: sealed, role: 'wearer', sessionId: 's1' });
    expect((await post('/api/config/get', { configToken: 'w-cfg' })).status).toBe(403);
    expect((await post('/api/seal', { mainToken: 'wearer-token', action: 'peek' })).status).toBe(200);
    expect(addTime(7200)).toBe(1);
    expect((await post('/api/config/get', { configToken: 'w-cfg' })).status).toBe(200);
    expect((await post('/api/config/save', { configToken: 'w-cfg', config: sealed })).status).toBe(403); // looking only
    now = at(26);
    expect((await post('/api/config/get', { configToken: 'w-cfg' })).status).toBe(403);
    // nobody can remove the seal during the lock
    fake.configTokens.set('kh-cfg', { config: sealed, role: 'keyholder', sessionId: 's1' });
    expect((await post('/api/config/save', { configToken: 'kh-cfg', config: { ...sealed, seal: { enabled: false } } })).status).toBe(403);
  });
});

describe('settings export of a running lock', () => {
  it('the keyholder gets the whole settings file (without the disclaimer acceptance); the wearer does not', async () => {
    const r = await post('/api/config/export', { mainToken: 'kh-token' });
    expect(r.status).toBe(200);
    const { config: exported } = (await r.json()) as any;
    expect(exported.zones.map((z: any) => z.name)).toEqual(['Home', 'Bar']);
    expect(exported.disclaimer).toBeUndefined();
    expect(parseConfig(exported).ok).toBe(true); // can be imported for the next lock
    expect((await post('/api/config/export', { mainToken: 'wearer-token' })).status).toBe(403);
  });

  it('self-locks: the wearer is their own keyholder and may export', async () => {
    fake.addSession('s1', config, { keyholder: false });
    expect((await post('/api/config/export', { mainToken: 'wearer-token' })).status).toBe(200);
  });
});

describe('test notification and hunt control endpoints', () => {
  it('sends a test notification to the own channel', async () => {
    expect((await post('/api/notify/test', { mainToken: 'wearer-token' })).status).toBe(409); // not subscribed
    const s = await subscribe('wearer-token');
    ntfy.sent = [];
    expect((await post('/api/notify/test', { mainToken: 'wearer-token' })).status).toBe(200);
    expect(ntfy.sent).toEqual([expect.objectContaining({ topic: s.topic, title: '✅ Lockation test notification' })]);
  });

  it('keyholder starts a keyholder-started hunt; wearer may not; actions in the view', async () => {
    fake.addSession('s1', { ...config, rules: { ...config.rules, hunt: { ...config.rules.hunt, start: 'keyholder' } } });
    let v = (await (await post('/api/session', { mainToken: 'kh-token' })).json()) as any;
    expect(v.hunt).toMatchObject({ status: 'not_started', actions: ['start', 'abort'] });
    expect((await post('/api/hunt', { mainToken: 'wearer-token', action: 'start' })).status).toBe(403);
    const r = await post('/api/hunt', { mainToken: 'kh-token', action: 'start' });
    expect(r.status).toBe(200);
    v = await r.json();
    expect(v.hunt.status).toBe('active');
    expect(fake.calls.some((c) => c.path.endsWith('/logs/custom') && /keyholder started the scavenger hunt/.test(c.body.description))).toBe(true);
  });
});

describe('ntfy errors are explained', () => {
  it('reports status, ntfy error text and a hint for a bad token', async () => {
    await subscribe('wearer-token');
    const failing = async () => new Response(JSON.stringify({ code: 40101, http: 401, error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    const r = await handleRequest(
      new Request('https://worker.test/api/notify/test', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://user.github.io' }, body: JSON.stringify({ mainToken: 'wearer-token' }) }),
      env,
      { ...o(), ntfyFetch: failing },
    );
    expect(r.status).toBe(502);
    const body = (await r.json()) as any;
    expect(body.error.message).toMatch(/answered 401 \(unauthorized\)\. The NTFY_TOKEN secret is wrong or expired/);
  });
});

describe('surprise mission endpoint', () => {
  it('keyholder sends a mission (not to a forbidden zone), the wearer gets a push and may decline', async () => {
    const target = config.zones.find((z: any) => !z.roles.includes('forbidden'))!;
    const forbidden = config.zones.find((z: any) => z.roles.includes('forbidden'));
    fake.addSession('s1', { ...config, rules: { ...config.rules, mission: { enabled: true, random: { enabled: false } } } } as any);
    await subscribe('wearer-token');
    ntfy.sent = [];
    if (forbidden) expect((await post('/api/mission', { mainToken: 'kh-token', action: { type: 'send', zoneId: forbidden.id } })).status).toBe(403);
    expect((await post('/api/mission', { mainToken: 'wearer-token', action: { type: 'send', zoneId: target.id } })).status).toBe(403);
    const r = await post('/api/mission', { mainToken: 'kh-token', action: { type: 'send', zoneId: target.id, minutes: 20 } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).mission.active.zoneName).toBe(target.name);
    expect(ntfy.sent).toContainEqual(expect.objectContaining({ title: '🎯 Surprise mission' }));
    const d = (await (await post('/api/mission', { mainToken: 'wearer-token', action: { type: 'decline' } })).json()) as any;
    expect(d.mission.active).toBeUndefined();
    expect(d.mission.stats.declined).toBe(1);
  });
  it('mission goals: the wearer asks for a mission; the minimum per lock blocks unlocking until reached', async () => {
    const target = config.zones.find((z: any) => !z.roles.includes('forbidden'))!;
    fake.addSession('s1', { ...config, rules: { ...config.rules, mission: { enabled: true, zoneIds: [target.id], random: { enabled: false }, goals: { atLeast: { count: 1, per: 'lock' } } } } } as any);
    const reasons = () => ((fake.sessions.get('s1') as any).metadata?.reasonsPreventingUnlocking ?? []) as string[];
    await runCron(env, o(), 40, { full: true });
    expect(reasons()).toContain('1 more surprise mission must be accomplished (at least 1 per lock).');
    let wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.mission.actions).toContain('request');
    expect(wv.mission.goals.atLeast).toEqual({ count: 1, per: 'lock', done: 0 });
    expect((await post('/api/mission', { mainToken: 'kh-token', action: { type: 'request' } })).status).toBe(403);
    const r = await post('/api/mission', { mainToken: 'wearer-token', action: { type: 'request' } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).mission.active.zoneName).toBe(target.name);
    await post('/api/checkin', { mainToken: 'wearer-token', fix: { lat: target.lat, lng: target.lng, accuracy: 10, timestamp: now.getTime() }, purpose: 'general' });
    wv = (await (await post('/api/session', { mainToken: 'wearer-token' })).json()) as any;
    expect(wv.mission.goals.atLeast).toEqual({ count: 1, per: 'lock', done: 1 });
    expect(reasons()).not.toContain('1 more surprise mission must be accomplished (at least 1 per lock).');
  });
});

describe('toys (F27)', () => {
  const toyCfg = {
    ...config,
    rules: {
      ...config.rules,
      forbidden: { enabled: true, firstWarningAfterMinutes: null, firstPenaltyAfterMinutes: 0, onEnter: [{ type: 'toy', action: 'play', target: { bodyPart: 'genitals' }, shape: 'pulse', intensity: 90, seconds: 30 }] },
      toy: { enabled: true, onEmergencyStop: [{ type: 'add_time', seconds: 7200 }] },
    },
  };
  const toys = [
    { id: 'vibe', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' },
    { id: 'stim', name: 'Coyote', type: 'estim', bodyPart: 'nipples' },
  ];
  let sent: string[];
  const toyFetch = async (url: string) => {
    sent.push(url);
    return new Response('OK', { status: 200 });
  };
  const postT = (path: string, body: unknown) =>
    handleRequest(new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://user.github.io' }, body: JSON.stringify(body) }), env, { ...o(), toyFetch });
  const connect = () => postT('/api/toy/connect', { mainToken: 'wearer-token', webhookId: 'SECRETHOOK1', toys, disclaimerVersion: 3 });

  beforeEach(() => {
    sent = [];
    fake.addSession('s1', toyCfg as any);
  });

  it('connect: only the wearer, with the disclaimer; the Webhook ID stays in D1 and never shows up in a view', async () => {
    expect((await postT('/api/toy/connect', { mainToken: 'kh-token', webhookId: 'SECRETHOOK1', toys, disclaimerVersion: 3 })).status).toBe(403);
    expect((await postT('/api/toy/connect', { mainToken: 'wearer-token', webhookId: 'SECRETHOOK1', toys, disclaimerVersion: 1 })).status).toBe(400);
    const r = await connect();
    expect(r.status).toBe(200);
    const v = (await r.json()) as any;
    expect(v.toys).toMatchObject({ connected: true, verified: false, toys: [{ name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' }, { name: 'Coyote' }] });
    expect(db.rows('toys')).toEqual([expect.objectContaining({ session_id: 's1', webhook_id: 'SECRETHOOK1' })]);
    const kh = (await (await post('/api/session', { mainToken: 'kh-token' })).json()) as any;
    expect(JSON.stringify(kh)).not.toContain('SECRETHOOK1');
    expect(JSON.stringify(v)).not.toContain('SECRETHOOK1');
    expect(JSON.stringify(fake.calls)).not.toContain('SECRETHOOK1'); // not in the Chaster state or log
  });

  it('test pulse and confirmation', async () => {
    await connect();
    expect((await postT('/api/toy/test', { mainToken: 'wearer-token' })).status).toBe(200);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.startsWith('https://webhook.xtoys.app/SECRETHOOK1?action=lockation&slot=part-vibrator-a&ch=all&cmd=play&shape=pulse')).toBe(true);
    const v = (await (await postT('/api/toy/confirm', { mainToken: 'wearer-token' })).json()) as any;
    expect(v.toys.verified).toBe(true);
  });

  it('a toy consequence goes to the matching toy, with full details and a cheeky comment in the lock log', async () => {
    await connect();
    sent = [];
    const r = await postT('/api/checkin', { mainToken: 'wearer-token', fix: { lat: BAR.lat, lng: BAR.lng, accuracy: 10, timestamp: now.getTime() } });
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(1); // genitals → Bullet only
    expect(sent[0]).toContain('cmd=play');
    expect(sent[0]).toContain('level=90'); // as the rule says – the wearer's limit is applied by XToys
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join('\n');
    expect(log).toMatch(/🎮 pulse 90 % for 30s \(toys – genitals\) → Bullet\./);
    expect(log).toMatch(/😈 /);
  });

  it('without connected toys the action is skipped and logged', async () => {
    const r = await postT('/api/checkin', { mainToken: 'wearer-token', fix: { lat: BAR.lat, lng: BAR.lng, accuracy: 10, timestamp: now.getTime() } });
    expect(r.status).toBe(200);
    expect(sent).toEqual([]);
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join('\n');
    expect(log).toContain('🎮 Skipped (no toys connected)');
  });

  it('emergency stop: stops all toys, forgets the ID, applies the punishment, tells the keyholder; reconnecting works', async () => {
    await connect();
    await subscribe('kh-token');
    ntfy.sent = [];
    sent = [];
    const v = (await (await postT('/api/toy/emergency-stop', { mainToken: 'wearer-token' })).json()) as any;
    expect(sent).toEqual(['https://webhook.xtoys.app/SECRETHOOK1?action=lockation&cmd=stopAll']);
    expect(db.rows('toys')).toEqual([]);
    expect(v.toys).toMatchObject({ connected: false, emergencyStops: 1 });
    expect(fake.calls.some((c) => c.body?.action?.name === 'add_time' && c.body?.action?.params === 7200)).toBe(true);
    expect(ntfy.sent).toContainEqual(expect.objectContaining({ title: 'Lockation: toy emergency stop' }));
    expect((await connect()).status).toBe(200);
  });

  it('emergency stop without consequences (optional): stops the toys, changes nothing on the lock', async () => {
    fake.addSession('s1', { ...toyCfg, rules: { ...toyCfg.rules, toy: { enabled: true, onEmergencyStop: [] } } } as any);
    await connect();
    await subscribe('kh-token');
    ntfy.sent = [];
    sent = [];
    const v = (await (await postT('/api/toy/emergency-stop', { mainToken: 'wearer-token' })).json()) as any;
    expect(sent).toEqual(['https://webhook.xtoys.app/SECRETHOOK1?action=lockation&cmd=stopAll']);
    expect(v.toys).toMatchObject({ connected: false, emergencyStops: 1, onEmergencyStop: 'nothing' });
    expect(fake.calls.some((c) => c.path.endsWith('/action'))).toBe(false);
    expect(ntfy.sent).toContainEqual(expect.objectContaining({ title: 'Lockation: toy emergency stop', message: expect.stringContaining('No consequences are set.') }));
  });

  it('session end stops the toys and deletes the ID', async () => {
    await connect();
    sent = [];
    const auth = { Authorization: `Basic ${btoa('hook:secret')}` };
    await handleRequest(
      new Request('https://worker.test/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify({ event: 'extension_session.deleted', data: { session: { sessionId: 's1' } } }) }),
      env,
      { ...o(), toyFetch },
    );
    expect(sent).toEqual(['https://webhook.xtoys.app/SECRETHOOK1?action=lockation&cmd=stopAll']);
    expect(db.rows('toys')).toEqual([]);
  });
});

describe('toys: actions that keep running (F27 step 3)', () => {
  const effCfg = {
    ...config,
    rules: {
      ...config.rules,
      forbidden: {
        enabled: true,
        firstWarningAfterMinutes: null,
        firstPenaltyAfterMinutes: 0,
        repeatEveryMinutes: 5,
        onEnter: [
          { type: 'toy', action: 'play', target: { bodyPart: 'anal' }, shape: 'wave', intensity: 30, keep: { until: 'leave' } },
          { type: 'toy', action: 'intensity', target: { bodyPart: 'anal' }, delta: 10 },
        ],
      },
      toy: { enabled: true, onEmergencyStop: [] },
    },
  };
  const toys = [
    { id: 'vibe', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' },
    { id: 'plug', name: 'Plug', type: 'vibrator', bodyPart: 'anal' },
  ];
  let sent: string[];
  const toyFetch = async (url: string) => {
    sent.push(url);
    return new Response('OK', { status: 200 });
  };
  const ov = () => ({ ...o(), toyFetch });
  const postT = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    handleRequest(new Request(`https://worker.test${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://user.github.io', ...headers }, body: JSON.stringify(body) }), env, ov());
  const plays = () => sent.filter((u) => u.includes('cmd=play'));

  beforeEach(() => {
    sent = [];
    fake.addSession('s1', effCfg as any);
  });

  it('keeps running until leaving, not stacked, 10 % stronger at every penalty, renewed by the cron, stopped on leaving', async () => {
    expect((await postT('/api/toy/connect', { mainToken: 'wearer-token', webhookId: 'HOOK2', toys, disclaimerVersion: 3 })).status).toBe(200);
    const p = (await (await postT('/api/tracking/pair', { mainToken: 'wearer-token' })).json()) as any;
    await postT('/track/owntracks', loc(BAR, now), basic(p.username, p.password));
    // penalty 1: the wave starts on the Plug (anal) only, already +10 %
    expect(plays()).toHaveLength(1);
    expect(plays()[0]).toContain('slot=part-vibrator-b');
    expect(plays()[0]).toContain('shape=wave');
    expect(plays()[0]).toContain('level=40');
    expect(plays()[0]).toContain('seconds=300'); // ends by itself after the toy's maximum
    let v = (await (await postT('/api/session', { mainToken: 'kh-token' })).json()) as any;
    expect(v.toys.running).toEqual([expect.objectContaining({ toy: 'Plug', shape: 'wave', level: 40, label: 'until you leave "Bar"' })]);

    // penalty 2 (cron): no second wave, but 10 % stronger – and it sticks
    sent = [];
    now = at(5.1);
    await runCron(env, ov(), 40, { full: false });
    expect(plays()).toHaveLength(1);
    expect(plays()[0]).toContain('level=50');
    v = (await (await postT('/api/session', { mainToken: 'kh-token' })).json()) as any;
    expect(v.toys.running).toEqual([expect.objectContaining({ toy: 'Plug', level: 50 })]);

    // renewed a minute before it ends, at the new level
    sent = [];
    now = at(9.2);
    await runCron(env, ov(), 40, { full: false });
    expect(plays().length).toBeGreaterThanOrEqual(1);
    expect(plays().every((u) => /level=(50|60)/.test(u))).toBe(true);

    sent = [];
    now = at(9.5);
    await postT('/track/owntracks', loc(HOME, now), basic(p.username, p.password));
    expect(sent).toContain('https://webhook.xtoys.app/HOOK2?action=lockation&slot=part-vibrator-b&ch=all&cmd=stop');
    v = (await (await postT('/api/session', { mainToken: 'kh-token' })).json()) as any;
    expect(v.toys.running).toEqual([]);
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join('\n');
    expect(log).toContain('🎮 Plug: wave 40 % until you leave "Bar".');
    expect(log).toContain('🎮 Plug: wave 50 % until you leave "Bar".');
    expect(log).toContain('🎮 Plug: stopped (until you leave "Bar").');
  });

  it('without connected toys the action waits and starts once the wearer connects (still inside)', async () => {
    const p = (await (await postT('/api/tracking/pair', { mainToken: 'wearer-token' })).json()) as any;
    await postT('/track/owntracks', loc(BAR, now), basic(p.username, p.password));
    expect(sent).toEqual([]);
    const log = fake.calls.filter((c) => c.path.endsWith('/logs/custom')).map((c) => c.body.description).join('\n');
    expect(log).toContain('🎮 Waiting for toys (none connected)');
    await postT('/api/toy/connect', { mainToken: 'wearer-token', webhookId: 'HOOK2', toys, disclaimerVersion: 3 });
    expect(plays()).toHaveLength(1);
    expect(plays()[0]).toContain('slot=part-vibrator-b');
  });
});
