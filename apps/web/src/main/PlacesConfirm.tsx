import { LeafletMap, ZONE_COLORS } from '../components/LeafletMap.js';

/** The wearer confirms the places of a sealed lock / of the scenarios – names and positions only, no roles. */
export function PlacesConfirm({ places, busy, intro, onConfirm }: { places: { name: string; lat: number; lng: number; radiusM: number }[]; busy: boolean; intro: string; onConfirm: () => void }) {
  return (
    <div class="stack" data-testid="places-confirm">
      <p style={{ margin: 0 }}>{intro}</p>
      <LeafletMap
        circles={places.map((p, i) => ({ id: `p${i}`, lat: p.lat, lng: p.lng, radiusM: p.radiusM, color: ZONE_COLORS.neutral, label: p.name }))}
        fitKey={`confirm-${places.length}`}
        height="240px"
      />
      <ul class="small" style={{ margin: 0, paddingLeft: '18px' }}>
        {places.map((p) => (
          <li key={`${p.lat},${p.lng},${p.radiusM}`}>
            {p.name} <span class="muted">(radius {p.radiusM} m)</span>
          </li>
        ))}
      </ul>
      <button class="primary" disabled={busy} data-testid="places-confirm-button" onClick={onConfirm}>
        ✓ I know these places and can reach them
      </button>
    </div>
  );
}
