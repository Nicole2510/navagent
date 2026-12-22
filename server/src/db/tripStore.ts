// Long-term storage for saved trips and evaluation events. One interface, two implementations:
// Postgres (pgTripStore.ts) for the real app, and memory (below) for tests and for running without a database.
import { randomUUID } from 'node:crypto';
import type { BuiltPlan } from '../ai/planBuilder.js';
import type { TraceStep } from '../ai/orchestrator.js';
import type { LatLng } from '../maps/types.js';

export const TRIP_RETENTION_DAYS = 30;
export const EVENT_RETENTION_DAYS = 14;

export interface SavedStop {
  seq: number;
  placeId: string;
  name: string;
  category: string;
  priority: 'must' | 'prefer';
  location: LatLng;
  arriveAt: Date;
  dwellMinutes: number;
}

export interface NewTrip {
  planId: string;
  requestText: string;
  originLabel: string;
  status: 'ok' | 'ok_dropped_preferences';
  destination: { placeId: string; name: string; address: string; location: LatLng };
  arriveAt: Date;
  deadline: Date | null;
  driveSeconds: number;
  dwellSeconds: number;
  distanceMeters: number | null;
  dataSource: string;
  stops: SavedStop[];
}

export interface SavedTrip extends NewTrip {
  id: string;
  createdAt: Date;
}

export type SaveResult =
  | { kind: 'created'; trip: SavedTrip }
  | { kind: 'existing'; trip: SavedTrip } // same Idempotency-Key and same plan: the earlier save is returned
  | { kind: 'conflict' }; // same Idempotency-Key but a different plan

export interface TripStore {
  readonly label: string;
  saveTrip(userId: string, idempotencyKey: string, trip: NewTrip): Promise<SaveResult>;
  listTrips(userId: string): Promise<SavedTrip[]>;
  deleteTrip(userId: string, tripId: string): Promise<boolean>;
  deleteAllTrips(userId: string): Promise<number>;
  recordEvents(sessionId: string, promptVersion: string, trace: TraceStep[]): Promise<void>;
  purgeExpired(now: Date): Promise<{ trips: number; events: number }>;
}

/**
 * Turns a server-held plan into the row data to save. Only plans that reach the destination can be saved.
 * @param plan - A plan from session.plans (never one sent by the browser).
 * @param requestText - What the user typed.
 * @param originLabel - Label of the start; the start's coordinates are deliberately not saved.
 * @returns The trip to save, or null when the plan has no itinerary (infeasible).
 */
export function tripFromPlan(plan: BuiltPlan, requestText: string, originLabel: string): NewTrip | null {
  const it = plan.itinerary;
  if (!it || plan.status === 'infeasible') return null;
  return {
    planId: plan.id,
    requestText,
    originLabel,
    status: plan.status,
    destination: { placeId: plan.destination.id, name: plan.destination.name, address: plan.destination.address, location: plan.destination.location },
    arriveAt: it.arriveAt,
    deadline: plan.deadline,
    driveSeconds: Math.round(it.driveSeconds),
    dwellSeconds: Math.round(it.dwellSeconds),
    distanceMeters: plan.route ? Math.round(plan.route.distanceMeters) : null,
    dataSource: plan.dataSource,
    stops: it.stops.map((s, i) => ({
      seq: i + 1,
      placeId: s.place.id,
      name: s.place.name,
      category: s.category,
      priority: s.priority,
      location: s.place.location,
      arriveAt: s.arriveAt,
      dwellMinutes: s.dwellMinutes,
    })),
  };
}

// In-memory store: same behaviour as Postgres, lost on restart. Used by tests and when DATABASE_URL is not set
export class MemoryTripStore implements TripStore {
  readonly label = 'memory (not persisted)';
  private trips: (SavedTrip & { userId: string; key: string })[] = [];
  private events: { createdAt: Date }[] = [];

  async saveTrip(userId: string, idempotencyKey: string, trip: NewTrip): Promise<SaveResult> {
    const prior = this.trips.find((t) => t.userId === userId && t.key === idempotencyKey);
    if (prior) return prior.planId === trip.planId ? { kind: 'existing', trip: strip(prior) } : { kind: 'conflict' };
    const saved = { ...trip, id: randomUUID(), createdAt: new Date(), userId, key: idempotencyKey };
    this.trips.push(saved);
    return { kind: 'created', trip: strip(saved) };
  }

  async listTrips(userId: string): Promise<SavedTrip[]> {
    return this.trips.filter((t) => t.userId === userId).map(strip).reverse();
  }

  async deleteTrip(userId: string, tripId: string): Promise<boolean> {
    const before = this.trips.length;
    this.trips = this.trips.filter((t) => !(t.userId === userId && t.id === tripId));
    return this.trips.length < before;
  }

  async deleteAllTrips(userId: string): Promise<number> {
    const before = this.trips.length;
    this.trips = this.trips.filter((t) => t.userId !== userId);
    return before - this.trips.length;
  }

  async recordEvents(_sessionId: string, _promptVersion: string, trace: TraceStep[]): Promise<void> {
    trace.forEach(() => this.events.push({ createdAt: new Date() }));
  }

  async purgeExpired(now: Date): Promise<{ trips: number; events: number }> {
    const tripCutoff = now.getTime() - TRIP_RETENTION_DAYS * 86_400_000;
    const eventCutoff = now.getTime() - EVENT_RETENTION_DAYS * 86_400_000;
    const t = this.trips.length;
    const e = this.events.length;
    this.trips = this.trips.filter((x) => x.createdAt.getTime() >= tripCutoff);
    this.events = this.events.filter((x) => x.createdAt.getTime() >= eventCutoff);
    return { trips: t - this.trips.length, events: e - this.events.length };
  }
}

// Removes the internal user id and key before a trip leaves the store
function strip({ userId: _u, key: _k, ...trip }: SavedTrip & { userId: string; key: string }): SavedTrip {
  return trip;
}
