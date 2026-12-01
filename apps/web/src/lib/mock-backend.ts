/** F13 – demo backend: runs the real rule engine in the browser, persisted in localStorage. */
import { setClockOffset } from './clock.js';
import {
  parseScenarios,
  type Scenario,
  type ScenarioAction,
  effectiveConfig,
  ScenarioSchema,
  AppError,
  type CheckinPurpose,
  type CheckinRecord,
  type Fix,
  type HuntAction,
  type KeyHuntAction,
  nextDueAt,
  type SessionView,
  settingsOpenForWearer,
  type MissionAction,
  type SurpriseAction,
  huntRoute,
  initialState,
  KNOWN_COMMANDS,
  loadState,
  LockationApp,
  type LockationConfig,
  type LockationState,
  type LockSession,
  owntracksConfigLink,
  owntracksLocatorInterval,
  owntracksMonitoring,
  parseConfig,
  parseConfigOrDefault,
} from '@lockation/core';
import { sendToXToys } from './xtoys.js';
import { ApiError, type Backend, type NotificationSetup, type PairingResult } from './backend.js';

type Role = 'wearer' | 'keyholder';

export interface DemoStore {
  config: unknown;
  state?: LockationState;
  history: CheckinRecord[];
  log: { at: string; title: string; description: string }[];
  role: Role;
  /** Fake ntfy topics per role. */
  notify?: Partial<Record<Role, string>>;
  /** F27 – the wearer's XToys Webhook ID (demo: kept in this browser). */
  toyWebhook?: string;
  /** Demo: really send toy actions to the wearer's toys. */
  toyReal?: boolean;
  /** F28 – the demo's scenarios (the worker keeps them in D1). */
  scenarios?: unknown[];
  /** Demo controls: the lock is a self-lock (no keyholder). */
  selfLock?: boolean;
  /** Demo controls: when Chaster's timer ends (key hunt "timer end"). */
  lockEndsAt?: string;
  /** Demo controls: how far the demo clock is ahead of real time ("⏩ skip time"). */
  timeOffsetMs?: number;
}

const KEY = 'lockation-demo-v1';
const BUILDER_KEY = 'lockation-builder-v1';

/** The scenario builder starts empty (only the disclaimer is needed to add places). */
function emptyStore(): DemoStore {
  return { config: parseConfigOrDefault({ version: 2, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }), history: [], log: [], role: 'keyholder' };
}

export interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export function demoConfig(center = { lat: 47.3769, lng: 8.5417 }): LockationConfig {
  const off = (dLat: number, dLng: number) => ({ lat: center.lat + dLat, lng: center.lng + dLng });
  return parseConfigOrDefault({
    version: 2,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    zones: [
      {
        id: 'home',
        name: 'Home',
        ...off(0, 0),
        radiusM: 150,
        roles: ['required'],
        required: { stayWindows: [{ start: '23:00', end: '06:00' }] },
      },
      { id: 'gym', name: 'Gym', ...off(0.006, 0.008), radiusM: 120, roles: ['reward'], reward: { dwellMinutes: 0 } },
      {
        id: 'bar',
        name: 'Bar',
        ...off(-0.007, -0.006),
        radiusM: 120,
        roles: ['forbidden'],
        matchMode: 'strict',
        forbidden: { windows: [{ start: '20:00', end: '02:00' }], onEnter: [{ type: 'pillory', durationMinutes: 30, reason: 'Visited the bar' }] },
      },
      {
        id: 'casino',
        name: 'Casino',
        ...off(-0.004, 0.009),
        radiusM: 100,
        roles: ['forbidden'],
        matchMode: 'strict',
        // Toys: a pulse at every penalty, a wave that keeps running until leaving – 10 % stronger at every further penalty.
        forbidden: {
          onEnter: [
            { type: 'toy', action: 'play', target: { bodyPart: 'all' }, shape: 'pulse', intensity: 60, seconds: 30 },
            { type: 'toy', action: 'play', target: { bodyPart: 'all' }, shape: 'wave', intensity: 30, keep: { until: 'leave' } },
            { type: 'toy', action: 'intensity', target: { bodyPart: 'all' }, delta: 10, when: { everyNth: 2 } },
          ],
        },
      },
      {
        id: 'park',
        name: 'Mystery park',
        ...off(0.007, -0.006),
        radiusM: 120,
        roles: ['surprise'],
        surprise: {
          visits: 'repeat',
          cooldownMinutes: 30,
          outcomes: [
            { id: 'treasure', label: 'Treasure!', weight: 2, onEnter: [{ type: 'remove_time', seconds: 1800 }] },
            { id: 'trap', label: 'Trap – stay 10 minutes', weight: 2, hold: 'stay', holdMinutes: 10, onReleased: [{ type: 'remove_time', seconds: 600 }], onEarlyLeave: [{ type: 'add_time', seconds: 3600 }] },
            { id: 'bad', label: 'Bad luck!', weight: 1, onEnter: [{ type: 'add_time', seconds: 1800 }] },
          ],
        },
      },
    ],
    rules: {
      required: {
        enabled: true,
        // ✋ check in at home every 4 h during the day; 📡 stay home at night (the zone's window)
        manual: true,
        stay: true,
        intervalMinutes: 240,
        hours: [{ start: '08:00', end: '22:00' }],
        graceMinutes: 15,
        onMissed: [{ type: 'add_time', seconds: 3600 }],
        onSuccess: [],
        onOutsideDuringWindow: [{ type: 'add_time', seconds: 3600 }],
        windowCooldownMinutes: 60,
      },
      forbidden: {
        enabled: true,
        onEnter: [{ type: 'add_time', seconds: 3600 }, { type: 'freeze', durationMinutes: 60, when: { nth: 3 } }],
      },
      reward: { enabled: true, maxPerDay: 1, onEnter: [{ type: 'remove_time', seconds: 1800 }] },
      surprise: { enabled: true },
      toy: { enabled: true, wearerNeverDrives: true, onEmergencyStop: [{ type: 'add_time', seconds: 7200 }] },
      travel: {
        enabled: true,
        foot: { goals: { enabled: true, stepKm: 1, onStep: [{ type: 'remove_time', seconds: 300 }] }, required: { enabled: true, km: 2, per: 'day', onMissed: [{ type: 'add_time', seconds: 3600 }] } },
        vehicle: { forbidden: { enabled: true, graceMinutes: 5, repeatEveryMinutes: 15, onDetected: [{ type: 'add_time', seconds: 1800 }] } },
      },
      hunt: {
        enabled: true,
        reveal: 'all',
        order: 'sequence',
        checkpoints: [
          { id: 'cp1', name: 'North', ...off(0.004, 0), radiusM: 80, hint: 'Walk north about 450 m.' },
          { id: 'cp2', name: 'East', ...off(0.004, 0.006), radiusM: 80, hint: 'Now head east, roughly 450 m.' },
        ],
        onCheckpoint: [{ type: 'remove_time', seconds: 600 }],
        onWrong: [{ type: 'add_time', seconds: 900 }],
        onComplete: [{ type: 'remove_time', seconds: 3600 }],
      },
    },
    tracking: { enabled: true, heartbeatMinutes: 180, warnBeforeMinutes: 30, onHeartbeatMissed: [{ type: 'add_time', seconds: 1800 }] },
    antiCheat: { minIntervalSeconds: 5, maxSpeedKmh: 400, maxFixAgeSeconds: 600 },
    privacy: { coordinates: 'exact' },
    notifications: { keyholder: { penalty: true, forbiddenEntered: true, reward: true } },
    // F28 – the example scenarios: confirm their places on the lock page, then draw one (🎲). The base applies until then.
    scenarios: { enabled: true, useBase: true, whileBusy: 'end', triggers: { atStart: false, keyholder: true, wearer: true } },
  });
}

