import { NumberField } from '../editors.js';
import { checked, Section, type TabProps } from '../shared.js';

/** F33 – the intensity curve: the rules get stricter level by level. */
export function EscalationTab({ config, edit }: TabProps) {
  const E = config.escalation;
  const set = (fn: (e: typeof E) => void) => edit((d) => fn(d.escalation));
  const pct = (l: number) => (l - 1) * E.stepPercent;
  return (
    <Section
      title="Intensity curve"
      enabled={E.enabled}
      onToggle={(v) => set((e) => { e.enabled = v; })}
      help="The lock has a level from 1 to the maximum. It rises with the lock time and / or with every few penalties – and each level makes the rules stricter by a percentage. The wearer sees the level (not with sealed rules)."
    >
      <div class="grid2">
        <label class="field">
          The level rises
          <select value={E.driver} onChange={(e) => set((x) => { x.driver = (e.target as HTMLSelectElement).value as typeof E.driver; })}>
            <option value="both">with time and with penalties</option>
            <option value="time">with time</option>
            <option value="violations">with penalties</option>
          </select>
        </label>
        {E.driver !== 'violations' && <NumberField path="escalation.everyHours" label="One level up every" suffix="of lock time" duration="h" min={1} value={E.everyHours} onChange={(v) => set((x) => { x.everyHours = v ?? 24; })} />}
        {E.driver !== 'time' && <NumberField path="escalation.everyViolations" label="One level up every" suffix="penalties" min={1} value={E.everyViolations} onChange={(v) => set((x) => { x.everyViolations = v ?? 3; })} />}
        <NumberField path="escalation.stepPercent" label="Per level" suffix="% stricter" min={5} max={100} value={E.stepPercent} onChange={(v) => set((x) => { x.stepPercent = v ?? 20; })} />
        <NumberField path="escalation.maxLevel" label="Highest level" min={2} max={10} value={E.maxLevel} hint={`Level ${E.maxLevel} = +${pct(E.maxLevel)} %`} onChange={(v) => set((x) => { x.maxLevel = v ?? 5; })} />
        <NumberField path="escalation.cleanHoursDown" label="One level down after" suffix="without a penalty" duration="h" optional min={1} value={E.cleanHoursDown} onChange={(v) => set((x) => { x.cleanHoursDown = v; })} />
      </div>
      <span class="small">What gets stricter:</span>
      <div class="stack">
        {(
          [
            ['penalties', 'Time penalties (every "add time" is longer)'],
            ['toys', 'Toy intensities (still capped by your limits in XToys)'],
            ['missions', 'Random missions and teasing come more often'],
            ['deadlines', 'Required check-in intervals and forbidden-zone timings are shorter'],
            ['travel', 'Required walking / travel distances are longer'],
          ] as const
        ).map(([k, label]) => (
          <label key={k} class="check">
            <input type="checkbox" checked={E.applies[k]} onChange={(e) => set((x) => { x.applies[k] = checked(e); })} />
            {label}
          </label>
        ))}
      </div>
    </Section>
  );
}
