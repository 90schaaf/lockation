/** Rough phone platform – for links that only one app version understands (e.g. ntfy:// is Android only). */
export type Platform = 'ios' | 'android' | 'other';

export function detectPlatform(nav: { userAgent: string; platform?: string; maxTouchPoints?: number } = navigator): Platform {
  const ua = nav.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1)) return 'ios'; // iPadOS reports a Mac
  if (/Android/i.test(ua)) return 'android';
  return 'other';
}
