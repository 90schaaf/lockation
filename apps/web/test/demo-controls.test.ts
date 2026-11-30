import { describe, expect, it } from 'vitest';
import { appNow } from '../src/lib/clock.js';
import { MockBackend } from '../src/lib/mock-backend.js';

const DISCLAIMER = { version: 1, acceptedAt: '2026-06-01T00:00:00.000Z' };
const T0 = new Date('2026-06-01T10:00:00Z');
const memStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

/** A demo backend on a fixed real clock (10:00 UTC) with the given config changes saved. */
async function demo(patch: (c: any) => any) {
  const store = memStore();
  const b = new MockBackend(store, () => T0);
  const { config } = await b.configGet();
  await b.configSave(patch({ ...config, timezone: 'UTC', disclaimer: DISCLAIMER }));
  return { b, store };
}

describe('demo controls', () => {
  it('skip time moves the demo clock (also the page clock) and runs the cron on the way', async () => {
    const { b } = await demo((c) => ({ ...c, keyHunt: { ...c.keyHunt, enabled: true, start: { mode: 'after', afterHours: 1 }, target: { ...c.keyHunt.target, source: 'zones' } } }));
    let v = await b.session();
    expect(v.keyHunt?.status).toBe('waiting');
    v = await b.skipTime(30);
    expect(v.keyHunt?.status).toBe('waiting');
    expect(b.controls.offsetMs).toBe(30 * 60_000);
    expect(appNow() - Date.now()).toBe(30 * 60_000);
    v = await b.skipTime(60);
    expect(v.keyHunt?.status).toBe('active');
    expect(b.controls.now.toISOString()).toBe('2026-06-01T11:30:00.000Z');
    // a new backend (other page) keeps the demo clock; "reset" sets it back
    const again = new MockBackend((b as any).storage, () => T0);
    expect(again.controls.offsetMs).toBe(90 * 60_000);
    again.reset();
    expect(again.controls.offsetMs).toBe(0);
  });

  it("self-lock: no keyholder view; the timer end starts the key hunt; the sealed wearer can't open the settings", async () => {
    const { b } = await demo((c) => ({ ...c, seal: { enabled: true, peek: { allowed: true, cost: [] } }, keyHunt: { ...c.keyHunt, enabled: true, start: { mode: 'keyholder' }, target: { ...c.keyHunt.target, source: 'zones' } } }));
    b.setRole('keyholder');
    b.setSelfLock(true);
    expect(b.load().role).toBe('wearer');
    let v = await b.session();
    expect(v.isSelfLock).toBe(true);
    expect(v.keyHunt?.starts).toBe("when the lock's timer runs out"); // "keyholder" on a self-lock = timer end
    await expect(b.configGet()).rejects.toMatchObject({ status: 403 });
    b.setTimerEnd(0);
    v = await b.skipTime(1);
    expect(v.keyHunt?.status).toBe('active');
    b.setSelfLock(false);
    expect((await b.configGet()).role).toBe('keyholder');
  });
});
