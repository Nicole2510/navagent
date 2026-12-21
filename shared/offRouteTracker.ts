// Decides WHEN to reroute, on top of isOffRoute(). A single GPS reading can be wrong,
// so we ignore inaccurate fixes, wait for several off-route readings in a row, and pause between reroutes.
import { isOffRoute, OFF_ROUTE_THRESHOLD_M, type LatLng } from './geo.js';

// One GPS reading from the phone
export interface GpsFix {
  position: LatLng;
  accuracyM: number; // the phone's own estimate of how far off this reading could be
  timestamp: number; // milliseconds
}

export interface TrackerConfig {
  maxAccuracyM: number; // fixes less accurate than this are ignored
  requiredOffRouteFixes: number; // off-route readings in a row before rerouting
  rerouteCooldownMs: number; // minimum time between reroutes
  thresholdM: number; // distance from the route that counts as off route
}

export const DEFAULT_TRACKER_CONFIG: TrackerConfig = {
  maxAccuracyM: 50,
  requiredOffRouteFixes: 3,
  rerouteCooldownMs: 30_000,
  thresholdM: OFF_ROUTE_THRESHOLD_M,
};

export type TrackerDecision =
  | { action: 'on_route' }
  | { action: 'off_route_pending'; count: number } // off route, but not confirmed yet
  | { action: 'reroute' }
  | { action: 'ignore'; reason: 'inaccurate_fix' | 'cooldown' };

export class OffRouteTracker {
  private consecutiveOff = 0;
  private lastRerouteAt: number | null = null;

  /**
   * Creates a tracker for one route.
   * @param route - The current route line.
   * @param config - Thresholds; tests and demos can use different values.
   */
  constructor(private route: LatLng[], private config: TrackerConfig = DEFAULT_TRACKER_CONFIG) {}

  /**
   * Processes one GPS reading and decides what the app should do.
   * Rule order (Option 2): keep counting during the cooldown; the cooldown only blocks the reroute itself.
   * @param fix - The new GPS reading.
   * @returns on_route, off_route_pending (with the count), reroute, or ignore (with the reason).
   */
  update(fix: GpsFix): TrackerDecision {
    if (fix.accuracyM > this.config.maxAccuracyM) {
      return { action: 'ignore', reason: 'inaccurate_fix' };
    }

    if (!isOffRoute(fix.position, this.route, fix.accuracyM, this.config.thresholdM)) {
      this.consecutiveOff = 0;
      return { action: 'on_route' };
    }
    this.consecutiveOff++;

    if (this.consecutiveOff < this.config.requiredOffRouteFixes) {
      return { action: 'off_route_pending', count: this.consecutiveOff };
    }

    if (this.lastRerouteAt !== null && fix.timestamp - this.lastRerouteAt < this.config.rerouteCooldownMs) {
      return { action: 'ignore', reason: 'cooldown' };
    }
    // 5. Reroute: remember fix.timestamp in lastRerouteAt, reset the count to 0, return reroute.
    this.lastRerouteAt = fix.timestamp;
    this.consecutiveOff = 0;
    return { action: 'reroute' };
  }

  // When a new route arrives, start counting from zero against the new line
  setRoute(route: LatLng[]): void {
    this.route = route;
    this.consecutiveOff = 0;
  }
}
