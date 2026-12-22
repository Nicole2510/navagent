// Saving trips and trip history. Saving is the user's explicit confirmation: the AI can never call it.
import { Router } from 'express';
import { z } from 'zod';
import { getSession } from '../ai/session.js';
import type { AppDeps } from '../app.js';
import { tripFromPlan } from '../db/tripStore.js';
import { HttpError, parse, userId } from './common.js';

const SaveRequest = z.strictObject({
  sessionId: z.string().min(1).max(100),
  planId: z.string().min(1).max(100),
});
const IdempotencyKey = z.string().regex(/^[A-Za-z0-9-]{8,100}$/);
const TripId = z.uuid();

/**
 * Builds the trip routes.
 * @param deps - Uses the trip store (Postgres, or memory in tests).
 * @returns An Express router mounted at /api/trips.
 */
export function tripRoutes(deps: AppDeps): Router {
  const router = Router();

  // Confirm & save: looks up the plan the SERVER computed, so a browser can't save a made-up plan
  router.post('/', async (req, res) => {
    const key = IdempotencyKey.safeParse(req.header('Idempotency-Key'));
    if (!key.success) throw new HttpError(400, 'invalid_request', 'Send an Idempotency-Key header (8–100 letters, digits or dashes).');
    const body = parse(SaveRequest, req.body);
    const user = userId(res);
    const session = getSession(body.sessionId, user);
    const plan = session?.plans.get(body.planId);
    if (!session || !plan) throw new HttpError(404, 'not_found', 'That plan has expired. Plan the trip again to save it.');

    const trip = tripFromPlan(plan, session.userTexts[0] ?? '', session.originLabel);
    if (!trip) throw new HttpError(409, 'not_saveable', "This plan doesn't reach the destination, so it can't be saved.");

    const result = await deps.tripStore.saveTrip(user, key.data, trip);
    if (result.kind === 'conflict') throw new HttpError(409, 'idempotency_conflict', 'This Idempotency-Key was already used for a different plan.');
    res.status(result.kind === 'created' ? 201 : 200).json({ trip: result.trip, duplicate: result.kind === 'existing' });
  });

  // History, newest first
  router.get('/', async (_req, res) => {
    res.json({ trips: await deps.tripStore.listTrips(userId(res)) });
  });

  // Clear all history
  router.delete('/', async (_req, res) => {
    res.json({ deleted: await deps.tripStore.deleteAllTrips(userId(res)) });
  });

  // Delete one trip (404 for other users' trips too, so their existence isn't revealed)
  router.delete('/:tripId', async (req, res) => {
    const id = TripId.safeParse(req.params.tripId);
    if (!id.success || !(await deps.tripStore.deleteTrip(userId(res), id.data))) {
      throw new HttpError(404, 'not_found', 'No such trip.');
    }
    res.status(204).end();
  });

  return router;
}
