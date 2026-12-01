import type { LockationConfig } from '@lockation/core';
import { useState } from 'preact/hooks';
import { loadMapPlaces, MAX_MAP_PLACES, PLACE_CATEGORIES, searchPlaces, type MapPlace, type PlaceCategory } from '../lib/map-places.js';
import { NumberField } from './editors.js';
import { checked, newId, type Edit, type TabProps } from './shared.js';

const categoryLabel = (c: string) => (c === 'custom' ? '📍 own place' : (PLACE_CATEGORIES[c as PlaceCategory]?.label ?? c));

/**
 * F34 – geo dares: the places a dare / mission can go to. Three ways to get them: tap the map, search by name or word
 * (Photon), or load whole categories from OpenStreetMap (Overpass – can be slow when the public server is busy).
 */
export function MapPlacesEditor({ config, edit, placePick }: { config: LockationConfig; edit: Edit; placePick?: TabProps['placePick'] }) {
  const P = config.rules.mission.mapPlaces;
  const set = (fn: (p: LockationConfig['rules']['mission']['mapPlaces']) => void) => edit((d) => fn(d.rules.mission.mapPlaces));
  const [centreId, setCentreId] = useState(config.zones[0]?.id ?? '');
  const [radiusKm, setRadiusKm] = useState(P.area?.radiusKm ?? 3);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<MapPlace[]>([]);
  const centre = config.zones.find((z) => z.id === centreId) ?? config.zones[0];
  const area = centre ? { lat: centre.lat, lng: centre.lng, radiusKm } : undefined;
  const full = P.places.length >= MAX_MAP_PLACES;
  const add = (list: MapPlace[]) =>
    set((p) => {
      const have = new Set(p.places.map((x) => x.id));
      p.places = [...p.places, ...list.filter((x) => !have.has(x.id))].slice(0, MAX_MAP_PLACES);
      if (area) p.area = area;
    });

  const load = async () => {
    if (!area) return;
    setBusy(true);
    setMsg('');
    try {
      const places = await loadMapPlaces(area, P.categories, {
        onRetry: (i) => setMsg(`OpenStreetMap is busy – trying again in ${Math.round(i.waitMs / 1000)} s${i.servers > 1 ? ` (server ${i.server} of ${i.servers})` : ''}…`),
      });
      add(places);
      setMsg(places.length ? `${places.length} places loaded.` : 'No places found – try more categories or a larger area.');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const search = async () => {
    if (!area || !query.trim()) return;
    setBusy(true);
    setMsg('');
    try {
      const r = await searchPlaces(query.trim(), area);
      setFound(r);
      if (!r.length) setMsg(`Nothing called "${query.trim()}" found within ${radiusKm} km – try another word.`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="stack" data-testid="map-places">
      <label class="check">
        <input type="checkbox" checked={P.enabled} onChange={(e) => set((p) => { p.enabled = checked(e); })} />
        <span>
          <strong>🗺️ Geo dares</strong> – missions may also go to places you pick (parks, cafés, viewpoints, …). Schools, kindergartens, childcare and
          playgrounds are never offered by the search.
        </span>
      </label>
      {P.enabled && (
        <>
          <h3 style={{ margin: 0 }}>Add places</h3>
          <div class="row">
            <button data-testid="map-places-pick" disabled={full} onClick={() => placePick?.set(true)}>
              📍 Tap the map above to add places
            </button>
            <span class="small muted">Each tap (or an address found above the map) adds a place – exactly where you want, always works.</span>
          </div>
          {config.zones.length === 0 ? (
            <p class="small muted" style={{ margin: 0 }}>Add a zone first to search around it.</p>
          ) : (
            <>
              <div class="row">
                <label class="field">
                  Search around
                  <select value={centre?.id} onChange={(e) => setCentreId((e.target as HTMLSelectElement).value)}>
                    {config.zones.map((z) => (
                      <option key={z.id} value={z.id}>{z.name}</option>
                    ))}
                  </select>
                </label>
                <NumberField label="within" distance="km" min={0.5} max={20} value={radiusKm} onChange={(v) => setRadiusKm(v ?? 3)} />
              </div>
              <form
                class="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void search();
                }}
              >
                <input class="grow" value={query} placeholder="Search by name or word – café, museum, Belvoirpark …" aria-label="search places" data-testid="map-places-query" onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
                <button type="submit" disabled={busy || !query.trim()} data-testid="map-places-search">
                  🔎 Search
                </button>
              </form>
              {found.length > 0 && (
                <div class="stack" data-testid="map-places-found">
                  <div class="row">
                    <span class="small">{found.length} found</span>
                    <button class="small" disabled={full} onClick={() => { add(found); setFound([]); }}>
                      ＋ Add all
                    </button>
                    <button class="link small" onClick={() => setFound([])}>close</button>
                  </div>
                  <ul class="plain small" style={{ margin: 0 }}>
                    {found.map((f) => (
                      <li key={f.id} class="row nowrap">
                        <span class="grow">
                          {f.name} <span class="muted">({categoryLabel(f.category)})</span>
                        </span>
                        <button class="small" disabled={full || P.places.some((x) => x.id === f.id)} onClick={() => add([f])}>
                          {P.places.some((x) => x.id === f.id) ? '✓' : '＋ Add'}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <details>
                <summary class="small">Load whole categories from OpenStreetMap (can be slow)</summary>
                <div class="stack">
                  <div class="row">
                    {(Object.keys(PLACE_CATEGORIES) as PlaceCategory[]).map((c) => (
                      <label key={c} class="check">
                        <input type="checkbox" checked={P.categories.includes(c)} onChange={(e) => set((p) => { p.categories = checked(e) ? [...p.categories, c] : p.categories.filter((x) => x !== c); })} />
                        {PLACE_CATEGORIES[c].label}
                      </label>
                    ))}
                  </div>
                  <button disabled={busy || !P.categories.length || full} data-testid="map-places-load" onClick={load}>
                    {busy ? 'Loading …' : '⬇ Load places'}
                  </button>
                </div>
              </details>
            </>
          )}
          {msg && <p class="small" style={{ margin: 0 }}>{msg}</p>}
          <p class="small muted" style={{ margin: 0 }}>
            Searches send only the chosen zone's position and your search word. The places are stored with the settings; nothing is looked up during the lock.
          </p>
          {P.places.length > 0 && (
            <details open={P.places.length <= 12}>
              <summary class="small">
                {P.places.length} place{P.places.length === 1 ? '' : 's'}
                {full ? ` (the maximum of ${MAX_MAP_PLACES})` : ''}
              </summary>
              <ul class="plain small stack" style={{ margin: 0 }} data-testid="map-places-list">
                {P.places.map((pl, i) => (
                  <li key={pl.id} class="row nowrap">
                    <input
                      class="grow"
                      value={pl.name}
                      maxLength={80}
                      aria-label="place name"
                      onInput={(e) => set((p) => { p.places[i]!.name = (e.target as HTMLInputElement).value || pl.name; })}
                    />
                    <span class="muted">{categoryLabel(pl.category)}</span>
                    <button class="link danger" aria-label={`remove ${pl.name}`} onClick={() => set((p) => { p.places = p.places.filter((x) => x.id !== pl.id); })}>
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div class="grid2">
            <NumberField path="rules.mission.mapPlaces.chancePercent" label="Share of random missions" suffix="%" min={0} max={100} value={P.chancePercent} onChange={(v) => set((p) => { p.chancePercent = v ?? 50; })} />
            <NumberField path="rules.mission.mapPlaces.radiusM" label="Arrival radius" distance="m" min={20} max={300} value={P.radiusM} onChange={(v) => set((p) => { p.radiusM = v ?? 60; })} />
            <NumberField path="rules.mission.mapPlaces.stayMinutes" label="Stay there" suffix="0 = arriving is enough" duration="min" min={0} max={120} value={P.stayMinutes} onChange={(v) => set((p) => { p.stayMinutes = v ?? 0; })} />
          </div>
          <label class="check">
            <input type="checkbox" checked={P.verificationPicture} onChange={(e) => set((p) => { p.verificationPicture = checked(e); })} />
            Ask for a verification picture on arrival
          </label>
          <p class="small muted" style={{ margin: 0 }}>
            Also as a consequence anywhere: 🎯 Dare. A toy pulse at the place: add it to "Arrived in time". Opening hours are not checked – the mission's active hours
            cover it.
          </p>
        </>
      )}
    </div>
  );
}

/** A place added by tapping the map / from the address search. */
export function ownPlace(p: { lat: number; lng: number }, name: string | undefined, n: number): MapPlace {
  return { id: newId('own'), name: (name ?? `Place ${n}`).slice(0, 80), lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6, category: 'custom' };
}
