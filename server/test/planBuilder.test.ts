// The trust boundary: the server checks the model's proposed plan before anything reaches the user.
import { describe, expect, it } from 'vitest';
import { buildPlan, summarizeForModel } from '../src/ai/planBuilder.js';
import type { ProposePlanArgs } from '../src/ai/schemas.js';
import { createSession, type PlanSession } from '../src/ai/session.js';
import { runQueryTool } from '../src/ai/tools.js';
import { MOCK_PLACES, MockProvider } from '../src/maps/mockProvider.js';

const tz = 'America/St_Johns';
const now = new Date('2026-12-20T18:45:00Z'); // Sunday 3:15 PM in St. John's
const provider = new MockProvider();
const mun = MOCK_PLACES.find((p) => p.id === 'mock:mun')!;

// Session where the user typed `text` and the agent already searched for `query`, like the real flow
async function sessionAfterSearch(text: string, query: string): Promise<PlanSession> {
  const session = createSession('test-user', mun.location, 'Current location', tz);
  session.userTexts.push(text);
  await runQueryTool('geocode_place', { query }, { provider, session });
  return session;
}

// Adds fuel, pharmacy and coffee results to the session, as search_nearby_places would
async function searchStops(session: PlanSession, ...categories: ('fuel' | 'pharmacy' | 'coffee')[]) {
  for (const category of categories) {
    await runQueryTool('search_nearby_places', { category, near: 'along_route', destination_place_id: 'mock:mall-kenmount' }, { provider, session });
  }
}

// A valid plan to Kenmount mall with no stops; tests override one field at a time
function planArgs(overrides: Partial<ProposePlanArgs> = {}): ProposePlanArgs {
  return {
    destination_place_id: 'mock:mall-kenmount',
    stops: [],
    keep_order: false,
    deadline: { kind: 'none', clock_time: null, minutes: null },
    max_detour_minutes: null,
    objective: 'fastest',
    ...overrides,
  };
}

// A stop that must be visited, using every candidate the session knows for that category
function mustStop(session: PlanSession, label: string, category: 'fuel' | 'pharmacy' | 'coffee') {
  const ids = [...session.knownPlaces.values()].filter((p) => p.categories.includes(category)).map((p) => p.id);
  return { label, category, priority: 'must' as const, place_ids: ids, dwell_minutes: null, requires_wheelchair_access: false };
}

describe('anti-hallucination', () => {
  it('rejects a place_id no tool returned, with a message for the model', async () => {
    const session = await sessionAfterSearch('take me to Kenmount Centre Mall', 'Kenmount Centre Mall');
    const r = await buildPlan(planArgs({ destination_place_id: 'osm:node/123' }), session, provider, now);
    expect(r.kind).toBe('error');
    if (r.kind === 'error') expect(r.messageForModel).toMatch(/Unknown place_id.*osm:node\/123/);
  });
});

describe('ambiguity guard', () => {
  it('"the mall" forces a clarification even if the model picked one', async () => {
    const session = await sessionAfterSearch('take me to the mall', 'the mall');
    const r = await buildPlan(planArgs(), session, provider, now);
    expect(r.kind).toBe('clarify');
    if (r.kind === 'clarify') expect(r.options).toHaveLength(3);
  });

  it('does not ask when the user named the place ("Kenmount")', async () => {
    // The search was generic (3 malls), but the user's own words single out Kenmount
    const session = await sessionAfterSearch('take me to the Kenmount mall', 'mall');
    expect(session.geocodeHistory[0].ids).toHaveLength(3);
    const r = await buildPlan(planArgs(), session, provider, now);
    expect(r.kind).toBe('plan');
  });

  it('plans instead of asking again once the user has picked a mall', async () => {
    const session = await sessionAfterSearch('take me to the mall', 'the mall');
    session.userChoices.add('mock:mall-kenmount');
    const r = await buildPlan(planArgs(), session, provider, now);
    expect(r.kind).toBe('plan');
  });

  it('asks before planning to a destination hundreds of km away ("Hogwarts" matched a trail in Alberta)', async () => {
    const session = await sessionAfterSearch('take me to the Kenmount mall', 'Kenmount Centre Mall');
    session.origin = { lat: 52.26, lng: -116.39 }; // start in Alberta, so the mall is about 5,000 km away
    const r = await buildPlan(planArgs(), session, provider, now);
    expect(r.kind).toBe('clarify');
    if (r.kind === 'clarify') {
      expect(r.question).toMatch(/km away/);
      expect(r.options.map((o) => o.id)).toEqual(['mock:mall-kenmount']);
    }
    // Once the user confirms it, the trip is planned
    session.userChoices.add('mock:mall-kenmount');
    expect((await buildPlan(planArgs(), session, provider, now)).kind).toBe('plan');
  });
});

