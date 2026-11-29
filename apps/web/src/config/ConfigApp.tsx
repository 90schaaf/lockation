import {
  DISCLAIMER_VERSION,
  disclaimerAccepted,
  MAX_RADIUS_M,
  MIN_RADIUS_M,
  parseConfig,
  parseScenarios,
  type Scenario,
  withScenario,
  resolvePlaces,
  type ConfigIssue,
  type LockationConfig,
  type Zone,
} from '@lockation/core';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { LeafletMap, ZONE_COLORS, type MapCircle } from '../components/LeafletMap.js';
import { ApiError, type Backend, type CommandInfo } from '../lib/backend.js';
import { MockBackend } from '../lib/mock-backend.js';
import { ConfigBridge } from '../lib/config-bridge.js';
import { isEmbedded } from '../lib/hash.js';
import { ackStillValid, createReachabilityChecker, needsConfirmation, unconfirmedPlaces } from '../lib/reachability.js';
import { countByTab, issueLabel, issuesForTab, IssuesContext } from './issues.js';
import { checked, IssueSummary, newId, placesFull as placesLimitReached, TABS, val, zoneColor, type Tab, type TabProps } from './shared.js';
import { useReachability, type PlaceRef, type ReachCheck } from './useReachability.js';
import { AntiCheatTab } from './tabs/AntiCheatTab.js';
import { FileTab } from './tabs/FileTab.js';
import { ForbiddenTab } from './tabs/ForbiddenTab.js';
import { MissionsTab } from './tabs/MissionsTab.js';
import { SurpriseTab } from './tabs/SurpriseTab.js';
import { ToysTab } from './tabs/ToysTab.js';
import { HuntTab } from './tabs/HuntTab.js';
import { NotificationsTab } from './tabs/NotificationsTab.js';
import { PrivacyTab } from './tabs/PrivacyTab.js';
import { RequiredTab } from './tabs/RequiredTab.js';
import { RewardTab } from './tabs/RewardTab.js';
import { TrackingTab } from './tabs/TrackingTab.js';
import { TravelTab } from './tabs/TravelTab.js';
import { ZonesTab } from './tabs/ZonesTab.js';
import { ScenariosTab } from './tabs/ScenariosTab.js';
import { syncShared } from './places.js';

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
  scenarios: ScenariosTab,
  tracking: TrackingTab,
  notify: NotificationsTab,
  anticheat: AntiCheatTab,
  privacy: PrivacyTab,
  file: FileTab,
};

function defaultReachCheck(): ReachCheck | null {
  return typeof fetch === 'function' ? createReachabilityChecker() : null;
}

