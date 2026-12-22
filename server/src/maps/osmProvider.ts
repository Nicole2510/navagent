// Real data from free OpenStreetMap services. No API key; no live traffic.
//   Nominatim -> place search by name AND nearby search by type   https://nominatim.org/release-docs/latest/api/Search/
//   OSRM      -> drive times + route line                         https://project-osrm.org/docs/v5.24.0/api/
// Public instances have fair-use limits: fine for a demo, not for production.
// Design note: Overpass was tried first for nearby search, but public servers timed out (>15 s)
// or returned database errors during testing, so nearby search uses Nominatim's typed search.
import { ProviderError, validatePlaces, validateRoute, type Category, type LatLng, type MapsProvider, type NearbyQuery, type Place, type RouteResult } from './types.js';

const NOMINATIM = process.env.NOMINATIM_URL ?? 'https://nominatim.openstreetmap.org';
const OSRM = process.env.OSRM_URL ?? 'https://router.project-osrm.org';
const USER_AGENT = 'navagent-assessment-prototype/0.1'; // generic; no personal info
const TIMEOUT_MS = 6000;

/** Our category -> the place type Nominatim searches for. */
const NOMINATIM_TYPES: Record<Category, string> = {
  fuel: 'fuel',
  ev_charging: 'charging_station',
  coffee: 'cafe',
  pharmacy: 'pharmacy',
  grocery: 'supermarket',
  restaurant: 'restaurant',
  atm: 'atm',
  mall: 'mall',
};

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { 'User-Agent': USER_AGENT, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    // Network error or timeout: worth retrying.
    throw new ProviderError(`Map provider unreachable: ${(e as Error).name}`, true, 'provider_timeout');
  }
  if (res.status === 429 || res.status >= 500) throw new ProviderError(`Map provider error ${res.status}`, true, 'provider_unavailable');
  if (!res.ok) throw new ProviderError(`Map provider rejected request (${res.status})`, false, 'bad_request');
  try {
    return await res.json();
  } catch {
    throw new ProviderError('Map provider returned invalid JSON', false, 'malformed_provider_output');
  }
}

// Nominatim usage policy: max 1 request/second.
let nominatimQueue: Promise<unknown> = Promise.resolve();
function throttledNominatim(url: string): Promise<unknown> {
  const run = nominatimQueue.then(() => fetchJson(url));
  nominatimQueue = run.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, 1100)));
  return run;
}

function wheelchair(v: unknown): Place['wheelchair'] {
  return v === 'yes' || v === 'limited' || v === 'no' ? v : 'unknown';
}

function str(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}

/** Turns one Nominatim result into our Place shape. validatePlaces() then checks it. */
function toPlace(r: any, category: Category | null) {
  return {
    id: `osm:${r?.osm_type}/${r?.osm_id}`,
    name: str(r?.name, 200) ?? str(r?.display_name, 200)?.split(',')[0] ?? 'Unnamed place',
    address: str(r?.display_name, 300) ?? '',
    location: { lat: Number(r?.lat), lng: Number(r?.lon) },
    categories: [category ?? String(r?.type ?? r?.category ?? 'place')],
    wheelchair: wheelchair(r?.extratags?.wheelchair),
    openingHours: str(r?.extratags?.opening_hours, 500),
    description: str(r?.extratags?.description, 1000), // UNTRUSTED text
    source: 'osm' as const,
  };
}

export class OsmProvider implements MapsProvider {
  readonly name = 'osm' as const;
  readonly label = 'OpenStreetMap (Nominatim, OSRM) · no live traffic';

  /** Find a place by name, e.g. "Avalon Mall". Prefers (does not restrict to) results within ~30 km. */
  async geocode(query: string, near: LatLng | null): Promise<Place[]> {
    const params = new URLSearchParams({ q: query, format: 'jsonv2', limit: '5', countrycodes: 'ca', extratags: '1' });
    if (near) {
      const d = 0.3;
      params.set('viewbox', `${near.lng - d},${near.lat + d},${near.lng + d},${near.lat - d}`);
    }
    const raw = await throttledNominatim(`${NOMINATIM}/search?${params}`);
    if (!Array.isArray(raw)) throw new ProviderError('Unexpected geocoder response', false, 'malformed_provider_output');
    return validatePlaces(raw.map((r) => toPlace(r, null)));
  }

  /** Find places of one type (e.g. gas stations) inside a box around a point, closest first. */
  async searchNearby(q: NearbyQuery): Promise<Place[]> {
    const radius = Math.min(Math.max(q.radiusMeters, 200), 10_000);
    // Convert the radius from metres to degrees (longitude degrees shrink away from the equator).
    const dLat = radius / 111_320;
    const dLng = radius / (111_320 * Math.cos((q.near.lat * Math.PI) / 180));
    const params = new URLSearchParams({
      amenity: NOMINATIM_TYPES[q.category],
      format: 'jsonv2',
      limit: '20',
      extratags: '1',
      bounded: '1', // only results inside the box
      viewbox: `${q.near.lng - dLng},${q.near.lat + dLat},${q.near.lng + dLng},${q.near.lat - dLat}`,
    });
    const raw = await throttledNominatim(`${NOMINATIM}/search?${params}`);
    if (!Array.isArray(raw)) throw new ProviderError('Unexpected places response', false, 'malformed_provider_output');
    const places = validatePlaces(
      raw
        .filter((r) => str(r?.name, 200)) // skip unnamed places: we never invent names
        .map((r) => toPlace(r, q.category)),
    );
    const d = (p: Place) => (p.location.lat - q.near.lat) ** 2 + (p.location.lng - q.near.lng) ** 2;
    return places.sort((a, b) => d(a) - d(b)).slice(0, q.limit ?? 5);
  }

  private coords(points: LatLng[]) {
    return points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  }

  async matrix(points: LatLng[]): Promise<number[][]> {
    const raw: any = await fetchJson(`${OSRM}/table/v1/driving/${this.coords(points)}?annotations=duration`);
    if (raw?.code !== 'Ok' || !Array.isArray(raw.durations)) throw new ProviderError('Unexpected matrix response', false, 'malformed_provider_output');
    // null = unreachable; use a huge value so the solver never picks it.
    return raw.durations.map((row: (number | null)[]) => row.map((s) => (typeof s === 'number' ? Math.round(s) : 1e9)));
  }

  async route(points: LatLng[], startHeading?: number): Promise<RouteResult> {
    if (points.length < 2) throw new ProviderError('Route needs at least 2 points', false, 'bad_request');
    // OSRM "bearings": start on a road heading this way (±45°), so a reroute continues forward instead of U-turning.
    // One entry per point; only the first is set, the others stay empty
    const bearings = startHeading !== undefined ? `&bearings=${Math.round(startHeading) % 360},45${';'.repeat(points.length - 1)}` : '';
    const raw: any = await fetchJson(`${OSRM}/route/v1/driving/${this.coords(points)}?overview=full&geometries=geojson&steps=false${bearings}`);
    if (raw?.code !== 'Ok' || !raw.routes?.[0]) throw new ProviderError('No route found between these points', false, 'no_route');
    const r = raw.routes[0];
    return validateRoute({
      distanceMeters: Math.round(r.distance),
      durationSeconds: Math.round(r.duration),
      legs: (r.legs ?? []).map((l: any) => ({ distanceMeters: Math.round(l.distance), durationSeconds: Math.round(l.duration) })),
      polyline: (r.geometry?.coordinates ?? []).map(([lng, lat]: [number, number]) => ({ lat, lng })),
      trafficAware: false,
      source: 'osm',
    });
  }
}
