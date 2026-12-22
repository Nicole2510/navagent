// Full-screen map. Created once; the route line and markers are updated whenever the plan changes.
import { GeoJSONSource, LngLatBounds, MapLibreMap, Marker, NavigationControl, Popup } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import type { CarState } from '../hooks/useSimulatedDrive';
import { time } from '../lib/format';
import type { BuiltPlan, LatLng, PlaceCard } from '../lib/types';

// Free vector tiles from OpenFreeMap (OpenStreetMap data); no API key
const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const ST_JOHNS: [number, number] = [-52.7126, 47.5615];
const EMPTY_LINE = { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: [] as number[][] } };

interface Props {
  origin: LatLng | null;
  plan: BuiltPlan | null;
  options?: PlaceCard[]; // clarification candidates (chunk 2)
  car?: CarState | null; // simulated position and heading during the demo drive
  dataSource?: string;
  picking?: boolean; // the next click on the map sets the starting point
  onPick?: (p: LatLng) => void;
  onCancelPick?: () => void;
}

// A small DOM element used as a marker
function markerEl(className: string, text = ''): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  el.textContent = text;
  return el;
}

/**
 * Builds a hover card. Uses textContent only: place names come from outside data, so they are never parsed as HTML.
 * @param title - Bold first line (the place name).
 * @param lines - Smaller lines underneath; empty ones are skipped.
 * @returns The card element for a MapLibre popup.
 */
function hoverCard(title: string, lines: string[]): HTMLDivElement {
  const el = markerEl('hover-card');
  el.appendChild(markerEl('hover-title', title));
  lines.filter(Boolean).forEach((line) => el.appendChild(markerEl('hover-line', line)));
  return el;
}

// Shows the card while the pointer is over the marker
function attachHover(marker: Marker, map: MapLibreMap, card: HTMLDivElement): void {
  const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 18, className: 'hover-popup' }).setDOMContent(card);
  const el = marker.getElement();
  el.style.cursor = 'pointer';
  el.addEventListener('mouseenter', () => popup.setLngLat(marker.getLngLat()).addTo(map));
  el.addEventListener('mouseleave', () => popup.remove());
}

const OPEN_LABEL = { open: 'Open when you arrive', closed: 'Closed when you arrive', unknown: 'Hours not listed' };

