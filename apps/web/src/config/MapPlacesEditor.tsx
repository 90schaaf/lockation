import type { LockationConfig } from '@lockation/core';
import { useState } from 'preact/hooks';
import { loadMapPlaces, PLACE_CATEGORIES, type PlaceCategory } from '../lib/map-places.js';
import { NumberField } from './editors.js';
import { checked, type Edit } from './shared.js';

/** F34 – geo dares: load public places from OpenStreetMap once (around a zone the keyholder picks). */
export function MapPlacesEditor({ config, edit }: { config: LockationConfig; edit: Edit }) {
  const P = config.rules.mission.mapPlaces;
  const set = (fn: (p: LockationConfig['rules']['mission']['mapPlaces']) => void) => edit((d) => fn(d.rules.mission.mapPlaces));
  const [centreId, setCentreId] = useState(config.zones[0]?.id ?? '');
  const [radiusKm, setRadiusKm] = useState(P.area?.radiusKm ?? 3);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const centre = config.zones.find((z) => z.id === centreId) ?? config.zones[0];
  const load = async () => {
    if (!centre) return;
    setBusy(true);
    setMsg('');
    try {
      const area = { lat: centre.lat, lng: centre.lng, radiusKm };
      const places = await loadMapPlaces(area, P.categories, {
        onRetry: (i) => setMsg(`OpenStreetMap is busy – trying again in ${Math.round(i.waitMs / 1000)} s${i.servers > 1 ? ` (server ${i.server} of ${i.servers})` : ''}…`),
      });
      set((p) => {
        p.area = area;
        p.places = places;
      });
      setMsg(places.length ? `${places.length} places loaded.` : 'No places found – try more categories or a larger area.');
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
          <strong>🗺️ Geo dares</strong> – missions may also go to public places from OpenStreetMap (parks, cafés, viewpoints, …). Schools, kindergartens,
          childcare and playgrounds are never offered.
        </span>
      </label>
      {P.enabled && (
        <>
          <div class="row">
            {(Object.keys(PLACE_CATEGORIES) as PlaceCategory[]).map((c) => (
              <label key={c} class="check">
                <input type="checkbox" checked={P.categories.includes(c)} onChange={(e) => set((p) => { p.categories = checked(e) ? [...p.categories, c] : p.categories.filter((x) => x !== c); })} />
                {PLACE_CATEGORIES[c].label}
              </label>
            ))}
          </div>
          {config.zones.length === 0 ? (
            <p class="small muted">Add a zone first – the places are searched around it.</p>
          ) : (
            <div class="row">
              <label class="field">
                Around
                <select value={centre?.id} onChange={(e) => setCentreId((e.target as HTMLSelectElement).value)}>
                  {config.zones.map((z) => (
                    <option key={z.id} value={z.id}>{z.name}</option>
                  ))}
                </select>
              </label>
              <NumberField label="Radius" distance="km" min={0.5} max={20} step={0.5} value={radiusKm} onChange={(v) => setRadiusKm(v ?? 3)} />
              <button disabled={busy || !P.categories.length} data-testid="map-places-load" onClick={load}>
                {busy ? 'Loading …' : P.places.length ? '↻ Load again' : '⬇ Load places'}
              </button>
            </div>
          )}
          {msg && <p class="small" style={{ margin: 0 }}>{msg}</p>}
          <p class="small muted" style={{ margin: 0 }}>
            Loaded once from OpenStreetMap (only the zone's position is sent). The list is stored with the settings; nothing is looked up during the lock.
          </p>
          {P.places.length > 0 && (
            <details>
              <summary class="small">{P.places.length} places</summary>
              <ul class="small" style={{ margin: 0, paddingLeft: '18px' }}>
                {P.places.map((pl) => (
                  <li key={pl.id}>
                    {pl.name} <span class="muted">({PLACE_CATEGORIES[pl.category as PlaceCategory]?.label ?? pl.category})</span>{' '}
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
