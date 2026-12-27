// Planning endpoints: start a plan, reply to it, and the manual (no-AI) fallback.
import { Router } from 'express';
import { z } from 'zod';
import { buildPlan } from '../ai/planBuilder.js';
import { card, CheckpointExpiredError, continuePlanning, startPlanning, type PlanResponse } from '../ai/orchestrator.js';
import { createSession, getSession, rememberPlaces, type PlanSession } from '../ai/session.js';
import { withRetry } from '../ai/tools.js';
import { ProviderError, SIMULATIONS } from '../maps/index.js';
import { CATEGORIES } from '../maps/types.js';
import { editPlan, STOP_LABELS } from '../ai/editPlan.js';
import { clockTimeToday } from '../planning/time.js';
import type { AppDeps } from '../app.js';
import { HttpError, parse, userId } from './common.js';

const LatLngSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

const PlanRequest = z.strictObject({
  text: z.string().trim().min(3).max(500),
  origin: LatLngSchema,
  originLabel: z.string().trim().min(1).max(100),
  timeZone: z.string().min(1).max(60).refine(isValidTimeZone, 'unknown time zone'),
  simulation: z.enum(SIMULATIONS).optional(), // only honoured when DEMO_MODE=true
});

const ReplyRequest = z
  .strictObject({
    choicePlaceId: z.string().min(1).max(200).optional(),
    text: z.string().trim().min(1).max(500).optional(),
    checkpointId: z.string().uuid().optional(), // re-answering an earlier question: rewind to when it was asked
  })
  .refine((r) => Boolean(r.choicePlaceId) !== Boolean(r.text), 'send exactly one of choicePlaceId or text');

const PlaceQuery = z.object({ q: z.string().trim().min(2).max(120) });

const ManualRequest = z.strictObject({
  destinationPlaceId: z.string().min(1).max(200),
  arriveBy: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(), // "HH:MM"
});

const EditRequest = z.strictObject({
  planId: z.string().min(1).max(100),
  stops: z
    .array(z.strictObject({
      category: z.enum(CATEGORIES),
      priority: z.enum(['must', 'prefer']),
      placeId: z.string().min(1).max(200).nullable().optional(), // a specific place; null = let the solver choose
    }))
    .max(4)
    .refine((s) => new Set(s.map((x) => x.category)).size === s.length, 'each stop type only once'),
  dropDeadline: z.boolean().optional(), // true when the user accepts arriving late
});

// True if the browser sent a real IANA time zone such as "America/St_Johns"
function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds the planning routes.
 * @param deps - Factories for the model and maps provider, and the clock (replaced in tests).
 * @returns An Express router mounted at /api/plan.
 */
