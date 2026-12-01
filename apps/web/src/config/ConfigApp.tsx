import {
  DISCLAIMER_VERSION,
  disclaimerAccepted,
  MAX_RADIUS_M,
  MIN_RADIUS_M,
  parseConfig,
  type ConfigIssue,
  type Scenario,
  type LockationConfig,
  type Zone,
  ZoneSchema,
} from '@lockation/core';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { LeafletMap, ZONE_COLORS, type MapCircle } from '../components/LeafletMap.js';
import { ApiError, type Backend, type CommandInfo } from '../lib/backend.js';
import { MockBackend } from '../lib/mock-backend.js';
import { ConfigBridge } from '../lib/config-bridge.js';
import { isEmbedded } from '../lib/hash.js';
import { ackStillValid, createReachabilityChecker, needsConfirmation, unconfirmedPlaces } from '../lib/reachability.js';
import { countByTab, issueLabel, issuesForTab, IssuesContext } from './issues.js';
import { ROLE_ICON } from './helpers.js';
import { ownPlace } from './MapPlacesEditor.js';
import { switchOffEmptyRules } from './tabs/ZonesTab.js';
import { MAX_MAP_PLACES } from '../lib/map-places.js';
import { checked, IssueSummary, newId, placesFull as placesLimitReached, TABS, val, zoneColor, type Tab, type TabProps } from './shared.js';
import { useReachability, type PlaceRef, type ReachCheck } from './useReachability.js';
import { AntiCheatTab } from './tabs/AntiCheatTab.js';
import { SettingsFileBar } from './tabs/FileTab.js';
import { ForbiddenTab } from './tabs/ForbiddenTab.js';
import { MissionsTab } from './tabs/MissionsTab.js';
import { SurpriseTab } from './tabs/SurpriseTab.js';
import { ToysTab } from './tabs/ToysTab.js';
import { HuntTab } from './tabs/HuntTab.js';
import { NotificationsTab } from './tabs/NotificationsTab.js';
import { EscalationTab } from './tabs/EscalationTab.js';
import { KeyHuntTab } from './tabs/KeyHuntTab.js';
import { PrivacyTab } from './tabs/PrivacyTab.js';
import { RequiredTab } from './tabs/RequiredTab.js';
import { RewardTab } from './tabs/RewardTab.js';
import { TrackingTab } from './tabs/TrackingTab.js';
import { TravelTab } from './tabs/TravelTab.js';
import { ZonesTab } from './tabs/ZonesTab.js';
import { ScenariosTab } from './tabs/ScenariosTab.js';
import { downloadSettingsFile } from '../lib/settings-file.js';
import { demoScenarios } from '../lib/mock-backend.js';

export { ReachNote } from './shared.js';
export { importConfigText, SettingsFile } from './tabs/FileTab.js';
export { checkinMode, setCheckinMode, type CheckinMode } from './tabs/TrackingTab.js';

const TAB_COMPONENTS: Record<Tab, (p: TabProps) => preact.JSX.Element> = {
  zones: ZonesTab,
  required: RequiredTab,
  forbidden: ForbiddenTab,
  reward: RewardTab,
  travel: TravelTab,
  hunt: HuntTab,
  surprise: SurpriseTab,
  mission: MissionsTab,
  toy: ToysTab,
  tracking: TrackingTab,
  notify: NotificationsTab,
  anticheat: AntiCheatTab,
  privacy: PrivacyTab,
  scenarios: ScenariosTab,
  escalation: EscalationTab,
  keyhunt: KeyHuntTab,
};

function defaultReachCheck(): ReachCheck | null {
  return typeof fetch === 'function' ? createReachabilityChecker() : null;
}

