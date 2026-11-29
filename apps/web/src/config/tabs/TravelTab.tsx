import { fmtMinutes, type LockationConfig, type TravelMode } from '@lockation/core';
import { ConsequenceEditor, NumberField, WindowsEditor } from '../editors.js';
import { checked, Section, type TabProps } from '../shared.js';

const MODES: { mode: TravelMode; title: string; on: string }[] = [
  { mode: 'foot', title: '🚶 On foot – walking, running', on: 'on foot' },
  { mode: 'vehicle', title: '🚗 Vehicle – bike, e-scooter, bus, tram, car, train …', on: 'by vehicle' },
];

/** F5 – travel: on foot / by vehicle, each with goals (counter), a required distance and (vehicle) "forbidden". */
export function TravelTab({ config, edit, commands }: TabProps) {
  const T = config.rules.travel;
  return (
    <Section
      title="Travel"
      enabled={T.enabled}
      onToggle={(v) =>
        edit((d) => {
          d.rules.travel.enabled = v;
          if (v) d.tracking.enabled = true; // only background locations can tell walking from a vehicle
        })
      }
      help="Lockation tells walking from a vehicle and counts only real movement: GPS noise, inaccurate locations and gaps without locations are ignored. Uses background tracking (switched on with this rule)."
    >
      {!config.tracking.enabled && <p class="small error" style={{ margin: 0 }}>Travel needs background tracking – switch it on in the 📡 Tracking tab.</p>}
      {MODES.map((m) => (
        <ModeCard key={m.mode} config={config} mode={m.mode} title={m.title} on={m.on} edit={edit} commands={commands} />
      ))}
      <details class="small">
        <summary>Advanced: detection</summary>
        <div class="grid2">
          <NumberField path="rules.travel.vehicleKmh" label="Vehicle above" suffix="km/h" min={8} max={60} value={T.vehicleKmh} hint="Faster than this = vehicle (bikes included). Very fast runners may count as vehicle." onChange={(v) => edit((d) => { d.rules.travel.vehicleKmh = v ?? 15; })} />
          <NumberField path="rules.travel.backOnFootMinutes" label="On foot again after" suffix="minutes slow" min={1} max={30} value={T.backOnFootMinutes} hint="Bus stops, traffic jams and stations stay “vehicle” until this long slow." onChange={(v) => edit((d) => { d.rules.travel.backOnFootMinutes = v ?? 3; })} />
        </div>
        <p class="muted" style={{ margin: 0 }}>
          A location counts once it is at least 50 m from the last counted point (more with poor accuracy); locations worse than ±50 m and stretches after 15 min without a location
          are not counted. A vehicle is confirmed after two fast locations in a row (200 m) – a single GPS jump never is.
        </p>
      </details>
    </Section>
  );
}

