/** F28 – shared places on the config page: syncing edits into the library, sharing / unsharing, the library list. */
import { MAX_SHARED_PLACES, resolvePlaces, type LockationConfig, type Place } from '@lockation/core';
import { newId, val, type Edit, type ScenarioEditing } from './shared.js';

type Placed = { id: string; name: string; lat: number; lng: number; radiusM: number; matchMode?: string; reachabilityAck?: unknown; shared?: boolean };
const geo = (x: Placed) => JSON.stringify([x.name, x.lat, x.lng, x.radiusM, x.matchMode ?? null, x.reachabilityAck ?? null]);

/**
 * After an edit: changes of a shared zone / checkpoint (name, position, radius, matching, reachability) go to the
 * library – so they apply in every scenario – then everything is resolved against the library again.
 */
export function syncShared(before: LockationConfig, after: LockationConfig): LockationConfig {
  const prev = new Map([...before.zones, ...before.rules.hunt.checkpoints].map((x) => [x.id, geo(x)]));
  for (const x of [...after.zones, ...after.rules.hunt.checkpoints] as Placed[]) {
    if (!x.shared) continue;
    const p = after.places.find((q) => q.id === x.id);
    if (!p || prev.get(x.id) === geo(x)) continue;
    p.name = x.name;
    p.lat = x.lat;
    p.lng = x.lng;
    p.radiusM = x.radiusM;
    if (x.matchMode) p.matchMode = x.matchMode as Place['matchMode'];
    else delete p.matchMode;
    if (x.reachabilityAck) p.reachabilityAck = x.reachabilityAck as Place['reachabilityAck'];
    else delete p.reachabilityAck;
  }
  return resolvePlaces(after);
}

/** Make a zone (or checkpoint) of the shown rule set a shared place. A taken id gets a new one (references follow). */
export function sharePlace(d: LockationConfig, kind: 'zone' | 'checkpoint', index: number) {
  const x = (kind === 'zone' ? d.zones[index] : d.rules.hunt.checkpoints[index]) as Placed | undefined;
  if (!x || x.shared || d.places.length >= MAX_SHARED_PLACES) return;
  if (d.places.some((p) => p.id === x.id)) {
    const old = x.id;
    x.id = newId('p');
    d.rules.mission.zoneIds = d.rules.mission.zoneIds.map((z) => (z === old ? x.id : z));
  }
  d.places.push({ id: x.id, name: x.name, lat: x.lat, lng: x.lng, radiusM: x.radiusM, ...(x.matchMode ? { matchMode: x.matchMode as Place['matchMode'] } : {}), ...(x.reachabilityAck ? { reachabilityAck: x.reachabilityAck as Place['reachabilityAck'] } : {}) });
  x.shared = true;
}

/** Ids of the places the shown rule set uses (zones and checkpoints). */
export const usedIds = (c: LockationConfig) => new Set([...c.zones.map((z) => z.id), ...c.rules.hunt.checkpoints.map((x) => x.id)]);

/** "🔗 shared – used in Base, Gym day" with "Make it own" (only on the config page with scenarios). */
export function SharedNote({ id, sc, onUnshare }: { id: string; sc: ScenarioEditing; onUnshare: () => void }) {
  const used = sc.usedIn(id);
  return (
    <span class="small muted full" data-testid="shared-note">
      🔗 Shared place – used in {used.length ? used.join(', ') : 'nothing else'}. Moving, resizing or renaming it changes it everywhere.{' '}
      <button class="link" onClick={(e) => { e.stopPropagation(); onUnshare(); }}>Make it own</button>
    </span>
  );
}

/** Picker: add a place from the library to the shown rule set. */
export function AddShared({ config, label, onAdd }: { config: LockationConfig; label: string; onAdd: (p: Place) => void }) {
  const used = usedIds(config);
  const free = config.places.filter((p) => !used.has(p.id));
  if (!free.length) return null;
  return (
    <label class="row nowrap small" data-testid="add-shared">
      🔗
      <select
        class="grow"
        value=""
        onChange={(e) => {
          const p = free.find((x) => x.id === (e.target as HTMLSelectElement).value);
          if (p) onAdd(p);
        }}
      >
        <option value="">{label}</option>
        {free.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
    </label>
  );
}

/** The library: every shared place, where it is used, rename, delete (removes it everywhere). */
export function SharedPlaces({ config, edit, sc }: { config: LockationConfig; edit: Edit; sc: ScenarioEditing }) {
  if (!config.places.length) return null;
  return (
    <details class="card stack" style={{ padding: '10px 12px' }} data-testid="shared-places">
      <summary>
        <strong>🔗 Shared places</strong> ({config.places.length} / {MAX_SHARED_PLACES})
      </summary>
      <p class="small muted" style={{ margin: 0 }}>Places used by several scenarios. What a place does (required, forbidden, …) is set per scenario.</p>
      <ul class="plain">
        {config.places.map((p, j) => {
          const used = sc.usedIn(p.id);
          return (
            <li key={p.id} class="row nowrap">
              <input class="grow" value={p.name} maxLength={60} aria-label="place name" onInput={(e) => edit((d) => { d.places[j]!.name = val(e) || d.places[j]!.name; })} />
              <span class="small muted">{used.length ? used.join(', ') : 'not used'}</span>
              <button class="link danger" aria-label="delete place" onClick={() => confirm(used.length ? `Delete "${p.name}"? It is removed from ${used.join(', ')}.` : `Delete "${p.name}"?`) && sc.removePlace(p.id)}>✕</button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
