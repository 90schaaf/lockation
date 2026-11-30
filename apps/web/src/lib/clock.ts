/**
 * The page's clock. Real time – except in the demo, where "⏩ skip time" moves it forward (the demo backend sets the
 * offset), so countdowns and clock times match the simulated lock.
 */
let offsetMs = 0;

export function setClockOffset(ms: number) {
  offsetMs = ms;
}

export function appNow(): number {
  return Date.now() + offsetMs;
}
