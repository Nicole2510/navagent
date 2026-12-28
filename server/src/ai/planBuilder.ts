// Turns the model's propose_plan call into a checked, timed route. This is where the server stops trusting the AI:
// every place must be verified, ambiguity is caught, and all times come from deterministic code.
import { randomUUID } from 'node:crypto';
import { haversineMeters } from '../../../shared/geo.js';
import type { Category, MapsProvider, Place, RouteResult } from '../maps/types.js';
import { matrixPoints, solve, type Alternative, type Itinerary, type PlanProblem, type SolveResult } from '../planning/constraints.js';
import { formatTime } from '../planning/openingHours.js';
import { clockTimeToday } from '../planning/time.js';
import type { ProposePlanArgs } from './schemas.js';
import type { PlanSession } from './session.js';
import { STOP_MINUTES, withRetry } from './tools.js';

export interface EtaRange {
  earliest: Date;
  latest: Date;
  method: string; // shown in the UI so we never overstate certainty
}

export interface BuiltPlan {
  id: string;
  status: SolveResult['status'];
  destination: Place;
  itinerary: Itinerary | null;
  route: RouteResult | null;
  etaRange: EtaRange | null;
  deadline: Date | null;
  explanation: string[];
  dropped: SolveResult['dropped'];
  alternatives: Alternative[];
  dataSource: string;
  args: ProposePlanArgs; // kept so the plan can be modified later
  stopOptions: StopOptions; // every verified place per stop type, so the user can pick a specific one
}

// A verified place the user can choose for a stop
export interface StopOption {
  placeId: string;
  name: string;
  address: string;
}

export type StopOptions = Partial<Record<Category, StopOption[]>>;

// Place ids per stop type: all the verified candidates, even when the user has pinned one of them
export type CandidateIds = Partial<Record<Category, string[]>>;

export type PlanOutcome =
  | { kind: 'error'; messageForModel: string }
  | { kind: 'clarify'; question: string; options: Place[] }
  | { kind: 'plan'; plan: BuiltPlan };

// Words that don't identify one specific place
const GENERIC_WORDS = new Set([
  'the', 'a', 'an', 'to', 'me', 'my', 'take', 'go', 'at', 'in', 'of', 'and', 'for', 'near', 'nearest', 'closest',
  'mall', 'centre', 'center', 'shopping', 'plaza', 'square', 'store', 'shop', 'station', 'gas', 'fuel',
  'coffee', 'cafe', 'café', 'pharmacy', 'drugstore', 'restaurant', 'grocery', 'supermarket', 'simulated',
]);

// Lower-case words of a text, without punctuation
function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9éè']+/).filter(Boolean);
}

/**
 * Ambiguity guard: decides whether the destination is a guess the user never confirmed.
 * @param destinationId - The place the model chose as the destination.
 * @param session - The planning session (searches made, user choices, user text).
 * @returns The candidate places to ask about, or null when the destination is clearly what the user meant.
 */
export function needsClarification(destinationId: string, session: PlanSession): Place[] | null {
  if (session.userChoices.has(destinationId)) return null;
  const search = session.geocodeHistory.find((g) => g.ids.includes(destinationId));
  if (!search || search.ids.length < 2) return null;
  const destination = session.knownPlaces.get(destinationId);
  if (!destination) return null;
  const distinctive = words(destination.name).filter((w) => !GENERIC_WORDS.has(w));
  const userWords = new Set(session.userTexts.flatMap(words));
  if (distinctive.some((w) => userWords.has(w))) return null; // e.g. "avalon" in "Avalon Mall"
  return search.ids.map((id) => session.knownPlaces.get(id)).filter((p): p is Place => Boolean(p));
}

// A destination this far away is probably a name match, not what the user meant
export const FAR_AWAY_KM = 200;

// Asks before planning a trip to a destination far from the start that the user never picked
export function farAwayDestination(destinationId: string, session: PlanSession): { kind: 'clarify'; question: string; options: Place[] } | null {
  if (session.userChoices.has(destinationId)) return null;
  const destination = session.knownPlaces.get(destinationId);
  if (!destination) return null;
  const km = haversineMeters(session.origin, destination.location) / 1000;
  if (km <= FAR_AWAY_KM) return null;
  return {
    kind: 'clarify',
    question: `The closest match is ${destination.name}, about ${Math.round(km).toLocaleString('en-CA')} km away. Is that the place you meant? If not, start a new trip with a more specific name.`,
    options: [destination],
  };
}

/**
 * Converts the model's deadline into an exact moment, or null when there is none.
 * @param deadline - The deadline object from propose_plan.
 * @param now - The current moment.
 * @param timeZone - The user's time zone.
 * @returns The deadline Date, null for "none", or an error text when the model left a required field empty.
 */
function resolveDeadline(deadline: ProposePlanArgs['deadline'], now: Date, timeZone: string): Date | null | string {
  if (deadline.kind === 'none') return null;
  if (deadline.kind === 'clock') {
    return deadline.clock_time ? clockTimeToday(deadline.clock_time, now, timeZone) : 'deadline.clock_time is required when kind is "clock"';
  }
  return deadline.minutes ? new Date(now.getTime() + deadline.minutes * 60_000) : 'deadline.minutes is required when kind is "in_minutes"';
}

/**
 * Heuristic ETA range: earliest is the planned arrival; latest adds 15% of the driving time plus 1 minute per stop.
 * @param itinerary - The chosen plan.
 * @param trafficAware - Whether the provider used live traffic (the OpenStreetMap provider does not).
 * @returns The range and a plain description of how it was made.
 */
