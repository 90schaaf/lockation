import { MAX_SCENARIOS, readScenarioFile, scenarioFile, scenarioPack, summarizeScenario, type Scenario } from '@lockation/core';
import { useState } from 'preact/hooks';
import { downloadSettingsFile } from '../../lib/settings-file.js';
import { ConsequenceEditor, NumberField } from '../editors.js';
import { checked, newId, Section, val, type TabProps } from '../shared.js';

/**
 * F28 – random scenarios: each scenario is a settings file, built with the normal setup and exported (💾). Here they
 * are imported (several at once, or a whole pack), weighted and given a timer; Lockation draws them during the lock.
 */
export function ScenariosTab({ config, edit, commands, scenarios, demo }: TabProps) {
  const S = config.scenarios;
  const T = S.triggers;
  const sc = scenarios!;
  const [msg, setMsg] = useState<{ ok: boolean; text: string }[]>([]);

  async function importFiles(files: FileList | null, replace?: number) {
    if (!files?.length) return;
    const notes: { ok: boolean; text: string }[] = [];
    const added: Scenario[] = [];
    for (const f of [...files]) {
      const r = readScenarioFile(await f.text(), f.name, () => newId('s'));
      if (r.ok) {
        added.push(...r.scenarios);
        notes.push({ ok: true, text: `${f.name}: ${r.scenarios.length === 1 ? `"${r.scenarios[0]!.name}"` : `${r.scenarios.length} scenarios`}` });
      } else notes.push({ ok: false, text: r.error });
    }
    sc.update((list) => {
      if (replace !== undefined && added[0]) {
        // keep name, weight, timer … – only the settings file changes
        list[replace] = { ...list[replace]!, config: added[0].config };
        return;
      }
      const room = MAX_SCENARIOS - list.length;
      if (added.length > room) notes.push({ ok: false, text: `Only ${MAX_SCENARIOS} scenarios per lock – ${added.length - room} not added.` });
      list.push(...added.slice(0, Math.max(0, room)));
    });
    setMsg(notes);
  }

  return (
    <Section
      title="Random scenarios"
      enabled={S.enabled}
      onToggle={(v) => edit((d) => { d.scenarios.enabled = v; })}
      help="Each scenario is a settings file: set it up like a normal lock, export it (💾 tab), import it here. Lockation draws one, it applies for a while, then the next one follows. Before the first scenario the wearer confirms all places – without knowing what they do."
    >
      <div class="card stack" style={{ padding: '10px 12px' }}>
        <strong>➕ Add scenarios</strong>
        <div class="row">
          <label class="btn primary">
            ⬆ Import settings files or a pack…
            <input type="file" multiple accept="application/json,.json" style={{ display: 'none' }} data-testid="scenario-import" onChange={(e) => { const t = e.target as HTMLInputElement; void importFiles(t.files).then(() => { t.value = ''; }); }} />
          </label>
          <a class="btn" href="config.html?builder" target="_blank" rel="noopener">🛠 Build a scenario file ↗</a>
          {demo?.examplePack && (
            <button data-testid="scenario-example-pack" onClick={() => sc.update((list) => { list.push(...demo.examplePack!().slice(0, MAX_SCENARIOS - list.length).map((s) => ({ ...s, id: newId('s') }))); })}>
              🎁 Add the example pack
            </button>
          )}
          {sc.list.length > 0 && (
            <button onClick={() => downloadSettingsFile(scenarioPack(sc.list), 'lockation-scenarios.json')} data-testid="scenario-export-pack">
              ⬇ Export all as a pack
            </button>
          )}
        </div>
        <span class="small muted">
          A settings file becomes one scenario (named after the file); a pack (lockation-scenarios.json) brings all its scenarios. Everything in a file applies while
          its scenario is active – except timezone and privacy, which come from this lock.
        </span>
        {msg.length > 0 && (
          <ul class="plain small" data-testid="scenario-import-result">
            {msg.map((m) => (
              <li key={m.text} class={m.ok ? '' : 'error'}>{m.ok ? '✓ ' : '✕ '}{m.text}</li>
            ))}
          </ul>
        )}
      </div>

      <h3>Scenarios ({sc.list.length} / {MAX_SCENARIOS})</h3>
      {sc.list.length === 0 && <p class="small muted" style={{ margin: 0 }}>No scenarios yet.</p>}
      {sc.list.map((s, i) => (
        <ScenarioRow
          key={s.id}
          s={s}
          commands={commands}
          update={(fn) => sc.update((list) => fn(list[i]!))}
          remove={() => confirm(`Delete "${s.name}"?`) && sc.update((list) => { list.splice(i, 1); })}
          replace={(files) => void importFiles(files, i)}
        />
      ))}

      <h3>When is a scenario drawn?</h3>
      <div class="stack">
        <label class="check">
          <input type="checkbox" checked={T.atStart} onChange={(e) => edit((d) => { d.scenarios.triggers.atStart = checked(e); })} />
          At the start – as soon as the wearer has confirmed the places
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
              <NumberField path="scenarios.triggers.schedule.everyHours" label="Every" duration="h" min={1} max={720} value={T.schedule.everyHours} onChange={(v) => edit((d) => { d.scenarios.triggers.schedule.everyHours = v ?? 24; })} />
            )}
          </div>
        )}
        <label class="check">
          <input type="checkbox" checked={T.random.enabled} onChange={(e) => edit((d) => { d.scenarios.triggers.random.enabled = checked(e); })} />
          At random times
        </label>
        {T.random.enabled && (
          <NumberField path="scenarios.triggers.random.everyMinutes" label="On average every" suffix="(±50 %)" duration="min" min={15} max={10080} value={T.random.everyMinutes} onChange={(v) => edit((d) => { d.scenarios.triggers.random.everyMinutes = v ?? 480; })} />
        )}
        <label class="check">
          <input type="checkbox" checked={T.keyholder} onChange={(e) => edit((d) => { d.scenarios.triggers.keyholder = checked(e); })} />
          The keyholder can draw, pick or end a scenario on the lock page
        </label>
        <label class="check">
          <input type="checkbox" checked={T.wearer} onChange={(e) => edit((d) => { d.scenarios.triggers.wearer = checked(e); })} />
          The wearer can draw the next scenario while none is active
        </label>
        <label class="check">
          <input type="checkbox" checked={S.trackingFirst} onChange={(e) => edit((d) => { d.scenarios.trackingFirst = checked(e); })} />
          If a scenario uses background tracking: no scenario starts before the wearer has set up OwnTracks (recommended – otherwise only the scenarios without tracking run meanwhile)
        </label>
        <label class="check">
          <input type="checkbox" checked={S.wearerCanGiveUp} onChange={(e) => edit((d) => { d.scenarios.wearerCanGiveUp = checked(e); })} />
          The wearer can give up the active scenario – with that scenario's "when given up" consequences (self-locks: always)
        </label>
        <span class="small muted">Weighted draw – never the same scenario twice in a row. After giving up: like a timer that ran out (see below).</span>
      </div>

      <h3>Between and while switching</h3>
      <label class="check">
        <input type="checkbox" checked={S.useBase} onChange={(e) => edit((d) => { d.scenarios.useBase = checked(e); })} />
        <span>The normal setup of this lock (the other tabs) applies while no scenario is active. Off = no zones and rules then.</span>
      </label>
      <div class="grid2">
        <label class="field">
          When a scenario's timer runs out
          <select value={S.afterTimer} onChange={(e) => edit((d) => { d.scenarios.afterTimer = val(e) as 'draw' | 'base'; })}>
            <option value="draw">draw the next one</option>
            <option value="base">back to the normal setup</option>
          </select>
        </label>
        <label class="field">
          While a hunt, mission or surprise hold runs
          <select value={S.whileBusy} onChange={(e) => edit((d) => { d.scenarios.whileBusy = val(e) as 'block' | 'end'; })}>
            <option value="block">no switch until it is done</option>
            <option value="end">switch anyway and end it</option>
          </select>
        </label>
      </div>
      {S.whileBusy === 'end' && <ConsequenceEditor label="When a switch ends something that still ran" value={S.onForcedEnd} commands={commands} onChange={(v) => edit((d) => { d.scenarios.onForcedEnd = v; })} />}
    </Section>
  );
}

