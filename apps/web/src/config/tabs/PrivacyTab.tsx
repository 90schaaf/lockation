import { ConsequenceEditor } from '../editors.js';
import { checked, type TabProps } from '../shared.js';

export function PrivacyTab({ config, edit, running, commands }: TabProps) {
  const S = config.seal;
  return (
    <>
    <div class="card stack">
      <h2>Privacy</h2>
      <label class="check">
        <input type="radio" name="priv" checked={config.privacy.coordinates === 'zone_only'} onChange={() => edit((d) => { d.privacy.coordinates = 'zone_only'; })} />
        Zones only – store which zones the wearer was in, never coordinates
      </label>
      <label class="check">
        <input type="radio" name="priv" checked={config.privacy.coordinates === 'exact'} disabled={running && config.privacy.coordinates !== 'exact'} onChange={() => edit((d) => { d.privacy.coordinates = 'exact'; })} />
        Exact – the keyholder can see each check-in on a map
      </label>
      <p class="small muted">
        The wearer sees this setting before accepting the lock and can switch to "zones only" at any time. Exact sharing cannot be enabled while the lock is running. All location history is deleted when the lock ends.
      </p>
      <p class="small muted">
        Safety check: the coordinates of your zones and checkpoints (never the wearer's location) are looked up in OpenStreetMap (Overpass, Nominatim) to warn about places that are hard to reach.
      </p>
    </div>
    <div class="card stack" data-testid="seal-settings">
      <h2>🔏 Sealed rules</h2>
      <label class="check">
        <input type="checkbox" checked={S.enabled} disabled={running && S.enabled} onChange={(e) => edit((d) => { d.seal.enabled = checked(e); })} />
        <span>
          <strong>Seal the rules</strong> – the wearer sees no rules and no causes, only what something costs, what to do (deadlines, targets, hints) and every warning.
          Zones are shown without their roles; the wearer confirms the places first. Especially for self-locks: you won't know your own rules.
        </span>
      </label>
      {S.enabled && (
        <>
          <label class="check">
            <input type="checkbox" checked={S.peek.allowed} onChange={(e) => edit((d) => { d.seal.peek.allowed = checked(e); })} />
            The wearer may peek at the rules (the settings page opens for 15 minutes) – at this cost:
          </label>
          {S.peek.allowed && <ConsequenceEditor label="Cost of a peek" value={S.peek.cost} commands={commands} onChange={(v) => edit((d) => { d.seal.peek.cost = v; })} />}
        </>
      )}
      <p class="small muted" style={{ margin: 0 }}>{running && S.enabled ? 'The seal cannot be removed while the lock is running.' : 'Set it before the lock starts – it cannot be removed while the lock is running.'}</p>
    </div>
    </>
  );
}
