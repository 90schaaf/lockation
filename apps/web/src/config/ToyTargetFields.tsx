import { BODY_PARTS, TOY_TYPE_IDS, TOY_TYPES, type ToyTarget, type ToyType } from '@lockation/core';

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
