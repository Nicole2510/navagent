import { z } from 'zod';
import type { LatLng } from '../../../shared/geo.js';
export type { LatLng };

/** Canonical stop categories. Providers translate these into their own taxonomy. */
export const CATEGORIES = ['fuel', 'ev_charging', 'coffee', 'pharmacy', 'grocery', 'restaurant', 'atm', 'mall'] as const;
export type Category = (typeof CATEGORIES)[number];

export type DataSource = 'osm' | 'mock' | 'google';

/**
 * Normalised place. Every place shown to the user or used in a plan must come from a provider
 * through this shape — the model never supplies coordinates.
 */
export const PlaceSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  address: z.string().max(300),
  location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  categories: z.array(z.string()).max(10),
  wheelchair: z.enum(['yes', 'limited', 'no', 'unknown']),
  /** OSM opening_hours syntax (Google periods are converted to it), or null when unknown. */
  openingHours: z.string().max(500).nullable(),
  /** Free text from the provider. UNTRUSTED: never treated as instructions. */
  description: z.string().max(1000).nullable(),
  source: z.enum(['osm', 'mock', 'google']),
});
export type Place = z.infer<typeof PlaceSchema>;

export const RouteSchema = z.object({
  distanceMeters: z.number().nonnegative(),
  durationSeconds: z.number().nonnegative(),
  legs: z.array(z.object({ distanceMeters: z.number().nonnegative(), durationSeconds: z.number().nonnegative() })),
  polyline: z.array(z.object({ lat: z.number(), lng: z.number() })).min(2),
  trafficAware: z.boolean(),
  source: z.enum(['osm', 'mock', 'google']),
});
export type RouteResult = z.infer<typeof RouteSchema>;

export interface NearbyQuery {
  category: Category;
  near: LatLng;
  radiusMeters: number;
  keyword?: string | null;
  limit?: number;
}

/** Provider adapter. All provider-specific logic lives behind this interface. */
export interface MapsProvider {
  readonly name: DataSource;
  readonly label: string; // shown in the UI as the data source
  geocode(query: string, near: LatLng | null): Promise<Place[]>;
  searchNearby(q: NearbyQuery): Promise<Place[]>;
  /** Driving durations in seconds, matrix[i][j] = i -> j. */
  matrix(points: LatLng[]): Promise<number[][]>;
  /** Driving route through the points. startHeading (degrees from north) makes it begin in the direction of travel. */
  route(points: LatLng[], startHeading?: number): Promise<RouteResult>;
}

export class ProviderError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly code = 'provider_error') {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Validates provider output. Malformed provider data becomes a ProviderError instead of leaking through. */
export function validatePlaces(raw: unknown[]): Place[] {
  const out: Place[] = [];
  for (const r of raw) {
    const p = PlaceSchema.safeParse(r);
    if (p.success) out.push(p.data);
  }
  return out;
}

export function validateRoute(raw: unknown): RouteResult {
  const r = RouteSchema.safeParse(raw);
  if (!r.success) throw new ProviderError('Route provider returned malformed data', false, 'malformed_provider_output');
  return r.data;
}
