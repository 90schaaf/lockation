/**
 * Number inputs that can be cleared while typing (the value is only corrected when leaving the field); durations in
 * one box typed like a timer ("1d 02:30"); distances in one box ("150 m", "2.3 km"). The stored value keeps its unit
 * (minutes, hours, metres or kilometres); only the input changes.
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

// ---------- one box, typed like a timer ----------

const pad2 = (n: number) => String(n).padStart(2, '0');

/** A value as timer digits ("1d 02:30" → "10230"; hours base "1d 06 h" → "106"). */
export function durationDigits(value: number, base: 'min' | 'h'): string {
  const v = Math.max(0, Math.round(value));
  if (base === 'h') {
    const d = Math.floor(v / 24);
    const h = v % 24;
    return (d ? `${d}${pad2(h)}` : `${h}`).replace(/^0+/, '');
  }
  const d = Math.floor(v / 1440);
  const h = Math.floor((v % 1440) / 60);
  const m = v % 60;
  return (d ? `${d}${pad2(h)}${pad2(m)}` : h ? `${h}${pad2(m)}` : `${m}`).replace(/^0+/, '');
}

/** Timer digits as a value: the last two digits are minutes (hours base: hours), the two before hours, the rest days. */
export function durationFromDigits(digits: string, base: 'min' | 'h'): number {
  const n = (s: string) => (s ? Number(s) : 0);
  if (base === 'h') return n(digits.slice(0, -2)) * 24 + n(digits.slice(-2));
  return n(digits.slice(0, -4)) * 1440 + n(digits.slice(-4, -2)) * 60 + n(digits.slice(-2));
}

/** "1d 02:30", "1:30", "0:05" – hours base: "1d 06 h", "6 h". */
export function durationText(digits: string, base: 'min' | 'h'): string {
  if (!digits) return '';
  if (base === 'h') {
    const d = digits.slice(0, -2);
    const h = digits.slice(-2);
    return d ? `${Number(d)}d ${h.padStart(2, '0')} h` : `${Number(h)} h`;
  }
  const p = digits.padStart(3, '0');
  const d = p.slice(0, -4);
  const h = p.slice(-4, -2);
  const m = p.slice(-2);
  return d ? `${Number(d)}d ${h.padStart(2, '0')}:${m}` : `${Number(h || '0')}:${m}`;
}

export interface DurationBoxProps {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  /** Unit of the stored value. */
  base?: 'min' | 'h';
  min?: number;
  max?: number;
  optional?: boolean;
  label?: string;
  disabled?: boolean;
  'data-testid'?: string;
}

/**
 * A duration in one box, typed like a timer: digits come in from the right (1 → 0:01, 13 → 0:13, 130 → 1:30,
 * 10230 → 1d 02:30); backspace removes the last digit. Tidied up and kept in range when leaving the field.
 */
export function DurationBox(p: DurationBoxProps) {
  const base = p.base ?? 'min';
  const [digits, setDigitsState] = useState<string | null>(null);
  const ref = useRef<string | null>(null);
  const setDigits = (d: string | null) => {
    ref.current = d;
    setDigitsState(d);
  };
  const shown = digits ?? (p.value === undefined ? '' : durationDigits(p.value, base));
  const maxDigits = base === 'h' ? 5 : 7;
  return (
    <span class="unit-box" data-testid={p['data-testid']}>
      <input
        type="text"
        inputMode="numeric"
        class="num timer"
        disabled={p.disabled}
        aria-label={p.label ?? 'duration'}
        placeholder={p.optional ? 'off' : base === 'h' ? '0 h' : '0:00'}
        value={durationText(shown, base)}
        onFocus={() => setDigits(shown)}
        onInput={(e) => {
          const el = e.target as HTMLInputElement;
          const d = el.value.replace(/\D/g, '').replace(/^0+/, '').slice(-maxDigits);
          setDigits(d);
          el.value = durationText(d, base);
          el.setSelectionRange(el.value.length, el.value.length);
          if (!d) {
            if (p.optional) p.onChange(undefined);
            return;
          }
          p.onChange(durationFromDigits(d, base));
        }}
        onBlur={() => {
          const d = ref.current;
          setDigits(null);
          if (d === null || d === '') return; // optional: already "off"; otherwise back to the value
          const v = durationFromDigits(d, base);
          const fixed = clamp(v, p.min, p.max);
          if (fixed !== v) p.onChange(fixed);
        }}
      />
      <span class="unit">{base === 'h' ? 'd h' : 'd h:mm'}</span>
    </span>
  );
}