export function ConfigApp({ backend, bridge, reachCheck }: { backend: Backend; bridge: ConfigBridge; reachCheck?: ReachCheck | null }) {
  const [stored, setConfig] = useState<LockationConfig>();
  // F28 – the scenarios (stored by the worker) and the one the tabs show (null = Base).
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const editingSc = editing ? scenarios.find((s) => s.id === editing) : undefined;
  const config = stored && editingSc ? withScenario(stored, editingSc) : stored && resolvePlaces(stored);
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
  configRef.current = stored;
  const scenariosRef = useRef<Scenario[]>([]);
  scenariosRef.current = scenarios;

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
  // (F28: the places of the shown rule set first, then those of the base and the other scenarios.)
  const allPlaces = config && stored ? uniquePlaces([config, ...(editingSc ? [resolvePlaces(stored)] : []), ...(stored.scenarios.enabled ? scenarios.filter((s) => s !== editingSc).map((s) => withScenario(stored, s)) : [])]) : [];
  const places: PlaceRef[] = allPlaces.map((p) => ({ id: p.id, lat: p.lat, lng: p.lng, radiusM: p.radiusM }));
  const reach = useReachability(places, checker, (id, status) => {
    // Moving / resizing re-checks; a confirmation whose reasons no longer match is cleared.
    const clear = <T extends { zones: Zone[]; rules: { hunt: { checkpoints: { id: string; reachabilityAck?: unknown }[] } } }>(c: T): T => {
      const p = c.zones.find((z) => z.id === id) ?? c.rules.hunt.checkpoints.find((x) => x.id === id);
      if (!p?.reachabilityAck || ackStillValid(p.reachabilityAck as never, status)) return c;
      const d = JSON.parse(JSON.stringify(c)) as T;
      const q = d.zones.find((z) => z.id === id) ?? d.rules.hunt.checkpoints.find((x) => x.id === id);
      if (q) delete q.reachabilityAck;
      return d;
    };
    setConfig((c) => (c ? clearPlace(clear(c), id, status) : c));
    setScenarios((l) => l.map(clear));
  });
  const reachRef = useRef(reach);
  reachRef.current = reach;

  const validation = useMemo(() => (config ? parseConfig(config) : undefined), [stored, editingSc]);
  // A problem of a shared place is also one of the zone / checkpoint that uses it – show it there only (F28).
  const issues = validation && !validation.ok ? dedupePlaceIssues(validation.issues, config!) : [];
  const issueCount = countByTab(issues);
  // F28 – problems of the base / the other scenarios (the shown one is on the tabs).
  const scenarioIssues = useMemo(() => {
    const out: Record<string, number> = {};
    // Switched off: the scenarios are neither used nor shown – so they are not checked either.
    if (!stored || !stored.scenarios.enabled || !scenarios.length) return out;
    const r = parseScenarios(scenarios, stored);
    if (!r.ok) {
      for (const i of r.issues) {
        const s = scenarios[Number(i.path.split('.')[1])];
        if (s && !sharedPlaceIssue(i.path, s)) out[s.id] = (out[s.id] ?? 0) + 1;
      }
    }
    return out;
  }, [stored, scenarios]);
  const baseIssues = useMemo(() => (stored && editingSc ? (parseConfig(stored).ok ? 0 : 1) : 0), [stored, editingSc]);
  const elsewhere = baseIssues + Object.entries(scenarioIssues).filter(([id]) => id !== editing).reduce((a, [, n]) => a + n, 0);
  if (elsewhere) issueCount.scenarios = (issueCount.scenarios ?? 0) + elsewhere;
  const unconfirmed = config ? unconfirmedPlaces(allPlaces, reach) : [];

  async function save() {
    const cfg = configRef.current;
    if (!cfg) throw new Error('not loaded');
    const v = parseConfig(cfg);
    if (!v.ok) {
      setSaveMsg('Please fix the problems marked on the tabs.');
      throw new Error('invalid');
    }
    const list = scenariosRef.current;
    if (v.config.scenarios.enabled && list.length && !parseScenarios(list, v.config).ok) {
      setSaveMsg('Please fix the problems in the scenarios (🎲 Scenarios tab).');
      throw new Error('invalid');
    }
    const open = unconfirmedPlaces(uniquePlaces([cfg, ...(v.config.scenarios.enabled ? list.map((s) => withScenario(v.config, s)) : [])]), reachRef.current);
    if (open.length) {
      setSaveMsg(`Safety check: please confirm or move ${open.map((p) => `"${p.name}"`).join(', ')} (${open.length === 1 ? 'it looks' : 'they look'} out of reach).`);
      throw new Error('unconfirmed_reachability');
    }
    if (!disclaimerAccepted(v.config)) {
      setSaveMsg('Please accept the disclaimer on the Zones tab before saving.');
      throw new Error('disclaimer');
    }
    try {
      // Switched off: the stored scenarios stay as they are.
      await backend.configSave(v.config, v.config.scenarios.enabled ? list : undefined);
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
        <div class="card small">Not opened from Chaster? Try the <a href="?demo">demo configuration</a>.</div>
      </div>
    );
  }
  if (!config) return <div class="container"><div class="card muted">Loading configuration…</div></div>;

  const edit = (fn: (d: LockationConfig) => void) => {
    if (!editingSc || !stored) {
      setConfig((c) => {
        const before = resolvePlaces(c!);
        const d = JSON.parse(JSON.stringify(before)) as LockationConfig;
        fn(d);
        return syncShared(before, d); // F28: edits of shared places go to the library
      });
      return;
    }
    // F28 – a scenario is shown: zones and rules go to the scenario, everything else (and toy control) stays global.
    const before = withScenario(stored, editingSc);
    const d = syncShared(before, JSON.parse(JSON.stringify(before)) as LockationConfig);
    fn(d);
    const after = syncShared(before, d);
    setScenarios((l) => l.map((s) => (s.id === editingSc.id ? { ...s, zones: after.zones, rules: after.rules } : s)));
    setConfig({ ...after, zones: stored.zones, rules: { ...stored.rules, toy: after.rules.toy } });
  };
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
    ? R.hunt.checkpoints.map((c, i) => ({ id: c.id, lat: c.lat, lng: c.lng, radiusM: c.radiusM, color: ZONE_COLORS.hunt, label: `${flagged(c.id) ? '⚠ ' : ''}${i + 1}. ${c.name}`, draggable: true, selected: c.id === selected }))
    : config.zones.map((z) => ({ id: z.id, lat: z.lat, lng: z.lng, radiusM: z.radiusM, color: zoneColor(z), label: `${flagged(z.id) ? '⚠ ' : ''}${z.name}`, draggable: true, selected: z.id === selected }));

  const accepted = disclaimerAccepted(config);
  const tabIssues = issuesForTab(issues, tab, config);
  const placesFull = placesLimitReached(config);

  function addAt(p: { lat: number; lng: number }, name?: string) {
    if (!accepted) {
      setTab('zones'); // shows the disclaimer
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
        d.zones.push({ id, name: (name ?? `Zone ${d.zones.length + 1}`).slice(0, 60), lat: p.lat, lng: p.lng, radiusM: 150, roles: [], required: { intervalCheckins: true, stayWindows: [], onMissed: [], onSuccess: [], onOutsideDuringWindow: [] }, forbidden: { windows: [], onEnter: [] }, reward: { onEnter: [] }, surprise: { visits: 'once', cooldownMinutes: 60, outcomes: [] }, actions: { onEnter: [], onLeave: [], minStayMinutes: 0, cooldownMinutes: 0 } });
      });
      setSelected(id);
      if (tab !== 'zones') setTab('zones');
    }
  }

  function move(id: string, p: { lat: number; lng: number }) {
    edit((d) => {
      const z = d.zones.find((x) => x.id === id) ?? d.rules.hunt.checkpoints.find((x) => x.id === id);
      if (z) {
        z.lat = p.lat;
        z.lng = p.lng;
      }
    });
  }

  /** One confirmation for all currently flagged places. */
  function ackAll() {
    const at = new Date().toISOString();
    const ack = <T extends { zones: Zone[]; rules: { hunt: { checkpoints: Zone['reachabilityAck'] extends unknown ? { id: string; reachabilityAck?: Zone['reachabilityAck'] }[] : never } } }>(c: T): T => {
      const d = JSON.parse(JSON.stringify(c)) as T;
      for (const p of [...d.zones, ...d.rules.hunt.checkpoints]) {
        const st = reach[p.id];
        if (st?.state === 'out_of_reach' && needsConfirmation(p.reachabilityAck, st)) p.reachabilityAck = { reasons: st.reasons.slice(0, 10), at };
      }
      return d;
    };
    setConfig((c) => {
      if (!c) return c;
      const d = ack(c);
      for (const p of d.places) {
        const st = reach[p.id];
        if (st?.state === 'out_of_reach' && needsConfirmation(p.reachabilityAck, st)) p.reachabilityAck = { reasons: st.reasons.slice(0, 10), at };
      }
      return d;
    });
    setScenarios((l) => l.map(ack));
  }

  const mapUsable = tab === 'zones' || tab === 'hunt';
  const TabContent = TAB_COMPONENTS[tab];
  const demoActions = backend instanceof MockBackend ? { redrawHuntRoute: () => (backend as MockBackend).redrawHuntRoute() } : undefined;
  const scenarioEditing = {
    list: scenarios,
    editing: editingSc ? editing : null,
    setEditing: (id: string | null) => {
      setEditing(id);
      setSelected(undefined);
      setFitKey(newId('f'));
      if (id && tab === 'scenarios') setTab('zones');
    },
    update: (fn: (l: Scenario[]) => void) => setScenarios((l) => { const d = JSON.parse(JSON.stringify(l)) as Scenario[]; fn(d); return d; }),
    issueCount: scenarioIssues,
    sharing: config.scenarios.enabled || config.places.length > 0,
    usedIn: (pid: string) => {
      const uses = (c: { zones: Zone[]; rules: { hunt: { checkpoints: { id: string; shared?: boolean }[] } } }) => c.zones.some((z) => z.shared && z.id === pid) || c.rules.hunt.checkpoints.some((x) => x.shared && x.id === pid);
      return [...(stored && uses(stored) ? ['Base'] : []), ...scenarios.filter(uses).map((s) => s.name)];
    },
    removePlace: (pid: string) => {
      const drop = <T extends { zones: Zone[]; rules: LockationConfig['rules'] }>(c: T): T => ({
        ...c,
        zones: c.zones.filter((z) => !(z.shared && z.id === pid)),
        rules: { ...c.rules, hunt: { ...c.rules.hunt, checkpoints: c.rules.hunt.checkpoints.filter((x) => !(x.shared && x.id === pid)) } },
      });
      setConfig((c) => (c ? drop({ ...c, places: c.places.filter((p) => p.id !== pid) }) : c));
      setScenarios((l) => l.map(drop));
    },
  };
  const tabProps: TabProps = { config, edit, editZone, commands, reach, selected, setSelected, setTab, running, demo: demoActions, scenarios: scenarioEditing };
  const SHARED_TABS: Tab[] = ['toy', 'scenarios', 'tracking', 'notify', 'anticheat', 'privacy'];

  return (
    <IssuesContext.Provider value={issues}>
    <div class="container">
      <header class="top">
        <h1>📍 Lockation – configuration</h1>
        {role && <span class="badge accent">{role}</span>}
        {running && <span class="badge warn">lock running</span>}
        {backend.demo && <span class="badge">demo</span>}
      </header>
      {running && <p class="small muted" style={{ margin: 0 }}>Changes apply immediately; the wearer sees a summary of what changed.</p>}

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

      {config.scenarios.enabled && (
        <div class="card small stack" data-testid="scenario-editing" style={{ padding: '8px 12px' }}>
          <label class="row nowrap">
            <strong>Editing:</strong>
            <select class="grow" value={editingSc ? editing! : ''} data-testid="scenario-editing-select" onChange={(e) => scenarioEditing.setEditing((e.target as HTMLSelectElement).value || null)}>
              <option value="">Base{config.scenarios.useBase ? ' (between scenarios)' : ' (not used)'}</option>
              {scenarios.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.icon ? `${s.icon} ` : ''}
                  {s.name}
                  {scenarioIssues[s.id] ? ` ⚠ ${scenarioIssues[s.id]}` : ''}
                </option>
              ))}
            </select>
          </label>
          {editingSc ? (
            <span class="muted">
              The tabs show the zones and rules of <strong>{editingSc.name}</strong>.{SHARED_TABS.includes(tab) ? ' This tab is shared by all scenarios.' : ''}
            </span>
          ) : (
            scenarios.length === 0 && <span class="muted">No scenarios yet – add them on the 🎲 Scenarios tab.</span>
          )}
        </div>
      )}

      <div class="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} class={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)} role="tab" aria-selected={tab === t.id}>
            {t.label}
            {(t.id === 'tracking' ? T.enabled : t.id === 'scenarios' ? config.scenarios.enabled : t.id in R && R[t.id as keyof typeof R].enabled) ? ' ●' : ''}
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
            circles={circles}
            fitKey={`${fitKey}-${tab}`}
            height="360px"
            onClick={accepted ? addAt : undefined}
            onCircleClick={setSelected}
            onCircleMove={move}
          />
          <p class="small muted" style={{ margin: 0 }}>
            {accepted ? `Tap the map to add a ${isHunt ? 'checkpoint' : 'zone'}; ` : ''}Drag the handle to move it. Radius {MIN_RADIUS_M} m – {MAX_RADIUS_M / 1000} km.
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
          {backend.demo && <a class="btn" href={`index.html${location.search}`}>Open demo lock →</a>}
          {saveMsg && <span class="small">{saveMsg}</span>}
          {issues.length > 0 && <IssueSummary count={issueCount} onGo={setTab} />}
        </div>
      )}
      {embedded && !backend.demo && saveMsg && <p class="small">{saveMsg}</p>}
      {embedded && !backend.demo && issues.length > 0 && <IssueSummary count={issueCount} onGo={setTab} />}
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