export function etaRange(itinerary: Itinerary, trafficAware: boolean): EtaRange {
  const extraSeconds = Math.round(itinerary.driveSeconds * 0.15) + itinerary.stops.length * 60;
  return {
    earliest: itinerary.arriveAt,
    latest: new Date(itinerary.arriveAt.getTime() + extraSeconds * 1000),
    method: `Prototype heuristic (+15% of driving time, +1 min per stop)${trafficAware ? '' : '; no live traffic data'}. Not a trained prediction.`,
  };
}

// The places the user can choose from for each stop: names and addresses of verified candidates only
function stopOptions(args: ProposePlanArgs, candidates: CandidateIds, session: PlanSession): StopOptions {
  const out: StopOptions = {};
  for (const s of args.stops) {
    const ids = candidates[s.category] ?? s.place_ids;
    out[s.category] = ids
      .map((id) => session.knownPlaces.get(id))
      .filter((p): p is Place => Boolean(p))
      .map((p) => ({ placeId: p.id, name: p.name, address: p.address }));
  }
  return out;
}

/**
 * Checks the model's proposed plan and turns it into a timed route.
 * @param args - The validated propose_plan arguments from the model.
 * @param session - The planning session (known places, user choices, start point).
 * @param provider - The maps provider for drive times and the route line.
 * @param now - The current moment (departure time).
 * @param candidates - All verified candidates per stop type when the user pinned a place; defaults to the stops' place_ids.
 * @returns An error for the model to fix, a clarification to ask the user, or the finished plan. Throws ProviderError once retries run out.
 */
export async function buildPlan(args: ProposePlanArgs, session: PlanSession, provider: MapsProvider, now: Date, candidates: CandidateIds = {}): Promise<PlanOutcome> {
  // 1. Anti-hallucination: every place must have come from a tool in this session
  const usedIds = [args.destination_place_id, ...args.stops.flatMap((s) => s.place_ids), ...Object.values(candidates).flat()];
  const unknown = [...new Set(usedIds.filter((id) => !session.knownPlaces.has(id)))];
  if (unknown.length > 0) {
    return { kind: 'error', messageForModel: `Unknown place_id(s): ${unknown.join(', ')}. Only use place_ids returned by geocode_place or search_nearby_places.` };
  }

  // 2. Ambiguity guard
  const options = needsClarification(args.destination_place_id, session);
  if (options) {
    return { kind: 'clarify', question: 'Several places match your destination. Which one did you mean?', options };
  }
  const far = farAwayDestination(args.destination_place_id, session);
  if (far) return far;

  // 3. Deadline
  const deadline = resolveDeadline(args.deadline, now, session.timeZone);
  if (typeof deadline === 'string') return { kind: 'error', messageForModel: deadline };

  // 4. Build the problem for the deterministic planner
  const destination = session.knownPlaces.get(args.destination_place_id)!;
  const problem: PlanProblem = {
    origin: session.origin,
    destination,
    stops: args.stops.map((s, i) => ({
      key: `stop-${i + 1}`,
      label: s.label,
      category: s.category,
      priority: s.priority,
      dwellMinutes: s.dwell_minutes ?? STOP_MINUTES[s.category],
      requireWheelchair: s.requires_wheelchair_access,
      candidates: s.place_ids.map((id) => session.knownPlaces.get(id)!),
    })),
    keepOrder: args.keep_order,
    departAt: now,
    deadline,
    maxDetourMinutes: args.max_detour_minutes,
    objective: args.objective,
    timeZone: session.timeZone,
  };

  // 5. Drive times between every pair of points, then solve
  const { points, ids } = matrixPoints(problem);
  const { value: matrix } = await withRetry(() => provider.matrix(points));
  const result = solve(problem, matrix, ids);

  // 6. Real route line for the chosen plan
  let route: RouteResult | null = null;
  if (result.best) {
    const stops = result.best.stops.map((s) => s.place.location);
    ({ value: route } = await withRetry(() => provider.route([session.origin, ...stops, destination.location])));
  }

  const plan: BuiltPlan = {
    id: randomUUID(),
    status: result.status,
    destination,
    itinerary: result.best,
    route,
    etaRange: result.best ? etaRange(result.best, route?.trafficAware ?? false) : null,
    deadline,
    explanation: result.explanation,
    dropped: result.dropped,
    alternatives: result.alternatives,
    dataSource: provider.label,
    args,
    stopOptions: stopOptions(args, candidates, session),
  };
  session.plans.set(plan.id, plan);
  return { kind: 'plan', plan };
}

/**
 * Short text summary of a plan, sent back to the model so it can change the plan later.
 * @param plan - The plan the server built.
 * @param timeZone - The user's time zone, for formatting times.
 * @returns Plain facts computed by the server; the model is told not to recompute them.
 */
export function summarizeForModel(plan: BuiltPlan, timeZone: string): string {
  const it = plan.itinerary;
  const lines = [`status: ${plan.status}`, `destination: ${plan.destination.name} (${plan.destination.id})`];
  if (it) {
    lines.push(`stops in order: ${it.stops.map((s) => `${s.label} = ${s.place.name} (${s.place.id})`).join(' -> ') || 'none'}`);
    lines.push(`arrival: ${formatTime(it.arriveAt, timeZone)}${plan.deadline ? `, deadline ${formatTime(plan.deadline, timeZone)}` : ''}`);
  }
  if (plan.dropped.length) lines.push(`dropped: ${plan.dropped.map((d) => d.label).join(', ')}`);
  if (plan.alternatives.length) lines.push(`alternatives offered to the user: ${plan.alternatives.map((a) => a.label).join('; ')}`);
  lines.push('The plan has been shown to the user. Times were computed by the server; do not recompute them.');
  return lines.join('\n');
}
