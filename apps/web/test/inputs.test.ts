import { describe, expect, it } from 'vitest';
import { DISTANCE_UNITS, DURATION_UNITS, joinValue, splitValue, usableUnits } from '../src/config/inputs.js';

async function mount(vnode: (h: typeof import('preact').h) => import('preact').VNode<any>) {
  const { h, render } = await import('preact');
  const el = document.createElement('div');
  document.body.appendChild(el);
  render(vnode(h), el);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { el, flush, unmount: () => { render(null, el); el.remove(); } };
}

const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('split values', () => {
  it('splits and joins durations and distances; hides units bigger than the maximum', () => {
    expect(splitValue(1590, DURATION_UNITS.min)).toEqual([1, 2, 30]); // 1 d 2 h 30 min
    expect(joinValue([1, 2, 30], DURATION_UNITS.min)).toBe(1590);
    expect(splitValue(2300, DISTANCE_UNITS.m)).toEqual([2, 300]);
    expect(splitValue(2.3, DISTANCE_UNITS.km)).toEqual([2, 300]); // stored in km
    expect(joinValue([2, 300], DISTANCE_UNITS.km)).toBe(2.3);
    expect(splitValue(30, DURATION_UNITS.h)).toEqual([1, 6]);
    expect(usableUnits(DURATION_UNITS.min, 45).map((u) => u.key)).toEqual(['min']);
    expect(usableUnits(DURATION_UNITS.min, 720).map((u) => u.key)).toEqual(['h', 'min']);
    expect(usableUnits(DISTANCE_UNITS.m, 300).map((u) => u.key)).toEqual(['m']);
  });
});

describe('NumInput', () => {
  it('can be cleared and retyped ("2" → "" → "10"); the range is only enforced when leaving', async () => {
    const { NumInput } = await import('../src/config/inputs.js');
    const seen: (number | undefined)[] = [];
    let value: number | undefined = 2;
    const m = await mount((h) => h(NumInput, { value, min: 2, max: 1000, onChange: (v) => { seen.push(v); value = v; } }));
    const input = m.el.querySelector('input') as HTMLInputElement;
    input.dispatchEvent(new Event('focus'));
    type(input, '');
    expect(seen).toEqual([]); // not optional: nothing is stored while empty
    type(input, '1');
    type(input, '10');
    expect(seen).toEqual([1, 10]);
    input.dispatchEvent(new Event('blur'));
    expect(seen).toEqual([1, 10]); // 10 is in range
    m.unmount();
  });

  it('a value below the minimum is corrected when leaving; optional empty = undefined', async () => {
    const { NumInput } = await import('../src/config/inputs.js');
    const seen: (number | undefined)[] = [];
    const m = await mount((h) => h(NumInput, { value: 5, min: 2, optional: true, onChange: (v) => seen.push(v) }));
    const input = m.el.querySelector('input') as HTMLInputElement;
    input.dispatchEvent(new Event('focus'));
    type(input, '');
    type(input, '1');
    input.dispatchEvent(new Event('blur'));
    expect(seen).toEqual([undefined, 1, 2]);
    m.unmount();
  });
});

describe('SplitInput', () => {
  it('one box per unit; editing a box changes the stored total', async () => {
    const { SplitInput } = await import('../src/config/inputs.js');
    const seen: (number | undefined)[] = [];
    const m = await mount((h) => h(SplitInput, { value: 90, units: DURATION_UNITS.min, max: 10_080, onChange: (v) => seen.push(v) }));
    const inputs = [...m.el.querySelectorAll('input')] as HTMLInputElement[];
    expect(inputs.map((i) => i.value)).toEqual(['', '1', '30']); // 0 d 1 h 30 min
    expect([...m.el.querySelectorAll('.unit')].map((u) => u.textContent)).toEqual(['d', 'h', 'min']);
    type(inputs[1]!, '2');
    expect(seen).toEqual([150]);
    m.unmount();
  });
});
