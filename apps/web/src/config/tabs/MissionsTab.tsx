import { fmtMinutes, missionTargets } from '@lockation/core';
import { ConsequenceEditor, LimitField, NumberField } from '../editors.js';
import { checked, Section, type TabProps } from '../shared.js';
import { ToyGuideEditor } from '../ToyTargetFields.js';
import { MapPlacesEditor } from '../MapPlacesEditor.js';

/** Mission goals: "at least N per [unit]" and "at most N per [unit]" accomplished missions. */
function MissionGoalsEditor({ config, edit, commands }: Pick<TabProps, 'config' | 'edit' | 'commands'>) {
  const G = config.rules.mission.goals;
  return (
    <div class="stack" data-testid="mission-goals">
      <h3>How many missions</h3>
      <p class="small muted" style={{ margin: 0 }}>Accomplished missions only. Empty = no limit.</p>
      <div class="grid2">
        <LimitField kind="count" path="rules.mission.goals.atLeast" label="At least" optional min={1} max={1000} value={G.atLeast} onChange={(v) => edit((d) => { d.rules.mission.goals.atLeast = v; })} />
        <LimitField kind="count" path="rules.mission.goals.atMost" label="At most" optional min={1} max={1000} value={G.atMost} onChange={(v) => edit((d) => { d.rules.mission.goals.atMost = v; })} />
      </div>
      {G.atLeast && G.atLeast.per !== 'lock' && (
        <ConsequenceEditor label={`Per missing mission when a ${G.atLeast.per} ends below the minimum`} value={G.onShortfall} commands={commands} onChange={(v) => edit((d) => { d.rules.mission.goals.onShortfall = v; })} />
      )}
      {G.atLeast && (
        <label class="check">
          <input type="checkbox" checked={G.wearerCanRequest} onChange={(e) => edit((d) => { d.rules.mission.goals.wearerCanRequest = checked(e); })} />
          While the minimum is not reached, the wearer can ask for a mission ("🎯 Give me a mission")
        </label>
      )}
      <p class="small muted" style={{ margin: 0 }}>
        The first (partial) hour / day / week of the lock is not checked. "At least … per lock" blocks unlocking until it is reached. The maximum stops random
        missions and requests for the rest of that period – missions the keyholder sends and dares still come.
      </p>
    </div>
  );
}