/** F28 – the demo's example pack: three settings files around the demo centre, as exported from a normal setup. */
export function demoScenarios(center = { lat: 47.3769, lng: 8.5417 }): Scenario[] {
  const off = (dLat: number, dLng: number) => ({ lat: center.lat + dLat, lng: center.lng + dLng });
  const files = [
    {
      id: 'gym-day',
      name: 'Gym day',
      icon: '🏋️',
      description: 'Get to the gym and stay at least 20 minutes – every 500 m on foot counts.',
      weight: 2,
      timerMinutes: 240,
      onEnd: [{ type: 'log', message: 'Gym day is over.' }],
      config: {
        zones: [
          { id: 'gym', name: 'Gym', ...off(0.006, 0.008), radiusM: 120, roles: ['reward'], reward: { dwellMinutes: 20 } },
          { id: 'juice', name: 'Juice bar', ...off(0.007, 0.004), radiusM: 80, actions: { onEnter: [{ type: 'remove_time', seconds: 600 }] } },
        ],
        rules: {
          reward: { enabled: true, onEnter: [{ type: 'remove_time', seconds: 3600 }] },
          travel: { enabled: true, foot: { goals: { enabled: true, stepKm: 0.5, onStep: [{ type: 'remove_time', seconds: 600 }] } } },
        },
        tracking: { enabled: true, heartbeatMinutes: 180, onHeartbeatMissed: [{ type: 'add_time', seconds: 1800 }] },
      },
    },
    {
      id: 'house-arrest',
      name: 'House arrest',
      icon: '🏠',
      description: 'Stay at home. What happens if you leave is a secret.',
      weight: 1,
      timerMinutes: 120,
      mystery: true,
      onStart: [{ type: 'freeze', durationMinutes: 120 }],
      config: {
        zones: [{ id: 'home', name: 'Home', ...off(0, 0), radiusM: 150, roles: ['required'], required: { stayWindows: [{ start: '00:00', end: '23:59' }] } }],
        rules: { required: { enabled: true, stay: true, intervalMinutes: 60, onMissed: [{ type: 'add_time', seconds: 1800 }], onOutsideDuringWindow: [{ type: 'add_time', seconds: 3600 }] } },
        tracking: { enabled: true, heartbeatMinutes: 60, onHeartbeatMissed: [{ type: 'add_time', seconds: 1800 }] },
      },
    },
    {
      id: 'hunt-day',
      name: 'Hunt day',
      icon: '🧭',
      description: 'A random route of checkpoints – find them all.',
      weight: 1,
      config: {
        rules: {
          hunt: {
            enabled: true,
            reveal: 'map',
            random: { enabled: true, min: 2, max: 3 },
            checkpoints: [
              { id: 'h1', name: 'North', ...off(0.004, 0), radiusM: 80, hint: 'Somewhere north.' },
              { id: 'h2', name: 'East', ...off(0.004, 0.006), radiusM: 80, hint: 'Head east.' },
              { id: 'h3', name: 'South', ...off(-0.004, 0.002), radiusM: 80, hint: 'Now south.' },
            ],
            onCheckpoint: [{ type: 'remove_time', seconds: 600 }],
            onComplete: [{ type: 'remove_time', seconds: 3600 }],
          },
        },
      },
    },
  ];
  const r = parseScenarios(files);
  if (!r.ok) throw new Error(`demo scenarios: ${JSON.stringify(r.issues)}`);
  return r.scenarios;
}

/** A demo "lock session": the shared application service works on this, the adapter keeps it in localStorage. */
interface DemoSession extends LockSession {
  store: DemoStore;
}

/**
 * Demo backend. The flow (evaluate, apply, log, persist, history, notices) is the shared `LockationApp` from
 * @lockation/core – the same code the worker runs; only the ports differ (localStorage instead of Chaster/D1/ntfy).
 */
export class MockBackend implements Backend {
  readonly demo = true;
  /** F28 – scenario builder (`config.html?builder`): an empty setup in this browser, only to export settings files. */
  readonly builder: boolean;
  private app: LockationApp<DemoSession>;

  /** Demo controls: the demo clock is this far ahead of real time. */
  private offset = 0;

