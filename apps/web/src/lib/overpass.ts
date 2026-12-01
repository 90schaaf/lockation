/**
 * OpenStreetMap (Overpass) queries from the browser. The public servers are often at capacity ("502 – all query workers
 * are busy") – so: a small declared size, retries with growing waits (as the server asks for), then a second public
 * server, and a clear message when everything fails.
 */

export const OVERPASS_URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'] as const;

/** Busy / overloaded / rate limited – worth another try. */
const RETRY_STATUS = new Set([429, 502, 503, 504]);

export class OverpassBusyError extends Error {}

export interface OverpassOptions {
  fetch?: typeof fetch;
  urls?: readonly string[];
  /** Waits before the 2nd, 3rd, … try on one server (ms). */
  waits?: number[];
  /** Per try (ms). */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** "Busy – trying again in 4 s (server 1 of 2)". */
  onRetry?: (info: { waitMs: number; server: number; servers: number; status?: number }) => void;
}

/** POST a query; retries busy answers and network errors, then the next server. */
export async function overpassQuery(query: string, o: OverpassOptions = {}): Promise<unknown> {
  const doFetch = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const urls = o.urls ?? OVERPASS_URLS;
  const waits = o.waits ?? [2000, 4000, 8000];
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastStatus: number | undefined;
  for (let s = 0; s < urls.length; s++) {
    for (let attempt = 0; attempt <= waits.length; attempt++) {
      if (attempt > 0) {
        o.onRetry?.({ waitMs: waits[attempt - 1]!, server: s + 1, servers: urls.length, ...(lastStatus ? { status: lastStatus } : {}) });
        await sleep(waits[attempt - 1]!);
      }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), o.timeoutMs ?? 30_000) : undefined;
      try {
        const r = await doFetch(urls[s]!, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `data=${encodeURIComponent(query)}`,
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
        if (r.ok) return await r.json();
        lastStatus = r.status;
        if (!RETRY_STATUS.has(r.status)) throw new Error(`OpenStreetMap (Overpass) answered ${r.status}.`);
      } catch (e) {
        if (e instanceof Error && /answered \d+\.$/.test(e.message)) throw e; // a real error (e.g. a bad query) – no retry
        lastStatus = undefined; // network error / timeout – retry
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }
  throw new OverpassBusyError('OpenStreetMap is busy right now – Lockation tried several times. Please try again in a few minutes.');
}
