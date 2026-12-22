// The Postgres store against a real database. Skipped when no DATABASE_URL is available (e.g. CI without Postgres).
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createPool, PgTripStore } from '../src/db/pgTripStore.js';
import type { NewTrip } from '../src/db/tripStore.js';

// Local runs: read DATABASE_URL from the project's .env if the shell didn't set it
if (!process.env.DATABASE_URL) {
  try {
    process.loadEnvFile(new URL('../../.env', import.meta.url));
  } catch {
    // no .env: the suite is skipped
  }
}
const url = process.env.DATABASE_URL;

// A trip with two stops; each test uses its own random user so runs never collide
function sampleTrip(planId = randomUUID()): NewTrip {
  return {
    planId,
    requestText: 'Take me to Avalon Mall and stop for gas',
    originLabel: 'Current location',
    status: 'ok',
    destination: { placeId: 'osm:way/1', name: 'Avalon Mall', address: 'Thorburn Road', location: { lat: 47.56, lng: -52.75 } },
    arriveAt: new Date('2026-12-21T20:00:00Z'),
    deadline: null,
    driveSeconds: 600,
    dwellSeconds: 300,
    distanceMeters: 4900,
    dataSource: 'test',
    stops: [
      { seq: 1, placeId: 'osm:node/1', name: 'Shell', category: 'fuel', priority: 'must', location: { lat: 47.55, lng: -52.72 }, arriveAt: new Date('2026-12-21T19:50:00Z'), dwellMinutes: 5 },
      { seq: 2, placeId: 'osm:node/2', name: 'Coffee', category: 'coffee', priority: 'prefer', location: { lat: 47.555, lng: -52.73 }, arriveAt: new Date('2026-12-21T19:55:00Z'), dwellMinutes: 5 },
    ],
  };
}

describe.skipIf(!url)('PgTripStore (real Postgres)', () => {
  const pool = createPool(url ?? '');
  const store = new PgTripStore(pool);
  const users: string[] = [];
  const newUser = () => { const u = randomUUID(); users.push(u); return u; };

  afterAll(async () => {
    for (const u of users) await pool.query('DELETE FROM users WHERE id = $1', [u]); // cascades to trips and stops
    await pool.end();
  });

  it('saves a trip with its stops in order and lists it', async () => {
    const user = newUser();
    const r = await store.saveTrip(user, 'pg-key-1', sampleTrip());
    expect(r.kind).toBe('created');
    const [trip] = await store.listTrips(user);
    expect(trip.destination.name).toBe('Avalon Mall');
    expect(trip.stops.map((s) => s.name)).toEqual(['Shell', 'Coffee']);
    expect(trip.arriveAt).toEqual(new Date('2026-12-21T20:00:00Z'));
  });

  it('is idempotent: the same key and plan return the first save; a different plan is a conflict', async () => {
    const user = newUser();
    const trip = sampleTrip();
    const first = await store.saveTrip(user, 'pg-key-2', trip);
    const again = await store.saveTrip(user, 'pg-key-2', trip);
    expect(again.kind).toBe('existing');
    if (first.kind === 'created' && again.kind === 'existing') expect(again.trip.id).toBe(first.trip.id);
    expect((await store.saveTrip(user, 'pg-key-2', sampleTrip())).kind).toBe('conflict');
    expect(await store.listTrips(user)).toHaveLength(1);
  });

  it('two Confirm clicks at the same moment still save only once', async () => {
    const user = newUser();
    const trip = sampleTrip();
    const results = await Promise.all([store.saveTrip(user, 'pg-key-3', trip), store.saveTrip(user, 'pg-key-3', trip)]);
    expect(results.map((r) => r.kind).sort()).toEqual(['created', 'existing']);
    expect(await store.listTrips(user)).toHaveLength(1);
  });

  it("only deletes the owner's trips; deleting a trip removes its stops", async () => {
    const owner = newUser();
    const other = newUser();
    const r = await store.saveTrip(owner, 'pg-key-4', sampleTrip());
    if (r.kind !== 'created') throw new Error('expected created');
    expect(await store.deleteTrip(other, r.trip.id)).toBe(false);
    expect(await store.deleteTrip(owner, r.trip.id)).toBe(true);
    const stops = await pool.query('SELECT count(*)::int AS n FROM stops WHERE trip_id = $1', [r.trip.id]);
    expect(stops.rows[0].n).toBe(0);
  });

  it('records eval events without a user id', async () => {
    const sessionId = `test-${randomUUID()}`;
    await store.recordEvents(sessionId, 'planner.v1', [
      { step: 1, kind: 'model', name: 'gpt-4.1-mini', ok: true, latencyMs: 900, inputTokens: 1200, outputTokens: 40 },
      { step: 1, kind: 'tool', name: 'geocode_place', ok: true, latencyMs: 300, attempts: 2 },
    ]);
    const rows = await pool.query('SELECT * FROM eval_events WHERE session_id = $1 ORDER BY id', [sessionId]);
    expect(rows.rows.map((r) => r.name)).toEqual(['gpt-4.1-mini', 'geocode_place']);
    expect(Object.keys(rows.rows[0])).not.toContain('user_id');
    await pool.query('DELETE FROM eval_events WHERE session_id = $1', [sessionId]);
  });
});
