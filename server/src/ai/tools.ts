// Tool registry = the allow-list. The model can only REQUEST these tools; the server validates and runs them.
import type { z } from 'zod';
import { haversineMeters } from '../../../shared/geo.js';
import { ProviderError, type Category, type LatLng, type MapsProvider, type Place } from '../maps/types.js';
import {
  AskClarificationArgs, EstimateStopDurationArgs, GeocodePlaceArgs, ProposePlanArgs, SaveTripArgs, SearchNearbyArgs, toJsonSchema,
} from './schemas.js';
import { rememberPlaces, type PlanSession } from './session.js';

/**
 * query    = runs now, result goes back to the model
 * terminal = ends the model's turn; handled by the orchestrator (clarify / propose a plan)
 * gated    = never executed from a model call; needs explicit user confirmation in the UI
 */
type ToolKind = 'query' | 'terminal' | 'gated';

interface ToolDef {
  description: string;
  schema: z.ZodType;
  kind: ToolKind;
}

export const TOOLS = {
  geocode_place: {
    kind: 'query',
    schema: GeocodePlaceArgs,
    description: 'Find verified places matching a name or address. Use for the destination and for named stops.',
  },
  search_nearby_places: {
    kind: 'query',
    schema: SearchNearbyArgs,
    description: 'Find verified places of a category (fuel, coffee, pharmacy...) near the start, near the destination, or along the route.',
  },
  estimate_stop_duration: {
    kind: 'query',
    schema: EstimateStopDurationArgs,
    description: 'Default minutes spent at a stop of this category.',
  },
  ask_clarification: {
    kind: 'terminal',
    schema: AskClarificationArgs,
    description: 'Ask the user one question when the request is ambiguous (e.g. several matching places). Ends your turn.',
  },
  propose_plan: {
    kind: 'terminal',
    schema: ProposePlanArgs,
    description: 'Submit the trip plan. The server computes order, times and feasibility. Ends your turn.',
  },
  save_trip: {
    kind: 'gated',
    schema: SaveTripArgs,
    description: 'Saving requires the user to press Confirm. Calling this only signals the plan is ready for confirmation.',
  },
} satisfies Record<string, ToolDef>;

export type ToolName = keyof typeof TOOLS;

// Tool definitions in OpenAI's format, with strict schemas
export function openAITools() {
  return Object.entries(TOOLS).map(([name, t]) => ({
    type: 'function' as const,
    function: { name, description: t.description, parameters: toJsonSchema(t.schema), strict: true },
  }));
}

export type ParsedCall =
  | { ok: true; name: ToolName; kind: ToolKind; args: any }
  | { ok: false; error: string };

/**
 * Checks a tool call from the model against the allow-list and the tool's argument schema.
 * @param name - The tool name the model asked for.
 * @param argumentsJson - The arguments as the raw JSON text the model produced.
 * @returns The validated arguments, or an error message written for the model so it can correct itself.
 */
export function parseToolCall(name: string, argumentsJson: string): ParsedCall {
  if (!Object.hasOwn(TOOLS, name)) {
    return { ok: false, error: `Tool "${name}" is not allowed. Allowed tools: ${Object.keys(TOOLS).join(', ')}.` };
  }
  const tool = TOOLS[name as ToolName];
  let raw: unknown;
  try {
    raw = JSON.parse(argumentsJson);
  } catch {
    return { ok: false, error: 'Arguments were not valid JSON.' };
  }
  const parsed = tool.schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    return { ok: false, error: `Invalid arguments for ${name}: ${issues}` };
  }
  return { ok: true, name: name as ToolName, kind: tool.kind, args: parsed.data };
}

// ---- Retries ----
export const MAX_RETRIES = 2;

/**
 * Runs a function and retries it only when it fails with a retryable provider error.
 * @param fn - The call to run, e.g. a maps provider search.
 * @param retries - Extra attempts allowed after the first one.
 * @param baseDelayMs - Wait before the first retry; each later retry waits longer (250 ms, then 500 ms).
 * @returns The result, how many attempts it took, and each failed attempt (shown in the trace). Throws the last error once retries run out.
 */
export async function withRetry<T>(fn: () => Promise<T>, retries = MAX_RETRIES, baseDelayMs = 250): Promise<{ value: T; attempts: number; failures: RetryFailure[] }> {
  const failures: RetryFailure[] = [];
  for (let attempt = 1; ; attempt++) {
    const start = Date.now();
    try {
      return { value: await fn(), attempts: attempt, failures };
    } catch (e) {
      const retryable = e instanceof ProviderError && e.retryable;
      if (!retryable || attempt > retries) throw e;
      failures.push({ message: e.message, latencyMs: Date.now() - start });
      await new Promise((r) => setTimeout(r, baseDelayMs * attempt));
    }
  }
}

