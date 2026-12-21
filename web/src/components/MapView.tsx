// Full-screen map. Created once; the route line and markers are updated whenever the plan changes.
import { GeoJSONSource, LngLatBounds, MapLibreMap, Marker, NavigationControl } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import type { BuiltPlan, LatLng, PlaceCard } from '../lib/types';

// Free vector tiles from OpenFreeMap (OpenStreetMap data); no API key
const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const ST_JOHNS: [number, number] = [-52.7126, 47.5615];
const EMPTY_LINE = { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: [] as number[][] } };

interface Props {
  origin: LatLng | null;
  plan: BuiltPlan | null;
  options?: PlaceCard[]; // clarification candidates (chunk 2)
  car?: LatLng | null; // simulated position during navigation (chunk 3)
  dataSource?: string;
}

// A small DOM element used as a marker
function markerEl(className: string, text = ''): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  el.textContent = text;
  return el;
}

export default function MapView({ origin, plan, options = [], car = null, dataSource }: Props) {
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
    const add = (el: HTMLElement, p: LatLng, anchor: 'center' | 'bottom' = 'center') => {
      markers.current.push(new Marker({ element: el, anchor }).setLngLat([p.lng, p.lat]).addTo(m));
      bounds.extend([p.lng, p.lat]);
    };

    if (origin) add(markerEl('mk-origin'), origin);

    const line = plan?.route?.polyline ?? [];
    (m.getSource('route') as GeoJSONSource).setData(
      line.length > 1 ? { ...EMPTY_LINE, geometry: { type: 'LineString', coordinates: line.map((p) => [p.lng, p.lat]) } } : EMPTY_LINE,
    );
    line.forEach((p) => bounds.extend([p.lng, p.lat]));

    plan?.itinerary?.stops.forEach((s, i) => add(markerEl('mk-stop', String(i + 1)), s.place.location));
    if (plan) {
      // MapLibre positions the outer element with `transform`, so the rotated pin shape goes inside it
      const pin = markerEl('mk-dest');
      pin.appendChild(markerEl('mk-dest-pin'));
      add(pin, plan.destination.location, 'bottom');
    }
    options.forEach((o, i) => add(markerEl('mk-option', String.fromCharCode(65 + i)), o.location, 'bottom'));

    lastBounds.current = bounds.isEmpty() ? null : bounds;
    recenter();
  }, [ready, origin, plan, options]);

  // Move the simulated car without redrawing everything
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    if (!car) {
      carMarker.current?.remove();
      carMarker.current = null;
      return;
    }
    if (!carMarker.current) carMarker.current = new Marker({ element: markerEl('mk-car') }).addTo(m);
    carMarker.current.setLngLat([car.lng, car.lat]);
  }, [ready, car]);

  return (
    <div className="map-wrap">
      <div ref={container} className="map" />
      {dataSource && <div className="map-badge">{dataSource}</div>}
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
