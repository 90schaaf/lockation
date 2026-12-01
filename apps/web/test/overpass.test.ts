import { describe, expect, it } from 'vitest';
import { OverpassBusyError, overpassQuery } from '../src/lib/overpass.js';

const answer = (status: number, body: unknown = { elements: [] }) => new Response(JSON.stringify(body), { status });

describe('OpenStreetMap (Overpass) requests', () => {
  it('retries a busy server with growing waits, then answers', async () => {
    const calls: string[] = [];
    const waits: number[] = [];
    const seq = [answer(502), answer(504), answer(200, { elements: [1] })];
    const r = await overpassQuery('q', { fetch: (async (url: string) => (calls.push(url), seq.shift()!)) as unknown as typeof fetch, sleep: async (ms) => void waits.push(ms) });
    expect(r).toEqual({ elements: [1] });
    expect(waits).toEqual([2000, 4000]);
    expect(new Set(calls).size).toBe(1);
  });

  it('falls back to the second server; everything busy → a clear message', async () => {
    const calls: string[] = [];
    const retries: number[] = [];
    await expect(
      overpassQuery('q', { fetch: (async (url: string) => (calls.push(url), answer(502))) as unknown as typeof fetch, sleep: async () => undefined, waits: [1, 1], onRetry: (i) => retries.push(i.server) }),
    ).rejects.toBeInstanceOf(OverpassBusyError);
    expect(calls.length).toBe(6); // 3 tries × 2 servers
    expect(new Set(calls).size).toBe(2);
    expect(retries).toEqual([1, 1, 2, 2]);
  });

  it('a real error (e.g. 400, a bad query) is not retried', async () => {
    let n = 0;
    await expect(overpassQuery('q', { fetch: (async () => (n++, answer(400))) as unknown as typeof fetch, sleep: async () => undefined })).rejects.toThrow('answered 400');
    expect(n).toBe(1);
  });
});
