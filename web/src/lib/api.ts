// The only file that talks to the server. Every request carries the anonymous user id.
import type { AppConfig, LatLng, PlaceCard, PlanResponse, RouteResult, SavedTrip, StopCategory } from './types';

const USER_KEY = 'navagent.userId';

// The anonymous user id: created once in this browser, then reused (stand-in for login)
export function userId(): string {
  let id = localStorage.getItem(USER_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(USER_KEY, id);
  }
  return id;
}

// An error from the API, with the server's stable code and a message safe to show the user
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/**
 * Sends one request to the API.
 * @param method - HTTP method.
 * @param path - Path after /api, e.g. "/plan".
 * @param body - JSON body, if any.
 * @param extraHeaders - Additional headers, e.g. Idempotency-Key.
 * @returns The parsed JSON response. Throws ApiError for error responses or when the server can't be reached.
 */
async function call<T>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-User-Id': userId(), ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network_error', "Can't reach the server. Check that it's running.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.message ?? 'Something went wrong.');
  return data as T;
}

export interface PlanRequest {
  text: string;
  origin: LatLng;
  originLabel: string;
  timeZone: string;
  simulation?: string;
}

export const api = {
  config: () => call<AppConfig>('GET', '/config'),
  plan: (body: PlanRequest) => call<PlanResponse>('POST', '/plan', body),
  // checkpointId: the question being answered, so an earlier question can be answered again after Undo
  reply: (sessionId: string, body: { choicePlaceId?: string; text?: string; checkpointId?: string }) =>
    call<PlanResponse>('POST', `/plan/${sessionId}/reply`, body),
  searchInSession: (sessionId: string, q: string) =>
    call<{ places: PlaceCard[] }>('GET', `/plan/${sessionId}/places?q=${encodeURIComponent(q)}`),
  manualPlan: (sessionId: string, destinationPlaceId: string, arriveBy: string | null) =>
    call<PlanResponse>('POST', `/plan/${sessionId}/manual`, { destinationPlaceId, arriveBy }),
  // Re-plan with the user's choice of stops, without the AI
  editPlan: (sessionId: string, planId: string, stops: { category: StopCategory; priority: 'must' | 'prefer'; placeId?: string | null }[], dropDeadline = false) =>
    call<PlanResponse>('POST', `/plan/${sessionId}/edit`, { planId, stops, dropDeadline }),
  searchStart: (q: string) => call<{ places: PlaceCard[] }>('GET', `/places/search?q=${encodeURIComponent(q)}`),
  // heading: direction of travel in degrees (0–360), so the new route starts forward instead of with a U-turn
  reroute: (points: LatLng[], heading?: number) => call<{ route: RouteResult }>('POST', '/route', { points, heading }),
  // The key is the plan id: one plan can only ever become one saved trip, however often Confirm is retried
  saveTrip: (sessionId: string, planId: string) =>
    call<{ trip: SavedTrip; duplicate: boolean }>('POST', '/trips', { sessionId, planId }, { 'Idempotency-Key': planId }),
  listTrips: () => call<{ trips: SavedTrip[] }>('GET', '/trips'),
  deleteTrip: (tripId: string) => call<void>('DELETE', `/trips/${tripId}`),
  clearTrips: () => call<{ deleted: number }>('DELETE', '/trips'),
};
