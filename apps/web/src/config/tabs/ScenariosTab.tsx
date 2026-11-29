import { MAX_SCENARIOS, RulesSchema, ScenarioSchema, type Scenario } from '@lockation/core';
import { ConsequenceEditor, NumberField } from '../editors.js';
import { checked, newId, Section, val, type TabProps } from '../shared.js';

/** F28 – random scenarios: global settings (triggers, switching) and the list of scenarios (up to 30). */
export function ScenariosTab({ config, edit, commands, scenarios }: TabProps) {
  const S = config.scenarios;
  const T = S.triggers;
  const sc = scenarios!;
  const add = (from: 'empty' | 'base') =>
    sc.update((list) => {
      const id = newId('s');
      list.push(
        ScenarioSchema.parse({
          id,
          name: `Scenario ${list.length + 1}`,
          ...(from === 'base' ? { zones: structuredClone(config.zones), rules: structuredClone(config.rules) } : { zones: [], rules: RulesSchema.parse({}) }),
        }),
      );
    });
  return (
    <Section
      title="Random scenarios"
      enabled={S.enabled}
      onToggle={(v) => edit((d) => { d.scenarios.enabled = v; })}
      help="Up to 30 complete rule sets (zones and rules) – Lockation draws one, it applies for a while, then the next one follows. Privacy, notifications, tracking, toys and anti-cheat are shared by all scenarios."
    >
      <label class="check">
        <input type="checkbox" checked={S.useBase} onChange={(e) => edit((d) => { d.scenarios.useBase = checked(e); })} />
        <span><strong>Base rules</strong> apply while no scenario is active (the zones and rules you edit as "Base"). Off = only the shared settings then.</span>
      </label>

      <h3>When is a scenario drawn?</h3>
      <div class="stack">
        <label class="check">
          <input type="checkbox" checked={T.atStart} onChange={(e) => edit((d) => { d.scenarios.triggers.atStart = checked(e); })} />
          At the lock start
        </label>
        <label class="check">
          <input type="checkbox" checked={T.schedule.enabled} onChange={(e) => edit((d) => { d.scenarios.triggers.schedule.enabled = checked(e); })} />
          On a schedule
        </label>
        {T.schedule.enabled && (
          <div class="grid2">
            <label class="field">
              Schedule
              <select value={T.schedule.mode} onChange={(e) => edit((d) => { d.scenarios.triggers.schedule.mode = val(e) as 'daily' | 'hours'; })}>
                <option value="daily">every day at …</option>
                <option value="hours">every … hours</option>
              </select>
            </label>
            {T.schedule.mode === 'daily' ? (
              <label class="field">
                {`Time (${config.timezone})`}
                <input type="time" value={T.schedule.time} onInput={(e) => { const v = val(e); if (v) edit((d) => { d.scenarios.triggers.schedule.time = v; }); }} />
              </label>
            ) : (
              <NumberField path="scenarios.triggers.schedule.everyHours" label="Every" suffix="hours" min={1} max={720} value={T.schedule.everyHours} onChange={(v) => edit((d) => { d.scenarios.triggers.schedule.everyHours = v ?? 24; })} />
            )}
          </div>
        )}
        <label class="check">
          <input type="checkbox" checked={T.random.enabled} onChange={(e) => edit((d) => { d.scenarios.triggers.random.enabled = checked(e); })} />
          At random times
        </label>
        {T.random.enabled && (
          <NumberField path="scenarios.triggers.random.everyMinutes" label="On average every" suffix="minutes (±50 %)" min={15} max={10080} value={T.random.everyMinutes} onChange={(v) => edit((d) => { d.scenarios.triggers.random.everyMinutes = v ?? 480; })} />
        )}
        <label class="check">
          <input type="checkbox" checked={T.keyholder} onChange={(e) => edit((d) => { d.scenarios.triggers.keyholder = checked(e); })} />
          The keyholder can draw, pick or end a scenario on the lock page
        </label>
        <label class="check">
          <input type="checkbox" checked={T.wearer} onChange={(e) => edit((d) => { d.scenarios.triggers.wearer = checked(e); })} />
          The wearer can draw the next scenario while none is active (self-locks: the only way besides the automatic draws)
        </label>
        <span class="small muted">Weighted draw – the same scenario never twice in a row. A draw while something still runs is skipped (see below).</span>
      </div>

      <h3>Switching</h3>
      <div class="grid2">
        <label class="field">
          When a scenario's timer runs out
          <select value={S.afterTimer} onChange={(e) => edit((d) => { d.scenarios.afterTimer = val(e) as 'draw' | 'base'; })}>
            <option value="draw">draw the next one</option>
            <option value="base">back to the base</option>
          </select>
        </label>
        <label class="field">
          While a hunt, mission or surprise hold runs
          <select value={S.whileBusy} onChange={(e) => edit((d) => { d.scenarios.whileBusy = val(e) as 'block' | 'end'; })}>
            <option value="block">no switch until it is done</option>
            <option value="end">switch anyway and end it</option>
          </select>
        </label>
        <label class="field">
          Editing the active scenario during a lock
          <select value={S.editActive} onChange={(e) => edit((d) => { d.scenarios.editActive = val(e) as 'apply' | 'keep'; })}>
            <option value="apply">applies immediately</option>
            <option value="keep">keep it as it was when it started</option>
          </select>
        </label>
      </div>
      {S.whileBusy === 'end' && <ConsequenceEditor label="When a switch ends something that still ran" value={S.onForcedEnd} commands={commands} onChange={(v) => edit((d) => { d.scenarios.onForcedEnd = v; })} />}

      <h3>Scenarios ({sc.list.length} / {MAX_SCENARIOS})</h3>
      {sc.list.length === 0 && <p class="small muted" style={{ margin: 0 }}>No scenarios yet – add one below.</p>}
      {sc.list.map((s, i) => (
        <ScenarioRow key={s.id} s={s} issues={sc.issueCount[s.id] ?? 0} commands={commands} onEdit={() => sc.setEditing(s.id)} update={(fn) => sc.update((list) => fn(list[i]!))} remove={() => confirm(`Delete "${s.name}"?`) && sc.update((list) => { list.splice(i, 1); })} duplicate={() => sc.update((list) => { if (list.length < MAX_SCENARIOS) list.splice(i + 1, 0, { ...structuredClone(s), id: newId('s'), name: `${s.name} (copy)`.slice(0, 60) }); })} />
      ))}
      {sc.list.length < MAX_SCENARIOS && (
        <div class="row">
          <button onClick={() => add('empty')} data-testid="scenario-add">+ New scenario</button>
          <button onClick={() => add('base')} data-testid="scenario-add-base">+ Copy of the base</button>
        </div>
      )}
      <p class="small muted" style={{ margin: 0 }}>
        Edit the zones and rules of a scenario with "Edit rules" (or the selector above the tabs) – all tabs then show that scenario. A settings file can be imported into a scenario
        on the 💾 tab while editing it.
      </p>
    </Section>
  );
}

