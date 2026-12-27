// Demo-only fault injection around a real maps provider. Real failures are random, so they can't be shown on cue;
// this wrapper makes the real provider fail in a chosen way while everything else stays real: real places, real
// roads. The app's recovery code (retry, fallback) can't tell the difference, which is the point.
import { ProviderError, type LatLng, type MapsProvider, type NearbyQuery, type Place, type RouteResult } from './types.js';

export interface Faults {
  failSearchTimes?: number; // the first N nearby searches fail with a retryable error, then calls go through
  down?: boolean; // every call fails, as in a full outage (the real service is never contacted)
}

export class FaultInjectingProvider implements MapsProvider {
  private searchFailuresLeft: number;

  /**
   * Wraps a provider.
   * @param inner - The real provider every other call goes to.
   * @param faults - Which failures to inject.
   */
  constructor(private inner: MapsProvider, private faults: Faults) {
    this.searchFailuresLeft = faults.failSearchTimes ?? 0;
  }

  get name() {
    return this.inner.name;
  }

  get label() {
    return this.inner.label;
  }

  // Throws when the outage is switched on
  private checkDown() {
    if (this.faults.down) throw new ProviderError('Simulated maps provider outage', true, 'provider_unavailable');
  }

  async geocode(query: string, near: LatLng | null): Promise<Place[]> {
    this.checkDown();
    return this.inner.geocode(query, near);
  }

  async searchNearby(q: NearbyQuery): Promise<Place[]> {
    this.checkDown();
    if (this.searchFailuresLeft > 0) {
      this.searchFailuresLeft--;
      throw new ProviderError('Simulated transient search failure', true, 'provider_timeout');
    }
    return this.inner.searchNearby(q);
  }

  async matrix(points: LatLng[]): Promise<number[][]> {
    this.checkDown();
    return this.inner.matrix(points);
  }

  async route(points: LatLng[], startHeading?: number): Promise<RouteResult> {
    this.checkDown();
    return this.inner.route(points, startHeading);
  }
}
