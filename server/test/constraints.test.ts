// Unit tests for the deterministic constraint planner (capability B), using simulated places.
import { describe, expect, it } from 'vitest';
import { MOCK_PLACES, MockProvider } from '../src/maps/mockProvider.js';
import { matrixPoints, solve, type PlanProblem, type Priority } from '../src/planning/constraints.js';

const tz = 'America/St_Johns';
const depart = new Date('2026-12-20T18:45:00Z'); // Sunday 3:15 PM in St. John's
const place = (id: string) => MOCK_PLACES.find((p) => p.id === `mock:${id}`)!;
const category = (c: string) => MOCK_PLACES.filter((p) => p.categories.includes(c));
const minutesAfterDepart = (m: number) => new Date(depart.getTime() + m * 60_000);

function stop(label: string, cat: string, priority: Priority, dwellMinutes: number, requireWheelchair = false) {
  return { key: label.toLowerCase(), label, category: cat, priority, dwellMinutes, requireWheelchair, candidates: category(cat) };
}

function problem(overrides: Partial<PlanProblem>): PlanProblem {
  return {
    origin: place('mun').location,
    destination: place('mall-kenmount'),
    stops: [],
    keepOrder: false,
    departAt: depart,
    deadline: null,
    maxDetourMinutes: null,
    objective: 'fastest',
    timeZone: tz,
    ...overrides,
  };
}

async function run(p: PlanProblem) {
  const { points, ids } = matrixPoints(p);
  return solve(p, await new MockProvider().matrix(points), ids);
}

describe('constraint planner', () => {
  it('plans a feasible multi-stop trip and explains the choice', async () => {
    const r = await run(problem({ deadline: minutesAfterDepart(75), stops: [stop('Fuel', 'fuel', 'must', 5), stop('Coffee', 'coffee', 'prefer', 10, true)] }));
    expect(r.status).toBe('ok');
    expect(r.best!.stops).toHaveLength(2);
    expect(r.best!.meetsDeadline).toBe(true);
    expect(r.explanation[0]).toMatch(/before your .* deadline/);
  });

  it('only uses places with verified wheelchair access when required', async () => {
    const r = await run(problem({ stops: [stop('Coffee', 'coffee', 'must', 10, true)] }));
    expect(r.best!.stops[0].place.wheelchair).toBe('yes');
    expect(r.explanation.join(' ')).toMatch(/excluded 1 without verified wheelchair access/);
  });

  it('reports an impossible deadline with the earliest arrival and alternatives', async () => {
    const r = await run(problem({
      deadline: minutesAfterDepart(20),
      stops: [stop('Gas', 'fuel', 'must', 5), stop('Pharmacy', 'pharmacy', 'must', 10), stop('Coffee', 'coffee', 'must', 10)],
    }));
    expect(r.status).toBe('infeasible');
    expect(r.explanation[0]).toMatch(/Earliest possible arrival .* min after your .* deadline/);
    expect(r.alternatives.length).toBeGreaterThan(1);
    // Every "skip" alternative must actually meet the deadline.
    for (const a of r.alternatives.filter((a) => a.label.startsWith('Skip'))) expect(a.itinerary.meetsDeadline).toBe(true);
  });

  it('drops an optional ("prefer") stop before giving up on the deadline', async () => {
    const r = await run(problem({ deadline: minutesAfterDepart(20), stops: [stop('Gas', 'fuel', 'must', 5), stop('Coffee', 'coffee', 'prefer', 10)] }));
    expect(r.status).toBe('ok_dropped_preferences');
    expect(r.best!.stops.map((s) => s.label)).toEqual(['Gas']);
    expect(r.dropped[0].label).toBe('Coffee');
  });

  it('never routes to a place that is closed when you arrive', async () => {
    // Harbour Grind closes at 3 PM; we depart 3:15 PM.
    const onlyClosed = { ...stop('Coffee', 'coffee', 'must', 10), candidates: [place('coffee-grind')] };
    const r = await run(problem({ stops: [onlyClosed] }));
    expect(r.status).toBe('infeasible');
    expect(r.explanation.join(' ')).toMatch(/closed when you'd get there/);
    expect(r.alternatives.some((a) => a.label.startsWith('Go straight'))).toBe(true);
  });

  it('says when a compared option was closed, so a shorter detour never looks skipped for no reason', async () => {
    // Harbour Grind is closed at 3:15 PM; Quiet Cup is open.
    const coffee = { ...stop('Coffee', 'coffee', 'must', 10), candidates: [place('coffee-quietcup'), place('coffee-grind')] };
    const r = await run(problem({ stops: [coffee] }));
    expect(r.best!.stops[0].place.name).toBe(place('coffee-quietcup').name);
    expect(r.explanation.join(' ')).toMatch(/Harbour Grind.* \+\d+ min, closed then/);
  });

  it('respects the maximum detour limit', async () => {
    const r = await run(problem({ maxDetourMinutes: 3, stops: [stop('Fuel', 'fuel', 'must', 5)] }));
    expect(r.best!.stops[0].detourMinutes).toBeLessThanOrEqual(3);
    expect(r.explanation.join(' ')).toMatch(/over your 3-min detour limit/);
  });

  it('keeps the stop order the user asked for', async () => {
    const r = await run(problem({ keepOrder: true, stops: [stop('Pharmacy', 'pharmacy', 'must', 5), stop('Fuel', 'fuel', 'must', 5)] }));
    expect(r.best!.stops.map((s) => s.label)).toEqual(['Pharmacy', 'Fuel']);
    expect(r.explanation.join(' ')).toMatch(/order you asked for/);
  });

  it('skips optional stops when the goal is fewest stops', async () => {
    const r = await run(problem({ objective: 'fewest_stops', stops: [stop('Fuel', 'fuel', 'must', 5), stop('Coffee', 'coffee', 'prefer', 10)] }));
    expect(r.best!.stops.map((s) => s.label)).toEqual(['Fuel']);
  });
});
