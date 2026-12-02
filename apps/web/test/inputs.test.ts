import { describe, expect, it } from 'vitest';
import { distanceParts, durationDigits, durationFromDigits, durationText } from '../src/config/inputs.js';

async function mount(vnode: (h: typeof import('preact').h) => import('preact').VNode<any>) {
  const { h, render } = await import('preact');
  const el = document.createElement('div');
  document.body.appendChild(el);
  render(vnode(h), el);
  return { el, unmount: () => { render(null, el); el.remove(); } };
}
const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('timer digits', () => {
  it('digits come in from the right: minutes, hours, days', () => {
    expect(durationText('1', 'min')).toBe('0:01');
    expect(durationText('13', 'min')).toBe('0:13');
    expect(durationText('130', 'min')).toBe('1:30');
    expect(durationText('10230', 'min')).toBe('1d 02:30');
    expect(durationFromDigits('10230', 'min')).toBe(1440 + 150);
    expect(durationFromDigits('90', 'min')).toBe(90); // 0:90 – tidied up to 1:30 when leaving
    expect(durationDigits(90, 'min')).toBe('130');
    expect(durationDigits(1590, 'min')).toBe('10230');
    expect(durationText('106', 'h')).toBe('1d 06 h');
    expect(durationFromDigits('106', 'h')).toBe(30);
    expect(distanceParts(150)).toEqual({ text: '150', unit: 'm' });
    expect(distanceParts(2300)).toEqual({ text: '2.3', unit: 'km' });
  });
});

describe('NumInput', () => {
  it('can be cleared and retyped ("2" → "" → "10"); the range is only enforced when leaving', async () => {
    const { NumInput } = await import('../src/config/inputs.js');
    const seen: (number | undefined)[] = [];
    const m = await mount((h) => h(NumInput, { value: 2, min: 2, max: 1000, onChange: (v: number | undefined) => seen.push(v) }));
    const input = m.el.querySelector('input') as HTMLInputElement;
    input.dispatchEvent(new Event('focus'));
    type(input, '');
    expect(seen).toEqual([]); // not optional: nothing is stored while empty
    type(input, '1');
    type(input, '10');
    input.dispatchEvent(new Event('blur'));
    expect(seen).toEqual([1, 10]);
    m.unmount();
  });
});

describe('DurationBox', () => {
  it('typed like a timer; tidied and kept in range when leaving', async () => {
    const { DurationBox } = await import('../src/config/inputs.js');
    const seen: (number | undefined)[] = [];
    const m = await mount((h) => h(DurationBox, { value: 45, max: 600, onChange: (v: number | undefined) => seen.push(v) }));
    const input = m.el.querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('0:45');
    input.dispatchEvent(new Event('focus'));
    type(input, '0:451'); // a "1" typed at the end
    expect(input.value).toBe('4:51');
    expect(seen.at(-1)).toBe(291);
    type(input, '4:5'); // backspace
    expect(seen.at(-1)).toBe(45);
    type(input, '0:452'); // 4:52 = 292 min
    type(input, '4:5230'); // 4d 52:30 – over the maximum, corrected when leaving
    input.dispatchEvent(new Event('blur'));
    expect(seen.at(-1)).toBe(600);
    m.unmount();
  });
});

describe('DistanceBox', () => {
  it('m below 1000 m, km from 1000 m – the same focused or not; typed in the shown unit or with "m" / "km"', async () => {
    const { DistanceBox } = await import('../src/config/inputs.js');
    const seen: (number | undefined)[] = [];
    const m = await mount((h) => h(DistanceBox, { value: 1500, base: 'm', max: 50_000, onChange: (v: number | undefined) => seen.push(v) }));
    const input = m.el.querySelector('input') as HTMLInputElement;
    const unit = () => m.el.querySelector('.unit')!.textContent;
    expect(m.el.querySelector('button')).toBeNull();
    expect([input.value, unit()]).toEqual(['1.5', 'km']);
    input.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 0));
    expect([input.value, unit()]).toEqual(['1.5', 'km']); // focused: same as before
    type(input, '2.3');
    expect(seen.at(-1)).toBe(2300); // km, as shown
    type(input, '800 m');
    await new Promise((r) => setTimeout(r, 0));
    expect([seen.at(-1), unit()]).toEqual([800, 'm']); // a typed unit wins
    type(input, '0.8');
    await new Promise((r) => setTimeout(r, 0));
    expect(seen.at(-1)).toBe(1); // "0.8" now counts in m (the typed unit stays until leaving), whole metres
    m.unmount();
  });
  it('a km field shows m below 1 km too', async () => {
    const { DistanceBox } = await import('../src/config/inputs.js');
    const seen: (number | undefined)[] = [];
    const m = await mount((h) => h(DistanceBox, { value: 0.5, base: 'km', onChange: (v: number | undefined) => seen.push(v) }));
    const input = m.el.querySelector('input') as HTMLInputElement;
    expect([input.value, m.el.querySelector('.unit')!.textContent]).toEqual(['500', 'm']);
    input.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 0));
    type(input, '750');
    expect(seen.at(-1)).toBe(0.75);
    m.unmount();
  });
});

describe('phone platform (ntfy:// links are Android only)', () => {
  it('detects iPhone, iPad (reports a Mac), Android and others', async () => {
    const { detectPlatform } = await import('../src/lib/platform.js');
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })).toBe('ios');
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe('ios');
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' })).toBe('android');
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', maxTouchPoints: 0 })).toBe('other');
  });
});
