/**
 * Number inputs that can be cleared while typing (the value is only corrected when leaving the field), and "split"
 * inputs for durations (d / h / min) and distances (km / m) – one labelled box per unit, like a clock. The stored value
 * keeps its unit (minutes, hours, metres or kilometres); only the input is split.
 */
import { useRef, useState } from 'preact/hooks';

const toNumber = (raw: string) => Number(raw.trim().replace(',', '.'));

function clamp(n: number, min?: number, max?: number) {
  let v = n;
  if (min !== undefined && v < min) v = min;
  if (max !== undefined && v > max) v = max;
  return v;
}

export interface NumInputProps {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Empty = "off" / "default" (`undefined`); otherwise an empty field goes back to the value when leaving it. */
  optional?: boolean;
  placeholder?: string;
  class?: string;
  style?: Record<string, string>;
  disabled?: boolean;
  'aria-label'?: string;
  'data-testid'?: string;
}

/**
 * A number box you can clear and retype ("2" → clear → "10"): every valid number is passed on while typing, the range
 * is only enforced when leaving the field. While empty it shows the current value as placeholder.
 */
export function NumInput(p: NumInputProps) {
  // the text being typed (a ref too, so the blur sees the latest keystroke even before a re-render)
  const [text, setTextState] = useState<string | null>(null);
  const ref = useRef<string | null>(null);
  const setText = (t: string | null) => {
    ref.current = t;
    setTextState(t);
  };
  const shown = text ?? (p.value === undefined ? '' : String(p.value));
  const integer = (p.step ?? 1) >= 1;
  return (
    <input
      type="text"
      inputMode="decimal"
      class={p.class ?? 'num'}
      style={p.style}
      disabled={p.disabled}
      aria-label={p['aria-label']}
      data-testid={p['data-testid']}
      value={shown}
      placeholder={p.placeholder ?? (p.optional ? 'off' : p.value !== undefined ? String(p.value) : undefined)}
      onFocus={() => setText(shown)}
      onInput={(e) => {
        const raw = (e.target as HTMLInputElement).value;
        setText(raw);
        if (raw.trim() === '') {
          if (p.optional) p.onChange(undefined);
          return;
        }
        const n = toNumber(raw);
        if (Number.isFinite(n)) p.onChange(n);
      }}
      onBlur={() => {
        const raw = ref.current;
        setText(null);
        if (raw === null || raw.trim() === '') return; // optional: already "off"; otherwise back to the value
        const n = toNumber(raw);
        if (!Number.isFinite(n)) return;
        const fixed = clamp(integer ? Math.round(n) : n, p.min, p.max);
        if (fixed !== n) p.onChange(fixed);
      }}
    />
  );
}

export interface SplitUnit {
  key: string;
  label: string;
  /** Size of this unit in the stored unit. */
  factor: number;
}

export const DURATION_UNITS: Record<'min' | 'h', SplitUnit[]> = {
  min: [
    { key: 'd', label: 'd', factor: 1440 },
    { key: 'h', label: 'h', factor: 60 },
    { key: 'min', label: 'min', factor: 1 },
  ],
  h: [
    { key: 'd', label: 'd', factor: 24 },
    { key: 'h', label: 'h', factor: 1 },
  ],
};
export const DISTANCE_UNITS: Record<'m' | 'km', SplitUnit[]> = {
  m: [
    { key: 'km', label: 'km', factor: 1000 },
    { key: 'm', label: 'm', factor: 1 },
  ],
  km: [
    { key: 'km', label: 'km', factor: 1 },
    { key: 'm', label: 'm', factor: 0.001 },
  ],
};

/** The value split into the units (the last unit takes the rest). */
export function splitValue(value: number, units: SplitUnit[]): number[] {
  let rest = value;
  return units.map((u, i) => {
    if (i === units.length - 1) return Math.round((rest / u.factor) * 1000) / 1000;
    const n = Math.floor(rest / u.factor + 1e-9);
    rest -= n * u.factor;
    return n;
  });
}

export const joinValue = (parts: number[], units: SplitUnit[]) => Math.round(parts.reduce((a, n, i) => a + n * units[i]!.factor, 0) * 1e6) / 1e6;

/** Units that make sense for the range (a unit bigger than the maximum is hidden; the smallest always stays). */
export function usableUnits(units: SplitUnit[], max?: number): SplitUnit[] {
  const u = units.filter((x, i) => i === units.length - 1 || max === undefined || x.factor <= max);
  return u.length ? u : units.slice(-1);
}

export interface SplitInputProps {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  units: SplitUnit[];
  min?: number;
  max?: number;
  optional?: boolean;
  label?: string;
  disabled?: boolean;
  'data-testid'?: string;
}

/** One labelled box per unit (e.g. [2] km [300] m); empty boxes count as 0. */
export function SplitInput(p: SplitInputProps) {
  const units = usableUnits(p.units, p.max);
  const [texts, setTextsState] = useState<string[] | null>(null);
  const ref = useRef<string[] | null>(null);
  const setTexts = (t: string[] | null) => {
    ref.current = t;
    setTextsState(t);
  };
  const parts = p.value === undefined ? units.map(() => '') : splitValue(p.value, units).map((n) => (n ? String(n) : ''));
  const shown = texts ?? parts;
  const allEmpty = (t: string[]) => t.every((x) => x.trim() === '');
  const total = (t: string[]) => joinValue(t.map((x) => (x.trim() === '' ? 0 : toNumber(x))), units);
  return (
    <span
      class="split-input"
      data-testid={p['data-testid']}
      onFocusIn={() => ref.current === null && setTexts(parts)}
      onFocusOut={(e) => {
        const next = (e as FocusEvent).relatedTarget as Node | null;
        if (next && (e.currentTarget as HTMLElement).contains(next)) return;
        const t = ref.current;
        setTexts(null);
        if (!t || allEmpty(t)) return;
        const v = total(t);
        if (!Number.isFinite(v)) return;
        const fixed = clamp(v, p.min, p.max);
        if (fixed !== v) p.onChange(fixed);
      }}
    >
      {units.map((u, i) => (
        <label key={u.key} class="split-part">
          <input
            type="text"
            inputMode="decimal"
            class="num"
            disabled={p.disabled}
            aria-label={`${p.label ?? 'value'} (${u.label})`}
            placeholder={p.value === undefined && p.optional ? (i === units.length - 1 ? 'off' : '') : '0'}
            value={shown[i]}
            onInput={(e) => {
              const t = [...(ref.current ?? parts)];
              t[i] = (e.target as HTMLInputElement).value;
              setTexts(t);
              if (allEmpty(t)) {
                if (p.optional) p.onChange(undefined);
                return;
              }
              const v = total(t);
              if (Number.isFinite(v)) p.onChange(v);
            }}
          />
          <span class="unit">{u.label}</span>
        </label>
      ))}
    </span>
  );
}
