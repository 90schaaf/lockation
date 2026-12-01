import type { LockationConfig } from '@lockation/core';
import { ConsequenceEditor, LimitField, NumberField } from '../editors.js';
import { checked, Section, type Edit, type TabProps } from '../shared.js';
import { ToyTargetFields } from '../ToyTargetFields.js';

/** F27 – toy control via XToys: on / off and the optional emergency-stop punishment. Toy actions are 🎮 consequences everywhere. */
export function ToysTab({ config, edit, commands }: TabProps) {
  const T = config.rules.toy;
  return (
    <Section
      title="Toy control (XToys)"
      enabled={T.enabled}
      onToggle={(v) =>
        edit((d) => {
          d.rules.toy.enabled = v;
          if (!v) d.rules.mission.guideByToy = false; // no toy control – no toy guide for missions
        })
      }
      help="The wearer connects their toys through XToys. Your rules then control them: add a 🎮 Toy consequence anywhere (forbidden zones, missed check-ins, surprise zones, missions, …). Nobody controls the toys by hand."
    >
      {T.wearerNeverDrives ? (
        <label class="check small" data-testid="toy-never-drives">
          <input type="checkbox" checked data-testid="toy-never-drives-check" onChange={(e) => edit((d) => { d.rules.toy.wearerNeverDrives = checked(e); })} />
          ✅ Confirmed: the wearer never drives a car or rides a bike while toys are connected.
        </label>
      ) : (
        <div class="card stack notice" data-testid="toy-never-drives">
          <h3 style={{ margin: 0 }}>⚠️ Before you use toys</h3>
          <label class="check" style={{ alignItems: 'flex-start' }}>
            <input type="checkbox" checked={false} data-testid="toy-never-drives-check" onChange={(e) => edit((d) => { d.rules.toy.wearerNeverDrives = checked(e); })} />
            <span>
              <strong>The wearer never drives a car or rides a bike while toys are connected.</strong> Toys – punishments, teasing, leash, hot / cold – then also
              run while the wearer travels as a passenger (bus, train, car).
            </span>
          </label>
          <p class="small muted" style={{ margin: 0 }}>Confirm this to save with toy control on.</p>
        </div>
      )}
      <ul class="small" style={{ margin: 0, paddingLeft: '18px' }}>
        <li>
          Toy actions target a <strong>body part</strong> (or all toys), optionally a toy type and channel: play a pattern, change the intensity (e.g. +10 % at every
          penalty), ⚡ shock (e-stim) or stop.
        </li>
        <li>The wearer sets the limits (maximum intensity per toy) in XToys – Lockation sends up to 100 % and as long as the rule says. You see the connected toys on the main page.</li>
        <li>Without connected toys, toy actions are skipped and logged.</li>
        <li>
          The wearer can always use the <strong>emergency stop</strong> (stop and disconnect the toys). Optionally, it costs something (leave empty for no consequence):
        </li>
      </ul>
      <ConsequenceEditor label="Emergency stop" value={T.onEmergencyStop} commands={commands} onChange={(v) => edit((d) => { d.rules.toy.onEmergencyStop = v; })} />
      <p class="small muted" style={{ margin: 0 }}>
        A <strong>▶ Play</strong> action can <strong>keep running</strong> until the situation ends – e.g. until the wearer leaves the zone (entering), is back in the zone
        (leaving), is released (surprise hold), or for a number of minutes. Intensity changes on it stick, so "+10 % at every penalty" gets stronger over time. It ends
        by itself within 5 minutes if Lockation loses contact.
      </p>
      <TeaseSettings config={config} edit={edit} />
      <p class="small muted" style={{ margin: 0 }}>
        Wearers can set up and try their toys on the <a href="toys.html" target="_blank" rel="noopener">toy test page</a> before the lock.
      </p>
    </Section>
  );
}

