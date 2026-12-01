import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigBridge, type BridgeWindow } from '../src/lib/config-bridge.js';
import { MockBackend } from '../src/lib/mock-backend.js';
import type { ReachStatus } from '../src/lib/reachability.js';

// Leaflet cannot render vector layers in jsdom – use a stub map.
vi.mock('../src/components/LeafletMap.js', async (orig) => ({ ...(await orig<typeof import('../src/components/LeafletMap.js')>()), LeafletMap: () => null }));

const DISCLAIMER = { version: 1, acceptedAt: '2026-06-01T00:00:00.000Z' };

const memStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

function fakeWindow(): BridgeWindow {
  const listeners: ((e: MessageEvent) => void)[] = [];
  return {
    parent: { postMessage: () => undefined },
    addEventListener: (_t, cb) => listeners.push(cb),
    removeEventListener: (_t, cb) => listeners.splice(listeners.indexOf(cb), 1),
  };
}

const okReach = async () => ({ state: 'ok' }) as ReachStatus;

async function mount(patch: (c: import('@lockation/core').LockationConfig) => import('@lockation/core').LockationConfig = (c) => c) {
  (globalThis as any).ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} };
  (globalThis as any).confirm = () => true;
  const { h, render } = await import('preact');
  const { ConfigApp } = await import('../src/config/ConfigApp.js');
  const b = new MockBackend(memStore());
  const { config } = await b.configGet();
  await b.configSave(patch({ ...config, disclaimer: DISCLAIMER }));
  const el = document.createElement('div');
  document.body.appendChild(el);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(h(ConfigApp, { backend: b, bridge: new ConfigBridge(fakeWindow()), reachCheck: okReach }), el);
  await vi.advanceTimersByTimeAsync(200);
  const tick = () => vi.advanceTimersByTimeAsync(100);
  const openTab = async (label: string) => {
    const btn = [...el.querySelectorAll('.tabs button')].find((x) => x.textContent?.includes(label)) as HTMLButtonElement | undefined;
    if (!btn) throw new Error(`tab ${label} not found`);
    btn.click();
    await tick();
  };
  const unmount = () => {
    render(null, el);
    el.remove();
  };
  return { el, b, tick, openTab, unmount };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('config page tabs', () => {
  it('renders every tab without crashing', async () => {
    const { el, openTab, unmount } = await mount();
    const expected: [string, RegExp][] = [
      ['Zones', /Zone matching \(default\)/],
      ['Required', /Required zones/],
      ['Forbidden', /Forbidden zones/],
      ['Reward', /Reward zones/],
      ['Travel', /tells walking from a vehicle/],
      ['Hunt', /Scavenger hunt/],
      ['Tracking', /Check-ins & background tracking/],
      ['Notifications', /Keyholder – notify me about/],
      ['Anti-cheat', /Browser GPS can be faked/],
      ['Privacy', /Zones only – store which zones/],
    ];
    for (const [label, text] of expected) {
      await openTab(label);
      expect(el.querySelector('.tabs button.active')?.textContent).toContain(label);
      expect(el.textContent).toMatch(text);
    }
    expect(el.querySelector('[data-testid="settings-file"]')).not.toBeNull();
    unmount();
  });

  it('keeps the exports the tests rely on reachable from ConfigApp', async () => {
    const m = await import('../src/config/ConfigApp.js');
    for (const k of ['ConfigApp', 'importConfigText', 'checkinMode', 'setCheckinMode', 'SettingsFile', 'ReachNote'] as const) expect(typeof m[k]).toBe('function');
  });
});

