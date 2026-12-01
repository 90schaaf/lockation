import { configWarnings, fmtMinutes, MIN_MANUAL_INTERVAL, requiredOverview, requiredZoneSummary, type ZoneManual, zonesWithRole } from '@lockation/core';
import { useState } from 'preact/hooks';
import { ConsequenceEditor, NumberField, OverrideField, WindowsEditor } from '../editors.js';
import { checked, NoZonesHint, Section, zoneColor, type TabProps } from '../shared.js';

const MANUAL_LABEL: Record<ZoneManual, string> = {
  global: 'Follow the global rule',
  own: 'Own rule (own deadline)',
  none: 'No manual check-ins here',
};

/**
 * Required zones: ✋ manual check-ins (the wearer taps "Check in" – one global rule with a shared deadline, or an own
 * rule per zone) and 📡 "stay inside" windows (checked automatically by background tracking).
 */
export function RequiredTab({ config, edit, editZone, commands, selected, setTab }: TabProps) {
  const R = config.rules.required;
  const T = config.tracking;
  const zones = zonesWithRole(config, 'required');
  const stayWindowsUsed = zones.some((z) => z.required.stayWindows.length > 0);
  const warnings = configWarnings(config).filter((w) => w.path.startsWith('rules.required') || /^zones\.\d+\.required/.test(w.path) || w.path === 'tracking.onHeartbeatMissed');
  const [trackingNote, setTrackingNote] = useState(false);
  return (
    <Section
      title="Required zones"
      enabled={R.enabled}
      onToggle={(v) => edit((d) => { d.rules.required.enabled = v; })}
      help={'Two kinds of rules: ✋ manual check-ins – the wearer taps "Check in" inside a zone at least every … – and 📡 "stay inside" windows – checked automatically by background tracking.'}
    >
      <p class="small" style={{ margin: 0 }} data-testid="required-overview">
        <strong>Overview:</strong> {requiredOverview(config)}
      </p>
      {warnings.length > 0 && (
        <div class="notice small stack" data-testid="required-warnings">
          <strong>Settings check</strong>
          {warnings.map((w) => (
            <span key={w.path + w.message}>⚠️ {w.message}</span>
          ))}
        </div>
      )}

      <h3>✋ Manual check-ins – global rule</h3>
      <label class="check" style={{ alignItems: 'flex-start' }}>
        <input type="checkbox" checked={R.manual} data-testid="required-global" onChange={(e) => edit((d) => { d.rules.required.manual = checked(e); })} />
        <span>
          The wearer taps <strong>"Check in"</strong> inside one of the zones that follow this rule at least every …
          <span class="small muted" style={{ display: 'block' }}>
            One shared deadline: a check-in in <em>any</em> of these zones resets it. Only taps count – background locations never do. The zones below
            choose whether they follow this rule, have their own, or none.
          </span>
        </span>
      </label>
      <div class="grid2">
        <NumberField path="rules.required.intervalMinutes" label={R.manual ? 'Every' : 'Every (also the default of own rules)'} suffix="minutes" min={MIN_MANUAL_INTERVAL} value={R.intervalMinutes} hint={fmtMinutes(R.intervalMinutes)} onChange={(v) => edit((d) => { d.rules.required.intervalMinutes = v ?? 240; })} />
        <NumberField label="Grace period" suffix="minutes" min={0} value={R.graceMinutes} onChange={(v) => edit((d) => { d.rules.required.graceMinutes = v ?? 0; })} />
        <NumberField path="rules.required.warnBeforeMinutes" label="Warn before a deadline" suffix="minutes, empty = off" optional min={5} value={R.warnBeforeMinutes} hint="Sent to the wearer's notifications (ntfy) if set up." onChange={(v) => edit((d) => { d.rules.required.warnBeforeMinutes = v; })} />
      </div>
      <div class="small"><strong>Active hours</strong> <span class="muted">– the deadline clock only runs inside them (no window = around the clock)</span></div>
      <WindowsEditor value={R.hours} addLabel="Add active hours" onChange={(v) => edit((d) => { d.rules.required.hours = v; })} />
      <label class="check">
        <input type="checkbox" checked={R.blockUnlock} data-testid="required-block-unlock" onChange={(e) => edit((d) => { d.rules.required.blockUnlock = checked(e); })} />
        While a check-in is overdue, the wearer can't unlock (also when the lock's time has run out)
      </label>
      <ConsequenceEditor label="When a check-in is missed" repeating="miss" value={R.onMissed} commands={commands} onChange={(v) => edit((d) => { d.rules.required.onMissed = v; })} />
      <ConsequenceEditor label="On every check-in in time" value={R.onSuccess} commands={commands} onChange={(v) => edit((d) => { d.rules.required.onSuccess = v; })} />
      <ConsequenceEditor label="When checking in outside every check-in zone" toyKeep={['return']} value={R.onOutside} commands={commands} onChange={(v) => edit((d) => { d.rules.required.onOutside = v; })} />

      <h3>Required zones</h3>
      {zones.length === 0 && <NoZonesHint role="required" setTab={setTab} />}
      {zones.map((z) => {
        const q = z.required;
        const idx = config.zones.indexOf(z);
        return (
          <details class="zone-details" key={z.id} open={z.id === selected} data-testid="required-zone">
            <summary>
              <span class="dot" style={{ background: zoneColor(z) }} /> <strong>{z.name}</strong>
              {requiredZoneSummary(config, z).map((l) => (
                <span key={l} class="small muted" style={{ display: 'block' }}>
                  {l}
                </span>
              ))}
            </summary>
            <div class="stack">
              <div class="small"><strong>✋ Manual check-ins here</strong></div>
              <div class="stack" role="radiogroup" aria-label={`manual check-ins in ${z.name}`}>
                {(['global', 'own', 'none'] as const).map((m) => (
                  <label key={m} class="check">
                    <input type="radio" name={`manual-${z.id}`} checked={q.manual === m} data-testid={`required-manual-${m}`} onChange={() => editZone(z.id, (x) => { x.required.manual = m; })} />
                    {MANUAL_LABEL[m]}
                    {m === 'global' && !R.manual && <span class="small muted"> (the global rule is off – then no check-ins)</span>}
                  </label>
                ))}
              </div>
              {q.manual === 'own' && (
                <div class="stack" data-testid="required-own">
                  <div class="grid2">
                    <OverrideField path={`zones.${idx}.required.intervalMinutes`} label="Every" suffix="minutes" min={MIN_MANUAL_INTERVAL} value={q.intervalMinutes} inherited={R.intervalMinutes} format={fmtMinutes} onChange={(v) => editZone(z.id, (x) => { x.required.intervalMinutes = v; })} />
                    <OverrideField label="Grace period" suffix="minutes" min={0} value={q.graceMinutes} inherited={R.graceMinutes} format={fmtMinutes} onChange={(v) => editZone(z.id, (x) => { x.required.graceMinutes = v; })} />
                    <OverrideField path={`zones.${idx}.required.warnBeforeMinutes`} label="Warn before" suffix="minutes" min={5} value={q.warnBeforeMinutes} inherited={R.warnBeforeMinutes ?? 0} format={(n) => (n ? fmtMinutes(n) : 'off')} onChange={(v) => editZone(z.id, (x) => { x.required.warnBeforeMinutes = v; })} />
                  </div>
                  <label class="check">
                    <input type="checkbox" checked={q.hours !== undefined} onChange={(e) => editZone(z.id, (x) => { x.required.hours = checked(e) ? [...R.hours] : undefined; })} />
                    Own active hours {q.hours === undefined && <span class="small muted">(now: like the global rule – {R.hours.length ? 'its hours' : 'around the clock'})</span>}
                  </label>
                  {q.hours !== undefined && <WindowsEditor value={q.hours} addLabel="Add active hours" onChange={(v) => editZone(z.id, (x) => { x.required.hours = v; })} />}
                  <label class="check">
                    <input type="checkbox" checked={q.blockUnlock ?? R.blockUnlock} onChange={(e) => editZone(z.id, (x) => { x.required.blockUnlock = checked(e); })} />
                    While overdue, the wearer can't unlock
                  </label>
                  <ConsequenceEditor label={`When the check-in in ${z.name} is missed`} repeating="miss" value={q.onMissed} commands={commands} onChange={(v) => editZone(z.id, (x) => { x.required.onMissed = v; })} />
                  <ConsequenceEditor label={`On every check-in in ${z.name} in time`} value={q.onSuccess} commands={commands} onChange={(v) => editZone(z.id, (x) => { x.required.onSuccess = v; })} />
                </div>
              )}

              <div class="small"><strong>📡 Stay inside (automatic)</strong> <span class="muted">– checked on every background location, no tapping (e.g. 22:00–06:00 = stay home at night)</span></div>
              <WindowsEditor
                value={q.stayWindows}
                addLabel="Add stay-inside window"
                onChange={(v) => {
                  const turnOn = v.length > 0 && !T.enabled;
                  editZone(z.id, (x) => { x.required.stayWindows = v; });
                  if (turnOn) {
                    edit((d) => { d.tracking.enabled = true; });
                    setTrackingNote(true);
                  }
                }}
              />
              {trackingNote && q.stayWindows.length > 0 && (
                <div class="notice small" data-testid="tracking-turned-on">
                  📡 Background tracking was turned on – stay-inside windows need it. The wearer has to set up OwnTracks.
                </div>
              )}
              {q.stayWindows.length > 0 && (
                <>
                  <div class="grid2">
                    <OverrideField label="Time to arrive after a window starts" suffix="minutes" min={0} value={q.arriveWithinMinutes} inherited={R.arriveWithinMinutes ?? 0} format={(n) => (n ? fmtMinutes(n) : 'none')} onChange={(v) => editZone(z.id, (x) => { x.required.arriveWithinMinutes = v; })} />
                    <OverrideField label="Remind before a window starts" suffix="minutes" min={0} value={q.remindBeforeMinutes} inherited={R.remindBeforeMinutes ?? 0} format={(n) => (n ? fmtMinutes(n) : 'off')} onChange={(v) => editZone(z.id, (x) => { x.required.remindBeforeMinutes = v; })} />
                  </div>
                  <ConsequenceEditor label={`Extra when outside ${z.name} during a window`} toyKeep={['return']} value={q.onOutsideDuringWindow} commands={commands} onChange={(v) => editZone(z.id, (x) => { x.required.onOutsideDuringWindow = v; })} />
                </>
              )}
            </div>
          </details>
        );
      })}
      {stayWindowsUsed && (
        <>
          <h3>📡 Stay-inside windows – all zones</h3>
          <div class="grid2">
            <NumberField path="rules.required.arriveWithinMinutes" label="Time to arrive after a window starts" suffix="minutes, empty = none" optional min={1} max={240} value={R.arriveWithinMinutes} onChange={(v) => edit((d) => { d.rules.required.arriveWithinMinutes = v; })} />
            <NumberField path="rules.required.remindBeforeMinutes" label="Remind before a window starts" suffix="minutes, empty = off" optional min={1} max={240} value={R.remindBeforeMinutes} hint="A push to the wearer (if notifications are set up) – not when already inside." onChange={(v) => edit((d) => { d.rules.required.remindBeforeMinutes = v; })} />
            <NumberField label="At most once every" suffix="minutes" min={0} value={R.windowCooldownMinutes} onChange={(v) => edit((d) => { d.rules.required.windowCooldownMinutes = v ?? 10; })} />
          </div>
          <ConsequenceEditor label="When outside during a stay-inside window" toyKeep={['return']} value={R.onOutsideDuringWindow} commands={commands} onChange={(v) => edit((d) => { d.rules.required.onOutsideDuringWindow = v; })} />
          {!T.enabled && <p class="small warn-text" style={{ margin: 0 }}>Stay-inside windows need background tracking (📡 Tracking tab).</p>}
        </>
      )}
    </Section>
  );
}
