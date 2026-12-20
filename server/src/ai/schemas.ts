// Tool argument schemas. Each schema is used twice:
//   1. converted to JSON Schema and sent to OpenAI with strict: true (constrains what the model can output)
//   2. re-checked on the server when the call comes back (we never assume the model obeyed)
// OpenAI strict mode requires every field to be present, so "optional" fields are .nullable().
import { z } from 'zod';
import { CATEGORIES } from '../maps/types.js';

const Category = z.enum(CATEGORIES).describe('Type of stop');
const PlaceId = z.string().min(1).max(200).describe('A place_id returned by an earlier tool call. Never invent one.');

export const GeocodePlaceArgs = z.strictObject({
  query: z.string().min(2).max(120).describe('Name or address of a place, e.g. "Avalon Mall"'),
});

export const SearchNearbyArgs = z.strictObject({
  category: Category,
  near: z
    .enum(['origin', 'destination', 'along_route'])
    .describe('Where to search: near the user start, near the destination, or between them'),
  destination_place_id: PlaceId.nullable().describe('Required when near is "destination" or "along_route"'),
});

export const EstimateStopDurationArgs = z.strictObject({
  category: Category,
});

export const AskClarificationArgs = z.strictObject({
  question: z.string().min(5).max(200).describe('One short, specific question for the user'),
  option_place_ids: z.array(PlaceId).max(5).describe('Verified candidate places the user can pick from (may be empty)'),
});

export const PlanStop = z.strictObject({
  label: z.string().min(1).max(40).describe('Short label, e.g. "Fuel"'),
  category: Category,
  priority: z.enum(['must', 'prefer']).describe('"must" if the user requires it, "prefer" if it is optional or nice-to-have'),
  place_ids: z.array(PlaceId).min(1).max(5).describe('Candidate place_ids from search_nearby_places; the server picks the best one'),
  dwell_minutes: z.number().int().min(0).max(180).nullable().describe('Minutes spent at the stop; null to use the default estimate'),
  requires_wheelchair_access: z.boolean().describe('True only if the user asked for accessibility'),
});

export const ProposePlanArgs = z.strictObject({
  destination_place_id: PlaceId,
  stops: z.array(PlanStop).max(4),
  keep_order: z.boolean().describe('True if the user stated an order (e.g. "after the gas station")'),
  deadline: z.strictObject({
    kind: z.enum(['none', 'clock', 'in_minutes']),
    clock_time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .nullable()
      .describe('24-hour local time "HH:MM" when kind is "clock", e.g. "16:30"'),
    minutes: z.number().int().min(1).max(1440).nullable().describe('When kind is "in_minutes", e.g. 20 for "in 20 minutes"'),
  }),
  max_detour_minutes: z.number().int().min(1).max(120).nullable(),
  objective: z.enum(['fastest', 'fewest_stops']),
});

export const SaveTripArgs = z.strictObject({
  reason: z.string().max(200),
});

export type GeocodePlaceArgs = z.infer<typeof GeocodePlaceArgs>;
export type SearchNearbyArgs = z.infer<typeof SearchNearbyArgs>;
export type EstimateStopDurationArgs = z.infer<typeof EstimateStopDurationArgs>;
export type AskClarificationArgs = z.infer<typeof AskClarificationArgs>;
export type ProposePlanArgs = z.infer<typeof ProposePlanArgs>;

// Converts a zod schema to the JSON Schema format OpenAI expects (drops the "$schema" field)
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}