export default function MapView({ origin, plan, options = [], car = null, dataSource, picking = false, onPick, onCancelPick }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const markers = useRef<Marker[]>([]);
  const carMarker = useRef<Marker | null>(null);
  const lastBounds = useRef<LngLatBounds | null>(null);
  const [ready, setReady] = useState(false);

  // Fits the view to the current route and markers, leaving room for the floating card on the left
  const recenter = (duration = 600) => {
    if (!map.current || !lastBounds.current) return;
    map.current.fitBounds(lastBounds.current, { padding: { top: 80, bottom: 80, left: 460, right: 80 }, maxZoom: 15, duration });
  };

  // Create the map once
  useEffect(() => {
    const m = new MapLibreMap({ container: container.current!, style: STYLE_URL, center: ST_JOHNS, zoom: 12 });
    m.addControl(new NavigationControl({ showCompass: true }), 'top-right');
    m.on('load', () => {
      m.addSource('route', { type: 'geojson', data: EMPTY_LINE });
      // A dark navy casing under a lighter indigo line, so the route stands out on any road colour
      m.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1e2a78', 'line-width': 9 } });
      m.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#4f5fd6', 'line-width': 6 } });
      setReady(true);
    });
    map.current = m;
    return () => m.remove();
  }, []);

  // Redraw the route, markers and view whenever the inputs change
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    markers.current.forEach((mk) => mk.remove());
    markers.current = [];
    const bounds = new LngLatBounds();
    const add = (el: HTMLElement, p: LatLng, anchor: 'center' | 'bottom' = 'center', card?: HTMLDivElement) => {
      const mk = new Marker({ element: el, anchor }).setLngLat([p.lng, p.lat]).addTo(m);
      if (card) attachHover(mk, m, card);
      markers.current.push(mk);
      bounds.extend([p.lng, p.lat]);
    };

    if (origin) add(markerEl('mk-origin'), origin, 'center', hoverCard('Your starting point', []));

    const line = plan?.route?.polyline ?? [];
    (m.getSource('route') as GeoJSONSource).setData(
      line.length > 1 ? { ...EMPTY_LINE, geometry: { type: 'LineString', coordinates: line.map((p) => [p.lng, p.lat]) } } : EMPTY_LINE,
    );
    line.forEach((p) => bounds.extend([p.lng, p.lat]));

    plan?.itinerary?.stops.forEach((s, i) => add(
      markerEl('mk-stop', String(i + 1)), s.place.location, 'center',
      hoverCard(s.place.name, [
        `Stop ${i + 1} · ${s.label}${s.priority === 'prefer' ? ' (optional)' : ''}`,
        `Arrive ${time(s.arriveAt)} · stop ${s.dwellMinutes} min`,
        OPEN_LABEL[s.openStatus],
      ]),
    ));
    if (plan) {
      // MapLibre positions the outer element with `transform`, so the rotated pin shape goes inside it
      const pin = markerEl('mk-dest');
      pin.appendChild(markerEl('mk-dest-pin'));
      add(pin, plan.destination.location, 'bottom', hoverCard(plan.destination.name, [
        'Destination',
        plan.itinerary ? `Arrive ${time(plan.itinerary.arriveAt)}` : '',
        plan.destination.address,
      ]));
    }
    options.forEach((o, i) => add(
      markerEl('mk-option', String.fromCharCode(65 + i)), o.location, 'bottom',
      hoverCard(`${String.fromCharCode(65 + i)} · ${o.name}`, [o.address, o.distanceKm !== null ? `${o.distanceKm.toFixed(1)} km away` : '']),
    ));

    lastBounds.current = bounds.isEmpty() ? null : bounds;
    recenter();
  }, [ready, origin, plan, options]);

  // Pick mode: crosshair cursor, and the next click reports its coordinates
  useEffect(() => {
    const m = map.current;
    if (!m || !ready || !picking) return;
    const canvas = m.getCanvas();
    canvas.style.cursor = 'crosshair';
    const handler = (e: { lngLat: { lat: number; lng: number } }) => onPick?.({ lat: e.lngLat.lat, lng: e.lngLat.lng });
    m.once('click', handler);
    return () => {
      m.off('click', handler);
      canvas.style.cursor = '';
    };
  }, [ready, picking, onPick]);

  // Move the simulated car without redrawing everything
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    if (!car) {
      carMarker.current?.remove();
      carMarker.current = null;
      return;
    }
    const at: [number, number] = [car.position.lng, car.position.lat];
    if (!carMarker.current) {
      // Navigation arrow (a fixed icon, no outside data). rotationAlignment 'map' keeps it pointing along the road when the map turns.
      // The position is set before addTo(): MapLibre draws the marker immediately and needs a position to draw it
      const el = markerEl('mk-car');
      el.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 20 21 12 16.5 4 21z" fill="#fff"/></svg>';
      carMarker.current = new Marker({ element: el, rotationAlignment: 'map' }).setLngLat(at).setRotation(car.heading).addTo(m);
    } else {
      carMarker.current.setLngLat(at).setRotation(car.heading);
    }
  }, [ready, car]);

  return (
    <div className="map-wrap">
      <div ref={container} className="map" />
      {dataSource && !picking && <div className="map-badge">{dataSource}</div>}
      {picking && (
        <div className="map-badge pick-banner">
          📍 Click the map to set your starting point
          <button className="link" onClick={onCancelPick}>Cancel</button>
        </div>
      )}
      {ready && (
        <button className="recenter" onClick={() => recenter()} aria-label="Re-center map">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
            <circle cx="12" cy="12" r="4" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
          </svg>
          Re-center
        </button>
      )}
    </div>
  );
}
