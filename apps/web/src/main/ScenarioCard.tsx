import type { SessionView } from '@lockation/core';
import { useState } from 'preact/hooks';
import type { Backend } from '../lib/backend.js';
import { clockTime, formatCountdown, useNow } from '../lib/time-ui.js';

const BY: Record<string, string> = { start: 'at the start', schedule: 'on schedule', random: 'at random', keyholder: 'by the keyholder', wearer: 'by the wearer', timer: 'after the timer', wheel: 'by the wheel' };

/** F28 – the active scenario (name, description, timer) and, for the keyholder, drawing / picking / ending one. */
export function ScenarioCard({ view, backend, onView, onError }: { view: SessionView; backend: Backend; onView: (v: SessionView) => void; onError: (m: string) => void }) {
  const S = view.scenario!;
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(S.list?.[0]?.id ?? '');
  const act = async (fn: () => Promise<SessionView>) => {
    setBusy(true);
    try {
      onView(await fn());
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const a = S.active;
  const left = a?.endsAt ? Date.parse(a.endsAt) - now : undefined;
  return (
    <div class="card stack" data-testid="scenario-card">
      <h2>
        🎲 Scenario{' '}
        {a?.mystery && <span class="badge warn">🕵️ mystery</span>}
        {left !== undefined && <span class="badge">{left > 0 ? formatCountdown(left) : 'ending'}</span>}
      </h2>
      {a ? (
        <>
          <p style={{ margin: 0 }} data-testid="scenario-active">
            <strong>
              {a.icon ? `${a.icon} ` : ''}
              {a.name}
            </strong>
            {a.endsAt && <span class="small muted"> – until {clockTime(a.endsAt, view.timezone, now)}</span>}
          </p>
          {a.description && <p class="small" style={{ margin: 0, whiteSpace: 'pre-line' }}>{a.description}</p>}
          {a.rulesHidden && <p class="small muted" style={{ margin: 0 }}>{a.mystery ? 'The rules are secret – the zones on the map can do something.' : 'The rules of this scenario are not shown.'}</p>}
        </>
      ) : (
        <p class="small muted" style={{ margin: 0 }} data-testid="scenario-none">
          No scenario active – {S.useBase ? 'the base rules apply.' : 'only the general settings apply.'}
        </p>
      )}
      {(S.actions.length > 0 || S.nextDrawAt) && (
        <div class="row">
          {S.actions.includes('draw') && (
            <button class="primary" disabled={busy} data-testid="scenario-draw" onClick={() => act(() => backend.scenarioAction({ type: 'draw' }))}>
              🎲 {a ? 'Draw another one' : 'Draw a scenario'}
            </button>
          )}
          {S.actions.includes('pick') && S.list && S.list.length > 0 && (
            <>
              <select value={pick} onChange={(e) => setPick((e.target as HTMLSelectElement).value)} aria-label="scenario" data-testid="scenario-pick-select">
                {S.list.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.icon ? `${x.icon} ` : ''}
                    {x.name}
                    {x.mystery ? ' 🕵️' : ''}
                  </option>
                ))}
              </select>
              <button disabled={busy || !pick} data-testid="scenario-pick" onClick={() => act(() => backend.scenarioAction({ type: 'pick', id: pick }))}>
                Start this one
              </button>
            </>
          )}
          {S.actions.includes('end') && a && (
            <button disabled={busy} data-testid="scenario-end" onClick={() => confirm(`End "${a.name}"?`) && act(() => backend.scenarioAction({ type: 'end' }))}>
              End{S.useBase ? ' (back to the base)' : ''}
            </button>
          )}
        </div>
      )}
      {S.nextDrawAt && <span class="small muted">Next draw: {clockTime(S.nextDrawAt, view.timezone, now)}</span>}
      {S.history.length > 0 && (
        <details class="small">
          <summary>Recent scenarios</summary>
          <ul style={{ margin: 0, paddingLeft: '18px' }}>
            {S.history.map((h) => (
              <li key={h.at}>
                {h.name} – {clockTime(h.at, view.timezone, now)} {BY[h.by] ?? h.by}
                {h.endedAt ? `, ended ${clockTime(h.endedAt, view.timezone, now)}` : ' (active)'}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
