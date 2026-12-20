// Deterministic geometry helpers shared by server (tests, rerouting) and web (off-route detection).
export type LatLng = { lat: number; lng: number };

const R = 6371000; // Earth radius, metres
const toRad = (d: number) => (d * Math.PI) / 180;

/** 
 * Calculates the distance between two GPS coordinates using the haversine formula.
 * @param a - The first GPS coordinate.
 * @param b - The second GPS coordinate.
 * @returns The distance between the two coordinates in meters.
 */
export function haversineMeters(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 
 * Calculates the shortest distance from the driver's location to a route segment defined by two GPS coordinates (a and b).
 * @param p - The driver's current location.
 * @param a - The first GPS coordinate of the route segment.
 * @param b - The second GPS coordinate of the route segment.
 * @returns The shortest distance from the driver's location to the route segment in meters.
 */
export function pointToSegmentMeters(p: LatLng, a: LatLng, b: LatLng): number {
  const k = Math.cos(toRad(p.lat));
  const ax = (a.lng - p.lng) * k, ay = a.lat - p.lat;
  const bx = (b.lng - p.lng) * k, by = b.lat - p.lat;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.sqrt(cx * cx + cy * cy) * (Math.PI / 180) * R;
}

// Minimum distance from the driver to the entire route

export function distanceToPolylineMeters(p: LatLng, line: LatLng[]): number {
  if (line.length === 0) return Infinity;
  if (line.length === 1) return haversineMeters(p, line[0]);
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) best = Math.min(best, pointToSegmentMeters(p, line[i], line[i + 1]));
  return best;
}

export const OFF_ROUTE_THRESHOLD_M = 75;

/**
 * Off-route if further than the threshold from the route.
 * GPS accuracy (capped at 100 m) widens the threshold so a noisy fix does not trigger a reroute.
 */
export function isOffRoute(p: LatLng, line: LatLng[], accuracyM = 0, thresholdM = OFF_ROUTE_THRESHOLD_M): boolean {
  return distanceToPolylineMeters(p, line) > thresholdM + Math.min(Math.max(accuracyM, 0), 100);
}

export function polylineLengthMeters(line: LatLng[]): number {
  let total = 0;
  for (let i = 0; i < line.length - 1; i++) total += haversineMeters(line[i], line[i + 1]);
  return total;
}

/**
 * Returns the point along the route at the specified fraction (0..1) of the route's length.
 * @param line - The route as a list of GPS coordinates.
 * @param fraction - The fraction of the route's length to travel.
 * @returns The GPS coordinate at the specified fraction of the route's length.
 */
export function pointAlong(line: LatLng[], fraction: number): LatLng {
  if (line.length === 0) throw new Error('empty polyline');
  const target = polylineLengthMeters(line) * Math.max(0, Math.min(1, fraction));
  let acc = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const seg = haversineMeters(line[i], line[i + 1]);
    if (acc + seg >= target) {
      const t = seg === 0 ? 0 : (target - acc) / seg;
      return { lat: line[i].lat + t * (line[i + 1].lat - line[i].lat), lng: line[i].lng + t * (line[i + 1].lng - line[i].lng) };
    }
    acc += seg;
  }
  return line[line.length - 1];
}