export function ConfigApp({ backend, bridge, reachCheck }: { backend: Backend; bridge: ConfigBridge; reachCheck?: ReachCheck | null }) {
  const [config, setConfig] = useState<LockationConfig>();
  // F28 – the lock's scenarios (settings files, stored by the worker).
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const scenariosRef = useRef<Scenario[]>([]);
  scenariosRef.current = scenarios;
  const [role, setRole] = useState<string>();
  const [running, setRunning] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [serverIssues, setServerIssues] = useState<ConfigIssue[]>();
  const [saveMsg, setSaveMsg] = useState<string>();
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [tab, setTab] = useState<Tab>('zones');
  const [selected, setSelected] = useState<string>();
  const [fitKey, setFitKey] = useState('init');
  const embedded = useMemo(isEmbedded, []);
  const checker = useMemo(() => (reachCheck === undefined ? defaultReachCheck() : reachCheck), []);
  const configRef = useRef<LockationConfig>();
  configRef.current = config;

  useEffect(() => {
    backend
      .configGet()
      .then((r) => {
        const cfg = r.config.zones.length === 0 && r.config.timezone === 'UTC' ? { ...r.config, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } : r.config;
        setConfig(cfg);
        setScenarios(r.scenarios ?? []);
        setRole(r.role);
        setRunning(!!r.sessionId);
        if (r.invalidStoredConfig) setServerIssues(r.invalidStoredConfig);
        setFitKey('loaded');
      })
      .catch((e) => setLoadError(e instanceof Error ? e.message : String(e)));
    backend.capabilities().then((r) => setCommands(r.commands)).catch(() => undefined);
  }, []);

  // F17 – reachability of every zone and checkpoint
  const places: PlaceRef[] = config
    ? [...config.zones, ...config.rules.hunt.checkpoints].map((p) => ({ id: p.id, lat: p.lat, lng: p.lng, radiusM: p.radiusM }))
    : [];
  const reach = useReachability(places, checker, (id, status) => {
    // Moving / resizing re-checks; a confirmation whose reasons no longer match is cleared.
    setConfig((c) => {
      if (!c) return c;
      const p = c.zones.find((z) => z.id === id) ?? c.rules.hunt.checkpoints.find((x) => x.id === id);
      if (!p?.reachabilityAck || ackStillValid(p.reachabilityAck, status)) return c;
      const d = JSON.parse(JSON.stringify(c)) as LockationConfig;
      const q = d.zones.find((z) => z.id === id) ?? d.rules.hunt.checkpoints.find((x) => x.id === id);
      if (q) delete q.reachabilityAck;
      return d;
    });
  });
  const [showZones, setShowZones] = useState(false);
  const reachRef = useRef(reach);
  reachRef.current = reach;

  const validation = useMemo(() => (config ? parseConfig(config) : undefined), [config]);
  const unconfirmed = config ? unconfirmedPlaces([...config.zones, ...config.rules.hunt.checkpoints], reach) : [];
  // Problems that are not part of the settings themselves, shown like them: ⚠ on the tab, Save disabled, in the summary.
  const pageIssues: ConfigIssue[] = config
    ? [
        // (the scenario builder only exports files – scenario files carry no disclaimer)
        ...(!disclaimerAccepted(config) && !(backend instanceof MockBackend && backend.builder) ? [{ path: 'disclaimer', message: 'Accept the disclaimer before saving.' }] : []),
        ...(config.rules.toy.enabled && !config.rules.toy.wearerNeverDrives ? [{ path: 'rules.toy.wearerNeverDrives', message: 'Confirm that the wearer never drives or cycles while toys are connected.' }] : []),
        ...unconfirmed.map((u) => {
          const zi = config.zones.findIndex((z) => z.id === u.id);
          const path = zi >= 0 ? `zones.${zi}.reachabilityAck` : `rules.hunt.checkpoints.${config.rules.hunt.checkpoints.findIndex((c) => c.id === u.id)}.reachabilityAck`;
          return { path, message: `"${u.name}" may be hard to reach – confirm it (or move it).` };
        }),
      ]
    : [];
  const issues = [...(validation && !validation.ok ? validation.issues : []), ...pageIssues];
  const issueCount = countByTab(issues);

  async function save() {
    const cfg = configRef.current;
    if (!cfg) throw new Error('not loaded');
    const v = parseConfig(cfg);
    if (!v.ok) {
      setSaveMsg('Please fix the problems marked on the tabs.');
      throw new Error('invalid');
    }
    const open = unconfirmedPlaces([...cfg.zones, ...cfg.rules.hunt.checkpoints], reachRef.current);
    if (open.length) {
      setSaveMsg(`Safety check: please confirm or move ${open.map((p) => `"${p.name}"`).join(', ')} (${open.length === 1 ? 'it looks' : 'they look'} out of reach).`);
      throw new Error('unconfirmed_reachability');
    }
    if (!disclaimerAccepted(v.config)) {
      setSaveMsg('Please accept the disclaimer on the Zones tab before saving.');
      throw new Error('disclaimer');
    }
    try {
      // Scenarios switched off: the stored ones stay as they are.
      await backend.configSave(v.config, v.config.scenarios.enabled ? scenariosRef.current : undefined);
      setServerIssues(undefined);
      setSaveMsg('Saved ✓');
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.details)) setServerIssues(e.details as ConfigIssue[]);
      setSaveMsg(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  // Chaster's own Save button (F11)
  useEffect(() => {
    bridge.announce();
    return bridge.onSaveRequested(() => {
      void bridge.runSave(save);
    });
  }, []);

  if (loadError) {
    return (
      <div class="container">
        <div class="card error">{loadError}</div>
        {backend.demo ? (
          <div class="card small">
            <a class="btn" href={`index.html${location.search}`}>← Back to the demo lock</a>
          </div>
        ) : (
          <div class="card small">
            Not opened from Chaster? Try the <a href="?demo">demo configuration</a>, or <a href="?builder">build a scenario file</a>.
          </div>
        )}
      </div>
    );
  }
  if (!config) return <div class="container"><div class="card muted">Loading configuration…</div></div>;

  const edit = (fn: (d: LockationConfig) => void) =>
    setConfig((c) => {
      const d = JSON.parse(JSON.stringify(c)) as LockationConfig;
      fn(d);
      return d;
    });
  const R = config.rules;
  const T = config.tracking;
  const editZone = (id: string, fn: (z: Zone) => void) =>
    edit((d) => {
      const z = d.zones.find((x) => x.id === id);
      if (z) fn(z);
    });

  const isHunt = tab === 'hunt';
  const flagged = (id: string) => reach[id]?.state === 'out_of_reach';
  const circles: MapCircle[] = isHunt
    ? R.hunt.checkpoints.map((c, i) => ({ id: c.id, lat: c.lat, lng: c.lng, radiusM: c.radiusM, color: ZONE_COLORS.hunt, label: `${flagged(c.id) ? '⚠ ' : ''}${i + 1}. ${c.name}`, draggable: true, resizable: c.id === selected, minRadiusM: MIN_RADIUS_M, maxRadiusM: MAX_RADIUS_M, selected: c.id === selected }))
    : config.zones.map((z) => ({ id: z.id, lat: z.lat, lng: z.lng, radiusM: z.radiusM, color: zoneColor(z), label: `${flagged(z.id) ? '⚠ ' : ''}${z.name}${z.roles.length > 1 ? ` ${z.roles.map((r) => ROLE_ICON[r]).join('')}` : ''}`, draggable: true, resizable: z.id === selected, minRadiusM: MIN_RADIUS_M, maxRadiusM: MAX_RADIUS_M, selected: z.id === selected }));

  // F34 – geo dares: on the Missions tab the map shows the dare places; a tap adds one
  const placePick = tab === 'mission' && R.mission.mapPlaces.enabled;
  const placeCircles: MapCircle[] = placePick
    ? R.mission.mapPlaces.places.map((p) => ({ id: `place:${p.id}`, lat: p.lat, lng: p.lng, radiusM: p.radiusM ?? R.mission.mapPlaces.radiusM, color: ZONE_COLORS.hunt, label: `🗺️ ${p.name}`, draggable: true, resizable: `place:${p.id}` === selected, minRadiusM: 20, maxRadiusM: 300, selected: `place:${p.id}` === selected }))
    : [];
  // on the Missions tab the zones are hidden – optionally shown, but not editable there
  const shownCircles: MapCircle[] = placePick ? [...(showZones ? circles.map((c) => ({ ...c, draggable: false, resizable: false, selected: false, dashed: true })) : []), ...placeCircles] : circles;
  const dare = placePick && selected?.startsWith('place:') ? R.mission.mapPlaces.places.find((p) => `place:${p.id}` === selected) : undefined;
  const selectedPlace = placePick
    ? dare && { name: dare.name, radiusM: dare.radiusM ?? R.mission.mapPlaces.radiusM }
    : isHunt
      ? R.hunt.checkpoints.find((c) => c.id === selected)
      : config.zones.find((z) => z.id === selected);
  const accepted = disclaimerAccepted(config);
  const tabIssues = issuesForTab(issues, tab, config);
  const placesFull = placesLimitReached(config);

  function addAt(p: { lat: number; lng: number }, name?: string) {
    if (!accepted) {
      setTab('zones'); // shows the disclaimer
      return;
    }
    // F34 – picking geo-dare places on the Missions tab
    if (tab === 'mission' && placePick && config!.rules.mission.mapPlaces.enabled) {
      const place = ownPlace(p, name, config!.rules.mission.mapPlaces.places.length + 1);
      edit((d) => {
        const list = d.rules.mission.mapPlaces.places;
        if (list.length < MAX_MAP_PLACES) list.push(place);
      });
      setSelected(`place:${place.id}`);
      return;
    }
    if (placesFull) {
      setTab(isHunt ? 'hunt' : 'zones'); // shows the "limit reached" note
      return;
    }
    if (isHunt) {
      const id = newId('cp');
      edit((d) => {
        d.rules.hunt.checkpoints.push({ id, name: name ?? `Checkpoint ${d.rules.hunt.checkpoints.length + 1}`, lat: p.lat, lng: p.lng, radiusM: 75, hint: '' });
      });
      setSelected(id);
    } else {
      const id = newId('z');
      edit((d) => {
        d.zones.push(ZoneSchema.parse({ id, name: (name ?? `Zone ${d.zones.length + 1}`).slice(0, 60), lat: p.lat, lng: p.lng, radiusM: 50 }));
      });
      setSelected(id);
      if (tab !== 'zones') setTab('zones');
    }
  }

  /** A dare place on the map (`place:<id>`). */
  const darePlace = (d: LockationConfig, id: string) => (id.startsWith('place:') ? d.rules.mission.mapPlaces.places.find((x) => `place:${x.id}` === id) : undefined);

  function move(id: string, p: { lat: number; lng: number }) {
    edit((d) => {
      const z = darePlace(d, id) ?? d.zones.find((x) => x.id === id) ?? d.rules.hunt.checkpoints.find((x) => x.id === id);
      if (z) {
        z.lat = p.lat;
        z.lng = p.lng;
      }
    });
  }

  /** Delete the selected zone / checkpoint from the map (rules left without zones switch off). */
  function removeSelected() {
    const place = selected ? darePlace(config!, selected) : undefined;
    if (place) {
      if (!confirm(`Delete the place "${place.name}"?`)) return;
      edit((d) => { d.rules.mission.mapPlaces.places = d.rules.mission.mapPlaces.places.filter((x) => x.id !== place.id); });
      return;
    }
    const z = config!.zones.find((x) => x.id === selected);
    const c = config!.rules.hunt.checkpoints.find((x) => x.id === selected);
    if (!z && !c) return;
    if (!confirm(`Delete "${(z ?? c)!.name}"?`)) return;
    edit((d) => {
      if (z) {
        d.zones = d.zones.filter((x) => x.id !== z.id);
        switchOffEmptyRules(d);
      } else d.rules.hunt.checkpoints = d.rules.hunt.checkpoints.filter((x) => x.id !== c!.id);
    });
  }

  /** The edge handle on the map changed a radius. */
  function resize(id: string, radiusM: number) {
    edit((d) => {
      const place = darePlace(d, id);
      if (place) {
        place.radiusM = Math.min(300, Math.max(20, Math.round(radiusM)));
        return;
      }
      const z = d.zones.find((x) => x.id === id) ?? d.rules.hunt.checkpoints.find((x) => x.id === id);
      if (z) z.radiusM = Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, Math.round(radiusM)));
    });
  }

  /** One confirmation for all currently flagged places. */
  function ackAll() {
    const at = new Date().toISOString();
    edit((d) => {
      for (const p of [...d.zones, ...d.rules.hunt.checkpoints]) {
        const st = reach[p.id];
        if (st?.state === 'out_of_reach' && needsConfirmation(p.reachabilityAck, st)) p.reachabilityAck = { reasons: st.reasons.slice(0, 10), at };
      }
    });
  }

  const mapUsable = tab === 'zones' || tab === 'hunt' || placePick; // geo dares: places are added on the map
  const TabContent = TAB_COMPONENTS[tab];
  const builder = backend instanceof MockBackend && backend.builder;
  const demoActions = backend instanceof MockBackend ? { redrawHuntRoute: () => (backend as MockBackend).redrawHuntRoute(), ...(builder ? {} : { examplePack: () => demoScenarios() }) } : undefined;
  const scenarioList = { list: scenarios, update: (fn: (l: Scenario[]) => void) => setScenarios((l) => { const d = JSON.parse(JSON.stringify(l)) as Scenario[]; fn(d); return d; }) };
  const tabProps: TabProps = { config, edit, editZone, commands, reach, selected, setSelected, setTab, running, demo: demoActions, scenarios: scenarioList, placePick: { on: placePick, set: () => document.querySelector('.leaflet-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) } };

  return (
    <IssuesContext.Provider value={issues}>
    <div class="container">
      <header class="top">
        <h1>📍 Lockation – configuration</h1>
        {role && <span class="badge accent">{role}</span>}
        {running && <span class="badge warn">lock running</span>}
        {backend.demo && <span class="badge">{builder ? 'scenario builder' : 'demo'}</span>}
      </header>
      {running && <p class="small muted" style={{ margin: 0 }}>Changes apply immediately; the wearer sees a summary of what changed.</p>}
      {builder && (
        <div class="card stack" data-testid="builder-hint">
          <span class="small">
            🛠 <strong>Scenario builder</strong> – set up one scenario like a normal lock (zones, rules, travel, hunt, missions …), then <strong>⬇ Export scenario</strong> at the
            bottom and import the file in your lock's 🎲 Scenarios tab. Nothing here is saved anywhere but in this browser.
          </span>
          <div class="grid2">
            <label class="field">
              Scenario name
              <input value={config.meta?.name ?? ''} maxLength={60} placeholder="e.g. Gym day" data-testid="builder-name" onInput={(e) => { const v = val(e); edit((d) => { d.meta = { ...d.meta, name: v || undefined }; }); }} />
            </label>
            <label class="field">
              Description (optional, shown to the wearer)
              <textarea rows={2} maxLength={500} value={config.meta?.description ?? ''} placeholder="What the wearer reads when the scenario starts" data-testid="builder-description" onInput={(e) => { const v = (e.target as HTMLTextAreaElement).value; edit((d) => { d.meta = { ...d.meta, description: v || undefined }; }); }} />
            </label>
          </div>
        </div>
      )}

      {unconfirmed.length > 0 && (
        <div class="card small stack" data-testid="reach-blocker">
          <strong class="warn-text">⚠ Safety check – these places may be out of reach:</strong>
          <ul class="plain">
            {unconfirmed.map((p) => (
              <li key={p.id}>
                <strong>{p.name}</strong>: {p.reasons.join(', ')}
              </li>
            ))}
          </ul>
          <label class="check">
            <input type="checkbox" checked={false} data-testid="reach-ack-all" onChange={(e) => { if (checked(e)) ackAll(); }} />
            I know – {unconfirmed.length === 1 ? 'this place is' : 'these places are'} intentionally hard to reach
          </label>
          <span class="muted">Or move the place. Saving is possible once confirmed.</span>
        </div>
      )}
      {serverIssues && serverIssues.length > 0 && (
        <div class="card small error">Server: {serverIssues.map((i) => `${i.path}: ${i.message}`).join('; ')}</div>
      )}

      <div class="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} class={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)} role="tab" aria-selected={tab === t.id}>
            {t.label}
            {(t.id === 'tracking' ? T.enabled : t.id in R && R[t.id as keyof typeof R].enabled) ? ' ●' : ''}
            {issueCount[t.id] ? <span class="badge bad tab-issues" data-testid={`tab-issues-${t.id}`}>⚠ {issueCount[t.id]}</span> : null}
          </button>
        ))}
      </div>

      {tab === 'zones' && !accepted && (
        <div class="card stack" data-testid="disclaimer">
          <h2>⚠️ Before you start</h2>
          <label class="check">
            <input
              type="checkbox"
              checked={false}
              onChange={(e) => {
                if (!checked(e)) return;
                edit((d) => { d.disclaimer = { version: DISCLAIMER_VERSION, acceptedAt: new Date().toISOString() }; });
              }}
            />
            <span>
              I have read the <a href="../guide/disclaimer.html" target="_blank" rel="noopener">disclaimer</a> and use Lockation at my own risk.
              Lockation is beta software without any warranty; safety always comes first.
            </span>
          </label>
          <p class="small muted" style={{ margin: 0 }}>Accept the disclaimer to add zones.</p>
        </div>
      )}
      {tab === 'hunt' && !accepted && (
        <div class="notice small" data-testid="disclaimer-hint">Accept the disclaimer on the <button class="link" onClick={() => setTab('zones')}>Zones</button> tab to add checkpoints.</div>
      )}

      {mapUsable && (
        <>
          {accepted && <AddressSearch onPick={(p, name) => { addAt(p, name); setFitKey(newId('f')); }} />}
          <LeafletMap
            circles={shownCircles}
            fitKey={`${fitKey}-${tab}`}
            height="360px"
            onClick={accepted ? addAt : undefined}
            onCircleClick={setSelected}
            onCircleMove={move}
            onCircleResize={resize}
          />
          {selectedPlace && (
            <div class="row map-selected" data-testid="map-selected">
              <span class="dot" style={{ background: isHunt || placePick ? ZONE_COLORS.hunt : zoneColor(selectedPlace as Zone) }} />
              <strong>{selectedPlace.name}</strong>
              <span class="small muted">{selectedPlace.radiusM >= 1000 ? `${Math.round(selectedPlace.radiusM / 10) / 100} km` : `${Math.round(selectedPlace.radiusM)} m`} – drag ◇ on its edge to change the size</span>
              <span class="grow" />
              <button class="danger small" data-testid="map-delete" onClick={removeSelected}>
                🗑 Delete
              </button>
            </div>
          )}
          {placePick && (
            <label class="check small" data-testid="show-zones">
              <input type="checkbox" checked={showZones} onChange={(e) => setShowZones(checked(e))} />
              Show the zones too (they are edited on the 🗺️ Zones tab)
            </label>
          )}
          <p class="small muted" style={{ margin: 0 }}>
            {tab === 'mission' && placePick
              ? 'Tap the map to add a dare place; tap a place (or its ●) to select it. '
              : accepted
                ? `Tap the map to add a ${isHunt ? 'checkpoint' : 'zone'}; tap a ${isHunt ? 'checkpoint' : 'zone'} (or its ●) to select it. `
                : ''}
            Drag ● to move; the selected one gets a ◇ on its edge – drag it to change the size.{' '}
            {placePick ? 'Arrival radius 20 – 300 m.' : `Radius ${MIN_RADIUS_M} m – ${MAX_RADIUS_M / 1000} km.`}
          </p>
        </>
      )}

      {tabIssues.length > 0 && (
        <div class="card stack issue-card" data-testid="tab-issues">
          <strong class="error">Please fix on this tab:</strong>
          <ul class="issues">
            {tabIssues.map((i) => {
              const where = issueLabel(i.path, config);
              return (
                <li key={i.path + i.message}>
                  {where && <strong>{where}: </strong>}
                  {i.message}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <TabContent {...tabProps} />

      {(!embedded || backend.demo) && (
        <div class="row">
          <button class="primary" disabled={issues.length > 0 || unconfirmed.length > 0} onClick={() => save().catch(() => undefined)}>
            Save configuration
          </button>
          {backend.demo && !builder && <a class="btn" href={`index.html${location.search}`}>Open demo lock →</a>}
          {builder && (
            <>
              <button onClick={() => { if (confirm('Start a new scenario? The current one is removed from this browser – export it first if you need it.')) { (backend as MockBackend).reset(); location.reload(); } }} data-testid="builder-new">
                🆕 Start new scenario
              </button>
              <button
                disabled={issues.length > 0}
                data-testid="builder-export"
                title={issues.length ? 'Fix the problems first' : 'Download this scenario as a settings file'}
                onClick={() => {
                  const { disclaimer: _d, scenarios: _s, ...file } = config;
                  downloadSettingsFile(file, `${(config.meta?.name ?? '').trim() || 'scenario'}.json`);
                  save().catch(() => undefined); // keep it in this browser, too
                }}
              >
                ⬇ Export scenario
              </button>
            </>
          )}
          {saveMsg && <span class="small">{saveMsg}</span>}
          {issues.length > 0 && <IssueSummary count={issueCount} onGo={setTab} />}
        </div>
      )}
      {embedded && !backend.demo && saveMsg && <p class="small">{saveMsg}</p>}
      {embedded && !backend.demo && issues.length > 0 && <IssueSummary count={issueCount} onGo={setTab} />}
      <SettingsFileBar config={config} edit={edit} />
      <footer class="small muted">
        <a href="../guide/configuration.html" target="_blank" rel="noopener">How to configure Lockation</a> ·{' '}
        <a href="../guide/disclaimer.html" target="_blank" rel="noopener">Disclaimer</a> · Beta – use at your own risk
      </footer>
    </div>
    </IssuesContext.Provider>
  );
}

function AddressSearch({ onPick }: { onPick: (p: { lat: number; lng: number }, name: string) => void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ lat: string; lon: string; display_name: string; name?: string }[]>([]);
  const [busy, setBusy] = useState(false);
  async function search(e: Event) {
    e.preventDefault();
    if (q.trim().length < 3) return;
    setBusy(true);
    try {
      // Nominatim usage policy: max 1 request/second, only on explicit user action.
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } });
      setResults(await r.json());
    } catch {
      setResults([]);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form class="stack" onSubmit={search}>
      <div class="row">
        <input class="grow" placeholder="Search an address or place…" value={q} onInput={(e) => setQ(val(e))} />
        <button disabled={busy}>{busy ? '…' : 'Search'}</button>
      </div>
      {results.length > 0 && (
        <ul class="plain small">
          {results.map((r) => (
            <li key={r.display_name}>
              <button type="button" class="link" onClick={() => { onPick({ lat: Number(r.lat), lng: Number(r.lon) }, r.name || r.display_name.split(',')[0]!); setResults([]); }}>
                ➕ {r.display_name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