// A failed attempt that was retried
export interface RetryFailure {
  message: string;
  latencyMs: number;
}

// ---- What the model is allowed to see about a place ----
/**
 * Builds the version of a place the model is allowed to see.
 * @param p - The verified place from the maps provider.
 * @param origin - The user's start point, used only to compute the distance on the server.
 * @returns Name, short address, distance, accessibility and hours. Never coordinates; the description is labelled untrusted and shortened.
 */
export function placeForModel(p: Place, origin: LatLng) {
  return {
    place_id: p.id,
    name: p.name,
    address: p.address.split(',').slice(0, 3).join(',').slice(0, 120),
    distance_km_from_start: Math.round(haversineMeters(origin, p.location) / 100) / 10,
    wheelchair_access: p.wheelchair,
    opening_hours: p.openingHours ?? 'not listed',
    untrusted_description: p.description ? p.description.slice(0, 300) : null,
  };
}

// ---- Deterministic stop durations (minutes) ----
export const STOP_MINUTES: Record<Category, number> = {
  fuel: 5, ev_charging: 30, coffee: 10, pharmacy: 10, grocery: 20, restaurant: 45, atm: 3, mall: 60,
};

export interface ToolContext {
  provider: MapsProvider;
  session: PlanSession;
}

/**
 * Runs a "query" tool on the server after its arguments have been validated.
 * @param name - Which query tool to run.
 * @param args - The validated arguments from parseToolCall.
 * @param ctx - The maps provider and the planning session (places found are remembered here).
 * @returns The data to send back to the model, how many attempts it took and any failed attempts. Throws ProviderError once retries run out.
 */
export async function runQueryTool(name: ToolName, args: any, ctx: ToolContext): Promise<{ result: unknown; attempts: number; failures?: RetryFailure[] }> {
  const { provider, session } = ctx;
  switch (name) {
    case 'geocode_place': {
      const a = args as GeocodePlaceArgs;
      const { value, attempts, failures } = await withRetry(() => provider.geocode(a.query, session.origin));
      rememberPlaces(session, value);
      session.geocodeHistory.push({ query: a.query, ids: value.map((p) => p.id) });
      return { result: { matches: value.map((p) => placeForModel(p, session.origin)), match_count: value.length }, attempts, failures };
    }
    case 'search_nearby_places': {
      const a = args as SearchNearbyArgs;
      const dest = a.destination_place_id ? session.knownPlaces.get(a.destination_place_id) : undefined;
      if (a.near !== 'origin' && !dest) {
        return { result: { error: 'destination_place_id must be a place_id returned by geocode_place' }, attempts: 0 };
      }
      let center = session.origin;
      let radius = 3000;
      if (a.near === 'destination') center = dest!.location;
      if (a.near === 'along_route') {
        center = { lat: (session.origin.lat + dest!.location.lat) / 2, lng: (session.origin.lng + dest!.location.lng) / 2 };
        radius = Math.min(8000, haversineMeters(session.origin, dest!.location) / 2 + 1500);
      }
      const { value, attempts, failures } = await withRetry(() => provider.searchNearby({ category: a.category, near: center, radiusMeters: radius, limit: 10 }));
      // Rank by straight-line detour when the destination is known, so the most on-the-way places come first.
      const ranked = dest
        ? [...value].sort((x, y) => detour(session.origin, x, dest.location) - detour(session.origin, y, dest.location))
        : value;
      const top = ranked.slice(0, 5);
      rememberPlaces(session, top);
      return { result: { places: top.map((p) => placeForModel(p, session.origin)), count: top.length }, attempts, failures };
    }
    case 'estimate_stop_duration': {
      const a = args as EstimateStopDurationArgs;
      return { result: { category: a.category, minutes: STOP_MINUTES[a.category], source: 'fixed default table' }, attempts: 1 };
    }
    default:
      throw new Error(`${name} is not a query tool`);
  }
}

// Extra straight-line distance (metres) of going start -> place -> destination instead of start -> destination
function detour(origin: LatLng, p: Place, dest: LatLng) {
  return haversineMeters(origin, p.location) + haversineMeters(p.location, dest) - haversineMeters(origin, dest);
}
