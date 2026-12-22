// Place search for a start point (when location permission is denied) and rerouting during navigation.
import { Router } from 'express';
import { z } from 'zod';
import { haversineMeters } from '../../../shared/geo.js';
import { withRetry } from '../ai/tools.js';
import { ProviderError } from '../maps/index.js';
import type { AppDeps } from '../app.js';
import { HttpError, parse } from './common.js';

const LatLngSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

const SearchQuery = z.object({
  q: z.string().trim().min(2).max(120),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});

const RouteRequest = z.strictObject({
  points: z.array(LatLngSchema).min(2).max(7), // current position, remaining stops, destination
  heading: z.number().min(0).max(360).optional(), // direction of travel in degrees, so the new route continues forward
});

// Turns provider failures into a clear 503 for the browser
function mapsUnavailable(e: unknown): never {
  if (e instanceof ProviderError) throw new HttpError(503, 'maps_unavailable', "The maps service isn't responding. Please try again shortly.");
  throw e;
}

/**
 * Builds the place-search and reroute routes.
 * @param deps - Provides the maps provider (replaced in tests).
 * @returns An Express router mounted at /api.
 */
export function placeRoutes(deps: AppDeps): Router {
  const router = Router();

  // Search for a start point by name or address
  router.get('/places/search', async (req, res) => {
    const { q, lat, lng } = parse(SearchQuery, req.query);
    const near = lat !== undefined && lng !== undefined ? { lat, lng } : null;
    const provider = deps.providerFactory('none');
    const { value } = await withRetry(() => provider.geocode(q, near)).catch(mapsUnavailable);
    res.json({
      places: value.map((p) => ({
        placeId: p.id, name: p.name, address: p.address, location: p.location, source: p.source,
        distanceKm: near ? Math.round(haversineMeters(near, p.location) / 100) / 10 : null,
      })),
      source: provider.label,
    });
  });

  // New route from the current position through the remaining stops (after going off route)
  router.post('/route', async (req, res) => {
    const { points, heading } = parse(RouteRequest, req.body);
    const provider = deps.providerFactory('none');
    const { value } = await withRetry(() => provider.route(points, heading)).catch(mapsUnavailable);
    res.json({ route: value, source: provider.label });
  });

  return router;
}
