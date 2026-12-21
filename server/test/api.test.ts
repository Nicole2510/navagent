// The REST API end to end (in memory, no network), with a scripted model and the mock maps provider.
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { UnavailableModel, type ChatModel } from '../src/ai/modelAdapter.js';
import { createApp, planRateLimiter, type AppDeps } from '../src/app.js';
import { MockProvider } from '../src/maps/mockProvider.js';
import { ScriptedModel } from './helpers/scriptedModel.js';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-12-20T18:45:00Z'); // Sunday 3:15 PM in St. John's
let demoMode = false;
afterEach(() => { demoMode = false; });

// App with a fixed model, the mock provider (honouring simulations) and a fixed clock
function app(model: ChatModel, planPerMinute = 100) {
  const deps: AppDeps = {
    modelFactory: () => model,
    providerFactory: (sim) => new MockProvider(sim === 'maps_down' ? { down: true } : {}),
    now: () => now,
    demoMode: () => demoMode,
    planLimiter: planRateLimiter(planPerMinute),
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

  it('rate-limits planning per user (429)', async () => {
    const a = app(new UnavailableModel(), 2);
    for (let i = 0; i < 2; i++) await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
    const res = await request(a).post('/api/plan').set('X-User-Id', USER).send(planBody);
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('rate_limited');
  });

  it('trip endpoints are stubbed until the database step (501)', async () => {
    const res = await request(app(kenmountModel())).get('/api/trips').set('X-User-Id', USER);
    expect(res.status).toBe(501);
  });
});