  constructor(
    private storage: StorageLike = window.localStorage,
    private realNow: () => Date = () => new Date(),
    opts: { builder?: boolean } = {},
  ) {
    this.builder = !!opts.builder;
    if (!this.builder) this.setOffset(this.load().timeOffsetMs ?? 0);
    const self = this;
    this.app = new LockationApp<DemoSession>({
      now: () => self.now(),
      newId: () => crypto.randomUUID(),
      async saveState(d, state) {
        d.state = state;
        d.store.state = state;
        self.save(d.store);
      },
      async applyConsequences(_d, list) {
        return list.map(() => ({ ok: true }));
      },
      toys: {
        async getWebhookId(d) {
          return d.store.toyWebhook;
        },
        async setWebhookId(d, id) {
          d.store.toyWebhook = id ?? undefined;
          self.save(d.store);
        },
        async send(d, webhookId, body) {
          // Demo: only sent for real when the wearer switched it on – otherwise just shown in the log.
          if (!d.store.toyReal) return;
          await sendToXToys(webhookId, body);
        },
      },
      async log(d, entry) {
        self.log(d.store, entry.title, entry.description);
        self.save(d.store);
      },
      async appendHistory(d, record) {
        d.store.history = [record, ...d.store.history].slice(0, 200);
        self.save(d.store);
      },
      async listHistory(d) {
        return d.store.history;
      },
      async redactHistory(d) {
        d.store.history = d.store.history.map(({ lat: _a, lng: _b, ...r }) => r);
        self.save(d.store);
      },
      async deliver(d, notices) {
        // Wearer notices (warnings) always go to the demo log; keyholder notices only if their switch is on.
        for (const n of notices) {
          if (n.audience === 'wearer') self.log(d.store, `🔔 ${n.title}`, n.message);
          else if (!n.kind || d.config.notifications.keyholder[n.kind]) self.log(d.store, `🔔 Keyholder: ${n.title}`, n.message);
        }
        self.save(d.store);
      },
      async notificationStatus(d, audience) {
        return { available: true, subscribed: !!d.store.notify?.[audience] };
      },
    });
  }

  /** The demo clock: real time plus the skipped time. */
  private now(): Date {
    return new Date(this.realNow().getTime() + this.offset);
  }

  private setOffset(ms: number) {
    this.offset = Math.max(0, ms);
    setClockOffset(this.offset);
  }

  load(): DemoStore {
    try {
      const raw = this.storage.getItem(this.key);
      if (raw) return JSON.parse(raw) as DemoStore;
    } catch {
      /* ignore */
    }
    return this.builder ? emptyStore() : { config: demoConfig(), scenarios: demoScenarios(), history: [], log: [], role: 'wearer' };
  }

  private get key() {
    return this.builder ? BUILDER_KEY : KEY;
  }

  save(s: DemoStore) {
    this.storage.setItem(this.key, JSON.stringify(s));
  }

  reset(center?: { lat: number; lng: number }) {
    if (this.builder) return this.save(emptyStore());
    const role = this.load().role;
    this.setOffset(0);
    this.save({ config: demoConfig(center), scenarios: demoScenarios(center), history: [], log: [], role });
  }

  // ---------- demo controls ----------

  /** Self-lock, timer end and the demo clock. */
  get controls(): { selfLock: boolean; lockEndsAt?: string; offsetMs: number; now: Date } {
    const s = this.load();
    return { selfLock: !!s.selfLock, ...(s.lockEndsAt ? { lockEndsAt: s.lockEndsAt } : {}), offsetMs: this.offset, now: this.now() };
  }

  /** A self-lock has no keyholder: the demo then always shows the wearer. */
  setSelfLock(on: boolean) {
    const s = this.load();
    s.selfLock = on;
    if (on) s.role = 'wearer';
    this.save(s);
  }

  /** When Chaster's timer ends (undefined = no timer); `minutesFromNow` 0 = now. */
  setTimerEnd(minutesFromNow: number | undefined) {
    const s = this.load();
    if (minutesFromNow === undefined) delete s.lockEndsAt;
    else s.lockEndsAt = new Date(this.now().getTime() + minutesFromNow * 60_000).toISOString();
    this.save(s);
  }