function ScenarioRow({ s, issues, commands, onEdit, update, remove, duplicate }: { s: Scenario; issues: number; commands: TabProps['commands']; onEdit: () => void; update: (fn: (s: Scenario) => void) => void; remove: () => void; duplicate: () => void }) {
  return (
    <div class="card stack" style={{ padding: '10px 12px' }} data-testid="scenario-row">
      <div class="row nowrap">
        <input style={{ width: '3.2em' }} value={s.icon ?? ''} maxLength={8} placeholder="🎲" aria-label="icon" onInput={(e) => update((x) => { x.icon = val(e) || undefined; })} />
        <input class="grow" value={s.name} maxLength={60} aria-label="scenario name" onInput={(e) => update((x) => { x.name = val(e) || x.name; })} />
        {issues > 0 && <span class="badge bad">⚠ {issues}</span>}
      </div>
      <textarea rows={2} maxLength={500} placeholder="Description shown to the wearer (optional)" value={s.description ?? ''} onInput={(e) => update((x) => { x.description = val(e) || undefined; })} />
      <div class="grid2">
        <NumberField label="Weight" suffix="higher = more likely" min={1} max={100} value={s.weight} onChange={(v) => update((x) => { x.weight = v ?? 1; })} />
        <NumberField label="Timer" suffix="minutes, empty = until the next draw" optional min={5} max={43200} value={s.timerMinutes} onChange={(v) => update((x) => { x.timerMinutes = v; })} />
      </div>
      <label class="check">
        <input type="checkbox" checked={s.showRules} disabled={s.mystery} onChange={(e) => update((x) => { x.showRules = checked(e); })} />
        The wearer sees the rules of this scenario
      </label>
      <label class="check">
        <input type="checkbox" checked={s.mystery} onChange={(e) => update((x) => { x.mystery = checked(e); })} />
        <span>🕵️ <strong>Mystery</strong> – only name and description; the zones are shown without their roles</span>
      </label>
      <details class="small">
        <summary>When it starts / ends ({s.onStart.length + s.onEnd.length})</summary>
        <ConsequenceEditor label="When it starts" value={s.onStart} commands={commands} onChange={(v) => update((x) => { x.onStart = v; })} />
        <ConsequenceEditor label="When it ends" value={s.onEnd} commands={commands} onChange={(v) => update((x) => { x.onEnd = v; })} />
      </details>
      <div class="row">
        <button class="primary" onClick={onEdit} data-testid="scenario-edit">✏️ Edit rules ({s.zones.length} zone{s.zones.length === 1 ? '' : 's'})</button>
        <button onClick={duplicate}>Duplicate</button>
        <button class="link danger" onClick={remove}>Delete</button>
      </div>
    </div>
  );
}
