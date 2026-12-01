import { DISTANCE_UNITS, SplitInput } from '../inputs.js';
import { useState } from 'preact/hooks';
import { type LockationConfig, MAX_RADIUS_M, MIN_RADIUS_M, SMALL_RADIUS_HINT_M, TOY_SHAPES, zonesWithRole, type Zone, type ZoneRole } from '@lockation/core';
import { ConsequenceEditor, NumberField, WindowsEditor } from '../editors.js';
import { applyRoles, droppedRolesWithSettings, toggleRole, type RoleChoice } from '../helpers.js';
import { checked, PlacesInfo, ReachNote, setAck, val, zoneColor, type Edit, type TabProps } from '../shared.js';
import { ToyTargetFields } from '../ToyTargetFields.js';

const ROLE_CHIPS: { id: RoleChoice; label: string }[] = [
  { id: 'required', label: '⏱ Required' },
  { id: 'reward', label: '🏆 Reward' },
  { id: 'forbidden', label: '⛔ Forbidden' },
  { id: 'surprise', label: '🎁 Surprise' },
  { id: 'neutral', label: 'Neutral' },
];

const RULE_NAMES: Record<ZoneRole, string> = { required: '⏱ Required zones', reward: '🏆 Reward zones', forbidden: '⛔ Forbidden zones', surprise: '🎁 Surprise zones' };

/** The last zone of a role is gone: its rule switches off (required: ✋ and 📡 too). Returns the rules switched off. */
export function switchOffEmptyRules(d: LockationConfig): string[] {
  const off: string[] = [];
  for (const r of Object.keys(RULE_NAMES) as ZoneRole[]) {
    if (zonesWithRole(d, r).length || !d.rules[r].enabled) continue;
    d.rules[r].enabled = false;
    if (r === 'required') {
      d.rules.required.manual = false;
      d.rules.required.stay = false;
    }
    off.push(RULE_NAMES[r]);
  }
  return off;
}