describe('deadlines', () => {
  it('"in 20 minutes" becomes now + 20 min, and "16:30" uses clockTimeToday', async () => {
    const session = await sessionAfterSearch('Kenmount Centre Mall', 'Kenmount Centre Mall');
    const in20 = await buildPlan(planArgs({ deadline: { kind: 'in_minutes', clock_time: null, minutes: 20 } }), session, provider, now);
    const at1630 = await buildPlan(planArgs({ deadline: { kind: 'clock', clock_time: '16:30', minutes: null } }), session, provider, now);
    if (in20.kind !== 'plan' || at1630.kind !== 'plan') throw new Error('expected plans');
    expect(in20.plan.deadline!.getTime()).toBe(now.getTime() + 20 * 60_000);
    expect(at1630.plan.deadline!.toISOString()).toBe('2026-12-20T20:00:00.000Z');
  });

  it('a missing clock_time goes back to the model as an error', async () => {
    const session = await sessionAfterSearch('Kenmount Centre Mall', 'Kenmount Centre Mall');
    const r = await buildPlan(planArgs({ deadline: { kind: 'clock', clock_time: null, minutes: null } }), session, provider, now);
    expect(r.kind).toBe('error');
  });
});

describe('building the plan', () => {
  it('builds a full plan: stops, route line, ETA range, stored for confirmation', async () => {
    const session = await sessionAfterSearch('Kenmount Centre Mall, stop for gas', 'Kenmount Centre Mall');
    await searchStops(session, 'fuel');
    const r = await buildPlan(planArgs({ stops: [mustStop(session, 'Fuel', 'fuel')] }), session, provider, now);
    if (r.kind !== 'plan') throw new Error(`expected a plan, got ${r.kind}`);
    const { plan } = r;
    expect(plan.status).toBe('ok');
    expect(plan.itinerary!.stops[0].category).toBe('fuel');
    expect(plan.route!.polyline.length).toBeGreaterThan(1);
    expect(plan.etaRange!.latest.getTime()).toBeGreaterThan(plan.etaRange!.earliest.getTime());
    expect(plan.etaRange!.method).toMatch(/Not a trained prediction/);
    expect(session.plans.get(plan.id)).toBe(plan);
  });

  it('an impossible deadline returns "infeasible" with alternatives', async () => {
    const session = await sessionAfterSearch('Kenmount Centre Mall', 'Kenmount Centre Mall');
    await searchStops(session, 'fuel', 'pharmacy', 'coffee');
    const stops = [mustStop(session, 'Gas', 'fuel'), mustStop(session, 'Pharmacy', 'pharmacy'), mustStop(session, 'Coffee', 'coffee')];
    const r = await buildPlan(planArgs({ stops, deadline: { kind: 'in_minutes', clock_time: null, minutes: 20 } }), session, provider, now);
    if (r.kind !== 'plan') throw new Error(`expected a plan, got ${r.kind}`);
    expect(r.plan.status).toBe('infeasible');
    expect(r.plan.alternatives.length).toBeGreaterThan(0);
  });

  it('the summary for the model has place ids and times, but no coordinates', async () => {
    const session = await sessionAfterSearch('Kenmount Centre Mall, stop for gas', 'Kenmount Centre Mall');
    await searchStops(session, 'fuel');
    const r = await buildPlan(planArgs({ stops: [mustStop(session, 'Fuel', 'fuel')] }), session, provider, now);
    if (r.kind !== 'plan') throw new Error('expected a plan');
    const summary = summarizeForModel(r.plan, tz);
    expect(summary).toMatch(/mock:mall-kenmount/);
    expect(summary).toMatch(/arrival: \d{1,2}:\d{2} PM/);
    for (const coord of [mun.location.lat, mun.location.lng, r.plan.destination.location.lat]) {
      expect(summary).not.toContain(String(coord));
    }
  });
});
