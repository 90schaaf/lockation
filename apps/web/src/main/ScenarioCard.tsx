import type { SessionView } from '@lockation/core';
import { useState } from 'preact/hooks';
import { LeafletMap, ZONE_COLORS } from '../components/LeafletMap.js';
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
      {S.placesToConfirm && S.placesToConfirm.length > 0 && (
        <div class="stack" data-testid="scenario-confirm">
          <p style={{ margin: 0 }}>
            <strong>Before the scenarios start:</strong> these are the places they may send you to. What each place does stays a secret – please check that you know them
            and can reach them safely.
          </p>
          <LeafletMap
            circles={S.placesToConfirm.map((p, i) => ({ id: `p${i}`, lat: p.lat, lng: p.lng, radiusM: p.radiusM, color: ZONE_COLORS.neutral, label: p.name }))}
            fitKey={`confirm-${S.placesToConfirm.length}`}
            height="240px"
          />
          <ul class="small" style={{ margin: 0, paddingLeft: '18px' }}>
            {S.placesToConfirm.map((p) => (
              <li key={`${p.lat},${p.lng}`}>{p.name} <span class="muted">(radius {p.radiusM} m)</span></li>
            ))}
          </ul>
          <button class="primary" disabled={busy} data-testid="scenario-confirm-places" onClick={() => act(() => backend.scenarioAction({ type: 'confirmPlaces' }))}>
            ✓ I know these places and can reach them
          </button>
        </div>
      )}
      {S.trackingNeeded && view.role === 'wearer' && (
        <p class="small warn-text" style={{ margin: 0 }} data-testid="scenario-tracking-needed">
          📡 Some scenarios use background tracking – please set up OwnTracks on the 📡 card below and send a first location.{' '}
          {S.trackingFirst ? 'No scenario starts before that' : 'Until then only scenarios without tracking are drawn'}, and a missing signal costs nothing meanwhile.
        </p>
      )}
      {S.trackingNeeded && view.role === 'keyholder' && (
        <p class="small warn-text" style={{ margin: 0 }}>📡 The wearer has not set up background tracking yet – {S.trackingFirst ? 'no scenario is drawn' : 'scenarios with tracking are not drawn'} before that.</p>
      )}
      {!S.placesConfirmed && view.role === 'keyholder' && (
        <p class="small warn-text" style={{ margin: 0 }} data-testid="scenario-waiting">⏳ Waiting for the wearer to confirm the places of the scenarios – no scenario is drawn before that.</p>
      )}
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
          {S.actions.includes('giveUp') && a && (
            <button
              class="danger"
              disabled={busy}
              data-testid="scenario-give-up"
              onClick={() => confirm(`Give up "${a.name}"?\n\nThis costs: ${a.giveUpCost ?? 'nothing'}.`) && act(() => backend.scenarioAction({ type: 'giveUp' }))}
            >
              🏳 Give up this scenario
            </button>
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
                {h.endedAt ? `, ${h.gaveUp ? 'given up' : 'ended'} ${clockTime(h.endedAt, view.timezone, now)}` : ' (active)'}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
