/** ntfy push notifications: wearer warnings and keyholder events. */
import type { SessionView } from '@lockation/core';
import { useMemo, useState } from 'preact/hooks';
import { ApiError, type Backend, type NotificationSetup } from '../lib/backend.js';
import { detectPlatform } from '../lib/platform.js';
import { qrSvg } from './TrackingCard.js';

export const NTFY_IOS = 'https://apps.apple.com/app/ntfy/id1625396347';
export const NTFY_ANDROID = 'https://play.google.com/store/apps/details?id=io.heckel.ntfy';

export function NotificationsCard({ view, backend, onView, onError }: { view: SessionView; backend: Backend; onView: (v: SessionView) => void; onError: (msg: string) => void }) {
  const [setup, setSetup] = useState<NotificationSetup>();
  const [busy, setBusy] = useState(false);
  // The QR code holds the ntfy:// link: scanned with an Android phone it opens the app on the topic. (The iPhone app
  // understands no such link – there the topic is copied and added by hand.)
  const svg = useMemo(() => (setup ? qrSvg(setup.deepLink) : ''), [setup]);
  const platform = useMemo(() => detectPlatform(), []);
  const [copied, setCopied] = useState(false);
  const n = view.notifications;
  // Self-locks: wearer and keyholder are the same person – only the wearer setup is offered.
  if (!n?.available || (view.isSelfLock && view.role === 'keyholder')) return null;
  const isWearer = view.role === 'wearer';

  async function start() {
    if (n?.subscribed && !confirm('Create a new notification topic? The old subscription stops receiving messages.')) return;
    setBusy(true);
    try {
      const s = await backend.setupNotifications();
      setSetup(s);
      onView(s.view);
    } catch (e) {
      onError(e instanceof ApiError && e.code === 'notifications_unavailable' ? 'Notifications are not available on this server.' : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const [testMsg, setTestMsg] = useState<string>();
  async function test() {
    setBusy(true);
    setTestMsg(undefined);
    try {
      await backend.testNotification();
      setTestMsg('Test notification sent – it should appear in ntfy within a few seconds.');
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!confirm(isWearer ? 'Stop notifications? You will no longer be warned before penalties.' : 'Stop notifications about this lock?')) return;
    setBusy(true);
    try {
      onView(await backend.stopNotifications());
      setSetup(undefined);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="card stack" data-testid="notifications-card">
      <h2>
        🔔 Notifications <span class={`badge ${n.subscribed ? 'ok' : ''}`}>{n.subscribed ? 'set up' : 'off'}</span>
      </h2>
      <p class="small muted" style={{ margin: 0 }}>
        {isWearer
          ? 'Get a push warning before a penalty (forbidden zone, missing signal, due check-in) and when the keyholder changes the rules.'
          : 'Get a push message when the wearer is penalised, enters a forbidden zone, misses a check-in and more (choose in the configuration).'}{' '}
        No coordinates are ever sent.
      </p>
      {!setup && (
        <div class="row">
          <button class={n.subscribed ? '' : 'primary'} disabled={busy} onClick={start} data-testid="notify-setup">
            {n.subscribed ? '🔁 Set up again' : '🔔 Set up notifications'}
          </button>
          {n.subscribed && (
            <button disabled={busy} onClick={test} data-testid="notify-test">
              📨 Send test notification
            </button>
          )}
          {n.subscribed && (
            <button class="danger" disabled={busy} onClick={stop} data-testid="notify-stop">
              Stop notifications
            </button>
          )}
        </div>
      )}
      {testMsg && <p class="small" data-testid="notify-test-ok" style={{ margin: 0 }}>✅ {testMsg}</p>}
      {setup && (
        <div class="stack">
          <ol class="small" style={{ margin: 0, paddingLeft: '18px' }}>
            <li>
              Install the free <strong>ntfy</strong> app: <a href={NTFY_IOS} target="_blank" rel="noopener">iPhone</a> ·{' '}
              <a href={NTFY_ANDROID} target="_blank" rel="noopener">Android</a>
            </li>
            {platform === 'android' && <li>Tap <em>Open in ntfy</em> below (or scan the code with the phone), then subscribe and allow notifications.</li>}
            {platform === 'ios' && (
              <li>
                Tap <em>Copy topic</em> below, open ntfy, tap <strong>＋</strong>, paste the topic and tap <em>Subscribe</em> (server{' '}
                <code>ntfy.sh</code> – the default). Allow notifications when asked.
              </li>
            )}
            {platform === 'other' && (
              <li>
                <strong>Android:</strong> scan the code with the phone (opens ntfy on the topic). <strong>iPhone:</strong> in ntfy tap{' '}
                <strong>＋</strong> and type the topic below (server <code>ntfy.sh</code>).
              </li>
            )}
            <li>
              A <strong>"✅ Lockation test notification"</strong> was just sent. Didn't get it after subscribing? Tap{' '}
              <em>Send test notification</em>.
            </li>
          </ol>
          <div class="row nowrap">
            <input class="grow" readOnly value={setup.topic} aria-label="ntfy topic" data-testid="notify-topic" onFocus={(e) => (e.target as HTMLInputElement).select()} />
            <button
              data-testid="notify-copy"
              class={platform === 'ios' ? 'primary' : ''}
              onClick={async (e) => {
                const input = (e.currentTarget as HTMLElement).parentElement?.querySelector('input');
                try {
                  await navigator.clipboard.writeText(setup.topic);
                  setCopied(true);
                } catch {
                  // no clipboard access (e.g. inside Chaster's frame): select it – long-press → Copy
                  input?.focus();
                  input?.select();
                }
              }}
            >
              {copied ? '✓ Copied' : '📋 Copy topic'}
            </button>
          </div>
          {platform === 'android' && (
            <a class="btn primary" href={setup.deepLink} style={{ justifyContent: 'center' }} data-testid="notify-open">
              📲 Open in ntfy
            </a>
          )}
          {platform !== 'ios' && (
            <>
              <div style={{ maxWidth: '220px', background: '#fff', padding: '6px', borderRadius: '8px' }} dangerouslySetInnerHTML={{ __html: svg }} />
              <span class="small muted">Scan with an Android phone – opens the ntfy app on the topic.</span>
            </>
          )}
          <p class="small muted" style={{ margin: 0 }}>
            Web: <a href={setup.url} target="_blank" rel="noopener">{setup.url}</a>. Keep the topic secret – anyone who knows it can read the messages.
          </p>
          <div class="row">
            <button disabled={busy} onClick={test} data-testid="notify-test">
              📨 Send test notification
            </button>
            <button class="link" onClick={() => setSetup(undefined)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}
