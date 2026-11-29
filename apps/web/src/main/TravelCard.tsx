import type { SessionView, TravelModeView } from '@lockation/core';

const MODE: Record<'still' | 'foot' | 'vehicle', string> = { still: '🧍 standing still', foot: '🚶 on foot', vehicle: '🚗 by vehicle' };
const TITLE: Record<TravelModeView['mode'], string> = { foot: '🚶 On foot', vehicle: '🚗 Vehicle' };

const time = (iso: string | undefined, tz: string) =>
  iso ? new Date(iso).toLocaleString(undefined, { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '';

/** F5 – travel on the lock page: the detected mode and, per mode, goals, required distance and a forbidden-vehicle warning. */
export function TravelCard({ view }: { view: SessionView }) {
  const T = view.travel!;
  return (
    <div class="card stack" data-testid="travel-card">
      <h2>
        🚶 Travel <span class={`badge ${T.mode === 'vehicle' ? 'warn' : T.mode === 'foot' ? 'ok' : ''}`} data-testid="travel-mode">{MODE[T.mode]}</span>
      </h2>
      {T.modes.map((m) => (
        <div class="stack" key={m.mode} style={{ gap: '4px' }}>
          <strong>{TITLE[m.mode]}</strong>
          <span class="small muted">
            total {m.totalKm.toFixed(2)} km · today {m.kmToday.toFixed(2)} km{m.goal?.dailyCapKm ? ` (counts up to ${m.goal.dailyCapKm} km)` : ''}
          </span>
          {m.goal && (
            <>
              <div class="progress"><span style={{ width: `${Math.min(100, (m.goal.pendingKm / m.goal.stepKm) * 100)}%` }} /></div>
              <span class="small muted">{m.goal.pendingKm.toFixed(2)} / {m.goal.stepKm} km to the next goal</span>
            </>
          )}
          {m.required && (
            <span class={`small ${m.required.done || m.required.doneKm >= m.required.km ? '' : 'warn-text'}`} data-testid={`travel-required-${m.mode}`}>
              {m.required.done
                ? `Required distance: done (only the first period).`
                : `Required: ${m.required.doneKm.toFixed(2)} of ${m.required.km} km${m.required.doneKm >= m.required.km ? ' ✓' : ''} – period ends ${time(m.required.periodEnd, view.timezone)}`}
            </span>
          )}
          {m.forbidden?.active && (
            <div class="notice" data-testid={`travel-forbidden-${m.mode}`}>
              {m.mode === 'vehicle' ? '🚗 Vehicle detected – not allowed.' : '🚶 Moving on foot – not allowed.'}{' '}
              {m.forbidden.penalties === 0 && m.forbidden.graceMinutes
                ? `Stop before ${time(m.forbidden.nextPenaltyAt, view.timezone)}, otherwise the penalty applies.`
                : `Penalties so far: ${m.forbidden.penalties}; next ${time(m.forbidden.nextPenaltyAt, view.timezone)} if it lasts.`}
            </div>
          )}
        </div>
      ))}
      <span class="small muted">Only background locations count – vehicle above {T.vehicleKmh} km/h (bikes too); GPS noise is ignored.</span>
    </div>
  );
}