export function ZonesTab({ config, edit, commands, reach, selected, setSelected }: TabProps) {
  const [trackingNote, setTrackingNote] = useState(false);
  const [offNote, setOffNote] = useState<string[]>([]);
  /** Apply a change (and switch off rules left without zones); the note is computed on a copy first. */
  const change = (fn: (d: LockationConfig) => void) => {
    const preview = JSON.parse(JSON.stringify(config)) as LockationConfig;
    fn(preview);
    setOffNote(switchOffEmptyRules(preview));
    edit((d) => {
      fn(d);
      switchOffEmptyRules(d);
    });
  };
  const removeZone = (i: number) => change((d) => { d.zones.splice(i, 1); });
  function changeRole(z: Zone, choice: RoleChoice) {
    const next = toggleRole(z.roles, choice);
    const lost = droppedRolesWithSettings(z, next);
    if (lost.length && !confirm(`Remove the ${lost.join(' and ')} settings of "${z.name}"? Its per-zone ${lost.join('/')} settings will be lost.`)) return;
    const turnOnTracking = next.includes('forbidden') && !config.tracking.enabled;
    change((d) => {
      const i = d.zones.findIndex((x) => x.id === z.id);
      if (i < 0) return;
      d.zones[i] = applyRoles(d.zones[i]!, next);
      // Marking the first zone with a role switches the matching rule on.
      for (const r of next) if (r !== 'required' && !z.roles.includes(r) && !d.rules[r].enabled && zonesWithRole(d, r).length === 1) d.rules[r].enabled = true;
      // Forbidden zones only work with background tracking (only it notices entering a zone).
      if (next.includes('forbidden')) d.tracking.enabled = true;
    });
    if (turnOnTracking) setTrackingNote(true);
  }

  return (
    <div class="card">
      <h2>Zones</h2>
      <PlacesInfo config={config} />
      {offNote.length > 0 && (
        <div class="notice small" data-testid="rule-switched-off">
          {offNote.join(', ')} switched off – no zone of {offNote.length === 1 ? 'this type' : 'these types'} left.
        </div>
      )}
      {trackingNote && (
        <div class="notice small" data-testid="tracking-turned-on">
          📡 Background tracking was turned on – forbidden zones need it (only it notices entering a zone). The wearer has to set up OwnTracks.
        </div>
      )}
      <ul class="plain zone-list">
        {config.zones.map((z, i) => (
          <li key={z.id} class={z.id === selected ? 'selected' : ''} onClick={() => setSelected(z.id)} data-testid="zone-item">
            <span class="dot" style={{ background: zoneColor(z) }} />
            <input value={z.name} maxLength={60} aria-label="zone name" onInput={(e) => edit((d) => { d.zones[i]!.name = val(e); })} />
            <SplitInput label="radius" units={DISTANCE_UNITS.m} min={MIN_RADIUS_M} max={MAX_RADIUS_M} value={z.radiusM} onChange={(v) => v !== undefined && edit((d) => { d.zones[i]!.radiusM = v; })} />
            <button class="link danger" aria-label="delete zone" onClick={(e) => { e.stopPropagation(); removeZone(i); }}>✕</button>
            <div class="chips full" role="group" aria-label="zone role">
              {ROLE_CHIPS.map((c) => {
                const on = c.id === 'neutral' ? z.roles.length === 0 : z.roles.includes(c.id);
                return (
                  <button key={c.id} type="button" class={`chip${on ? ' active' : ''}`} aria-pressed={on} onClick={(e) => { e.stopPropagation(); changeRole(z, c.id); }}>
                    {c.label}
                  </button>
                );
              })}
              <select
                class="chip-select"
                aria-label="zone matching"
                value={z.matchMode ?? ''}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => edit((d) => { const v = (e.target as HTMLSelectElement).value; if (v) d.zones[i]!.matchMode = v as 'strict'; else delete d.zones[i]!.matchMode; })}
              >
                <option value="">Matching: default ({config.matchMode})</option>
                <option value="lenient">Matching: lenient</option>
                <option value="strict">Matching: strict</option>
              </select>
            </div>
            {(z.required.stayWindows.length > 0 && z.roles.includes('required')) || (z.forbidden.windows.length > 0 && z.roles.includes('forbidden')) ? (
              <span class="small muted full">🕑 {z.roles.includes('required') ? 'stay inside' : 'forbidden'} {(z.roles.includes('required') ? z.required.stayWindows : z.forbidden.windows).map((w) => `${w.start}–${w.end}`).join(', ')}</span>
            ) : null}
            {z.radiusM < SMALL_RADIUS_HINT_M && (
              <span class="small muted full" data-testid="small-radius-hint">
                ⚠ Small zone: phone GPS indoors is often less precise than {z.radiusM} m – check-ins may be judged "outside".
              </span>
            )}
            <ReachNote status={reach[z.id]} ack={z.reachabilityAck} onAck={(on) => setAck(edit, 'zone', z.id, reach[z.id], on)} />
            <details class="zone-details full" data-testid="zone-actions" onClick={(e) => e.stopPropagation()} open={z.actions.onEnter.length + z.actions.onLeave.length > 0 && z.id === selected}>
              <summary class="small">
                ⚡ Actions on enter / leave{z.actions.onEnter.length + z.actions.onLeave.length ? ` (${z.actions.onEnter.length + z.actions.onLeave.length})` : ''}
              </summary>
              <div class="stack">
                <p class="small muted" style={{ margin: 0 }}>
                  Independent of the role – also for neutral zones. Leaving counts once the wearer is clearly outside (with background tracking at
                  once, otherwise at the next check-in outside).
                </p>
                <ConsequenceEditor label="When entering" toyKeep={['leave']} value={z.actions.onEnter} commands={commands} onChange={(v) => edit((d) => { d.zones[i]!.actions.onEnter = v; })} />
                <ConsequenceEditor label="When leaving" toyKeep={['return']} value={z.actions.onLeave} commands={commands} onChange={(v) => edit((d) => { d.zones[i]!.actions.onLeave = v; })} />
                <div class="grid2">
                  <NumberField path={`zones.${i}.actions.minStayMinutes`} label="Leaving counts only after at least" suffix="inside" duration="min" min={0} value={z.actions.minStayMinutes} hint="E.g. 45 min at the gym before 'unfreeze'." onChange={(v) => edit((d) => { d.zones[i]!.actions.minStayMinutes = v ?? 0; })} />
                  <NumberField path={`zones.${i}.actions.cooldownMinutes`} label="Cooldown" duration="min" min={0} value={z.actions.cooldownMinutes} hint="Minimum time between two runs of the same action." onChange={(v) => edit((d) => { d.zones[i]!.actions.cooldownMinutes = v ?? 0; })} />
                </div>
              </div>
            </details>
            {config.rules.toy.enabled && <LeashEditor zone={z} i={i} edit={edit} />}
          </li>
        ))}
      </ul>
      {config.zones.length === 0 && <p class="muted">No zones yet – tap the map or search an address.</p>}
      <p class="small muted">
        Roles: <strong>Required</strong>, <strong>Reward</strong> and <strong>Surprise</strong> combine freely; <strong>Forbidden</strong> only with Required (at set times that never overlap its stay-inside times); <strong>Neutral</strong> = no rule (for orientation or zone actions). The rule tabs list the zones of their role. Every zone can also run <strong>actions on enter / leave</strong>.
      </p>
      <div class="grid2" style={{ marginTop: '10px' }}>
        <label class="field">
          Zone matching (default)
          <select value={config.matchMode} onChange={(e) => edit((d) => { d.matchMode = (e.target as HTMLSelectElement).value as 'lenient' | 'strict'; })}>
            <option value="lenient">Lenient – position inside zone</option>
            <option value="strict">Strict – whole accuracy circle inside</option>
          </select>
        </label>
        <label class="field">
          Timezone (for time windows, quiet hours & daily limits)
          <input value={config.timezone} onInput={(e) => edit((d) => { d.timezone = val(e); })} />
        </label>
      </div>
    </div>
  );
}