/** F25 – surprise missions: "be at zone X within N minutes" (never a forbidden zone). */
export function MissionsTab({ config, edit, commands, setTab, placePick }: TabProps) {
  const M = config.rules.mission;
  const eligible = config.zones.filter((z) => !z.roles.includes('forbidden'));
  const targets = missionTargets(config);
  const toggleZone = (id: string, on: boolean) =>
    edit((d) => {
      const all = d.zones.filter((z) => !z.roles.includes('forbidden')).map((z) => z.id);
      const cur = new Set(d.rules.mission.zoneIds.length ? d.rules.mission.zoneIds : all);
      if (on) cur.add(id);
      else cur.delete(id);
      // Every eligible zone selected = "all" (also includes zones added later).
      d.rules.mission.zoneIds = all.every((x) => cur.has(x)) ? [] : all.filter((x) => cur.has(x));
    });
  return (
    <Section
      title="Surprise missions"
      enabled={M.enabled}
      onToggle={(v) => edit((d) => { d.rules.mission.enabled = v; })}
      help='"Be at the café by 14:30!" – at a random time (or sent by the keyholder) the wearer has to reach one of the zones below in time. Forbidden zones are never mission targets.'
    >
      <h3>Targets – zones and places</h3>
      {eligible.length === 0 ? (
        <p class="small muted">
          No zone can be a target yet – missions only go to zones that are not forbidden.{' '}
          <button class="link" onClick={() => setTab('zones')}>Add a zone</button>
        </p>
      ) : (
        <div class="stack" data-testid="mission-zones">
          {eligible.map((z) => (
            <label class="check" key={z.id}>
              <input type="checkbox" checked={targets.some((t) => t.id === z.id)} onChange={(e) => toggleZone(z.id, checked(e))} />
              {z.name}
            </label>
          ))}
          <span class="small muted">
            {M.zoneIds.length ? `${targets.length} of ${eligible.length} zones.` : 'All zones that are not forbidden (also zones added later).'} Random missions skip the zone the wearer is in and zones closer than the minimum distance.
          </span>
        </div>
      )}
      <MapPlacesEditor config={config} edit={edit} placePick={placePick} />
      <div class="grid2">
        <NumberField path="rules.mission.leadMinutes" label="Time to get there" duration="min" min={5} max={720} value={M.leadMinutes} onChange={(v) => edit((d) => { d.rules.mission.leadMinutes = v ?? 45; })} />
        <NumberField path="rules.mission.warnBeforeMinutes" label="Reminder before the end" suffix="0 = none" duration="min" min={0} max={120} value={M.warnBeforeMinutes} onChange={(v) => edit((d) => { d.rules.mission.warnBeforeMinutes = v ?? 0; })} />
        <LimitField kind="count" path="rules.mission.declines" label="Declines without penalty" min={0} max={100} value={M.declines} hint={`"Can't right now" – the keyholder is told. 0 = never.`} onChange={(v) => v && edit((d) => { d.rules.mission.declines = v; })} />
      </div>
      <div class="card stack" style={{ padding: '10px 12px' }}>
        <label class="check">
          <input type="checkbox" checked={M.random.enabled} onChange={(e) => edit((d) => { d.rules.mission.random.enabled = checked(e); })} />
          <span><strong>Random missions</strong> – Lockation sends missions by itself, at unpredictable times. Works on self-locks too.</span>
        </label>
        {M.random.enabled && (
          <div class="grid2">
            <NumberField path="rules.mission.random.everyMinutes" label="On average every" suffix="±50 %" duration="min" min={5} max={10080} value={M.random.everyMinutes} hint={`≈ ${fmtMinutes(M.random.everyMinutes)}, randomly between ${fmtMinutes(Math.round(M.random.everyMinutes / 2))} and ${fmtMinutes(Math.round(M.random.everyMinutes * 1.5))}.`} onChange={(v) => edit((d) => { d.rules.mission.random.everyMinutes = v ?? 40; })} />
            <NumberField path="rules.mission.minDistanceM" label="Minimum distance" suffix="from the wearer" distance="m" min={0} value={M.minDistanceM} onChange={(v) => edit((d) => { d.rules.mission.minDistanceM = v ?? 0; })} />
            <label class="field">
              {`Only from (lock time zone: ${config.timezone})`}
              <input type="time" value={M.random.activeHours.start} data-testid="mission-from" onInput={(e) => { const v = (e.target as HTMLInputElement).value; if (v) edit((d) => { d.rules.mission.random.activeHours.start = v; }); }} />
            </label>
            <label class="field">
              Until
              <input type="time" value={M.random.activeHours.end} onInput={(e) => { const v = (e.target as HTMLInputElement).value; if (v) edit((d) => { d.rules.mission.random.activeHours.end = v; }); }} />
            </label>
          </div>
        )}
        {M.random.enabled && <span class="small muted">No random missions outside these hours. Same start and end = all day.</span>}
        <label class="check">
          <input type="checkbox" checked={M.keyholderCanSend} onChange={(e) => edit((d) => { d.rules.mission.keyholderCanSend = checked(e); })} />
          The keyholder can send a mission by hand (choose zone and time)
        </label>
      </div>
      <ConsequenceEditor label="Arrived in time" value={M.onSuccess} commands={commands} onChange={(v) => edit((d) => { d.rules.mission.onSuccess = v; })} />
      <ConsequenceEditor label="Too late" value={M.onFail} commands={commands} onChange={(v) => edit((d) => { d.rules.mission.onFail = v; })} />
      <p class="small muted" style={{ margin: 0 }}>
        Arrival counts by check-in or background location. With background tracking a location taken in time counts even if it arrives up to 5 minutes late.
      </p>
      <MissionGoalsEditor config={config} edit={edit} commands={commands} />
      <label class="check">
        <input type="checkbox" checked={M.randomPoint.enabled} onChange={(e) => edit((d) => { d.rules.mission.randomPoint.enabled = checked(e); })} />
        <span>
          <strong>🎯 Secret spots</strong> – random missions may also go to a random point near the wearer (no zone needed). Shown on the map – or hidden when the toy
          guides the wearer (seek).
        </span>
      </label>
      {M.randomPoint.enabled && (
        <>
          <div class="grid2">
            <NumberField path="rules.mission.randomPoint.withinKm" label="Within" suffix="of the wearer" distance="km" min={0.2} max={50} value={M.randomPoint.withinKm} onChange={(v) => edit((d) => { d.rules.mission.randomPoint.withinKm = v ?? 2; })} />
            <NumberField path="rules.mission.randomPoint.radiusM" label="Spot radius" distance="m" min={20} max={500} value={M.randomPoint.radiusM} onChange={(v) => edit((d) => { d.rules.mission.randomPoint.radiusM = v ?? 50; })} />
            <NumberField path="rules.mission.randomPoint.chancePercent" label="Share of random missions" suffix="%" min={0} max={100} value={M.randomPoint.chancePercent} hint="Without mission zones: always a secret spot." onChange={(v) => edit((d) => { d.rules.mission.randomPoint.chancePercent = v ?? 50; })} />
          </div>
          <ConsequenceEditor label="Can't reach the spot – a new one (cost)" value={M.randomPoint.onNewTarget} commands={commands} onChange={(v) => edit((d) => { d.rules.mission.randomPoint.onNewTarget = v; })} />
          <p class="small muted" style={{ margin: 0 }}>A random point can be on private ground or water – the wearer can then ask for a new one.</p>
        </>
      )}
      <label class="check">
        <input
          type="checkbox"
          checked={M.guideByToy}
          data-testid="mission-guide-by-toy"
          onChange={(e) =>
            edit((d) => {
              d.rules.mission.guideByToy = checked(e);
              if (checked(e)) d.rules.toy.enabled = true; // the guide needs toy control – switched on with it
            })
          }
        />
        <span>
          <strong>🎮 Guide by toy</strong> – the wearer's toy guides them to the mission target (hot / cold){config.rules.toy.enabled ? '' : ' – also switches on 🎮 Toys'}.
        </span>
      </label>
      {M.guideByToy && <ToyGuideEditor path="rules.mission.toyGuide" value={M.toyGuide} onChange={(g) => edit((d) => { d.rules.mission.toyGuide = g; })} />}
    </Section>
  );
}