/** F28 – all zones and checkpoints of several rule sets, each id once (the first wins). */
function uniquePlaces(sets: { zones: Zone[]; rules: { hunt: { checkpoints: LockationConfig['rules']['hunt']['checkpoints'] } } }[]) {
  const seen = new Set<string>();
  const out: (Zone | LockationConfig['rules']['hunt']['checkpoints'][number])[] = [];
  for (const c of sets) for (const p of [...c.zones, ...c.rules.hunt.checkpoints]) if (!seen.has(p.id)) { seen.add(p.id); out.push(p); }
  return out;
}

/** F28 – a reachability confirmation that no longer matches is also cleared on the shared place. */
function clearPlace(c: LockationConfig, id: string, status: Parameters<typeof ackStillValid>[1]): LockationConfig {
  const p = c.places.find((x) => x.id === id);
  if (!p?.reachabilityAck || ackStillValid(p.reachabilityAck, status)) return c;
  return { ...c, places: c.places.map((x) => (x.id === id ? { ...x, reachabilityAck: undefined } : x)) };
}

/** Drop `places.<i>.<field>` issues when a zone / checkpoint of the shown rule set uses that place (it shows the same issue). */
function dedupePlaceIssues(issues: ConfigIssue[], c: LockationConfig): ConfigIssue[] {
  const used = new Set([...c.zones.filter((z) => z.shared).map((z) => z.id), ...c.rules.hunt.checkpoints.filter((x) => x.shared).map((x) => x.id)]);
  return issues.filter((i) => {
    const m = /^places\.(\d+)\./.exec(i.path);
    return !m || !used.has(c.places[Number(m[1])]?.id ?? '');
  });
}

/** A scenario issue that only repeats a problem of a shared place (counted where the place is edited). */
function sharedPlaceIssue(path: string, s: Scenario): boolean {
  if (/^scenarios\.\d+\.places\./.test(path)) return true;
  const z = /^scenarios\.\d+\.zones\.(\d+)\.(name|lat|lng|radiusM)$/.exec(path);
  if (z) return !!s.zones[Number(z[1])]?.shared;
  const c = /^scenarios\.\d+\.rules\.hunt\.checkpoints\.(\d+)\.(name|lat|lng|radiusM)$/.exec(path);
  return !!c && !!s.rules.hunt.checkpoints[Number(c[1])]?.shared;
}
