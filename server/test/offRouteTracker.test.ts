// When to reroute. These tests fail until OffRouteTracker.update() is implemented.
import { describe, expect, it } from 'vitest';
import { OffRouteTracker, type GpsFix } from '../../shared/offRouteTracker.js';

// A straight east-west road ~1.5 km long in St. John's
const route = [
  { lat: 47.56, lng: -52.75 },
  { lat: 47.56, lng: -52.73 },
];
const ON = { lat: 47.56, lng: -52.74 }; // on the road
const OFF = { lat: 47.5615, lng: -52.74 }; // ~167 m north of the road

// A GPS fix at `seconds`, with good accuracy unless given
const fix = (position: typeof ON, seconds: number, accuracyM = 10): GpsFix => ({ position, accuracyM, timestamp: seconds * 1000 });

describe('off-route tracker', () => {
  it('a fix on the road is on route', () => {
    expect(new OffRouteTracker(route).update(fix(ON, 0))).toEqual({ action: 'on_route' });
  });

  it('ignores an inaccurate fix, and it does not count toward a reroute', () => {
    const t = new OffRouteTracker(route);
    expect(t.update(fix(OFF, 0, 120))).toEqual({ action: 'ignore', reason: 'inaccurate_fix' });
    expect(t.update(fix(OFF, 1))).toEqual({ action: 'off_route_pending', count: 1 });
  });

  it('one off-route fix is not enough to reroute', () => {
    expect(new OffRouteTracker(route).update(fix(OFF, 0))).toEqual({ action: 'off_route_pending', count: 1 });
  });

  it('reroutes on the third off-route fix in a row', () => {
    const t = new OffRouteTracker(route);
    t.update(fix(OFF, 0));
    t.update(fix(OFF, 1));
    expect(t.update(fix(OFF, 2))).toEqual({ action: 'reroute' });
  });

  it('an on-route fix resets the count', () => {
    const t = new OffRouteTracker(route);
    t.update(fix(OFF, 0));
    t.update(fix(OFF, 1));
    expect(t.update(fix(ON, 2))).toEqual({ action: 'on_route' });
    expect(t.update(fix(OFF, 3))).toEqual({ action: 'off_route_pending', count: 1 });
  });

  it('never reroutes again during the 30 s cooldown', () => {
    const t = new OffRouteTracker(route);
    [0, 1, 2].forEach((s) => t.update(fix(OFF, s))); // reroute at 2 s
    const during = [];
    for (let s = 3; s < 32; s++) during.push(t.update(fix(OFF, s)));
    expect(during.some((d) => d.action === 'reroute')).toBe(false);
    expect(during.at(-1)).toEqual({ action: 'ignore', reason: 'cooldown' });
  });

  it('Option 2: keeps tracking during the cooldown (reports on_route)', () => {
    const t = new OffRouteTracker(route);
    [0, 1, 2].forEach((s) => t.update(fix(OFF, s))); // reroute at 2 s
    expect(t.update(fix(ON, 10))).toEqual({ action: 'on_route' });
  });

  it('Option 2: reroutes on the first fix after the cooldown, using evidence gathered during it', () => {
    const t = new OffRouteTracker(route);
    [0, 1, 2].forEach((s) => t.update(fix(OFF, s))); // reroute at 2 s
    for (let s = 3; s < 32; s++) t.update(fix(OFF, s)); // still off route the whole time
    expect(t.update(fix(OFF, 32))).toEqual({ action: 'reroute' }); // 30 s after the last reroute
  });

  it('a new route starts the count from zero', () => {
    const t = new OffRouteTracker(route);
    t.update(fix(OFF, 0));
    t.update(fix(OFF, 1));
    t.setRoute(route);
    expect(t.update(fix(OFF, 2))).toEqual({ action: 'off_route_pending', count: 1 });
  });
});