function ModeCard({ config, mode, title, on, edit, commands }: { config: LockationConfig; mode: TravelMode; title: string; on: string; edit: TabProps['edit']; commands: TabProps['commands'] }) {
  const R = config.rules.travel[mode];
  const set = (fn: (r: LockationConfig['rules']['travel']['foot']) => void) => edit((d) => fn(d.rules.travel[mode]));
  const p = `rules.travel.${mode}`;
  return (
    <div class="card stack" style={{ padding: '10px 12px' }} data-testid={`travel-${mode}`}>
      <h3 style={{ margin: 0 }}>{title}</h3>

      <label class="check">
        <input type="checkbox" checked={R.goals.enabled} onChange={(e) => set((r) => { r.goals.enabled = checked(e); })} />
        <span><strong>Goals</strong> – something happens every … km {on}</span>
      </label>
      {R.goals.enabled && (
        <div class="stack">
          <div class="grid2">
            <NumberField path={`${p}.goals.stepKm`} label="Every" suffix="km" min={0.1} step={0.1} value={R.goals.stepKm} hint="Leftover distance carries over. Time consequences are multiplied by the number of goals reached at once." onChange={(v) => set((r) => { r.goals.stepKm = v ?? 1; })} />
            <NumberField path={`${p}.goals.dailyCapKm`} label="At most per day" suffix="km, empty = no limit" optional min={0.1} step={0.1} value={R.goals.dailyCapKm} onChange={(v) => set((r) => { r.goals.dailyCapKm = v; })} />
          </div>
          <ConsequenceEditor label={`For every ${R.goals.stepKm} km ${on}`} value={R.goals.onStep} commands={commands} onChange={(v) => set((r) => { r.goals.onStep = v; })} />
        </div>
      )}

      <label class="check">
        <input type="checkbox" checked={R.required.enabled} onChange={(e) => set((r) => { r.required.enabled = checked(e); })} />
        <span><strong>Required distance</strong> – at least … km {on} per period</span>
      </label>
      {R.required.enabled && (
        <div class="stack">
          <div class="grid2">
            <NumberField path={`${p}.required.km`} label="At least" suffix="km" min={0.1} step={0.1} value={R.required.km} onChange={(v) => set((r) => { r.required.km = v ?? 5; })} />
            <NumberField path={`${p}.required.everyDays`} label="Period" suffix={R.required.everyDays === 1 ? 'day (24 h from the lock start)' : 'days'} min={1} max={365} value={R.required.everyDays} onChange={(v) => set((r) => { r.required.everyDays = v ?? 1; })} />
            <label class="field">
              Repeat
              <select value={R.required.repeat ? 'repeat' : 'once'} onChange={(e) => set((r) => { r.required.repeat = (e.target as HTMLSelectElement).value === 'repeat'; })}>
                <option value="repeat">every period</option>
                <option value="once">only once – within the first period</option>
              </select>
            </label>
          </div>
          <label class="check">
            <input type="checkbox" checked={R.required.perMissingKm} onChange={(e) => set((r) => { r.required.perMissingKm = checked(e); })} />
            Time consequences per missing km (e.g. 1.3 km missing → 2×)
          </label>
          <ConsequenceEditor label={`When less than ${R.required.km} km ${on}`} value={R.required.onMissed} commands={commands} onChange={(v) => set((r) => { r.required.onMissed = v; })} />
        </div>
      )}

      {/* "Forbidden" is built for both modes; offered for vehicles only (on foot: no good use yet). */}
      {mode === 'vehicle' && (
        <>
          <label class="check">
            <input type="checkbox" checked={R.forbidden.enabled} onChange={(e) => set((r) => { r.forbidden.enabled = checked(e); })} />
            <span><strong>Forbidden</strong> – travelling by vehicle is punished</span>
          </label>
          {R.forbidden.enabled && (
            <div class="stack">
              <div class="grid2">
                <NumberField path={`${p}.forbidden.graceMinutes`} label="Warning first, penalty after" suffix="minutes, 0 = at once" min={0} max={60} value={R.forbidden.graceMinutes} hint="The wearer gets a push and can get off – also against a misdetection." onChange={(v) => set((r) => { r.forbidden.graceMinutes = v ?? 0; })} />
                <NumberField path={`${p}.forbidden.repeatEveryMinutes`} label="Again every" suffix="minutes while it lasts" min={5} max={1440} value={R.forbidden.repeatEveryMinutes} hint={`≈ ${fmtMinutes(R.forbidden.repeatEveryMinutes)}`} onChange={(v) => set((r) => { r.forbidden.repeatEveryMinutes = v ?? 15; })} />
                <NumberField path={`${p}.forbidden.allowanceKmPerDay`} label="Allowed per day" suffix="km, empty = none" optional min={0.1} step={0.1} value={R.forbidden.allowanceKmPerDay} onChange={(v) => set((r) => { r.forbidden.allowanceKmPerDay = v; })} />
              </div>
              <span class="small">Allowed at these times (e.g. the commute) – none = never allowed:</span>
              <WindowsEditor value={R.forbidden.allowedWindows} onChange={(v) => set((r) => { r.forbidden.allowedWindows = v; })} addLabel="Add allowed time" />
              <ConsequenceEditor label="Penalty while travelling by vehicle" repeating="penalty" value={R.forbidden.onDetected} commands={commands} onChange={(v) => set((r) => { r.forbidden.onDetected = v; })} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
