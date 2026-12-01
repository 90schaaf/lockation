import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'preact/hooks';

export interface MapCircle {
  id: string;
  lat: number;
  lng: number;
  radiusM: number;
  color: string;
  label?: string;
  draggable?: boolean;
  /** A handle on the edge changes the radius (mouse and touch). */
  resizable?: boolean;
  minRadiusM?: number;
  maxRadiusM?: number;
  selected?: boolean;
  /** A 🗑 on the edge (below the ◇) deletes it (no question asked). */
  deletable?: boolean;
  dashed?: boolean;
  /** Always show the label (e.g. numbered hunt checkpoints). */
  permanentLabel?: boolean;
}

export interface MapPoint {
  id: string;
  lat: number;
  lng: number;
  color: string;
  label?: string;
  accuracy?: number;
}

/** The point on the east edge of a circle. */
function edgePoint(centre: L.LatLng, radiusM: number): L.LatLng {
  return L.latLng(centre.lat, centre.lng + radiusM / (111_320 * Math.cos((centre.lat * Math.PI) / 180)));
}

/** On the selected circle the ◇ sits a little above the east point and the 🗑 just below it – both on the line. */
const PAIR_DY_PX = 15;

/**
 * Where an edge handle sits – always exactly on the circle's line, at any zoom: the east point, or `dy` pixels above
 * (negative) / below it along the line. On a circle smaller than that on screen they go to its top / bottom.
 */
function edgeHandlePoint(m: L.Map | undefined, centre: L.LatLng, radiusM: number, dy = 0): L.LatLng {
  const edge = edgePoint(centre, radiusM);
  if (!m || dy === 0) return edge;
  const c = m.latLngToLayerPoint(centre);
  const r = m.latLngToLayerPoint(edge).x - c.x;
  const a = Math.asin(Math.min(1, Math.abs(dy) / Math.max(r, 1))) * Math.sign(dy);
  return m.layerPointToLatLng(L.point(c.x + r * Math.cos(a), c.y + r * Math.sin(a)));
}

/** A white trash can (drawn, so it can be white on red). */
const TRASH_SVG =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><path d="M10 10v7M14 10v7"/></svg>';

const radiusText = (m: number) => (m >= 1000 ? `${Math.round(m / 10) / 100} km` : `${Math.round(m)} m`);

export interface LeafletMapProps {
  circles?: MapCircle[];
  points?: MapPoint[];
  /** Changing this value re-fits the map to all shapes. */
  fitKey?: string;
  center?: { lat: number; lng: number };
  height?: string;
  onClick?: (p: { lat: number; lng: number }) => void;
  onCircleClick?: (id: string) => void;
  onCircleMove?: (id: string, p: { lat: number; lng: number }) => void;
  /** The radius was changed with the edge handle (metres). */
  onCircleResize?: (id: string, radiusM: number) => void;
  /** The 🗑 of a deletable circle was tapped. */
  onCircleDelete?: (id: string) => void;
}

const OSM = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';