function ScenarioRow({ s, commands, update, remove, replace }: { s: Scenario; commands: TabProps['commands']; update: (fn: (s: Scenario) => void) => void; remove: () => void; replace: (f: FileList | null) => void }) {
  return (
    <div class="card stack" style={{ padding: '10px 12px' }} data-testid="scenario-row">
      <div class="row nowrap">
        <input style={{ width: '3.2em' }} value={s.icon ?? ''} maxLength={8} placeholder="🎲" aria-label="icon" onInput={(e) => update((x) => { x.icon = val(e) || undefined; })} />
        <input class="grow" value={s.name} maxLength={60} aria-label="scenario name" onInput={(e) => update((x) => { x.name = val(e) || x.name; })} />
      </div>
      <span class="small muted" data-testid="scenario-preview">{summarizeScenario(s.config)}</span>
      <textarea rows={2} maxLength={500} placeholder="Description shown to the wearer (optional)" value={s.description ?? ''} onInput={(e) => update((x) => { x.description = val(e) || undefined; })} />
      <div class="grid2">
        <NumberField label="Weight" suffix="higher = more likely" min={1} max={100} value={s.weight} onChange={(v) => update((x) => { x.weight = v ?? 1; })} />
        <NumberField label="Timer" suffix="empty = until the next draw" duration="min" optional min={5} max={43200} value={s.timerMinutes} onChange={(v) => update((x) => { x.timerMinutes = v; })} />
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
        <summary>When it starts / ends / is given up ({s.onStart.length + s.onEnd.length + s.onGiveUp.length})</summary>
        <ConsequenceEditor label="When it starts" value={s.onStart} commands={commands} onChange={(v) => update((x) => { x.onStart = v; })} />
        <ConsequenceEditor label="When it ends" value={s.onEnd} commands={commands} onChange={(v) => update((x) => { x.onEnd = v; })} />
        <ConsequenceEditor label="When the wearer gives it up (instead of “when it ends”)" value={s.onGiveUp} commands={commands} onChange={(v) => update((x) => { x.onGiveUp = v; })} />
      </details>
      <div class="row">
        <button onClick={() => downloadSettingsFile(scenarioFile(s), `${s.name}.json`)} title="Download the settings file – edit it in the normal setup and replace it here">⬇ Download</button>
        <label class="btn">
          ⟳ Replace file…
          <input type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={(e) => { const t = e.target as HTMLInputElement; replace(t.files); t.value = ''; }} />
        </label>
        <button class="link danger" onClick={remove}>Delete</button>
      </div>
    </div>
  );
}