/** F30 – random teasing sessions. */
function TeaseSettings({ config, edit }: { config: LockationConfig; edit: Edit }) {
  const T = config.rules.toy.tease;
  const set = (fn: (t: LockationConfig['rules']['toy']['tease']) => void) => edit((d) => fn(d.rules.toy.tease));
  return (
    <div class="stack" data-testid="tease-settings">
      <label class="check">
        <input type="checkbox" checked={T.enabled} onChange={(e) => set((t) => { t.enabled = checked(e); })} />
        <span>
          <strong>😈 Random teasing</strong> – at random times a toy session starts by itself (not inside the zones you exclude, not while a toy punishment runs – punishments come first). Only the emergency stop ends it early.
        </span>
      </label>
      {T.enabled && (
        <>
          <div class="grid2">
            <LimitField kind="count" label="At least" optional min={1} max={500} value={T.atLeast} path="rules.toy.tease.atLeast" onChange={(v) => set((t) => { t.atLeast = v; })} />
            <LimitField kind="count" label="At most" optional min={1} max={500} value={T.atMost} path="rules.toy.tease.atMost" onChange={(v) => set((t) => { t.atMost = v; })} />
          </div>
          <p class="small muted" style={{ margin: 0 }}>Sessions come at random times within the active hours – at least / at most this many (empty = no limit).</p>
          <div class="row nowrap">
            <span class="small">Active hours</span>
            <input type="time" aria-label="active from" value={T.activeHours.start} onInput={(e) => set((t) => { t.activeHours.start = (e.target as HTMLInputElement).value; })} />
            –
            <input type="time" aria-label="active until" value={T.activeHours.end} onInput={(e) => set((t) => { t.activeHours.end = (e.target as HTMLInputElement).value; })} />
          </div>
          <div class="row">
            <NumberField label="Shortest session" duration="min" min={1} max={120} value={T.minMinutes} path="rules.toy.tease.minMinutes" onChange={(v) => set((t) => { t.minMinutes = v ?? 5; })} />
            <NumberField label="Longest session" duration="min" min={1} max={120} value={T.maxMinutes} path="rules.toy.tease.maxMinutes" onChange={(v) => set((t) => { t.maxMinutes = v ?? 15; })} />
          </div>
          <div class="row">
            <NumberField label="Intensity from" suffix="%" min={0} max={100} value={T.intensity.min} path="rules.toy.tease.intensity.min" onChange={(v) => set((t) => { t.intensity.min = v ?? 0; })} />
            <NumberField label="to" suffix="%" min={0} max={100} value={T.intensity.max} path="rules.toy.tease.intensity.max" onChange={(v) => set((t) => { t.intensity.max = v ?? 0; })} />
          </div>
          <div class="row">
            <label class="field">
              Style
              <select value={T.style} onChange={(e) => set((t) => { t.style = (e.target as HTMLSelectElement).value as typeof T.style; })}>
                <option value="random">Random – patterns change every minute</option>
                <option value="build">Build – rises to the maximum</option>
                <option value="denial">Denial – rises, then stops abruptly before the end</option>
              </select>
            </label>
            <ToyTargetFields value={T.target} onChange={(v) => set((t) => { t.target = v; })} />
          </div>
          <NumberField label="Warn the wearer before" suffix="0 = surprise" duration="min" min={0} max={60} value={T.warnMinutes} path="rules.toy.tease.warnMinutes" onChange={(v) => set((t) => { t.warnMinutes = v ?? 0; })} />
          {config.zones.length > 0 && (
            <div class="stack">
              <span class="small">Never while the wearer is in:</span>
              <div class="row">
                {config.zones.map((z) => (
                  <label key={z.id} class="check">
                    <input
                      type="checkbox"
                      checked={T.excludeZoneIds.includes(z.id)}
                      onChange={(e) => set((t) => { t.excludeZoneIds = checked(e) ? [...t.excludeZoneIds, z.id] : t.excludeZoneIds.filter((id) => id !== z.id); })}
                    />
                    {z.name}
                  </label>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
