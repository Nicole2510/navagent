// Re-plans with the stops the user picked (remove, add, required/optional, or a solver alternative). No AI:
// stops already in the plan keep their verified candidates, new stop types use the same nearby search as the AI tool,
// and the same solver and router build the result.
import type { Category } from '../maps/types.js';
import type { MapsProvider } from '../maps/types.js';
import { buildPlan, type BuiltPlan, type CandidateIds, type PlanOutcome } from './planBuilder.js';
import type { PlanStop, ProposePlanArgs } from './schemas.js';
import type { PlanSession } from './session.js';
import { runQueryTool } from './tools.js';
import type { z } from 'zod';

export const STOP_LABELS: Record<Category, string> = {
  fuel: 'Fuel', ev_charging: 'EV charging', coffee: 'Coffee', pharmacy: 'Pharmacy',
  grocery: 'Grocery', restaurant: 'Restaurant', atm: 'ATM', mall: 'Mall',
};

export interface StopChoice {
  category: Category;
  priority: 'must' | 'prefer';
  // A specific place the user picked for this stop; null lets the solver choose again; left out keeps the current choice
  placeId?: string | null;
}

export type EditOutcome = PlanOutcome | { kind: 'no_places'; category: Category } | { kind: 'not_an_option'; category: Category };

/**
 * Keeps the deadline the user originally meant. "In 20 minutes" was counted from the first plan,
 * so an edit keeps that same clock time instead of giving 20 new minutes.
 * @param base - The plan being edited.
 * @param now - Current time.
 * @returns The deadline to plan with.
 */
function sameDeadline(base: BuiltPlan, now: Date): ProposePlanArgs['deadline'] {
  const d = base.args.deadline;
  if (d.kind !== 'in_minutes' || !base.deadline) return d;
  return { ...d, minutes: Math.max(1, Math.ceil((base.deadline.getTime() - now.getTime()) / 60_000)) };
}

/**
 * Builds a new plan from an existing one with the user's choice of stops.
 * @param base - A plan the server made earlier in this session (never one sent by the browser).
 * @param choices - Stop types to visit, in any order (the solver picks the best order and places).
 * @param dropDeadline - True when the user accepted arriving late (the "keep all stops" alternative).
 * @returns The new plan; no_places when a newly added stop type has no verified place nearby; not_an_option when a
 *   picked place isn't one of the verified candidates for that stop.
 */
export async function editPlan(
  base: BuiltPlan,
  choices: StopChoice[],
  dropDeadline: boolean,
  session: PlanSession,
  provider: MapsProvider,
  now: Date,
): Promise<EditOutcome> {
  const stops: z.infer<typeof PlanStop>[] = [];
  const candidates: CandidateIds = {};
  for (const choice of choices) {
    // Already in the plan: reuse its verified candidates, so nothing new is searched
    const existing = base.args.stops.find((s) => s.category === choice.category);
    if (existing) {
      const all = base.stopOptions[choice.category]?.map((o) => o.placeId) ?? existing.place_ids;
      candidates[choice.category] = all;
      // Only a place from this stop's own verified list can be pinned (never an id the browser made up)
      if (choice.placeId && !all.includes(choice.placeId)) return { kind: 'not_an_option', category: choice.category };
      const placeIds = choice.placeId ? [choice.placeId] : choice.placeId === null ? all : existing.place_ids;
      stops.push({ ...existing, priority: choice.priority, place_ids: placeIds });
      continue;
    }
    // New stop type: same nearby search the AI tool uses; only verified places can be used
    const { result } = await runQueryTool(
      'search_nearby_places',
      { category: choice.category, near: 'along_route', destination_place_id: base.args.destination_place_id },
      { provider, session },
    );
    const ids = ((result as { places?: { place_id: string }[] }).places ?? []).map((p) => p.place_id);
    if (ids.length === 0) return { kind: 'no_places', category: choice.category };
    candidates[choice.category] = ids;
    stops.push({
      label: STOP_LABELS[choice.category],
      category: choice.category,
      priority: choice.priority,
      place_ids: ids,
      dwell_minutes: null,
      requires_wheelchair_access: false,
    });
  }
  const deadline = dropDeadline ? { kind: 'none' as const, clock_time: null, minutes: null } : sameDeadline(base, now);
  return buildPlan({ ...base.args, stops, deadline }, session, provider, now, candidates);
}
