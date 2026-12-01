/**
 * Worker adapter around the shared application service (`LockationApp` in @lockation/core):
 * resolves tokens via the Chaster API, implements the ports with Chaster + D1 + ntfy, and handles what only the
 * worker does – configuration endpoints, ntfy channels, the OwnTracks HTTP protocol and the cron.
 */
import {
  computeMetadata,
  type CheckinPurpose,
  type CheckinRecord,
  type Fix,
  type HuntAction,
  type KeyHuntAction,
  type MissionAction,
  parseScenarios,
  type Scenario,
  type ScenarioAction,
  scenarioConfig,
  effectiveConfig,
  settingsOpenForWearer,
  ScenarioSchema,
  xtoysWebhookUrl,
  type SurpriseAction,
  KNOWN_COMMANDS,
  loadState,
  type LockationConfig,
  LockationApp,
  type LockSession,
  type LockationState,
  nextDueAt,
  owntracksConfigLink,
  owntracksLocatorInterval,
  owntracksMonitoring,
  owntracksSetMonitoring,
  owntracksWaypoints,
  parseConfig,
  parseConfigOrDefault,
  parseOwnTracks,
  type Role,
  type SessionView,
  type TrackedInput,
} from '@lockation/core';
import { applyAll } from './apply.js';
import { sessionIdOf, type ChasterClient, type ChasterSession } from './chaster.js';
import type { FetchLike } from './chaster.js';
import { deliverNotices, type Ntfy, NtfyError } from './notify.js';
import type { Store } from './store.js';
import { HttpError } from './types.js';

export const STATE_KEY = 'lockation';

export interface ServiceDeps {
  client: ChasterClient;
  store: Store;
  ntfy?: Ntfy;
  /** Check-in page URL (notification click target). */
  appUrl?: string;
  /** F27 – sends toy commands to XToys (tests inject a recorder). */
  toyFetch?: FetchLike;
  now?: () => Date;
  rng?: () => number;
  newId?: () => string;
}

/** A lock session as handled by the worker (keeps the raw Chaster session for data writes). */
interface WorkerSession extends LockSession {
  session: ChasterSession;
}

interface Resolved extends WorkerSession {
  role: Role;
}

export class LockationService {
  private client: ChasterClient;
  private store: Store;
  private ntfy?: Ntfy;
  private appUrl?: string;
  private now: () => Date;
  private newId: () => string;
  readonly app: LockationApp<WorkerSession>;

  private toyFetch: FetchLike;
  constructor(deps: ServiceDeps) {
    this.toyFetch = deps.toyFetch ?? ((i, init) => fetch(i, init));
    this.client = deps.client;
    this.store = deps.store;
    this.ntfy = deps.ntfy;
    this.appUrl = deps.appUrl;
    const now = (this.now = deps.now ?? (() => new Date()));
    const rng = deps.rng ?? Math.random;
    const newId = (this.newId = deps.newId ?? (() => crypto.randomUUID()));
    const client = this.client;
    const store = this.store;
    const toyFetch = this.toyFetch;
    this.app = new LockationApp<WorkerSession>({
      now,
      newId,
      rng,
      async saveState(s, state) {
        await client.setData(s.sessionId, { ...(s.session.data ?? {}), [STATE_KEY]: state });
        s.session.data = { ...(s.session.data ?? {}), [STATE_KEY]: state };
        s.state = state;
        await store.setDue(s.sessionId, nextDueAt(s.config, state, now()));
        try {
          await client.setMetadata(s.sessionId, computeMetadata(s.config, state, now()));
        } catch {
          /* metadata is cosmetic – never fail the request because of it */
        }
      },
      idle: (s) => store.setDue(s.sessionId, nextDueAt(s.config, s.state, now())),
      applyConsequences: (s, list) => applyAll(client, s.sessionId, list),
      log: (s, entry) => client.customLog(s.sessionId, entry),
      appendHistory: (s, record) => store.appendHistory(s.sessionId, record),
      listHistory: (s) => store.listHistory(s.sessionId),
      redactHistory: (s) => store.redactHistory(s.sessionId),
      deliver: async (s, notices) => {
        await deliverNotices({ ntfy: this.ntfy, store, sessionId: s.sessionId, config: s.config, isSelfLock: s.isSelfLock, notices, now: now(), click: this.appUrl });
      },
      toys: {
        getWebhookId: (s) => store.toyWebhook(s.sessionId),
        setWebhookId: (s, id) => store.setToyWebhook(s.sessionId, id, now()),
        send: async (_s, webhookId, body) => {
          const res = await toyFetch(`${xtoysWebhookUrl(webhookId)}?${new URLSearchParams(body).toString()}`, { method: 'GET' });
          if (!res.ok) throw new Error(`XToys answered ${res.status}`);
        },
      },
      notificationStatus: async (s, audience) => ({ available: !!this.ntfy, subscribed: !!(this.ntfy && (await store.topic(s.sessionId, audience))) }),
    });
  }