export function planRoutes(deps: AppDeps): Router {
  const router = Router();

  // Finds the caller's session or answers 404 (also for other users' sessions, so their existence isn't revealed)
  const ownSession = (sessionId: unknown, user: string): PlanSession => {
    const s = getSession(String(sessionId), user);
    if (!s) throw new HttpError(404, 'not_found', 'This planning session does not exist or has expired.');
    return s;
  };

  // Model, provider and clock for a session, honouring its demo simulation
  const plannerDeps = (s: PlanSession) => ({
    model: deps.modelFactory(s.simulation),
    provider: deps.providerFactory(s.simulation),
    now: deps.now,
  });

  // Stores the planning steps for evaluation. Never blocks or fails the user's request
  const record = (r: PlanResponse) => {
    if (r.trace.length === 0) return;
    deps.tripStore.recordEvents(r.sessionId, r.promptVersion, r.trace).catch((e) => console.error('eval_events write failed:', (e as Error).message));
  };

  // Start planning from free text
  router.post('/', deps.planLimiter, async (req, res) => {
    const body = parse(PlanRequest, req.body);
    const session = createSession(userId(res), body.origin, body.originLabel, body.timeZone);
    session.simulation = deps.demoMode() ? (body.simulation ?? 'none') : 'none';
    const result: PlanResponse = await startPlanning(session, body.text, plannerDeps(session));
    record(result);
    res.json(result);
  });

  // Answer a clarification (choicePlaceId) or change the plan (text)
  router.post('/:sessionId/reply', deps.planLimiter, async (req, res) => {
    const body = parse(ReplyRequest, req.body);
    const session = ownSession(req.params.sessionId, userId(res));
    if (body.choicePlaceId && !session.knownPlaces.has(body.choicePlaceId)) {
      throw new HttpError(400, 'invalid_request', 'That place was not one of the options.');
    }
    let result: PlanResponse;
    try {
      result = await continuePlanning(session, body, plannerDeps(session));
    } catch (e) {
      if (e instanceof CheckpointExpiredError) throw new HttpError(409, 'checkpoint_expired', e.message);
      throw e;
    }
    record(result);
    res.json(result);
  });

  // Manual fallback, step 1: search for a destination yourself
  router.get('/:sessionId/places', async (req, res) => {
    const { q } = parse(PlaceQuery, req.query);
    const session = ownSession(req.params.sessionId, userId(res));
    const provider = deps.providerFactory(session.simulation === 'maps_down' ? 'maps_down' : 'none');
    try {
      const { value } = await withRetry(() => provider.geocode(q, session.origin));
      rememberPlaces(session, value);
      res.json({ places: value.map((p) => card(p, session.origin)), source: provider.label });
    } catch (e) {
      if (e instanceof ProviderError) throw new HttpError(503, 'maps_unavailable', "The maps service isn't responding. Please try again shortly.");
      throw e;
    }
  });

  // Manual fallback, step 2: route to the place you picked. No AI, same trust checks
  router.post('/:sessionId/manual', async (req, res) => {
    const body = parse(ManualRequest, req.body);
    const session = ownSession(req.params.sessionId, userId(res));
    if (!session.knownPlaces.has(body.destinationPlaceId)) throw new HttpError(400, 'invalid_request', 'Search for the place first.');
    // A clock time that has already passed today is almost certainly a mistake; say so rather than plan a trip that is "late"
    if (body.arriveBy && clockTimeToday(body.arriveBy, deps.now(), session.timeZone) <= deps.now()) {
      throw new HttpError(400, 'invalid_request', 'That arrive-by time has already passed today. Choose a later time.');
    }
    session.userChoices.add(body.destinationPlaceId); // the user picked it, so it isn't a guess
    const provider = deps.providerFactory(session.simulation === 'maps_down' ? 'maps_down' : 'none');
    try {
      const r = await buildPlan(
        {
          destination_place_id: body.destinationPlaceId,
          stops: [],
          keep_order: false,
          deadline: body.arriveBy ? { kind: 'clock', clock_time: body.arriveBy, minutes: null } : { kind: 'none', clock_time: null, minutes: null },
          max_detour_minutes: null,
          objective: 'fastest',
        },
        session, provider, deps.now(),
      );
      if (r.kind !== 'plan') throw new HttpError(400, 'invalid_request', 'Could not plan to that place.');
      res.json({ state: 'proposal', sessionId: session.id, plan: r.plan, trace: [], promptVersion: 'manual', model: 'none', usage: { inputTokens: 0, outputTokens: 0 } });
    } catch (e) {
      if (e instanceof ProviderError) throw new HttpError(503, 'maps_unavailable', "The maps service isn't responding. Please try again shortly.");
      throw e;
    }
  });

  // Edit the stops of a plan the server made (remove, add, required/optional, or pick a solver alternative). No AI
  router.post('/:sessionId/edit', async (req, res) => {
    const body = parse(EditRequest, req.body);
    const session = ownSession(req.params.sessionId, userId(res));
    const base = session.plans.get(body.planId);
    if (!base) throw new HttpError(404, 'not_found', 'That plan has expired. Plan the trip again.');
    const provider = deps.providerFactory(session.simulation);
    try {
      const r = await editPlan(base, body.stops, body.dropDeadline ?? false, session, provider, deps.now());
      if (r.kind === 'no_places') {
        throw new HttpError(422, 'no_places', `No verified ${STOP_LABELS[r.category].toLowerCase()} places were found along this route.`);
      }
      if (r.kind === 'not_an_option') {
        throw new HttpError(400, 'invalid_request', `That place isn't one of the ${STOP_LABELS[r.category].toLowerCase()} options for this trip.`);
      }
      if (r.kind !== 'plan') throw new HttpError(400, 'invalid_request', 'Could not re-plan with those stops.');
      res.json({ state: 'proposal', sessionId: session.id, plan: r.plan, trace: [], promptVersion: 'edit', model: 'none', usage: { inputTokens: 0, outputTokens: 0 } });
    } catch (e) {
      if (e instanceof ProviderError) throw new HttpError(503, 'maps_unavailable', "The maps service isn't responding. Please try again shortly.");
      throw e;
    }
  });

  return router;
}
