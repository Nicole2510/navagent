// The REST API end to end (in memory, no network), with a scripted model and the mock maps provider.
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { UnavailableModel, type ChatModel } from '../src/ai/modelAdapter.js';
import { createApp, planRateLimiter, type AppDeps } from '../src/app.js';
import { MemoryTripStore, type TripStore } from '../src/db/tripStore.js';
import { MockProvider } from '../src/maps/mockProvider.js';
import { ScriptedModel } from './helpers/scriptedModel.js';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-12-20T18:45:00Z'); // Sunday 3:15 PM in St. John's
let demoMode = false;
afterEach(() => { demoMode = false; });

// App with a fixed model, the mock provider (honouring simulations) and a fixed clock
function app(model: ChatModel, planPerMinute = 100, tripStore: TripStore = new MemoryTripStore()) {
  const deps: AppDeps = {
    modelFactory: () => model,
    providerFactory: (sim) => new MockProvider(sim === 'maps_down' ? { down: true } : {}),
    now: () => now,
    demoMode: () => demoMode,
    planLimiter: planRateLimiter(planPerMinute),
    tripStore,
  };
  return createApp(deps);
}

// A model that plans a direct trip to Kenmount Centre Mall
const kenmountModel = () => new ScriptedModel([
  [{ name: 'geocode_place', args: { query: 'Kenmount Centre Mall' } }],
  [{
    name: 'propose_plan',
    args: {
      destination_place_id: 'mock:mall-kenmount', stops: [], keep_order: false,
      deadline: { kind: 'none', clock_time: null, minutes: null }, max_detour_minutes: null, objective: 'fastest',
    },
  }],
]);

const planBody = {
  text: 'Take me to Kenmount Centre Mall',
  origin: { lat: 47.573, lng: -52.733 },
  originLabel: 'Current location',
  timeZone: 'America/St_Johns',
};