  // ---------- helpers ----------
  private async sessionOf(session: ChasterSession, config: LockationConfig = parseConfigOrDefault(session.config), scenarioOverride?: Scenario[]): Promise<WorkerSession> {
    const start = new Date(session.lock?.startDate ?? session.createdAt ?? this.now().toISOString());
    const sessionId = sessionIdOf(session);
    const base: WorkerSession = {
      session,
      sessionId,
      config,
      isSelfLock: !session.lock?.keyholder,
      locked: !session.lock?.status || session.lock.status === 'locked',
      ...(session.lock?.endDate ? { lockEndsAt: session.lock.endDate } : {}),
      state: loadState(session.data?.[STATE_KEY], config, start, this.now()),
    };
    if (!config.scenarios.enabled && !config.seal.enabled && !config.escalation.enabled) return base;
    // F28 – the lock's own copy of its scenarios; the rules run with the active one.
    // F29 – sealed: nothing applies before the wearer confirmed the places.
    const scenarios = config.scenarios.enabled ? (scenarioOverride ?? (await this.sessionScenarios(sessionId, config))) : [];
    const raw = session.data?.[STATE_KEY] as { scenario?: unknown } | undefined;
    const probe = loadState(raw, config, start, this.now());
    const effective = effectiveConfig(config, scenarios, probe, base.isSelfLock);
    return { ...base, globalConfig: config, scenarios, config: effective, state: loadState(raw, effective, start, this.now()) };
  }

  /** F28 – the scenarios of a running lock: its own copy, made from the configuration's set on first use. */
  private async sessionScenarios(sessionId: string, config: LockationConfig): Promise<Scenario[]> {
    let row = await this.store.sessionScenarios(sessionId);
    if (!row && config.scenarios.set) {
      const set = await this.store.scenarioSet(config.scenarios.set.id);
      if (set) {
        await this.store.setSessionScenarios(sessionId, config.scenarios.set.id, set.version, set.json, this.now());
        row = { setId: config.scenarios.set.id, version: set.version, json: set.json };
      }
    }
    return row ? readScenarios(row.json) : [];
  }

  private async resolve(mainToken: string): Promise<Resolved> {
    if (!mainToken) throw new HttpError(401, 'missing_token', 'mainToken is required');
    const auth = await this.client.authSession(mainToken);
    // Security: only the wearer and the keyholder of this lock may see zones, locations and history.
    if (auth.role !== 'wearer' && auth.role !== 'keyholder') {
      throw new HttpError(403, 'not_allowed', 'Only the wearer and the keyholder of this lock can open Lockation.');
    }
    return { role: auth.role, ...(await this.sessionOf(auth.session)) };
  }