// ---------- one box for distances ----------

/** Metres → "150" (m) or "2.3" (km): below 1 km in metres, above in km with up to 3 decimals. */
export function distanceParts(metres: number): { text: string; unit: 'm' | 'km' } {
  if (metres >= 1000) return { text: String(Math.round(metres) / 1000), unit: 'km' };
  return { text: String(Math.round(metres)), unit: 'm' };
}

type DistanceEdit = { text: string; unit: 'm' | 'km' };

export interface DistanceBoxProps {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  /** Unit of the stored value. */
  base: 'm' | 'km';
  min?: number;
  max?: number;
  optional?: boolean;
  label?: string;
  disabled?: boolean;
}

/**
 * A distance in one box: "150 m" below 1 km, "2.3 km" above – the unit inside the box can be tapped to switch it; the
 * number is read in that unit and shown in the right one when leaving the field (1500 m → 1.5 km).
 */
export function DistanceBox(p: DistanceBoxProps) {
  const toM = (v: number) => (p.base === 'km' ? v * 1000 : v);
  const fromM = (m: number) => (p.base === 'km' ? Math.round(m) / 1000 : Math.round(m));
  const maxM = p.max === undefined ? undefined : toM(p.max);
  const canKm = maxM === undefined || maxM >= 1000;
  const [edit, setEditState] = useState<DistanceEdit | null>(null);
  const ref = useRef<DistanceEdit | null>(null);
  const setEdit = (e: DistanceEdit | null) => {
    ref.current = e;
    setEditState(e);
  };
  const idle: DistanceEdit = p.value === undefined ? { text: '', unit: p.base === 'km' && canKm ? 'km' : 'm' } : distanceParts(toM(p.value));
  const cur = edit ?? idle;
  const emit = (text: string, unit: 'm' | 'km') => {
    if (text.trim() === '') {
      if (p.optional) p.onChange(undefined);
      return;
    }
    const n = toNumber(text);
    if (Number.isFinite(n)) p.onChange(fromM(unit === 'km' ? n * 1000 : n));
  };
  return (
    <span
      class="unit-box"
      onFocusOut={(e) => {
        const next = (e as FocusEvent).relatedTarget as Node | null;
        if (next && (e.currentTarget as HTMLElement).contains(next)) return;
        const c = ref.current;
        setEdit(null);
        if (!c || c.text.trim() === '') return;
        const n = toNumber(c.text);
        if (!Number.isFinite(n)) return;
        const v = fromM(c.unit === 'km' ? n * 1000 : n);
        const fixed = clamp(v, p.min, p.max);
        if (fixed !== v) p.onChange(fixed);
      }}
    >
      <input
        type="text"
        inputMode="decimal"
        class="num"
        disabled={p.disabled}
        aria-label={p.label ?? 'distance'}
        placeholder={p.optional ? 'off' : '0'}
        value={cur.text}
        onFocus={() => ref.current === null && setEdit(cur)}
        onInput={(e) => {
          const text = (e.target as HTMLInputElement).value;
          const next = { text, unit: (ref.current ?? cur).unit };
          setEdit(next);
          emit(text, next.unit);
        }}
      />
      <button
        type="button"
        class="unit unit-toggle"
        disabled={p.disabled || !canKm}
        title={canKm ? 'Tap to switch between m and km' : undefined}
        aria-label={`unit: ${cur.unit}${canKm ? ' (tap to switch)' : ''}`}
        onClick={() => {
          const c = ref.current ?? cur;
          const next: DistanceEdit = { text: c.text, unit: c.unit === 'km' ? 'm' : 'km' };
          setEdit(next);
          emit(next.text, next.unit);
        }}
      >
        {cur.unit}
      </button>
    </span>
  );
}
