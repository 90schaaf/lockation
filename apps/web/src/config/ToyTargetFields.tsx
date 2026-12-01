import { BODY_PARTS, TOY_SHAPES, TOY_TYPE_IDS, TOY_TYPES, type ToyGuide, type ToyTarget, type ToyType } from '@lockation/core';
import { NumberField } from './editors.js';

/** Body part + toy type of a toy target (no e-stim: continuous effects are not for shocks). */
export function ToyTargetFields({ value, onChange }: { value: ToyTarget; onChange: (t: ToyTarget) => void }) {
  return (
    <>
      <label class="field">
        Body part
        <select value={value.bodyPart} onChange={(e) => onChange({ ...value, bodyPart: (e.target as HTMLSelectElement).value })}>
          <option value="all">All toys</option>
          {BODY_PARTS.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
      </label>
      <label class="field">
        Toy type
        <select value={value.toyType ?? ''} onChange={(e) => onChange({ ...value, toyType: ((e.target as HTMLSelectElement).value || undefined) as ToyType | undefined })}>
          <option value="">Any</option>
          {TOY_TYPE_IDS.filter((x) => x !== 'estim').map((x) => (
            <option key={x} value={x}>{TOY_TYPES[x].label}</option>
          ))}
        </select>
      </label>
    </>
  );
}

/** F32 – the hot / cold toy guide of a hunt or mission. */
export function ToyGuideEditor({ value: g, onChange, path }: { value: ToyGuide; onChange: (g: ToyGuide) => void; path: string }) {
  const set = (p: Partial<ToyGuide>) => onChange({ ...g, ...p });
  return (
    <div class="stack" data-testid="toy-guide-editor">
      <div class="grid2">
        <label class="field">
          Direction
          <select value={g.direction} onChange={(e) => set({ direction: (e.target as HTMLSelectElement).value as ToyGuide['direction'] })}>
            <option value="closer">Hot / cold – stronger the closer</option>
            <option value="farther">Find the calm spot – calmer the closer</option>
          </select>
        </label>
        <label class="field">
          Show the distance
          <select value={g.showDistance} onChange={(e) => set({ showDistance: (e.target as HTMLSelectElement).value as ToyGuide['showDistance'] })}>
            <option value="none">No – only the toy</option>
            <option value="band">Roughly (&lt;200 m, &lt;500 m, …)</option>
            <option value="metres">In metres</option>
          </select>
        </label>
        <NumberField path={`${path}.startM`} label="Starts at" suffix="from the target" distance="m" min={20} value={g.startM} onChange={(v) => set({ startM: v ?? 2000 })} />
        <NumberField path={`${path}.maxM`} label="Maximum within" distance="m" min={0} value={g.maxM} onChange={(v) => set({ maxM: v ?? 50 })} />
        <NumberField path={`${path}.intensity.min`} label="Intensity from" suffix="%" min={0} max={100} value={g.intensity.min} onChange={(v) => set({ intensity: { ...g.intensity, min: v ?? 0 } })} />
        <NumberField path={`${path}.intensity.max`} label="to" suffix="%" min={0} max={100} value={g.intensity.max} onChange={(v) => set({ intensity: { ...g.intensity, max: v ?? 0 } })} />
      </div>
      <div class="row">
        <ToyTargetFields value={g.target} onChange={(t) => set({ target: t })} />
        <label class="field">
          Pattern
          <select value={g.shape} onChange={(e) => set({ shape: (e.target as HTMLSelectElement).value as ToyGuide['shape'] })}>
            {TOY_SHAPES.map((sh) => (
              <option key={sh} value={sh}>{sh}</option>
            ))}
          </select>
        </label>
      </div>
      <p class="small muted" style={{ margin: 0 }}>Updates with every location (background tracking recommended); paused in a vehicle.</p>
    </div>
  );
}