describe('REST API', () => {
  it('rejects requests without a valid user id (401), but health needs none', async () => {
    const a = app(kenmountModel());
    expect((await request(a).post('/api/plan').send(planBody)).status).toBe(401);
    expect((await request(a).post('/api/plan').set('X-User-Id', 'not-a-uuid').send(planBody)).status).toBe(401);
    expect((await request(a).get('/api/health')).status).toBe(200);
  });

  it('rejects an invalid body with details (400)', async () => {
    const res = await request(app(kenmountModel())).post('/api/plan').set('X-User-Id', USER)
      .send({ ...planBody, text: 'x', timeZone: 'Mars/Olympus' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_request');
    expect(res.body.details.map((d: any) => d.field)).toEqual(expect.arrayContaining(['text', 'timeZone']));
  });

  it('rejects malformed JSON (400)', async () => {
    const res = await request(app(kenmountModel())).post('/api/plan').set('X-User-Id', USER)
      .set('Content-Type', 'application/json').send('{"text": ');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_json');
  });

  it('plans a trip through the API', async () => {
    const res = await request(app(kenmountModel())).post('/api/plan').set('X-User-Id', USER).send(planBody);
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('proposal');
    expect(res.body.plan.destination.id).toBe('mock:mall-kenmount');
    expect(res.body.plan.route.polyline.length).toBeGreaterThan(1);
    expect(res.body.trace.length).toBeGreaterThan(0);
  });

  it("another user's session answers 404", async () => {
    const a = app(new UnavailableModel());
    const first = await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
    const res = await request(a).post(`/api/plan/${first.body.sessionId}/reply`).set('X-User-Id', OTHER_USER).send({ text: 'hello' });
    expect(res.status).toBe(404);
  });

  it('ignores demo simulations unless DEMO_MODE is on', async () => {
    const off = await request(app(kenmountModel())).post('/api/plan').set('X-User-Id', USER).send({ ...planBody, simulation: 'maps_down' });
    expect(off.body.state).toBe('proposal');
    demoMode = true;
    const on = await request(app(kenmountModel())).post('/api/plan').set('X-User-Id', USER).send({ ...planBody, simulation: 'maps_down' });
    expect(on.body.state).toBe('fallback');
    expect(on.body.reason).toBe('maps_unavailable');
  });

  it('manual fallback works with no AI at all, and keeps the typed text', async () => {
    const a = app(new UnavailableModel());
    const first = await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
    expect(first.body.state).toBe('fallback');
    expect(first.body.reason).toBe('model_unavailable');
    expect(first.body.preservedText).toBe(planBody.text);

    const search = await request(a).get(`/api/plan/${first.body.sessionId}/places`).query({ q: 'Kenmount Centre Mall' }).set('X-User-Id', USER);
    expect(search.body.places[0].placeId).toBe('mock:mall-kenmount');

    const manual = await request(a).post(`/api/plan/${first.body.sessionId}/manual`).set('X-User-Id', USER)
      .send({ destinationPlaceId: 'mock:mall-kenmount', arriveBy: '16:30' });
    expect(manual.body.state).toBe('proposal');
    expect(manual.body.plan.status).toBe('ok');
  });

  it('manual fallback refuses an arrive-by time that has already passed today', async () => {
    const a = app(new UnavailableModel());
    const first = await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
    await request(a).get(`/api/plan/${first.body.sessionId}/places`).query({ q: 'Kenmount Centre Mall' }).set('X-User-Id', USER);
    // The fixed clock is 3:15 PM, so 2:00 PM is in the past
    const res = await request(a).post(`/api/plan/${first.body.sessionId}/manual`).set('X-User-Id', USER)
      .send({ destinationPlaceId: 'mock:mall-kenmount', arriveBy: '14:00' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/already passed/);
  });

  it('manual fallback refuses a place that was never searched', async () => {
    const a = app(new UnavailableModel());
    const first = await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
    const res = await request(a).post(`/api/plan/${first.body.sessionId}/manual`).set('X-User-Id', USER).send({ destinationPlaceId: 'osm:node/1' });
    expect(res.status).toBe(400);
  });

  it('reroute validates coordinates and returns a route', async () => {
    const a = app(kenmountModel());
    const bad = await request(a).post('/api/route').set('X-User-Id', USER).send({ points: [{ lat: 200, lng: 0 }, { lat: 0, lng: 0 }] });
    expect(bad.status).toBe(400);
    const ok = await request(a).post('/api/route').set('X-User-Id', USER).send({ points: [planBody.origin, { lat: 47.5605, lng: -52.754 }] });
    expect(ok.status).toBe(200);
    expect(ok.body.route.polyline.length).toBeGreaterThan(1);
  });

  it('reroute accepts a heading in degrees and rejects an invalid one', async () => {
    const a = app(kenmountModel());
    const points = [planBody.origin, { lat: 47.5605, lng: -52.754 }];
    expect((await request(a).post('/api/route').set('X-User-Id', USER).send({ points, heading: 245 })).status).toBe(200);
    const bad = await request(a).post('/api/route').set('X-User-Id', USER).send({ points, heading: 500 });
    expect(bad.status).toBe(400);
    expect(bad.body.details.map((d: any) => d.field)).toContain('heading');
  });

  it('rate-limits planning per user (429)', async () => {
    const a = app(new UnavailableModel(), 2);
    for (let i = 0; i < 2; i++) await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
    const res = await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('rate_limited');
  });

});

// Plans the Kenmount trip on this store and returns what Confirm needs
async function planOn(store: TripStore, deadline = { kind: 'none', clock_time: null, minutes: null }) {
  const model = new ScriptedModel([
    [{ name: 'geocode_place', args: { query: 'Kenmount Centre Mall' } }],
    [{ name: 'propose_plan', args: { destination_place_id: 'mock:mall-kenmount', stops: [], keep_order: false, deadline, max_detour_minutes: null, objective: 'fastest' } }],
  ]);
  const a = app(model, 100, store);
  const res = await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
  return { a, sessionId: res.body.sessionId as string, planId: res.body.plan.id as string, status: res.body.plan.status as string };
}

describe('Saving trips', () => {
  it('saves a confirmed plan once, even when Confirm is retried with the same Idempotency-Key', async () => {
    const store = new MemoryTripStore();
    const { a, sessionId, planId } = await planOn(store);
    const first = await request(a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0001').send({ sessionId, planId });
    expect(first.status).toBe(201);
    expect(first.body.trip.destination.name).toContain('Kenmount');
    const retry = await request(a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0001').send({ sessionId, planId });
    expect(retry.status).toBe(200);
    expect(retry.body.duplicate).toBe(true);
    expect(retry.body.trip.id).toBe(first.body.trip.id);
    const list = await request(a).get('/api/trips').set('X-User-Id', USER);
    expect(list.body.trips).toHaveLength(1);
  });

  it("never stores the user's starting coordinates", async () => {
    const store = new MemoryTripStore();
    const { a, sessionId, planId } = await planOn(store);
    const res = await request(a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0002').send({ sessionId, planId });
    const saved = JSON.stringify(res.body.trip);
    expect(saved).not.toContain(String(planBody.origin.lat));
    expect(saved).not.toContain(String(planBody.origin.lng));
    expect(res.body.trip.originLabel).toBe('Current location');
  });

  it('rejects a missing Idempotency-Key (400), an unknown plan (404) and a reused key for another plan (409)', async () => {
    const store = new MemoryTripStore();
    const one = await planOn(store);
    const noKey = await request(one.a).post('/api/trips').set('X-User-Id', USER).send({ sessionId: one.sessionId, planId: one.planId });
    expect(noKey.status).toBe(400);
    const unknown = await request(one.a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0003').send({ sessionId: one.sessionId, planId: 'made-up' });
    expect(unknown.status).toBe(404);
    await request(one.a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0004').send({ sessionId: one.sessionId, planId: one.planId });
    const two = await planOn(store);
    const reused = await request(two.a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0004').send({ sessionId: two.sessionId, planId: two.planId });
    expect(reused.status).toBe(409);
    expect(reused.body.error).toBe('idempotency_conflict');
  });

  it("another user can't save, see or delete your trip", async () => {
    const store = new MemoryTripStore();
    const { a, sessionId, planId } = await planOn(store);
    const theirSave = await request(a).post('/api/trips').set('X-User-Id', OTHER_USER).set('Idempotency-Key', 'key-0005').send({ sessionId, planId });
    expect(theirSave.status).toBe(404);
    const mine = await request(a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0006').send({ sessionId, planId });
    expect((await request(a).get('/api/trips').set('X-User-Id', OTHER_USER)).body.trips).toHaveLength(0);
    expect((await request(a).delete(`/api/trips/${mine.body.trip.id}`).set('X-User-Id', OTHER_USER)).status).toBe(404);
    expect((await request(a).delete(`/api/trips/${mine.body.trip.id}`).set('X-User-Id', USER)).status).toBe(204);
    expect((await request(a).get('/api/trips').set('X-User-Id', USER)).body.trips).toHaveLength(0);
  });

  it('clears all history for the user', async () => {
    const store = new MemoryTripStore();
    const { a, sessionId, planId } = await planOn(store);
    await request(a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0007').send({ sessionId, planId });
    const cleared = await request(a).delete('/api/trips').set('X-User-Id', USER);
    expect(cleared.body.deleted).toBe(1);
    expect((await request(a).get('/api/trips').set('X-User-Id', USER)).body.trips).toHaveLength(0);
  });

  it("refuses to save a plan that can't reach the destination in time (409)", async () => {
    const store = new MemoryTripStore();
    const { a, sessionId, planId, status } = await planOn(store, { kind: 'in_minutes', clock_time: null, minutes: 1 } as never);
    expect(status).toBe('infeasible');
    const res = await request(a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0008').send({ sessionId, planId });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('not_saveable');
  });

  it('retention deletes trips older than 30 days', async () => {
    const store = new MemoryTripStore();
    const { a, sessionId, planId } = await planOn(store);
    await request(a).post('/api/trips').set('X-User-Id', USER).set('Idempotency-Key', 'key-0009').send({ sessionId, planId });
    expect((await store.purgeExpired(new Date(Date.now() + 29 * 86_400_000))).trips).toBe(0);
    expect((await store.purgeExpired(new Date(Date.now() + 31 * 86_400_000))).trips).toBe(1);
  });
});

// Plans Kenmount Centre Mall with a fuel stop and a coffee stop, then returns what an edit needs
async function planWithStops(deadline: unknown = { kind: 'none', clock_time: null, minutes: null }) {
  const model = new ScriptedModel([
    [{ name: 'geocode_place', args: { query: 'Kenmount Centre Mall' } }],
    [
      { name: 'search_nearby_places', args: { category: 'fuel', near: 'along_route', destination_place_id: 'mock:mall-kenmount' } },
      { name: 'search_nearby_places', args: { category: 'coffee', near: 'along_route', destination_place_id: 'mock:mall-kenmount' } },
    ],
    [{
      name: 'propose_plan',
      args: {
        destination_place_id: 'mock:mall-kenmount', keep_order: false, deadline, max_detour_minutes: null, objective: 'fastest',
        stops: [
          { label: 'Fuel', category: 'fuel', priority: 'must', place_ids: ['mock:fuel-kenmount', 'mock:fuel-north'], dwell_minutes: null, requires_wheelchair_access: false },
          { label: 'Coffee', category: 'coffee', priority: 'must', place_ids: ['mock:coffee-quietcup', 'mock:coffee-brewhaven'], dwell_minutes: null, requires_wheelchair_access: false },
        ],
      },
    }],
  ]);
  const a = app(model);
  const res = await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
  return { a, sessionId: res.body.sessionId as string, plan: res.body.plan };
}

describe('Editing stops (no AI)', () => {
  it('removes a stop, adds a new stop type from a verified search, and makes a stop optional', async () => {
    const { a, sessionId, plan } = await planWithStops();
    expect(plan.itinerary.stops.map((s: any) => s.category).sort()).toEqual(['coffee', 'fuel']);
    const res = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER)
      .send({ planId: plan.id, stops: [{ category: 'fuel', priority: 'prefer' }, { category: 'pharmacy', priority: 'must' }] });
    expect(res.status).toBe(200);
    expect(res.body.promptVersion).toBe('edit');
    expect(res.body.model).toBe('none');
    const stops = res.body.plan.itinerary.stops;
    expect(stops.map((s: any) => s.category).sort()).toEqual(['fuel', 'pharmacy']);
    expect(stops.find((s: any) => s.category === 'fuel').priority).toBe('prefer');
    expect(stops.find((s: any) => s.category === 'pharmacy').place.id).toMatch(/^mock:pharm-/); // a real searched place
  });

  it('accepting "arrive late" drops the deadline; otherwise the original deadline clock time is kept', async () => {
    const { a, sessionId, plan } = await planWithStops({ kind: 'in_minutes', clock_time: null, minutes: 1 });
    expect(plan.status).toBe('infeasible');
    const all = plan.alternatives[0].itinerary.stops.map((s: any) => ({ category: s.category, priority: s.priority }));
    const kept = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER).send({ planId: plan.id, stops: all });
    expect(kept.body.plan.status).toBe('infeasible');
    expect(kept.body.plan.deadline).toBe(plan.deadline); // same clock time, not a fresh "1 minute"
    const late = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER).send({ planId: plan.id, stops: all, dropDeadline: true });
    expect(late.body.plan.status).toBe('ok');
    expect(late.body.plan.deadline).toBeNull();
  });

  it('lets the user pick a specific place for a stop, keeps that pick on later edits, and can hand the choice back', async () => {
    const { a, sessionId, plan } = await planWithStops();
    const fuelIds = plan.stopOptions.fuel.map((o: any) => o.placeId);
    expect(fuelIds.length).toBeGreaterThan(1); // every verified option is offered, with names
    expect(plan.stopOptions.fuel[0].name).toBeTruthy();
    const best = plan.itinerary.stops.find((s: any) => s.category === 'fuel').place.id;
    const other = fuelIds.find((id: string) => id !== best);
    const coffee = { category: 'coffee', priority: 'must' };

    // Pick the station the solver didn't choose
    const picked = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER)
      .send({ planId: plan.id, stops: [{ category: 'fuel', priority: 'must', placeId: other }, coffee] });
    expect(picked.status).toBe(200);
    expect(picked.body.plan.itinerary.stops.find((s: any) => s.category === 'fuel').place.id).toBe(other);
    expect(picked.body.plan.stopOptions.fuel.map((o: any) => o.placeId)).toEqual(fuelIds); // all options still offered

    // A later edit that doesn't mention the place keeps the user's pick
    const kept = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER)
      .send({ planId: picked.body.plan.id, stops: [{ category: 'fuel', priority: 'prefer' }, coffee] });
    expect(kept.body.plan.itinerary.stops.find((s: any) => s.category === 'fuel').place.id).toBe(other);

    // null hands the choice back to the solver, which picks the best station again
    const auto = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER)
      .send({ planId: kept.body.plan.id, stops: [{ category: 'fuel', priority: 'must', placeId: null }, coffee] });
    expect(auto.body.plan.itinerary.stops.find((s: any) => s.category === 'fuel').place.id).toBe(best);
  });

  it('refuses a picked place that is not one of that stop\'s verified options (400)', async () => {
    const { a, sessionId, plan } = await planWithStops();
    const coffeeId = plan.stopOptions.coffee[0].placeId; // a real place, but a café, not a fuel option
    for (const placeId of ['mock:made-up', coffeeId]) {
      const res = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER)
        .send({ planId: plan.id, stops: [{ category: 'fuel', priority: 'must', placeId }] });
      expect(res.status).toBe(400);
    }
  });

  it('re-answering with a checkpoint this session never had answers 409', async () => {
    const { a, sessionId } = await planWithStops();
    const res = await request(a).post(`/api/plan/${sessionId}/reply`).set('X-User-Id', USER)
      .send({ text: 'the other one', checkpointId: '00000000-0000-4000-8000-000000000000' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('checkpoint_expired');
  });

  it('rejects duplicate stop types (400) and plans that are not in this session (404)', async () => {
    const { a, sessionId, plan } = await planWithStops();
    const dup = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER)
      .send({ planId: plan.id, stops: [{ category: 'fuel', priority: 'must' }, { category: 'fuel', priority: 'prefer' }] });
    expect(dup.status).toBe(400);
    const unknown = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', USER).send({ planId: 'made-up', stops: [] });
    expect(unknown.status).toBe(404);
    const other = await request(a).post(`/api/plan/${sessionId}/edit`).set('X-User-Id', OTHER_USER).send({ planId: plan.id, stops: [] });
    expect(other.status).toBe(404);
  });
});
