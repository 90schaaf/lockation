import { ConsequenceEditor, NumberField } from '../editors.js';
import { checked, Section, type TabProps } from '../shared.js';
import { ToyGuideEditor } from '../ToyTargetFields.js';

/** F35 – the key hunt: the key must be found before unlocking. */
export function KeyHuntTab({ config, edit, commands }: TabProps) {
  const K = config.keyHunt;
  const set = (fn: (k: typeof K) => void) => edit((d) => fn(d.keyHunt));
  const sel = (e: Event) => (e.target as HTMLSelectElement).value;
  const zones = config.zones.filter((z) => !z.roles.includes('forbidden'));
  return (
    <Section
      title="Key hunt"
      enabled={K.enabled}
      onToggle={(v) => set((k) => { k.enabled = v; })}
      help="The lock ends with an adventure: unlocking is blocked until the wearer has found the key – a place that appears when the hunt starts. Especially for self-locks."
    >
      <h3>Start</h3>
      <div class="grid2">
        <label class="field">
          The hunt starts
          <select value={K.start.mode} onChange={(e) => set((k) => { k.start.mode = sel(e) as typeof K.start.mode; })}>
            <option value="timerEnd">When the lock's timer runs out</option>
            <option value="after">After a number of hours</option>
            <option value="at">At a fixed time</option>
            <option value="random">At a random time in a window</option>
            <option value="keyholder">When the keyholder starts it (self-lock: at the timer end)</option>
          </select>
        </label>
        {K.start.mode === 'after' && <NumberField path="keyHunt.start.afterHours" label="After" suffix="of lock time" duration="h" min={0} value={K.start.afterHours ?? 24} onChange={(v) => set((k) => { k.start.afterHours = v; })} />}
        {K.start.mode === 'at' && (
          <label class="field">
            At
            <input type="datetime-local" value={K.start.at ? K.start.at.slice(0, 16) : ''} onInput={(e) => set((k) => { const v = (e.target as HTMLInputElement).value; k.start.at = v ? new Date(v).toISOString() : undefined; })} />
          </label>
        )}
        {K.start.mode === 'random' && (
          <>
            <NumberField path="keyHunt.start.randomFromHours" label="Between" suffix="after the start" duration="h" min={0} value={K.start.randomFromHours ?? 12} onChange={(v) => set((k) => { k.start.randomFromHours = v; })} />
            <NumberField path="keyHunt.start.randomToHours" label="and" duration="h" min={0} value={K.start.randomToHours ?? 48} onChange={(v) => set((k) => { k.start.randomToHours = v; })} />
          </>
        )}
      </div>
      <div class="row nowrap">
        <span class="small">Never at night:</span>
        <input type="time" aria-label="night from" value={K.night.start} onInput={(e) => set((k) => { k.night.start = (e.target as HTMLInputElement).value; })} />
        –
        <input type="time" aria-label="night until" value={K.night.end} onInput={(e) => set((k) => { k.night.end = (e.target as HTMLInputElement).value; })} />
      </div>
      <h3>Where the key is</h3>
      <div class="grid2">
        <label class="field">
          Target
          <select value={K.target.source} onChange={(e) => set((k) => { k.target.source = sel(e) as typeof K.target.source; })}>
            <option value="random">A random point (snapped to a map place when there is one)</option>
            <option value="zones">One of the zones</option>
            <option value="mapPlaces" disabled={!config.rules.mission.mapPlaces.places.length}>A map place (🎯 Missions → Geo dares)</option>
          </select>
        </label>
        {K.target.source !== 'zones' && (
          <>
            <NumberField path="keyHunt.target.minKm" label="At least" suffix="away" distance="km" min={0} max={50} value={K.target.minKm} onChange={(v) => set((k) => { k.target.minKm = v ?? 0; })} />
            <NumberField path="keyHunt.target.maxKm" label="At most" suffix="away" distance="km" min={0.2} max={50} value={K.target.maxKm} onChange={(v) => set((k) => { k.target.maxKm = v ?? 3; })} />
            <label class="field">
              From
              <select value={K.target.from} onChange={(e) => set((k) => { k.target.from = sel(e) as typeof K.target.from; })}>
                <option value="home">Home</option>
                <option value="position">Where the wearer is at the start</option>
              </select>
            </label>
            {K.target.from === 'home' && zones.length > 0 && (
              <label class="field">
                Home
                <select value={K.target.homeZoneId ?? zones[0]!.id} onChange={(e) => set((k) => { k.target.homeZoneId = sel(e); })}>
                  {zones.map((z) => (
                    <option key={z.id} value={z.id}>{z.name}</option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
      </div>
      {K.target.source === 'zones' && (
        <div class="stack">
          {zones.map((z) => (
            <label key={z.id} class="check">
              <input
                type="checkbox"
                checked={!K.target.zoneIds.length || K.target.zoneIds.includes(z.id)}
                onChange={(e) =>
                  set((k) => {
                    const cur = new Set(k.target.zoneIds.length ? k.target.zoneIds : zones.map((x) => x.id));
                    if (checked(e)) cur.add(z.id);
                    else cur.delete(z.id);
                    k.target.zoneIds = zones.every((x) => cur.has(x.id)) ? [] : zones.filter((x) => cur.has(x.id)).map((x) => x.id);
                  })
                }
              />
              {z.name}
            </label>
          ))}
        </div>
      )}
      <h3>How the wearer finds it</h3>
      <label class="field">
        Reveal
        <select value={K.reveal} onChange={(e) => set((k) => { k.reveal = sel(e) as typeof K.reveal; })}>
          <option value="circle">A circle on the map that shrinks over time</option>
          <option value="distance">The distance (after each location)</option>
          <option value="direction">The direction and rough distance</option>
          <option value="hints">Hints (the place's name, rough distance)</option>
          <option value="toy" disabled={!config.rules.toy.enabled}>🎮 The toy – hot / cold{config.rules.toy.enabled ? '' : ' (turn on toy control)'}</option>
        </select>
      </label>
      {K.reveal === 'circle' && (
        <div class="grid2">
          <NumberField path="keyHunt.circle.startM" label="Circle at the start" suffix="radius" distance="m" min={100} value={K.circle.startM} onChange={(v) => set((k) => { k.circle.startM = v ?? 2000; })} />
          <NumberField path="keyHunt.circle.endM" label="Smallest circle" suffix="radius" distance="m" min={20} value={K.circle.endM} onChange={(v) => set((k) => { k.circle.endM = v ?? 150; })} />
          <NumberField path="keyHunt.circle.shrinkMinutes" label="Shrinks within" duration="min" min={5} value={K.circle.shrinkMinutes} onChange={(v) => set((k) => { k.circle.shrinkMinutes = v ?? 60; })} />
        </div>
      )}
      {K.reveal === 'toy' && <ToyGuideEditor path="keyHunt.toyGuide" value={K.toyGuide} onChange={(g) => set((k) => { k.toyGuide = g; })} />}
      <NumberField path="keyHunt.radiusM" label="Found within" suffix="of the key" distance="m" min={20} max={300} value={K.radiusM} onChange={(v) => set((k) => { k.radiusM = v ?? 50; })} />
      <label class="check">
        <input type="checkbox" checked={K.picture} onChange={(e) => set((k) => { k.picture = checked(e); })} />
        Ask for a verification picture when the key is found
      </label>
      <h3>Time limit and fairness</h3>
      <NumberField path="keyHunt.timeLimitMinutes" label="Time limit" suffix="empty = none" duration="min" optional min={10} max={1440} value={K.timeLimitMinutes} onChange={(v) => set((k) => { k.timeLimitMinutes = v; })} />
      {K.timeLimitMinutes && (
        <label class="check">
          <input type="checkbox" checked={K.newTargetOnFail} onChange={(e) => set((k) => { k.newTargetOnFail = checked(e); })} />
          When the time is up, the key moves to a new place (with a new time limit)
        </label>
      )}
      <label class="check">
        <input type="checkbox" checked={K.wearerCanGiveUp} data-testid="keyhunt-can-give-up" onChange={(e) => set((k) => { k.wearerCanGiveUp = checked(e); })} />
        The wearer may give up the hunt (counts as failed)
      </label>
      {(K.timeLimitMinutes || K.wearerCanGiveUp) && (
        <ConsequenceEditor
          label={K.timeLimitMinutes && K.wearerCanGiveUp ? 'Not found in time / given up' : K.timeLimitMinutes ? 'Not found in time' : 'Given up'}
          value={K.onFail}
          commands={commands}
          onChange={(v) => set((k) => { k.onFail = v; })}
        />
      )}
      <label class="check">
        <input type="checkbox" checked={K.reroll.allowed} onChange={(e) => set((k) => { k.reroll.allowed = checked(e); })} />
        The wearer can say "can't reach it" and the key moves – at this cost:
      </label>
      {K.reroll.allowed && <ConsequenceEditor label="Cost of moving the key" value={K.reroll.cost} commands={commands} onChange={(v) => set((k) => { k.reroll.cost = v; })} />}
      <p class="small muted" style={{ margin: 0 }}>
        Unlocking stays blocked from the lock start until the key is found (also when Chaster's timer has run out) – or until the wearer gives up. Keep the maximum distance and the night window
        realistic – the wearer has to get there safely.
      </p>
    </Section>
  );
}
