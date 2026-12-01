import { fmtMinutes, limitText, zonesWithRole } from '@lockation/core';
import { ZONE_COLORS } from '../../components/LeafletMap.js';
import { ConsequenceEditor, LimitField, NumberField, OverrideField } from '../editors.js';
import { NoZonesHint, Section, type TabProps } from '../shared.js';

export function RewardTab({ config, edit, editZone, commands, selected, setTab }: TabProps) {
  const R = config.rules;
  const zones = zonesWithRole(config, 'reward');
  return (
    <Section title="Reward zones" enabled={R.reward.enabled} onToggle={(v) => edit((d) => { d.rules.reward.enabled = v; })} help="Checking in at a goal location (gym, work, …) gives a reward.">
      <div class="grid2">
        <NumberField label="Cooldown per zone (default)" duration="min" min={0} value={R.reward.cooldownMinutes} onChange={(v) => edit((d) => { d.rules.reward.cooldownMinutes = v ?? 0; })} />
        <LimitField kind="count" path="rules.reward.atMost" label="At most – all zones together" min={1} max={1000} value={R.reward.atMost} onChange={(v) => v && edit((d) => { d.rules.reward.atMost = v; })} />
        <NumberField label="Minimum stay (default)" suffix="0 = immediately" duration="min" min={0} value={R.reward.dwellMinutes} onChange={(v) => edit((d) => { d.rules.reward.dwellMinutes = v ?? 0; })} />
      </div>
      <ConsequenceEditor label="Reward (all reward zones)" toyKeep={['leave']} value={R.reward.onEnter} commands={commands} onChange={(v) => edit((d) => { d.rules.reward.onEnter = v; })} />
      <h3>Reward zones</h3>
      {zones.length === 0 && <NoZonesHint role="reward" setTab={setTab} />}
      {zones.map((z) => (
        <details class="zone-details" key={z.id} open={z.id === selected} data-testid="reward-zone">
          <summary>
            <span class="dot" style={{ background: ZONE_COLORS.reward }} /> <strong>{z.name}</strong>{' '}
            <span class="small muted">{z.reward.atMost ? `at most ${limitText(z.reward.atMost)}` : `all zones: at most ${limitText(R.reward.atMost)}`}</span>
          </summary>
          <div class="stack">
            <div class="grid2">
              <OverrideField label="Cooldown" duration="min" min={0} value={z.reward.cooldownMinutes} inherited={R.reward.cooldownMinutes} format={fmtMinutes} onChange={(v) => editZone(z.id, (x) => { x.reward.cooldownMinutes = v; })} />
              <LimitField kind="count" label="At most here" optional min={1} max={1000} defaultPer={R.reward.atMost.per} value={z.reward.atMost} hint="Empty = only the limit for all zones." onChange={(v) => editZone(z.id, (x) => { x.reward.atMost = v; })} />
              <OverrideField label="Minimum stay" duration="min" min={0} value={z.reward.dwellMinutes} inherited={R.reward.dwellMinutes} format={fmtMinutes} onChange={(v) => editZone(z.id, (x) => { x.reward.dwellMinutes = v; })} />
            </div>
            <ConsequenceEditor label={`Extra reward in ${z.name}`} toyKeep={['leave']} value={z.reward.onEnter} commands={commands} onChange={(v) => editZone(z.id, (x) => { x.reward.onEnter = v; })} />
          </div>
        </details>
      ))}
    </Section>
  );
}