describe('hunt "Start at" uses the lock timezone', () => {
  it('stores the UTC instant for a wall time in the lock timezone and shows it back', async () => {
    const { el, b, tick, openTab, unmount } = await mount((c) => ({
      ...c,
      timezone: 'America/New_York',
      rules: { ...c.rules, hunt: { ...c.rules.hunt, enabled: true, start: 'auto', startAt: undefined, startAfterMinutes: undefined } },
    }));
    await openTab('Hunt');
    const start = el.querySelector('[data-testid="hunt-start"]') as HTMLSelectElement;
    start.value = 'scheduled';
    start.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
    const input = el.querySelector('input[type="datetime-local"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.closest('label')?.textContent).toMatch(/Start at \(lock time zone: America\/New_York\)/);
    expect(input.value).toBe('');
    input.value = '2026-06-01T18:30';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    // displayed back as the same wall time in the lock timezone
    expect((el.querySelector('input[type="datetime-local"]') as HTMLInputElement).value).toBe('2026-06-01T18:30');
    // saved as UTC (EDT = UTC−4)
    (([...el.querySelectorAll('button.primary')].find((x) => x.textContent?.includes('Save configuration'))) as HTMLButtonElement).click();
    await tick();
    const saved = (await b.configGet()).config;
    expect(saved.rules.hunt.startAt).toBe('2026-06-01T22:30:00.000Z');
    unmount();
  });

  it('displays a stored instant in the lock timezone, not the browser timezone', async () => {
    const { el, openTab, unmount } = await mount((c) => ({
      ...c,
      timezone: 'Asia/Tokyo',
      rules: { ...c.rules, hunt: { ...c.rules.hunt, enabled: true, start: 'scheduled', startAt: '2026-01-15T03:00:00.000Z', startAfterMinutes: undefined } },
    }));
    await openTab('Hunt');
    expect((el.querySelector('input[type="datetime-local"]') as HTMLInputElement).value).toBe('2026-01-15T12:00');
    unmount();
  });
});

describe('hunt tab: random route', () => {
  it('a random hunt in the demo draws a route and shows its size', async () => {
    const { MockBackend, demoConfig } = await import('../src/lib/mock-backend.js');
    const m = new Map<string, string>();
    const b = new MockBackend({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    const cfg = demoConfig();
    const cps = [0, 1, 2].map((i) => ({ ...cfg.rules.hunt.checkpoints[0]!, id: `r${i}`, name: `R${i}`, lat: cfg.rules.hunt.checkpoints[0]!.lat + i * 0.003 }));
    await b.configSave({ ...cfg, disclaimer: { version: 1, acceptedAt: '2026-06-01T00:00:00.000Z' }, rules: { ...cfg.rules, hunt: { ...cfg.rules.hunt, checkpoints: cps, random: { enabled: true, min: 2, max: 3 } } } });
    const v = await b.session();
    expect(v.hunt?.randomRoute).toMatchObject({ drawn: true, min: 2, max: 3, pool: 3 });
    expect([2, 3]).toContain(v.hunt?.total);
  });
});

describe('demo: draw a new random route', () => {
  it('resets the hunt progress and draws a route within the range', async () => {
    const { MockBackend, demoConfig } = await import('../src/lib/mock-backend.js');
    const m = new Map<string, string>();
    const b = new MockBackend({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    const cfg = demoConfig();
    const base = cfg.rules.hunt.checkpoints[0]!;
    const cps = [0, 1, 2, 3].map((i) => ({ ...base, id: `r${i}`, name: `R${i}`, lat: base.lat + i * 0.003 }));
    await b.configSave({ ...cfg, disclaimer: { version: 1, acceptedAt: '2026-06-01T00:00:00.000Z' }, rules: { ...cfg.rules, hunt: { ...cfg.rules.hunt, checkpoints: cps, random: { enabled: true, min: 2, max: 3 } } } });
    await b.session();
    for (let i = 0; i < 5; i++) {
      const r = await b.redrawHuntRoute();
      expect(r.drawn).toBe(true);
      expect(r.names.length).toBeGreaterThanOrEqual(2);
      expect(r.names.length).toBeLessThanOrEqual(3);
      expect(new Set(r.names).size).toBe(r.names.length);
      const v = await b.session();
      expect(v.hunt).toMatchObject({ index: 0, status: 'active', total: r.names.length });
    }
    expect(b.demoLog().some((l) => /new random route/.test(l.description))).toBe(true);
  });
});

describe('surprise missions in the demo', () => {
  it('starts a random mission (never a forbidden zone) and the wearer can decline it', async () => {
    const { MockBackend, demoConfig } = await import('../src/lib/mock-backend.js');
    const m = new Map<string, string>();
    const b = new MockBackend({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    const cfg = demoConfig();
    await b.configSave({ ...cfg, disclaimer: { version: 1, acceptedAt: '2026-06-01T00:00:00.000Z' }, rules: { ...cfg.rules, mission: { ...cfg.rules.mission, enabled: true, minDistanceM: 0 } } });
    await b.session();
    const v = await b.demoMissionNow();
    const target = cfg.zones.find((z) => z.id === v.mission?.active?.zoneId);
    expect(target).toBeDefined();
    expect(target!.roles).not.toContain('forbidden');
    expect(v.mission?.actions).toContain('decline');
    const d = await b.missionAction({ type: 'decline' });
    expect(d.mission).toMatchObject({ active: undefined, declinesLeft: 0, stats: { declined: 1 } });
  });
});

describe('surprise zones', () => {
  it('role chips: surprise combines with required / reward, not with forbidden', async () => {
    const { toggleRole, isValidRoleSet } = await import('../src/config/helpers.js');
    expect(toggleRole(['required', 'reward'], 'surprise')).toEqual(['required', 'reward', 'surprise']);
    expect(toggleRole(['surprise'], 'reward')).toEqual(['reward', 'surprise']);
    expect(toggleRole(['surprise'], 'surprise')).toEqual([]);
    expect(toggleRole(['forbidden'], 'surprise')).toEqual(['surprise']);
    expect(isValidRoleSet(['reward', 'surprise'])).toBe(true);
    expect(isValidRoleSet(['forbidden', 'surprise'])).toBe(false);
  });

  it('map marks new, visited, used and holding surprise zones differently', async () => {
    const { surpriseCircle } = await import('../src/main/SurpriseCard.js');
    const z = (status: 'new' | 'visited' | 'used' | 'holding') => surpriseCircle({ id: 'g', name: 'Park', lat: 0, lng: 0, radiusM: 50, kinds: ['surprise'], windows: [], windowActive: false, surprise: { status, visits: status === 'new' ? 0 : 1, once: status === 'used' } });
    expect(z('new')).toMatchObject({ label: '🎁 Park' });
    expect(z('new').dashed).toBeFalsy();
    expect(z('visited')).toMatchObject({ label: '🎁✓ Park', dashed: true });
    expect(z('used')).toMatchObject({ label: '✓ Park', dashed: true });
    expect(z('holding')).toMatchObject({ label: '⏳ Park', selected: true });
    expect(z('used').color).not.toBe(z('new').color);
  });
});

describe('toy actions that keep running (F27)', () => {
  it('the editor offers only the endings that fit the trigger', async () => {
    const { el, openTab, unmount } = await mount();
    await openTab('Forbidden');
    const keeps = [...el.querySelectorAll('select[data-testid="toy-keep"]')] as HTMLSelectElement[];
    const kept = keeps.find((s) => s.value === 'leave'); // the demo casino's wave
    expect(kept).toBeDefined();
    const options = [...kept!.options].map((o) => o.value);
    expect(options).toEqual(['once', 'leave', 'time']);
    expect(el.textContent).toContain('At the latest after (minutes)');
    unmount();
  });
});

describe('settings export of the running demo lock', () => {
  it('keyholder only: the settings file can be imported again', async () => {
    const { MockBackend } = await import('../src/lib/mock-backend.js');
    const { importConfigText } = await import('../src/config/ConfigApp.js');
    const b = new MockBackend(memStore());
    b.setRole('keyholder');
    const { config } = await b.configExport();
    expect(config.disclaimer).toBeUndefined();
    expect(importConfigText(JSON.stringify(config)).ok).toBe(true);
    b.setRole('wearer');
    await expect(b.configExport()).rejects.toThrow(/Only the keyholder/);
  });
});

describe('toys in the demo (F27)', () => {
  it('connect, test, confirm and emergency stop – nothing is sent unless the wearer switches it on', async () => {
    const { MockBackend } = await import('../src/lib/mock-backend.js');
    const m = new Map<string, string>();
    const b = new MockBackend({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    const v0 = await b.session();
    expect(v0.toys).toMatchObject({ connected: false, emergencyStops: 0, onEmergencyStop: 'add 2h' });
    expect(v0.rules.find((r) => r.rule === 'toy')).toBeDefined();
    const toys = [{ id: 'vibe', name: 'Bullet', type: 'vibrator', bodyPart: 'genitals' }];
    await expect(b.toyConnect({ webhookId: 'DEMOHOOK', toys, disclaimerVersion: 1 })).rejects.toThrow(/safety notes/);
    const v1 = await b.toyConnect({ webhookId: 'DEMOHOOK', toys, disclaimerVersion: 3 });
    expect(v1.toys).toMatchObject({ connected: true, verified: false });
    expect(JSON.stringify(v1)).not.toContain('DEMOHOOK');
    const fetchSpy: string[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (u: string) => {
      fetchSpy.push(String(u));
      return new Response('OK');
    }) as typeof fetch;
    try {
      await b.toyTest();
      expect(fetchSpy).toEqual([]); // demo: not sent by default
      expect((await b.toyConfirm()).toys!.verified).toBe(true);
      b.toyReal = true;
      await b.toyTest();
      expect(fetchSpy[0]).toContain('https://webhook.xtoys.app/DEMOHOOK?action=lockation');
      const v2 = await b.toyEmergencyStop();
      expect(v2.toys).toMatchObject({ connected: false, emergencyStops: 1 });
      expect(fetchSpy.at(-1)).toContain('cmd=stopAll');
      expect(b.demoLog().some((l) => /Emergency stop/.test(l.description))).toBe(true);
    } finally {
      globalThis.fetch = orig;
    }
  });
});

describe('random scenarios from settings files (F28)', () => {
  const file = (name: string, content: unknown) => ({ name, text: async () => JSON.stringify(content) });
  const pick = async (input: HTMLInputElement, files: unknown[], tick: () => Promise<unknown>) => {
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
    await tick();
  };

  it('settings page: import several files and a pack, preview them, save with the configuration', async () => {
    const m = await mount((c) => c);
    await m.openTab('Scenarios');
    expect(m.el.querySelectorAll('[data-testid="scenario-row"]')).toHaveLength(3); // the demo pack
    const input = m.el.querySelector('[data-testid="scenario-import"]') as HTMLInputElement;
    await pick(input, [file('Gym day.json', { zones: [{ id: 'g', name: 'Gym', lat: 47.37, lng: 8.55, radiusM: 100, roles: ['reward'] }], rules: { reward: { enabled: true } } }), file('broken.json', { rules: { forbidden: { enabled: true } } })], m.tick);
    expect(m.el.querySelector('[data-testid="scenario-import-result"]')!.textContent).toMatch(/✓ Gym day\.json.*✕ broken\.json/);
    expect([...m.el.querySelectorAll('[data-testid="scenario-preview"]')].map((x) => x.textContent).at(-1)).toBe('1 zone: 🏆 Gym · 📡 tracking'); // tracking is on by default
    (m.el.querySelector('[data-testid="scenario-example-pack"]') as HTMLButtonElement).click();
    await m.tick();
    expect(m.el.querySelectorAll('[data-testid="scenario-row"]')).toHaveLength(7);
    (([...m.el.querySelectorAll('button.primary')].find((x) => x.textContent?.includes('Save configuration'))) as HTMLButtonElement).click();
    await m.tick();
    expect((await m.b.configGet()).scenarios!.map((s) => s.name)).toEqual(['Gym day', 'House arrest', 'Hunt day', 'Gym day', 'Gym day', 'House arrest', 'Hunt day']);
    m.unmount();
  });

  it('demo lock: the wearer confirms the places first (no roles), then draws; mystery hides rules and roles', async () => {
    const { MockBackend } = await import('../src/lib/mock-backend.js');
    const b = new MockBackend(memStore());
    let v = await b.session();
    expect(v.scenario).toMatchObject({ base: true, placesConfirmed: false, actions: ['confirmPlaces'] });
    expect(v.scenario?.placesToConfirm?.map((p) => p.name).sort()).toEqual(['East', 'Gym', 'Home', 'Juice bar', 'North', 'South']);
    await expect(b.scenarioAction({ type: 'draw' })).rejects.toThrow();
    v = await b.scenarioAction({ type: 'confirmPlaces' });
    // scenarios use background tracking: nothing starts before OwnTracks is set up (default)
    expect(v.scenario).toMatchObject({ placesConfirmed: true, trackingNeeded: true, trackingFirst: true, actions: [] });
    b.setRole('keyholder');
    await expect(b.scenarioAction({ type: 'pick', id: 'hunt-day' })).rejects.toThrow(/OwnTracks/);
    // the wearer sets up tracking and sends a location
    b.setRole('wearer');
    await b.pairTracking();
    await b.track({ lat: 47.3769, lng: 8.5417, accuracy: 10, timestamp: Date.now() });
    v = await b.session();
    expect(v.scenario).toMatchObject({ trackingNeeded: false, actions: ['draw'] }); // demo: the wearer may draw
    v = await b.scenarioAction({ type: 'draw' });
    expect(v.scenario?.active).toBeDefined();
    b.setRole('keyholder');
    v = await b.scenarioAction({ type: 'pick', id: 'house-arrest' });
    expect(v.scenario?.active).toMatchObject({ name: 'House arrest', mystery: true });
    b.setRole('wearer');
    v = await b.session();
    expect(v.scenario?.active?.rulesHidden).toBe(true);
    expect(v.zones.map((z) => z.kinds)).toEqual([[]]);
  });

  it('builder: an empty local setup, kept apart from the demo', async () => {
    const { MockBackend } = await import('../src/lib/mock-backend.js');
    const store = memStore();
    const builder = new MockBackend(store, undefined, { builder: true });
    const r = await builder.configGet();
    expect(r.config.zones).toEqual([]);
    expect(r.sessionId).toBeNull();
    expect((await new MockBackend(store).configGet()).config.zones.length).toBeGreaterThan(0); // the demo is untouched
  });
});

describe('scenario builder page (F28)', () => {
  it('name and description, and "Start new scenario" next to "Export scenario"', async () => {
    (globalThis as any).ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} };
    const { h, render } = await import('preact');
    const { ConfigApp } = await import('../src/config/ConfigApp.js');
    const b = new MockBackend(memStore(), undefined, { builder: true });
    const el = document.createElement('div');
    document.body.appendChild(el);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(h(ConfigApp, { backend: b, bridge: new ConfigBridge(fakeWindow()), reachCheck: okReach }), el);
    await vi.advanceTimersByTimeAsync(200);
    const name = el.querySelector('[data-testid="builder-name"]') as HTMLInputElement;
    name.value = 'Leg day';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    const desc = el.querySelector('[data-testid="builder-description"]') as HTMLTextAreaElement;
    desc.value = 'Squats first.';
    desc.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);
    const row = el.querySelector('[data-testid="builder-new"]')!.parentElement!;
    expect(row.querySelector('[data-testid="builder-export"]')).not.toBeNull(); // side by side
    expect(el.querySelector('[data-testid="builder-new"]')!.textContent).toContain('Start new scenario');
    expect(el.textContent).not.toContain('Open demo lock');
    let saved = '';
    const OrigBlob = globalThis.Blob;
    (globalThis as any).Blob = class { constructor(parts: string[]) { saved = parts.join(''); } };
    (globalThis as any).URL.createObjectURL = () => 'blob:x';
    (globalThis as any).URL.revokeObjectURL = () => undefined;
    try {
      (el.querySelector('[data-testid="builder-export"]') as HTMLButtonElement).click();
      await vi.advanceTimersByTimeAsync(100);
    } finally {
      (globalThis as any).Blob = OrigBlob;
    }
    expect(JSON.parse(saved).meta).toEqual({ name: 'Leg day', description: 'Squats first.' });
    expect(JSON.parse(saved).disclaimer).toBeUndefined();
    render(null, el);
    el.remove();
  });
});

describe('sealed rules in the demo (F29)', () => {
  it('confirm the places, then the rules run; the wearer sees only "sealed"; peek at a cost; the keyholder sees all', async () => {
    const b = new MockBackend(memStore());
    const { config } = await b.configGet();
    await b.configSave({ ...config, disclaimer: DISCLAIMER, scenarios: { ...config.scenarios, enabled: false }, seal: { enabled: true, peek: { allowed: true, cost: [{ type: 'add_time', seconds: 7200 }] } } });
    let v = await b.session();
    expect(v.seal).toMatchObject({ placesConfirmed: false, peek: { allowed: true, cost: 'add 2h' } });
    expect(v.seal?.placesToConfirm?.length).toBeGreaterThan(0);
    expect(v.rules.map((r) => r.rule)).toEqual(['seal']);
    expect(v.zones).toEqual([]); // nothing applies before the confirmation
    v = await b.sealAction('confirmPlaces');
    expect(v.seal?.placesConfirmed).toBe(true);
    expect(v.zones.length).toBeGreaterThan(0);
    expect(v.zones.every((z) => z.kinds.length === 0)).toBe(true);
    v = await b.sealAction('peek');
    expect(v.seal?.peek.openUntil).toBeDefined();
    expect(b.demoLog().some((l) => /peeked at the sealed rules/.test(l.description))).toBe(true);
    b.setRole('keyholder');
    v = await b.session();
    expect(v.rules.map((r) => r.rule)).toContain('forbidden');
    expect(v.zones.some((z) => z.kinds.length > 0)).toBe(true);
  });
});

describe('required zones tab (2026-12-01)', () => {
  it('shows the overview and one plain sentence per zone; the per-zone choice changes the deadlines', async () => {
    const { el, b, tick, openTab, unmount } = await mount();
    await openTab('Required');
    // demo: the global rule (every 4 h, 08:00–22:00) – Home follows it and stays home at night
    expect(el.querySelector('[data-testid="required-overview"]')?.textContent).toContain('1 check-in deadline: Home every 4h');
    const summary = el.querySelector('[data-testid="required-zone"] summary')!.textContent!;
    expect(summary).toContain('✋ Tap "Check in" here at least every 4h (08:00–22:00)');
    expect(summary).toContain('📡 Stay inside 23:00–06:00 – checked automatically, no tapping');
    // switch Home to "no manual check-ins"
    (el.querySelector('[data-testid="required-zone"]') as HTMLDetailsElement).open = true;
    (el.querySelector('[data-testid="required-manual-none"]') as HTMLInputElement).click();
    await tick();
    expect(el.querySelector('[data-testid="required-overview"]')?.textContent).toContain('No check-in deadline yet.');
    expect(el.querySelector('[data-testid="required-warnings"]')?.textContent).toContain('Manual check-ins are on, but every zone is set to "no manual check-ins"');
    (el.querySelector('[data-testid="required-manual-own"]') as HTMLInputElement).click();
    await tick();
    expect(el.querySelector('[data-testid="required-own"]')).not.toBeNull();
    // ✋ off: the global settings and the per-zone manual settings are hidden; 📡 stays
    (el.querySelector('[data-testid="required-manual-switch"]') as HTMLInputElement).click();
    await tick();
    expect(el.querySelector('[data-testid="required-manual"]')).toBeNull();
    expect(el.querySelector('[data-testid="required-zone-manual"]')).toBeNull();
    expect(el.querySelector('[data-testid="required-zone-stay"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="required-overview"]')?.textContent).toBe('Overview: 1 automatic rule: Home (stay inside).');
    // 📡 off as well: nothing is required, the zone shows a hint
    (el.querySelector('[data-testid="required-stay-switch"]') as HTMLInputElement).click();
    await tick();
    expect(el.querySelector('[data-testid="required-zone-stay"]')).toBeNull();
    expect(el.querySelector('[data-testid="required-overview"]')?.textContent).toContain('Nothing is required yet');
    expect(b).toBeDefined();
    unmount();
  });

  it('adding a stay-inside window turns background tracking on (with a notice)', async () => {
    const { el, tick, openTab, unmount } = await mount((c) => ({ ...c, tracking: { ...c.tracking, enabled: false }, zones: c.zones.filter((z) => !z.roles.includes('forbidden')).map((z) => ({ ...z, required: { ...z.required, stayWindows: [] } })), rules: { ...c.rules, required: { ...c.rules.required, stay: false }, forbidden: { ...c.rules.forbidden, enabled: false }, travel: { ...c.rules.travel, enabled: false } }, antiCheat: { ...c.antiCheat, liveVerificationEveryHours: undefined } }));
    await openTab('Required');
    (el.querySelector('[data-testid="required-stay-switch"]') as HTMLInputElement).click();
    await tick();
    const zone = el.querySelector('[data-testid="required-zone"]') as HTMLDetailsElement;
    zone.open = true;
    await tick();
    const add = [...zone.querySelectorAll('button')].find((x) => x.textContent?.includes('Add stay-inside window')) as HTMLButtonElement;
    expect(add).toBeDefined();
    add.click();
    await tick();
    expect(el.querySelector('[data-testid="tracking-turned-on"]')).not.toBeNull();
    unmount();
  });
});

describe('the last zone of a type (settings UX)', () => {
  it('deleting the last forbidden zone switches the forbidden rule off, with a note', async () => {
    const { el, b, tick, openTab, unmount } = await mount();
    await openTab('Zones');
    const forbidden = () => [...el.querySelectorAll('[data-testid="zone-item"]')].filter((li) => li.querySelector('.chip.active')?.textContent?.includes('Forbidden'));
    expect(forbidden().length).toBeGreaterThan(0);
    while (forbidden().length) {
      (forbidden()[0]!.querySelector('button[aria-label="delete zone"]') as HTMLButtonElement).click();
      await tick();
    }
    expect(el.querySelector('[data-testid="rule-switched-off"]')?.textContent).toContain('⛔ Forbidden zones switched off');
    expect(el.querySelector('.tabs')?.textContent).not.toMatch(/Forbidden ●/);
    expect(b).toBeDefined();
    unmount();
  });
});

describe('problems outside the settings show on their tab (settings UX)', () => {
  it('a missing toy confirmation: ⚠ on the Toys tab, Save disabled; confirming clears it', async () => {
    const { el, tick, openTab, unmount } = await mount((c) => ({ ...c, rules: { ...c.rules, toy: { ...c.rules.toy, wearerNeverDrives: true } } }));
    await openTab('Toys');
    (el.querySelector('[data-testid="toy-never-drives-check"]') as HTMLInputElement).click();
    await tick();
    expect(el.querySelector('[data-testid="tab-issues-toy"]')?.textContent).toMatch(/1/);
    const save = [...el.querySelectorAll('button')].find((x) => x.textContent?.includes('Save configuration')) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    (el.querySelector('[data-testid="toy-never-drives-check"]') as HTMLInputElement).click();
    await tick();
    expect(el.querySelector('[data-testid="tab-issues-toy"]')).toBeNull();
    unmount();
  });
});