  /**
   * Skip time: moves the demo clock forward and runs the cron at every due time on the way (like the worker's minute
   * cron would), so nothing in between is lost – teasing sessions, deadlines, a day's mission goal, ….
   */
  async skipTime(minutes: number): Promise<SessionView> {
    return this.run(async () => {
      const target = this.now().getTime() + minutes * 60_000;
      for (let i = 0; i < 1000; i++) {
        const d = this.demoSession(this.load());
        const cur = this.now().getTime();
        const due = d.state ? nextDueAt(d.config, d.state, this.now())?.getTime() : undefined;
        const step = due === undefined || due > target ? target : Math.max(due, cur + 60_000);
        this.setOffset(this.offset + (Math.min(step, target) - cur));
        const s = this.load();
        s.timeOffsetMs = this.offset;
        this.save(s);
        await this.session_();
        if (step >= target) break;
      }
      const d = await this.session_();
      return this.app.view(d, d.store.role);
    });
  }

  /** Fixes carry real time – on the demo clock they are taken "now". */
  private shift(fix: Fix): Fix {
    return this.offset ? { ...fix, timestamp: fix.timestamp + this.offset } : fix;
  }

  setRole(role: Role) {
    this.save({ ...this.load(), role });
  }

  private log(s: DemoStore, title: string, description: string) {
    s.log.unshift({ at: this.now().toISOString(), title, description });
    s.log = s.log.slice(0, 200);
  }

  /** Load the demo session and simulate the cron (every request runs a tick, like the worker's 1-minute cron). */
  private async session_(): Promise<DemoSession> {
    const store = this.load();
    const d = this.demoSession(store);
    await this.app.tick(d, { hadState: !!store.state });
    store.state = d.state;
    this.save(store);
    return d;
  }

