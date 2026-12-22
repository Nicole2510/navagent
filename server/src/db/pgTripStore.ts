// Postgres implementation of TripStore. Every query is parameterized ($1, $2…): user input is never put into SQL text.
import pg from 'pg';
import type { TraceStep } from '../ai/orchestrator.js';
import { EVENT_RETENTION_DAYS, TRIP_RETENTION_DAYS, type NewTrip, type SavedStop, type SavedTrip, type SaveResult, type TripStore } from './tripStore.js';

// Creates a small connection pool from DATABASE_URL
export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
}

export class PgTripStore implements TripStore {
  readonly label = 'postgres';

  constructor(private readonly pool: pg.Pool) {}

  /**
   * Saves a trip and its stops in one transaction. A repeated Idempotency-Key returns the first save instead of a duplicate.
   * @param userId - Owner (the anonymous user id).
   * @param idempotencyKey - From the Idempotency-Key header.
   * @param trip - Data built by tripFromPlan.
   * @returns created, existing (same key and plan) or conflict (same key, different plan).
   */
  async saveTrip(userId: string, idempotencyKey: string, trip: NewTrip): Promise<SaveResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [userId]);
      // ON CONFLICT DO NOTHING: if this key was already used, no row comes back and we look up the earlier save
      const inserted = await client.query(
        `INSERT INTO trips (user_id, idempotency_key, plan_id, request_text, origin_label, status,
           dest_place_id, dest_name, dest_address, dest_lat, dest_lng,
           arrive_at, deadline, drive_seconds, dwell_seconds, distance_meters, data_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         ON CONFLICT (user_id, idempotency_key) DO NOTHING
         RETURNING id`,
        [userId, idempotencyKey, trip.planId, trip.requestText, trip.originLabel, trip.status,
          trip.destination.placeId, trip.destination.name, trip.destination.address, trip.destination.location.lat, trip.destination.location.lng,
          trip.arriveAt, trip.deadline, trip.driveSeconds, trip.dwellSeconds, trip.distanceMeters, trip.dataSource],
      );
      if (inserted.rowCount === 0) {
        await client.query('ROLLBACK');
        const prior = await this.pool.query('SELECT id, plan_id FROM trips WHERE user_id = $1 AND idempotency_key = $2', [userId, idempotencyKey]);
        if (prior.rows[0]?.plan_id !== trip.planId) return { kind: 'conflict' };
        return { kind: 'existing', trip: (await this.getTrip(userId, prior.rows[0].id))! };
      }
      const tripId: string = inserted.rows[0].id;
      for (const s of trip.stops) {
        await client.query(
          `INSERT INTO stops (trip_id, seq, place_id, name, category, priority, lat, lng, arrive_at, dwell_minutes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [tripId, s.seq, s.placeId, s.name, s.category, s.priority, s.location.lat, s.location.lng, s.arriveAt, s.dwellMinutes],
        );
      }
      await client.query('COMMIT');
      return { kind: 'created', trip: (await this.getTrip(userId, tripId))! };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  // The user's trips, newest first (at most 50), each with its stops
  async listTrips(userId: string): Promise<SavedTrip[]> {
    const trips = await this.pool.query('SELECT * FROM trips WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [userId]);
    if (trips.rowCount === 0) return [];
    const stops = await this.pool.query('SELECT * FROM stops WHERE trip_id = ANY($1) ORDER BY trip_id, seq', [trips.rows.map((t) => t.id)]);
    return trips.rows.map((t) => toTrip(t, stops.rows.filter((s) => s.trip_id === t.id)));
  }

  // Deletes one trip if it belongs to this user (stops go with it: ON DELETE CASCADE)
  async deleteTrip(userId: string, tripId: string): Promise<boolean> {
    const r = await this.pool.query('DELETE FROM trips WHERE id = $1 AND user_id = $2', [tripId, userId]);
    return (r.rowCount ?? 0) > 0;
  }

  // Deletes all of this user's trips ("clear history")
  async deleteAllTrips(userId: string): Promise<number> {
    const r = await this.pool.query('DELETE FROM trips WHERE user_id = $1', [userId]);
    return r.rowCount ?? 0;
  }

  // Stores what each planning step did (no user id, no coordinates, no free text)
  async recordEvents(sessionId: string, promptVersion: string, trace: TraceStep[]): Promise<void> {
    for (const t of trace) {
      await this.pool.query(
        `INSERT INTO eval_events (session_id, step, kind, name, ok, attempts, latency_ms, input_tokens, output_tokens, prompt_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [sessionId, t.step, t.kind, t.name, t.ok, t.attempts ?? null, t.latencyMs, t.inputTokens ?? null, t.outputTokens ?? null, promptVersion],
      );
    }
  }

  // Deletes trips older than 30 days and events older than 14 days
  async purgeExpired(now: Date): Promise<{ trips: number; events: number }> {
    const trips = await this.pool.query(`DELETE FROM trips WHERE created_at < $1::timestamptz - make_interval(days => $2)`, [now, TRIP_RETENTION_DAYS]);
    const events = await this.pool.query(`DELETE FROM eval_events WHERE created_at < $1::timestamptz - make_interval(days => $2)`, [now, EVENT_RETENTION_DAYS]);
    return { trips: trips.rowCount ?? 0, events: events.rowCount ?? 0 };
  }

  // One trip with its stops, only if it belongs to this user
  private async getTrip(userId: string, tripId: string): Promise<SavedTrip | null> {
    const t = await this.pool.query('SELECT * FROM trips WHERE id = $1 AND user_id = $2', [tripId, userId]);
    if (t.rowCount === 0) return null;
    const s = await this.pool.query('SELECT * FROM stops WHERE trip_id = $1 ORDER BY seq', [tripId]);
    return toTrip(t.rows[0], s.rows);
  }
}

// Database rows -> SavedTrip
function toTrip(t: Record<string, any>, stops: Record<string, any>[]): SavedTrip {
  return {
    id: t.id,
    planId: t.plan_id,
    requestText: t.request_text,
    originLabel: t.origin_label,
    status: t.status,
    destination: { placeId: t.dest_place_id, name: t.dest_name, address: t.dest_address, location: { lat: t.dest_lat, lng: t.dest_lng } },
    arriveAt: t.arrive_at,
    deadline: t.deadline,
    driveSeconds: t.drive_seconds,
    dwellSeconds: t.dwell_seconds,
    distanceMeters: t.distance_meters,
    dataSource: t.data_source,
    createdAt: t.created_at,
    stops: stops.map((s): SavedStop => ({
      seq: s.seq, placeId: s.place_id, name: s.name, category: s.category, priority: s.priority,
      location: { lat: s.lat, lng: s.lng }, arriveAt: s.arrive_at, dwellMinutes: s.dwell_minutes,
    })),
  };
}