  // ---------- main page ----------
  async sessionView(mainToken: string): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.view(r, r.role);
  }

  async checkin(mainToken: string, fix: Fix, purpose: CheckinPurpose): Promise<{ record: CheckinRecord; view: SessionView }> {
    const r = await this.resolve(mainToken);
    return this.app.checkin(r, r.role, fix, purpose);
  }

  async downgradePrivacy(mainToken: string): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.downgradePrivacy(r, r.role);
  }

  /** Wearer saw the "rules changed" summary. */
  async ackRulesChanged(mainToken: string): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.ackRulesChanged(r, r.role);
  }

  async huntAction(mainToken: string, action: HuntAction): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.huntAction(r, r.role, action);
  }

  /** Settings file of the running lock (keyholder / self-lock wearer). */
  async configExport(mainToken: string) {
    const r = await this.resolve(mainToken);
    return { config: this.app.exportConfig(r, r.role) };
  }

  /** F28 – draw / pick / end a scenario. */
  async scenarioAction(mainToken: string, action: ScenarioAction): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.scenarioAction(r, r.role, action);
  }

  async surpriseAction(mainToken: string, action: SurpriseAction): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.surpriseAction(r, r.role, action);
  }

  /** F35 – keyholder starts the key hunt; wearer asks for a new target. */
  async keyHuntAction(mainToken: string, action: KeyHuntAction): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.keyHuntAction(r, r.role, action);
  }

  async missionAction(mainToken: string, action: MissionAction): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.missionAction(r, r.role, action);
  }

  // ---------- notifications (ntfy) ----------
  async setupNotifications(mainToken: string) {
    const r = await this.resolve(mainToken);
    if (!this.ntfy) throw new HttpError(503, 'notifications_unavailable', 'Notifications are not configured on this server.');
    const audience = this.app.audience(r, r.role);
    const topic = await this.store.createTopic(r.sessionId, audience, this.now());
    await this.ntfy
      .send(topic, { title: '✅ Lockation test notification', message: audience === 'wearer' ? 'Notifications are set up. Warnings for your lock will arrive here.' : 'Notifications are set up. Updates about your wearer\'s lock will arrive here.', click: this.appUrl })
      .catch(() => undefined);
    return { topic, ...this.ntfy.links(topic), view: await this.app.view(r, r.role) };
  }

  /** Sends a test message to the caller's own notification channel. */
  async testNotification(mainToken: string): Promise<{ ok: true }> {
    const r = await this.resolve(mainToken);
    if (!this.ntfy) throw new HttpError(503, 'notifications_unavailable', 'Notifications are not configured on this server.');
    const topic = await this.store.topic(r.sessionId, this.app.audience(r, r.role));
    if (!topic) throw new HttpError(409, 'not_subscribed', 'Set up notifications first.');
    try {
      await this.ntfy.send(topic, { title: '✅ Lockation test notification', message: 'Notifications work. Warnings and updates for this lock will arrive here.', click: this.appUrl });
    } catch (e) {
      if (e instanceof NtfyError) throw new HttpError(502, 'ntfy_failed', `Notification server answered ${e.status}${e.detail ? ` (${e.detail})` : ''}. ${e.hint}`);
      throw new HttpError(502, 'ntfy_failed', `The notification server could not be reached (${e instanceof Error ? e.message : String(e)}).`);
    }
    return { ok: true };
  }

  async stopNotifications(mainToken: string): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    await this.store.removeTopic(r.sessionId, this.app.audience(r, r.role));
    return this.app.view(r, r.role);
  }

  // ---------- configuration page ----------
  /** Loads the configuration for a token; only the wearer or keyholder may use the configuration page. */
  private async configuration(configToken: string) {
    const c = await this.client.getConfiguration(configToken);
    if (c.role !== 'wearer' && c.role !== 'keyholder') {
      throw new HttpError(403, 'not_allowed', 'Only the wearer and the keyholder of this lock can configure Lockation.');
    }
    return c;
  }

  async configGet(configToken: string) {
    if (!configToken) throw new HttpError(401, 'missing_token', 'configToken is required');
    const c = await this.configuration(configToken);
    const parsed = parseConfig(c.config);
    const config = parsed.ok ? parsed.config : parseConfigOrDefault(undefined);
    await this.requireUnsealed(config, c.role, c.sessionId ?? null);
    return {
      config,
      scenarios: await this.configScenarios(config, c.sessionId ?? null),
      invalidStoredConfig: parsed.ok ? undefined : parsed.issues,
      role: c.role,
      sessionId: c.sessionId,
    };
  }

  /** F29 – the settings page of a sealed running lock is closed for the wearer, except during a peek. */
  private async requireUnsealed(config: LockationConfig, role: string, sessionId: string | null) {
    if (role !== 'wearer' || !sessionId || !config.seal.enabled) return;
    const session = await this.client.getSession(sessionId);
    const state = loadState(session.data?.[STATE_KEY], config, this.now(), this.now());
    if (!settingsOpenForWearer(config, state, this.now())) throw new HttpError(403, 'sealed', 'The rules of this lock are sealed. Peek at them on the lock page (if allowed).');
  }

  /** F29 – confirm the places / peek at the sealed rules. */
  async sealAction(mainToken: string, action: 'confirmPlaces' | 'peek'): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.sealAction(r, r.role, action);
  }

  /** F28 – the scenarios of a configuration: the running lock's copy, else the stored set. */
  private async configScenarios(config: LockationConfig, sessionId: string | null): Promise<Scenario[]> {
    if (sessionId) {
      const row = await this.store.sessionScenarios(sessionId);
      if (row) return readScenarios(row.json);
    }
    const set = config.scenarios.set ? await this.store.scenarioSet(config.scenarios.set.id) : null;
    return set ? readScenarios(set.json) : [];
  }

  async configSave(configToken: string, input: unknown, scenariosInput?: unknown) {
    if (!configToken) throw new HttpError(401, 'missing_token', 'configToken is required');
    const parsed = parseConfig(input);
    if (!parsed.ok) throw new HttpError(400, 'invalid_config', 'The configuration is invalid.', parsed.issues);
    const current = await this.configuration(configToken);
    const before = parseConfigOrDefault(current.config);
    // F29 – the wearer of a sealed running lock cannot change the rules (a peek only shows them).
    if (current.role === 'wearer' && current.sessionId && before.seal.enabled) throw new HttpError(403, 'sealed', 'The rules of this lock are sealed – they cannot be changed during the lock.');
    LockationApp.checkSave(before, parsed.config, !!current.sessionId);
    const config = parsed.config;
    // F28 – scenarios are stored here (D1), the configuration only keeps a reference.
    let scenarios: Scenario[] | undefined;
    if (scenariosInput !== undefined) {
      const sc = parseScenarios(scenariosInput);
      if (!sc.ok) throw new HttpError(400, 'invalid_config', 'A scenario is invalid.', sc.issues);
      scenarios = sc.scenarios;
      const json = JSON.stringify(scenarios);
      if (current.sessionId) {
        // A running lock edits its own copy – never the set of a (shared) template.
        const row = await this.store.sessionScenarios(current.sessionId);
        await this.store.setSessionScenarios(current.sessionId, row?.setId ?? before.scenarios.set?.id ?? null, (row?.version ?? 0) + 1, json, this.now());
        config.scenarios.set = before.scenarios.set;
      } else {
        const id = before.scenarios.set?.id ?? this.newId();
        const version = (before.scenarios.set?.version ?? 0) + 1;
        await this.store.putScenarioSet(id, version, json, this.now());
        config.scenarios.set = { id, version };
      }
    } else config.scenarios.set = before.scenarios.set;
    await this.client.putConfiguration(configToken, config);
    if (current.sessionId) {
      try {
        const session = await this.client.getSession(current.sessionId);
        const was = await this.sessionOf(session, before);
        const now = await this.sessionOf({ ...session, config }, config, scenarios);
        await this.app.announceChanges(now, was.config);
      } catch (e) {
        console.error('change notice failed', e);
      }
    }
    return { ok: true as const, config };
  }

  async capabilities(opts: { mainToken?: string; configToken?: string }) {
    let sessionId: string | null = null;
    if (opts.mainToken) sessionId = (await this.resolve(opts.mainToken)).sessionId;
    else if (opts.configToken) sessionId = (await this.configuration(opts.configToken)).sessionId;
    const known = KNOWN_COMMANDS.map((k) => ({ id: k.id, extension: k.extension, title: k.title, description: k.description, exampleInput: k.exampleInput, available: true, source: 'known' as const }));
    if (!sessionId) return { commands: known, live: false };
    try {
      const exts = await this.client.capabilities(sessionId);
      const live = exts.flatMap((e) =>
        e.commands
          .filter((c) => !c.invocableBy?.length || c.invocableBy.includes('extension'))
          .map((c) => ({ id: c.id, extension: e.displayName, title: c.title, description: c.description, inputSchema: c.inputSchema, available: c.available, reason: c.reason, source: 'live' as const })),
      );
      return { commands: live, live: true };
    } catch {
      return { commands: known, live: false };
    }
  }

  // ---------- cron / webhooks ----------
  /** Evaluate deadlines, warnings and escalations for one session; returns true when consequences were applied. */
  async tickSession(session: ChasterSession): Promise<boolean> {
    return this.app.tick(await this.sessionOf(session), { hadState: !!session.data?.[STATE_KEY] });
  }

  /** Tick one session by id (1-minute cron). Removes the due entry when the session is gone. */
  async tickSessionById(sessionId: string): Promise<boolean> {
    try {
      const s = await this.client.getSession(sessionId);
      if (s.lock?.status && s.lock.status !== 'locked') {
        await this.onSessionDeleted(sessionId); // the lock ended: its data goes
        return false;
      }
      return await this.tickSession(s);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) {
        await this.onSessionDeleted(sessionId);
        return false;
      }
      throw e;
    }
  }

  async initSession(session: ChasterSession) {
    if (session.data?.[STATE_KEY]) return;
    const s = await this.sessionOf(session);
    const start = new Date(session.lock?.startDate ?? session.createdAt ?? this.now().toISOString());
    await this.app.initialize(s, start);
  }

  /**
   * Delete the data of locks that are no longer running (unlocked, archived or gone) – for locks that ended without a
   * webhook. Checks at most `limit` stored sessions; returns how many could not be checked (0 = all done).
   */
  async cleanupEnded(limit: number): Promise<number> {
    const ids = await this.store.storedSessionIds();
    let checked = 0;
    for (const id of ids) {
      if (checked >= limit) break;
      checked += 1;
      try {
        const s = await this.client.getSession(id);
        if (s.lock?.status && s.lock.status !== 'locked') await this.onSessionDeleted(id);
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) await this.onSessionDeleted(id);
        else console.error('cleanup check failed', id, e);
      }
    }
    return ids.length - checked;
  }

  /** The lock ended or was deleted: stop the toys and delete everything Lockation stored for it. */
  async onSessionDeleted(sessionId: string) {
    // F27: stop the toys before the Webhook ID is forgotten.
    const webhookId = await this.store.toyWebhook(sessionId).catch(() => undefined);
    if (webhookId) await this.toyFetch(`${xtoysWebhookUrl(webhookId)}?action=lockation&cmd=stopAll`, { method: 'GET' }).catch(() => undefined);
    await this.store.purgeSession(sessionId);
  }

  // ---------- toys (F27) ----------
  async toyConnect(mainToken: string, input: { webhookId: string; toys: unknown; disclaimerVersion: number }): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.toyConnect(r, r.role, input);
  }

  async toyTest(mainToken: string): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.toyTest(r, r.role);
  }

  async toyConfirm(mainToken: string): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.toyConfirm(r, r.role);
  }

  async toyEmergencyStop(mainToken: string): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    return this.app.toyEmergencyStop(r, r.role);
  }

  // ---------- background tracking (OwnTracks) ----------
  async pairTracking(mainToken: string, endpointUrl: string) {
    const r = await this.resolve(mainToken);
    if (r.role !== 'wearer') throw new HttpError(403, 'not_wearer', 'Only the wearer can set up background tracking.');
    if (!r.locked) throw new HttpError(409, 'not_locked', 'The lock is not running.');
    if (!r.config.tracking.enabled) throw new HttpError(409, 'tracking_disabled', 'Background tracking is not enabled for this lock.');
    const creds = await this.store.createDevice(r.sessionId, this.now());
    const monitoring = owntracksMonitoring(r.config);
    const locatorInterval = owntracksLocatorInterval(r.config);
    const view = await this.app.paired(r, r.role, creds.username, { monitoring, locatorInterval });
    const opts = { url: endpointUrl, username: creds.username, password: creds.password };
    return { link: owntracksConfigLink({ ...opts, monitoring, locatorInterval }), ...opts, view };
  }

  async unpairTracking(mainToken: string): Promise<SessionView> {
    const r = await this.resolve(mainToken);
    if (r.role === 'wearer') await this.store.removeDevice(r.sessionId);
    return this.app.unpaired(r, r.role);
  }

  /** Handle one OwnTracks HTTP POST. Returns the JSON array to send back to the app. */
  async ingestOwnTracks(username: string, password: string, body: unknown): Promise<unknown[]> {
    const dev = await this.store.verifyDevice(username, password);
    if (!dev) throw new HttpError(401, 'unauthorized', 'Unknown device.');
    let session: ChasterSession;
    try {
      session = await this.client.getSession(dev.sessionId);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) {
        await this.store.removeDevice(dev.sessionId);
        throw new HttpError(401, 'unauthorized', 'Session ended.');
      }
      throw e;
    }
    const s = await this.sessionOf(session);
    if (!s.locked) return [];
    if (s.state.tracking.deviceUser !== username) {
      await this.store.removeDevice(s.sessionId);
      throw new HttpError(401, 'unauthorized', 'Device was revoked.');
    }
    if (!s.config.tracking.enabled) return [];

    const messages = Array.isArray(body) ? body : [body];
    const inputs = messages.map((m) => parseOwnTracks(m, s.config, s.state)).filter((x): x is TrackedInput => !!x);
    const response: unknown[] = [];
    await this.app.tracked(s, inputs, {
      beforeSave: (state: LockationState) => {
        let next = state;
        const wp = owntracksWaypoints(s.config, next);
        if (wp.hash !== next.tracking.waypointsHash) {
          response.push(wp.command);
          next = { ...next, tracking: { ...next.tracking, waypointsHash: wp.hash } };
        }
        const monitoring = owntracksMonitoring(s.config);
        const locatorInterval = owntracksLocatorInterval(s.config);
        if (next.tracking.monitoring !== monitoring || (next.tracking.locatorInterval ?? 300) !== locatorInterval) {
          response.push(owntracksSetMonitoring(monitoring, locatorInterval));
          next = { ...next, tracking: { ...next.tracking, monitoring, locatorInterval } };
        }
        return next;
      },
    });
    return response;
  }
}

/** Stored scenarios (lenient: an invalid entry is skipped instead of breaking the lock). */
function readScenarios(json: string): Scenario[] {
  try {
    const raw = JSON.parse(json) as unknown[];
    return Array.isArray(raw) ? raw.flatMap((r) => { const p = ScenarioSchema.safeParse(r); return p.success ? [p.data] : []; }) : [];
  } catch {
    return [];
  }
}