  /** Map the shared AppError to the transport error the UI understands. */
  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AppError) throw new ApiError(e.status, e.code, e.message, e.details);
      throw e;
    }
  }

  async session() {
    const d = await this.session_();
    return this.app.view(d, d.store.role);
  }

  async checkin(fix: Fix, purpose: CheckinPurpose) {
    return this.run(async () => {
      const d = await this.session_();
      if (d.store.role !== 'wearer') throw new AppError(403, 'not_wearer', 'Only the wearer can check in (switch role in the demo bar).');
      return this.app.checkin(d, d.store.role, this.shift(fix), purpose);
    });
  }

  async downgradePrivacy() {
    const d = await this.session_();
    return this.app.downgradePrivacy(d, d.store.role);
  }

  /** The demo lock as the app service sees it (F28: the active scenario's settings file on top of the lock). */
  private demoSession(store: DemoStore, config = parseConfigOrDefault(store.config), scenarios = this.scenariosOf(store)): DemoSession {
    const raw = store.state;
    const probe = raw ? loadState(raw, config, this.now(), this.now()) : initialState(config, this.now());
    const lock = { isSelfLock: !!store.selfLock, locked: true, ...(store.lockEndsAt ? { lockEndsAt: store.lockEndsAt } : {}) };
    if (!config.scenarios.enabled && !config.seal.enabled && !config.escalation.enabled) return { sessionId: 'demo', config, state: probe, ...lock, store };
    const effective = effectiveConfig(config, scenarios, probe, !!store.selfLock);
    const state = raw ? loadState(raw, effective, this.now(), this.now()) : initialState(effective, this.now());
    return { sessionId: 'demo', config: effective, globalConfig: config, scenarios, state, ...lock, store };
  }

  private scenariosOf(store: DemoStore): Scenario[] {
    return (store.scenarios ?? []).flatMap((r) => {
      const p = ScenarioSchema.safeParse(r);
      return p.success ? [p.data] : [];
    });
  }

  async configGet() {
    const s = this.load();
    const config = parseConfigOrDefault(s.config);
    const running = !!s.state && !this.builder;
    const role = s.selfLock && !this.builder ? ('wearer' as const) : ('keyholder' as const);
    if (role === 'wearer' && running && s.state && !settingsOpenForWearer(config, loadState(s.state, config, this.now(), this.now()), this.now())) {
      throw new ApiError(403, 'sealed', 'The rules of this lock are sealed. Peek at them on the lock page (if allowed).');
    }
    return { config, scenarios: this.scenariosOf(s), role, sessionId: running ? 'demo' : null };
  }

  async keyHuntAction(action: KeyHuntAction) {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.keyHuntAction(d, d.store.role, action);
    });
  }

  async sealAction(action: 'confirmPlaces' | 'peek') {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.sealAction(d, d.store.role, action);
    });
  }

  async scenarioAction(action: ScenarioAction) {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.scenarioAction(d, d.store.role, action);
    });
  }

  async configSave(config: LockationConfig, scenarios?: Scenario[]) {
    return this.run(async () => {
      const parsed = parseConfig(config);
      if (!parsed.ok) throw new AppError(400, 'invalid_config', 'The configuration is invalid.', parsed.issues);
      const store = this.load();
      const before = parseConfigOrDefault(store.config);
      // like the worker: the wearer of a sealed running self-lock cannot change the rules (a peek only shows them)
      if (store.selfLock && store.state && !this.builder && before.seal.enabled) throw new AppError(403, 'sealed', 'The rules of this lock are sealed – they cannot be changed during the lock.');
      LockationApp.checkSave(before, parsed.config, false); // the demo lock may switch privacy freely
      const was = store.state && !this.builder ? this.demoSession(store, before) : undefined;
      if (scenarios) {
        const sc = parseScenarios(scenarios);
        if (!sc.ok) throw new AppError(400, 'invalid_config', 'A scenario is invalid.', sc.issues);
        store.scenarios = sc.scenarios;
      }
      store.config = parsed.config;
      this.save(store);
      if (was) {
        // The demo "lock" keeps running – like the worker, tell the wearer what changed.
        await this.app.announceChanges(this.demoSession(store), was.config);
      }
    });
  }

  async capabilities() {
    return { commands: KNOWN_COMMANDS.map((c) => ({ ...c, available: true })), live: false };
  }

  async pairTracking(): Promise<PairingResult> {
    return this.run(async () => {
      const d = await this.session_();
      const monitoring = owntracksMonitoring(d.config);
      const locatorInterval = owntracksLocatorInterval(d.config);
      const opts = { url: 'https://lockation.example.workers.dev/track/owntracks', username: 'lodemo', password: 'demo-password', monitoring, locatorInterval };
      const view = await this.app.paired(d, d.store.role, opts.username, { monitoring, locatorInterval });
      return { link: owntracksConfigLink(opts), url: opts.url, username: opts.username, password: opts.password, view };
    });
  }

  async unpairTracking() {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.unpaired(d, d.store.role);
    });
  }

  async setupNotifications(): Promise<NotificationSetup> {
    const d = await this.session_();
    const audience = this.app.audience(d, d.store.role);
    const topic = `lockation-demo-${audience}-${Math.random().toString(36).slice(2, 10)}`;
    d.store.notify = { ...d.store.notify, [audience]: topic };
    this.log(d.store, '🔔 ✅ Lockation test notification', 'Notifications are set up (demo – nothing is sent).');
    this.save(d.store);
    return { topic, url: `https://ntfy.sh/${topic}`, deepLink: `ntfy://ntfy.sh/${topic}`, view: await this.app.view(d, d.store.role) };
  }

  async stopNotifications() {
    const d = await this.session_();
    if (d.store.notify) delete d.store.notify[this.app.audience(d, d.store.role)];
    this.save(d.store);
    return this.app.view(d, d.store.role);
  }

  async ackRulesChanged() {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.ackRulesChanged(d, d.store.role);
    });
  }

  async testNotification(): Promise<{ ok: true }> {
    const d = await this.session_();
    if (!d.store.notify?.[this.app.audience(d, d.store.role)]) throw new ApiError(409, 'not_subscribed', 'Set up notifications first.');
    this.log(d.store, '🔔 ✅ Lockation test notification', 'Notifications work (demo – nothing is sent).');
    this.save(d.store);
    return { ok: true };
  }

  async huntAction(action: HuntAction) {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.huntAction(d, d.store.role, action);
    });
  }

  async toyConnect(input: { webhookId: string; toys: unknown[]; disclaimerVersion: number }) {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.toyConnect(d, d.store.role, input);
    });
  }

  async toyTest() {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.toyTest(d, d.store.role);
    });
  }

  async toyConfirm() {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.toyConfirm(d, d.store.role);
    });
  }

  async toyEmergencyStop() {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.toyEmergencyStop(d, d.store.role);
    });
  }

  /** Demo: send toy actions to the wearer's real toys (off by default). */
  get toyReal(): boolean {
    return !!this.load().toyReal;
  }
  set toyReal(on: boolean) {
    const s = this.load();
    s.toyReal = on;
    this.save(s);
  }

  async configExport() {
    return this.run(async () => {
      const d = await this.session_();
      return { config: this.app.exportConfig(d, d.store.role) as unknown as Record<string, unknown> };
    });
  }

  async surpriseAction(action: SurpriseAction) {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.surpriseAction(d, d.store.role, action);
    });
  }

  async missionAction(action: MissionAction) {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.missionAction(d, d.store.role, action);
    });
  }

  /** Demo only: start a random surprise mission right now. */
  async demoMissionNow() {
    return this.run(async () => {
      const d = await this.session_();
      return this.app.randomMissionNow(d, d.store.role);
    });
  }

  /** Demo: map clicks send a fake background location (stored per browser). */
  get mapClickSends(): boolean {
    try {
      return localStorage.getItem('lockation-demo-click-sends') !== 'off';
    } catch {
      return true;
    }
  }
  set mapClickSends(on: boolean) {
    try {
      localStorage.setItem('lockation-demo-click-sends', on ? 'on' : 'off');
    } catch {
      /* private mode – keep the default */
    }
  }

  /** Demo only: pretend OwnTracks sent this position (like tapping ↑ in the app, which also completes the setup). */
  async track(fix: Fix, opts: { ignoreSpeed?: boolean } = {}) {
    const d = await this.session_();
    const { results } = await this.app.tracked(d, [{ fix: this.shift(fix), manual: true }], { ignoreSpeed: opts.ignoreSpeed });
    const record: CheckinRecord = results[0]!.record;
    return { record, view: await this.app.view(d, d.store.role) };
  }

  /**
   * Demo only: restart the hunt with a newly drawn random route (uses the saved configuration). In a real lock the route
   * is fixed once drawn – re-drawing until an easy route comes up would be cheating.
   */
  async redrawHuntRoute(): Promise<{ drawn: boolean; names: string[] }> {
    const store = this.load();
    const config = parseConfigOrDefault(store.config);
    const now = this.now();
    const state = store.state ? loadState(store.state, config, now, now) : initialState(config, now);
    const auto = config.rules.hunt.start === 'auto';
    state.hunt = {
      ...state.hunt,
      route: undefined,
      index: 0,
      found: [],
      lastDistanceBand: undefined,
      lastWrongAt: undefined,
      pausedAt: undefined,
      pausedMs: 0,
      status: auto ? 'active' : 'not_started',
      startedAt: auto ? now.toISOString() : undefined,
    };
    store.state = state;
    this.save(store);
    const d = await this.session_(); // the simulated cron tick draws the route of a running hunt
    const names = huntRoute(d.config, d.state).map((c) => c.name);
    this.log(d.store, 'Lockation (demo)', names.length ? `Hunt restarted with a new random route: ${names.join(' → ')}.` : 'Hunt reset – the route is drawn when the hunt starts.');
    this.save(d.store);
    return { drawn: names.length > 0, names };
  }

  demoLog() {
    return this.load().log;
  }
}
