import type { KeyHuntAction, SessionView } from '@lockation/core';
import { useState } from 'preact/hooks';
import type { Backend } from '../lib/backend.js';
import { clockTime, formatCountdown, useNow } from '../lib/time-ui.js';

/** F35 – the key hunt on the lock page. */
export function KeyHuntCard({ view, backend, onView, onError }: { view: SessionView; backend: Backend; onView: (v: SessionView) => void; onError: (m: string) => void }) {
  const K = view.keyHunt!;
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const act = async (action: KeyHuntAction) => {
    setBusy(true);
    try {
      onView(await backend.keyHuntAction(action));
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const left = K.dueAt ? Date.parse(K.dueAt) - now : 0;
  return (
    <div class={`card${K.status === 'active' ? ' mission-active' : ''}`} data-testid="keyhunt-card">
      <h2>
        🔑 Key hunt{' '}
        {K.status === 'found' ? <span class="badge ok">found</span> : K.status === 'givenUp' ? <span class="badge bad">given up</span> : K.status === 'active' && K.dueAt ? <span class={`badge ${left < 10 * 60_000 ? 'bad' : 'warn'}`}>{left > 0 ? formatCountdown(left) : 'time is up'}</span> : null}
      </h2>
      {K.status === 'waiting' && (
        <p style={{ margin: 0 }}>
          Unlocking is blocked until the key is found. The hunt starts <strong>{K.starts}</strong>.
        </p>
      )}
      {K.status === 'active' && (
        <>
          <p style={{ margin: 0 }} data-testid="keyhunt-active">
            Find the key!{' '}
            {K.circle ? 'It is inside the circle on the map – the circle gets smaller over time.' : K.toyGuide ? K.toyGuide.text : K.hint ? <strong>{K.hint}</strong> : 'Send a location to get a hint.'}
            {K.toyGuide?.distance && <> Distance: <strong>{K.toyGuide.distance}</strong>.</>}
            {K.dueAt && <> By <strong>{clockTime(K.dueAt, view.timezone, now)}</strong>.</>}
          </p>
          {K.target && <p class="small muted" style={{ margin: 0 }}>You see the key's place on the map{K.target.name ? ` ("${K.target.name}")` : ''} – the wearer doesn't.</p>}
        </>
      )}
      {K.status === 'found' && <p style={{ margin: 0 }}>The key was found{K.foundAt ? ` at ${clockTime(K.foundAt, view.timezone, now)}` : ''} – unlocking is possible.</p>}
      {K.status === 'givenUp' && (
        <p style={{ margin: 0 }} data-testid="keyhunt-given-up">
          The key hunt was given up{K.givenUpAt ? ` at ${clockTime(K.givenUpAt, view.timezone, now)}` : ''} – it counted as failed. It no longer blocks unlocking.
        </p>
      )}
      <div class="row">
        {K.actions.includes('start') && (
          <button class="primary" disabled={busy} data-testid="keyhunt-start" onClick={() => confirm('Start the key hunt now?') && act('start')}>
            ▶ Start the key hunt
          </button>
        )}
        {K.actions.includes('newTarget') && (
          <button
            disabled={busy}
            data-testid="keyhunt-new-target"
            onClick={() => confirm(`Can't reach the key's place? It moves somewhere else.${K.rerollCost !== 'nothing' ? `\n\nThis costs: ${K.rerollCost}.` : ''}`) && act('newTarget')}
          >
            🔄 Can't reach it – move the key{K.rerollCost !== 'nothing' ? ` (${K.rerollCost})` : ''}
          </button>
        )}
        {K.actions.includes('giveUp') && (
          <button
            class="danger"
            disabled={busy}
            data-testid="keyhunt-give-up"
            onClick={() => confirm(`Give up the key hunt? It counts as failed.${K.giveUpCost !== 'nothing' ? `

This costs: ${K.giveUpCost}.` : ''}`) && act('giveUp')}
          >
            🏳 Give up{K.giveUpCost !== 'nothing' ? ` (${K.giveUpCost})` : ''}
          </button>
        )}
      </div>
    </div>
  );
}
