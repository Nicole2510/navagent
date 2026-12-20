// Off-route detection (shared with the browser).
import { describe, expect, it } from 'vitest';
import { distanceToPolylineMeters, haversineMeters, isOffRoute, pointAlong } from '../../shared/geo.js';

// A straight east-west road ~1.5 km long in St. John's.
const route = [
  { lat: 47.56, lng: -52.75 },
  { lat: 47.56, lng: -52.73 },
];

describe('off-route detection', () => {
  it('measures a known distance', () => {
    // 0.001 degrees of latitude is ~111 m.
    expect(haversineMeters({ lat: 47.56, lng: -52.74 }, { lat: 47.561, lng: -52.74 })).toBeCloseTo(111, 0);
  });

  it('a car on the road is on route', () => {
    expect(isOffRoute({ lat: 47.56, lng: -52.74 }, route)).toBe(false);
  });

  it('a car ~110 m off the road is off route', () => {
    const p = { lat: 47.561, lng: -52.74 };
    expect(distanceToPolylineMeters(p, route)).toBeGreaterThan(100);
    expect(isOffRoute(p, route)).toBe(true);
  });

  it('a noisy GPS fix (poor accuracy) does not trigger a reroute', () => {
    expect(isOffRoute({ lat: 47.561, lng: -52.74 }, route, 60)).toBe(false);
  });

  it('pointAlong walks the route for the drive simulator', () => {
    const mid = pointAlong(route, 0.5);
    expect(mid.lng).toBeCloseTo(-52.74, 3);
    expect(pointAlong(route, 1)).toEqual(route[1]);
  });
});
