// Short-lived context for ONE planning conversation (in memory, expires after 30 min).
// Deliberately separate from long-term storage (Postgres): nothing here is kept after the trip is planned.
import { randomUUID } from 'node:crypto';
import type { LatLng, Place } from '../maps/types.js';
import type { BuiltPlan } from './planBuilder.js';

export interface PlanSession {
  id: string;
  userId: string;
  createdAt: number;
  lastUsedAt: number;
  origin: LatLng; // never sent to the model
  originLabel: string;
  timeZone: string;
  // Every place a tool returned. The model may only refer to these ids (anti-hallucination guard)
  knownPlaces: Map<string, Place>;
  // Each geocode query and the ids it returned; used to detect ambiguous destinations
  geocodeHistory: { query: string; ids: string[] }[];
  // Places the user explicitly chose in a clarification
  userChoices: Set<string>;
  // Everything the user typed in this session
  userTexts: string[];
  // Conversation with the model (OpenAI chat message format)
  messages: unknown[];
  // Tool call waiting for the user's answer (clarification)
  pendingToolCallId: string | null;
  // Plans the server computed, by id. Confirm saves one of these, never a plan sent by the browser
  plans: Map<string, BuiltPlan>;
  // Demo simulation this session started with, so replies use the same provider behaviour
  simulation: string;
}

const TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 500;
const sessions = new Map<string, PlanSession>();

// Starts a new planning conversation for this user, removing expired sessions first
export function createSession(userId: string, origin: LatLng, originLabel: string, timeZone: string): PlanSession {
  pruneSessions();
  const s: PlanSession = {
    id: randomUUID(),
    userId,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    origin,
    originLabel,
    timeZone,
    knownPlaces: new Map(),
    geocodeHistory: [],
    userChoices: new Set(),
    userTexts: [],
    messages: [],
    pendingToolCallId: null,
    plans: new Map(),
    simulation: 'none',
  };
  sessions.set(s.id, s);
  return s;
}

// Returns the session only if it exists, hasn't expired and belongs to this user; otherwise null
export function getSession(id: string, userId: string): PlanSession | null {
  const s = sessions.get(id);
  if (!s || s.userId !== userId || Date.now() - s.lastUsedAt > TTL_MS) return null;
  s.lastUsedAt = Date.now();
  return s;
}

// Adds places returned by a tool to the session's list of known places
export function rememberPlaces(s: PlanSession, places: Place[]) {
  for (const p of places) s.knownPlaces.set(p.id, p);
}

// Removes expired sessions, then the oldest ones while over the limit
function pruneSessions() {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.lastUsedAt > TTL_MS) sessions.delete(id);
  // Map keeps insertion order, so the first entries are the oldest
  while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
}