/** F31 – invisible leash (and "leash rests here") for a zone. */
function LeashEditor({ zone: z, i, edit }: { zone: Zone; i: number; edit: Edit }) {
  const L = z.leash;
  const set = (fn: (l: Zone['leash']) => void) => edit((d) => fn(d.zones[i]!.leash));
  return (
    <details class="zone-details full" data-testid="zone-leash" onClick={(e) => e.stopPropagation()} open={L.enabled || z.free}>
      <summary class="small">🔗 Invisible leash{L.enabled ? ' (on)' : z.free ? ' (rests here)' : ''}</summary>
      <div class="stack">
        <label class="check">
          <input type="checkbox" checked={L.enabled} onChange={(e) => set((l) => { l.enabled = checked(e); })} />
          <span>Leash to this zone – outside it, the wearer's toy runs, stronger the farther away.</span>
        </label>
        {L.enabled && (
          <>
            <div class="grid2">
              <NumberField path={`zones.${i}.leash.startM`} label="Starts at" suffix="from the edge" distance="m" min={0} value={L.startM} onChange={(v) => set((l) => { l.startM = v ?? 0; })} />
              <NumberField path={`zones.${i}.leash.maxM`} label="Maximum from" distance="m" min={10} value={L.maxM} onChange={(v) => set((l) => { l.maxM = v ?? 2000; })} />
              <NumberField path={`zones.${i}.leash.intensity.min`} label="Intensity from" suffix="%" min={0} max={100} value={L.intensity.min} onChange={(v) => set((l) => { l.intensity.min = v ?? 0; })} />
              <NumberField path={`zones.${i}.leash.intensity.max`} label="to" suffix="%" min={0} max={100} value={L.intensity.max} onChange={(v) => set((l) => { l.intensity.max = v ?? 0; })} />
            </div>
            <div class="row">
              <ToyTargetFields value={L.target} onChange={(t) => set((l) => { l.target = t; })} />
              <label class="field">
                Pattern
                <select value={L.shape} onChange={(e) => set((l) => { l.shape = (e.target as HTMLSelectElement).value as Zone['leash']['shape']; })}>
                  {TOY_SHAPES.map((sh) => (
                    <option key={sh} value={sh}>{sh}</option>
                  ))}
                </select>
              </label>
            </div>
            <span class="small muted">Only at certain times (none = always):</span>
            <WindowsEditor value={L.windows} onChange={(w) => set((l) => { l.windows = w; })} addLabel="Add leash time window" />
            <p class="small muted" style={{ margin: 0 }}>
              With several leash zones the nearest counts. Time penalties for being away: use the actions above ("when leaving" – keep running until back).
            </p>
          </>
        )}
        <label class="check">
          <input type="checkbox" checked={z.free} onChange={(e) => edit((d) => { d.zones[i]!.free = checked(e); })} />
          <span>The leash rests while the wearer is in this zone (e.g. work).</span>
        </label>
      </div>
    </details>
  );
}