export function LeafletMap(props: LeafletMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map>();
  const layer = useRef<L.LayerGroup>();
  /** Puts every ◇ back in place (after zooming). */
  const placeEdges = useRef<(() => void)[]>([]);
  const handlers = useRef(props);
  handlers.current = props;

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: true }).setView(
      [props.center?.lat ?? 47.3769, props.center?.lng ?? 8.5417],
      14,
    );
    L.tileLayer(OSM, { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => handlers.current.onClick?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
    layer.current = L.layerGroup().addTo(m);
    // keep the ◇ / 🗑 on the line while and after zooming (their spacing is in pixels)
    m.on('zoom zoomend', () => placeEdges.current.forEach((f) => f()));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
    };
  }, []);

  // Sync shapes
  useEffect(() => {
    const g = layer.current;
    if (!g) return;
    g.clearLayers();
    placeEdges.current = [];
    for (const c of props.circles ?? []) {
      const circle = L.circle([c.lat, c.lng], {
        radius: c.radiusM,
        color: c.color,
        weight: c.selected ? 4 : 2,
        fillOpacity: c.selected ? 0.3 : 0.15,
        dashArray: c.dashed ? '6 6' : undefined,
      }).addTo(g);
      if (c.label) circle.bindTooltip(c.label, { permanent: !!c.permanentLabel, direction: c.permanentLabel ? 'center' : 'top', className: c.permanentLabel ? 'map-label' : undefined });
      circle.on('click', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        // Pages that select zones (config) get the zone; elsewhere a click inside a zone is a normal map click
        // (e.g. the demo sets the fake position there).
        if (handlers.current.onCircleClick) handlers.current.onCircleClick(c.id);
        else handlers.current.onClick?.({ lat: e.latlng.lat, lng: e.latlng.lng });
      });
      let trash: L.Marker | undefined;
      if (c.deletable) {
        // 🗑 on the edge, below the ◇: one tap deletes
        trash = L.marker(edgeHandlePoint(map.current, L.latLng(c.lat, c.lng), c.radiusM, c.resizable ? PAIR_DY_PX : 0), {
          zIndexOffset: 1000, // above the ● on small circles
          icon: L.divIcon({ className: 'map-trash', html: `<span title="Delete">${TRASH_SVG}</span>`, iconSize: [26, 26] }),
          keyboard: true,
          title: 'Delete',
        }).addTo(g);
        trash.on('click', (e: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(e);
          handlers.current.onCircleDelete?.(c.id);
        });
        placeEdges.current.push(() => trash!.setLatLng(edgeHandlePoint(map.current, circle.getLatLng(), circle.getRadius(), c.resizable ? PAIR_DY_PX : 0)));
      }
      let edge: L.Marker | undefined;
      if (c.draggable && c.resizable) {
        // ◇ on the east edge: drag it to change the radius (shown live). On a circle that is small on screen it sits a bit
        // further out – the radius then changes by how far it is dragged.
        const up = c.deletable ? -PAIR_DY_PX : 0;
        edge = L.marker(edgeHandlePoint(map.current, L.latLng(c.lat, c.lng), c.radiusM, up), {
          draggable: true,
          zIndexOffset: 1000, // above the ● on small circles
          icon: L.divIcon({ className: 'map-resize', html: `<span style="border-color:${c.color}"></span>`, iconSize: [26, 26] }),
        }).addTo(g);
        edge.bindTooltip(radiusText(c.radiusM), { direction: 'right', offset: [12, 0] });
        const place = () => edge!.setLatLng(edgeHandlePoint(map.current, circle.getLatLng(), circle.getRadius(), up));
        placeEdges.current.push(place);
        let start = { r: c.radiusM, d: 0 };
        const radiusAt = (p: L.LatLng) => {
          const r = Math.round(start.r + circle.getLatLng().distanceTo(p) - start.d);
          return Math.min(c.maxRadiusM ?? Infinity, Math.max(c.minRadiusM ?? 1, r < 1000 ? Math.round(r / 5) * 5 : Math.round(r / 10) * 10));
        };
        edge.on('dragstart', () => {
          start = { r: circle.getRadius(), d: circle.getLatLng().distanceTo(edge!.getLatLng()) };
        });
        edge.on('drag', (e) => {
          const r = radiusAt((e.target as L.Marker).getLatLng());
          circle.setRadius(r);
          trash?.setLatLng(edgeHandlePoint(map.current, circle.getLatLng(), r, PAIR_DY_PX));
          edge!.setTooltipContent(radiusText(r));
          edge!.openTooltip();
        });
        edge.on('dragend', (e) => {
          const r = radiusAt((e.target as L.Marker).getLatLng());
          circle.setRadius(r);
          place();
          handlers.current.onCircleResize?.(c.id, r);
        });
      }
      if (c.draggable) {
        const handle = L.marker([c.lat, c.lng], {
          draggable: true,
          icon: L.divIcon({ className: 'map-handle', html: `<span style="background:${c.color}"></span>`, iconSize: [22, 22] }),
        }).addTo(g);
        handle.on('click', () => handlers.current.onCircleClick?.(c.id)); // the ● selects too
        handle.on('drag', (e) => {
          const p = (e.target as L.Marker).getLatLng();
          circle.setLatLng(p);
          edge?.setLatLng(edgeHandlePoint(map.current, p, circle.getRadius(), c.deletable ? -PAIR_DY_PX : 0));
          trash?.setLatLng(edgeHandlePoint(map.current, p, circle.getRadius(), c.resizable ? PAIR_DY_PX : 0));
        });
        handle.on('dragend', (e) => {
          const p = (e.target as L.Marker).getLatLng();
          handlers.current.onCircleMove?.(c.id, { lat: p.lat, lng: p.lng });
        });
      }
    }
    for (const p of props.points ?? []) {
      if (p.accuracy) L.circle([p.lat, p.lng], { radius: p.accuracy, color: p.color, weight: 1, fillOpacity: 0.08 }).addTo(g);
      const m = L.circleMarker([p.lat, p.lng], { radius: 7, color: '#fff', weight: 2, fillColor: p.color, fillOpacity: 1 }).addTo(g);
      if (p.label) m.bindTooltip(p.label, { direction: 'top' });
    }
  }, [props.circles, props.points]);

  // Fit bounds
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const shapes: L.LatLngExpression[] = [
      ...(props.circles ?? []).flatMap((c) => {
        const b = L.latLng(c.lat, c.lng).toBounds(c.radiusM * 2);
        return [b.getNorthWest(), b.getSouthEast()];
      }),
      ...(props.points ?? []).map((p) => L.latLng(p.lat, p.lng)),
    ];
    if (shapes.length) m.fitBounds(L.latLngBounds(shapes), { padding: [24, 24], maxZoom: 16 });
    else if (props.center) m.setView([props.center.lat, props.center.lng], 14);
  }, [props.fitKey]);

  return <div ref={el} class="map" style={{ height: props.height ?? '320px' }} />;
}

export const ZONE_COLORS = {
  required: '#2ecc71',
  forbidden: '#e74c3c',
  reward: '#f1c40f',
  surprise: '#ff5fb8',
  neutral: '#3498db',
  hunt: '#9b59b6',
  me: '#7c5cff',
  last: '#6b6880',
};
