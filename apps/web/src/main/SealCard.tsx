import type { SessionView } from '@lockation/core';
import { useState } from 'preact/hooks';
import type { Backend } from '../lib/backend.js';
import { clockTime, useNow } from '../lib/time-ui.js';
import { PlacesConfirm } from './PlacesConfirm.js';

/** F29 – sealed rules on the lock page: confirming the places, peeking (wearer); the status (keyholder). */
export function SealCard({ view, backend, onView, onError }: { view: SessionView; backend: Backend; onView: (v: SessionView) => void; onError: (m: string) => void }) {
  const S = view.seal!;
  const now = useNow();
  const [busy, setBusy] = useState(false);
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
  const wearer = view.role === 'wearer';
  return (
    <div class="card stack" data-testid="seal-card">
      <h2>
        🔏 Sealed rules {S.peek.openUntil && <span class="badge warn">settings open until {clockTime(S.peek.openUntil, view.timezone, now)}</span>}
      </h2>
      {wearer && S.placesToConfirm && S.placesToConfirm.length > 0 ? (
        <PlacesConfirm
          places={S.placesToConfirm}
          busy={busy}
          intro="The rules of this lock are secret. Before they apply, here are the places they use – what each place does stays a secret. Please check that you know them and can reach them safely."
          onConfirm={() => act(() => backend.sealAction('confirmPlaces'))}
        />
      ) : (
        <p class="small" style={{ margin: 0 }}>
          {wearer
            ? 'The rules are secret: you see what something costs, what you have to do and every warning – not why.'
            : S.placesConfirmed
              ? 'The wearer sees no rules or causes – only costs, deadlines, targets and warnings.'
              : '⏳ Waiting for the wearer to confirm the places – no rule applies before that.'}
        </p>
      )}
      {wearer && S.peek.allowed && !S.placesToConfirm && (
        <button
          disabled={busy || !!S.peek.openUntil}
          data-testid="seal-peek"
          onClick={() => confirm(`Peek at the rules? The settings page opens for 15 minutes.\n\nThis costs: ${S.peek.cost}.`) && act(() => backend.sealAction('peek'))}
        >
          🔏 Peek at the rules ({S.peek.cost})
        </button>
      )}
      {S.peek.openUntil && wearer && <span class="small muted">Open the Lockation settings of this lock in Chaster now – you can look, not change.</span>}
      {S.peeks > 0 && <span class="small muted">Peeks so far: {S.peeks}.</span>}
    </div>
  );
}
