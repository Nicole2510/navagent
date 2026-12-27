// Capability B: constraint solving and route optimisation. Pure, deterministic code: NO AI here.
// The AI decides *what* the user asked for; this module does all the time arithmetic and choosing.
import type { LatLng, Place } from '../maps/types.js';
import { formatTime, openStatusAt, type OpenStatus } from './openingHours.js';

export const MAX_STOPS = 4;
export const MAX_CANDIDATES_PER_STOP = 3;

export type Priority = 'must' | 'prefer';
export type Objective = 'fastest' | 'fewest_stops';

export interface StopRequest {
  key: string;
  label: string; // e.g. "Fuel"
  category: string;
  priority: Priority; // must = hard constraint, prefer = soft
  dwellMinutes: number; // time spent at the stop
  requireWheelchair: boolean; // hard filter: only verified wheelchair access
  candidates: Place[]; // verified places from the maps provider
}

export interface PlanProblem {
  origin: LatLng;
  destination: Place;
  stops: StopRequest[];
  keepOrder: boolean; // true when the user specified an order ("after the gas station")
  departAt: Date;
  deadline: Date | null;
  maxDetourMinutes: number | null;
  objective: Objective;
  timeZone: string;
}

export interface PlannedStop {
  key: string;
  label: string;
  category: string;
  priority: Priority;
  place: Place;
  arriveAt: Date;
  departAt: Date;
  dwellMinutes: number;
  detourMinutes: number;
  openStatus: OpenStatus;
}

export interface Itinerary {
  stops: PlannedStop[];
  arriveAt: Date;
  driveSeconds: number;
  dwellSeconds: number;
  legSeconds: number[];
  meetsDeadline: boolean | null; // null = no deadline
  slackMinutes: number | null; // minutes to spare (negative = late)
  warnings: string[];
}

export interface Alternative {
  label: string;
  itinerary: Itinerary;
}

export interface SolveResult {
  status: 'ok' | 'ok_dropped_preferences' | 'infeasible';
  best: Itinerary | null;
  dropped: { label: string; reason: string }[];
  explanation: string[];
  alternatives: Alternative[];
  evaluated: number; // how many combinations were checked
}

/** Points for the provider's drive-time matrix: [origin, destination, ...unique candidates]. */
export function matrixPoints(problem: PlanProblem): { points: LatLng[]; ids: string[] } {
  const ids = ['origin', 'destination'];
  const points = [problem.origin, problem.destination.location];
  for (const s of problem.stops) {
    for (const c of s.candidates) {
      if (!ids.includes(c.id)) {
        ids.push(c.id);
        points.push(c.location);
      }
    }
  }
  return { points, ids };
}

interface FilteredStop {
  stop: StopRequest;
  cands: Place[];
  removed: string[]; // why candidates were removed
}

const O = 0; // origin index in the matrix
const D = 1; // destination index in the matrix

export function solve(problem: PlanProblem, matrix: number[][], ids: string[]): SolveResult {
  const idx = new Map(ids.map((id, i) => [id, i]));
  const sec = (a: number, b: number) => matrix[a][b];
  const at = (p: Place) => idx.get(p.id)!;
  const tz = problem.timeZone;
  const time = (d: Date) => formatTime(d, tz);
  let evaluated = 0;

  // ---- Step 1: filter candidates with hard rules, keep the best few per stop ----
  const detourVia = (p: Place) => sec(O, at(p)) + sec(at(p), D) - sec(O, D);
  const filtered: FilteredStop[] = problem.stops.slice(0, MAX_STOPS).map((stop) => {
    const removed: string[] = [];
    let cands = stop.candidates.filter((c) => idx.has(c.id));
    if (stop.requireWheelchair) {
      const before = cands.length;
      cands = cands.filter((c) => c.wheelchair === 'yes');
      if (cands.length < before) removed.push(`${before - cands.length} without verified wheelchair access`);
    }
    if (problem.maxDetourMinutes != null) {
      const before = cands.length;
      cands = cands.filter((c) => detourVia(c) <= problem.maxDetourMinutes! * 60);
      if (cands.length < before) removed.push(`${before - cands.length} over your ${problem.maxDetourMinutes}-min detour limit`);
    }
    cands = [...cands].sort((a, b) => detourVia(a) - detourVia(b)).slice(0, MAX_CANDIDATES_PER_STOP);
    return { stop, cands, removed };
  });

  // ---- Step 2: evaluate one specific plan (stop order + chosen place per stop) ----
  function evaluate(order: FilteredStop[], choice: Place[]): Itinerary | null {
    evaluated++;
    let t = problem.departAt.getTime();
    let prev = O;
    const legSeconds: number[] = [];
    const stops: PlannedStop[] = [];
    let drive = 0;
    let dwell = 0;
    for (let i = 0; i < order.length; i++) {
      const fs = order[i];
      const c = at(choice[i]);
      const leg = sec(prev, c);
      legSeconds.push(leg);
      drive += leg;
      t += leg * 1000;
      const arriveAt = new Date(t);
      const openStatus = openStatusAt(choice[i].openingHours, arriveAt, tz);
      if (openStatus === 'closed') return null; // hard rule: can't visit a closed place
      const dwellMs = fs.stop.dwellMinutes * 60_000;
      dwell += dwellMs / 1000;
      t += dwellMs;
      stops.push({
        key: fs.stop.key, label: fs.stop.label, category: fs.stop.category, priority: fs.stop.priority,
        place: choice[i], arriveAt, departAt: new Date(t), dwellMinutes: fs.stop.dwellMinutes, detourMinutes: 0, openStatus,
      });
      prev = c;
    }
    const last = sec(prev, D);
    legSeconds.push(last);
    drive += last;
    t += last * 1000;
    const arriveAt = new Date(t);

    // Detour of each stop = (prev -> stop -> next) minus (prev -> next).
    stops.forEach((s, i) => {
      const p = i === 0 ? O : at(stops[i - 1].place);
      const n = i === stops.length - 1 ? D : at(stops[i + 1].place);
      s.detourMinutes = Math.max(0, Math.round((sec(p, at(s.place)) + sec(at(s.place), n) - sec(p, n)) / 60));
    });

    const warnings: string[] = [];
    for (const s of stops) if (s.openStatus === 'unknown') warnings.push(`Opening hours for ${s.place.name} aren't listed — check before you go.`);
    const destStatus = openStatusAt(problem.destination.openingHours, arriveAt, tz);
    if (destStatus === 'closed') warnings.push(`${problem.destination.name} appears to be closed when you arrive (${time(arriveAt)}).`);

    const slackMinutes = problem.deadline ? Math.floor((problem.deadline.getTime() - t) / 60_000) : null;
    return {
      stops, arriveAt, driveSeconds: drive, dwellSeconds: dwell, legSeconds,
      meetsDeadline: problem.deadline ? t <= problem.deadline.getTime() : null,
      slackMinutes, warnings,
    };
  }

  // Best plans for one set of stops: every order (unless fixed) x every candidate choice.
  function bestFor(set: FilteredStop[]): { fastest: Itinerary | null; fastestOnTime: Itinerary | null } {
    let fastest: Itinerary | null = null;
    let fastestOnTime: Itinerary | null = null;
    const orders = problem.keepOrder ? [set] : permutations(set);
    for (const order of orders) {
      for (const choice of product(order.map((s) => s.cands))) {
        const it = evaluate(order, choice);
        if (!it) continue;
        if (!fastest || it.arriveAt < fastest.arriveAt) fastest = it;
        if (it.meetsDeadline !== false && (!fastestOnTime || it.arriveAt < fastestOnTime.arriveAt)) fastestOnTime = it;
      }
    }
    return { fastest, fastestOnTime };
  }

  // ---- Step 3: choose ----
  const dropped: SolveResult['dropped'] = [];
  const explanation: string[] = [];
  const usable = filtered.filter((f) => f.cands.length > 0);
  const missingMusts = filtered.filter((f) => f.cands.length === 0 && f.stop.priority === 'must');
  for (const f of filtered.filter((f) => f.cands.length === 0 && f.stop.priority === 'prefer')) {
    dropped.push({ label: f.stop.label, reason: `No verified option found${f.removed.length ? ` (${f.removed.join(', ')})` : ''}.` });
  }
  const inOriginalOrder = (subset: FilteredStop[]) => usable.filter((f) => subset.includes(f));
  const musts = usable.filter((f) => f.stop.priority === 'must');
  let prefers = usable.filter((f) => f.stop.priority === 'prefer');
  if (problem.objective === 'fewest_stops') {
    for (const p of prefers) dropped.push({ label: p.stop.label, reason: 'Optional stop skipped (goal: fewest stops).' });
    prefers = [];
  }

  // Try keeping as many optional stops as possible; drop them only if needed for the deadline.
  let chosen: Itinerary | null = null;
  let keptPrefers: FilteredStop[] = [];
  if (missingMusts.length === 0) {
    for (let size = prefers.length; size >= 0 && !chosen; size--) {
      for (const subset of combinations(prefers, size)) {
        const { fastestOnTime } = bestFor(inOriginalOrder([...musts, ...subset]));
        if (fastestOnTime && (!chosen || fastestOnTime.arriveAt < chosen.arriveAt)) {
          chosen = fastestOnTime;
          keptPrefers = subset;
        }
      }
    }
  }

  if (chosen) {
    for (const p of prefers.filter((p) => !keptPrefers.includes(p))) {
      dropped.push({ label: p.stop.label, reason: 'Optional stop dropped so you can make your deadline.' });
    }
    explainChoice(chosen, filtered, explanation);
    return {
      status: dropped.length === 0 ? 'ok' : 'ok_dropped_preferences',
      best: chosen, dropped, explanation: [...explanation, ...dropped.map((d) => `${d.label}: ${d.reason}`)],
      alternatives: [], evaluated,
    };
  }

  // ---- Infeasible: explain the conflict and offer alternatives ----
  const alternatives: Alternative[] = [];
  const withEverything = bestFor(usable).fastest ?? bestFor(musts).fastest;
  // Explain stops where every option is closed when you would arrive (estimated from a direct drive).
  for (const f of usable) {
    const allClosed = f.cands.every(
      (c) => openStatusAt(c.openingHours, new Date(problem.departAt.getTime() + sec(O, at(c)) * 1000), tz) === 'closed',
    );
    if (allClosed) explanation.push(`All ${f.stop.label.toLowerCase()} options found are closed when you'd get there.`);
  }
  for (const m of missingMusts) {
    explanation.push(`No verified ${m.stop.label.toLowerCase()} option${m.removed.length ? ` (removed: ${m.removed.join(', ')})` : ' was found nearby'}.`);
  }
  if (withEverything && problem.deadline) {
    const late = -(withEverything.slackMinutes ?? 0);
    explanation.push(`Earliest possible arrival with all stops is ${time(withEverything.arriveAt)} — ${late} min after your ${time(problem.deadline)} deadline.`);
    explanation.push(`That is ${Math.round(withEverything.driveSeconds / 60)} min of driving plus ${Math.round(withEverything.dwellSeconds / 60)} min at stops.`);
    alternatives.push({ label: `Keep all stops and arrive at ${time(withEverything.arriveAt)} (${late} min late)`, itinerary: withEverything });
  }
  // Alternatives: skip as few required stops as possible (1, then 2, ...) until the deadline fits.
  for (let size = musts.length - 1; size >= 0 && alternatives.length < 4; size--) {
    const found: Alternative[] = [];
    for (const kept of combinations(musts, size)) {
      const { fastestOnTime } = bestFor(inOriginalOrder(kept));
      if (!fastestOnTime) continue;
      const skipped = musts.filter((m) => !kept.includes(m)).map((m) => m.stop.label.toLowerCase());
      const label = kept.length === 0
        ? `Go straight to ${problem.destination.name} and arrive at ${time(fastestOnTime.arriveAt)}`
        : `Skip ${skipped.join(' and ')} and arrive at ${time(fastestOnTime.arriveAt)}`;
      found.push({ label, itinerary: fastestOnTime });
    }
    found.sort((a, b) => a.itinerary.arriveAt.getTime() - b.itinerary.arriveAt.getTime());
    alternatives.push(...found.slice(0, 3));
    if (found.length > 0) break; // offer the options that skip the fewest stops
  }
  if (missingMusts.length > 0 && musts.length + prefers.length > 0) {
    const { fastest } = bestFor(inOriginalOrder([...musts, ...prefers]));
    if (fastest) alternatives.push({ label: `Continue without ${missingMusts.map((m) => m.stop.label.toLowerCase()).join(', ')}`, itinerary: fastest });
  }
  if (missingMusts.length > 0 && usable.length === 0) {
    const direct = evaluate([], []);
    if (direct) alternatives.push({ label: `Go straight to ${problem.destination.name}`, itinerary: direct });
  }
  return { status: 'infeasible', best: withEverything, dropped, explanation, alternatives, evaluated };

  // ---- Step 4: plain-language explanation of why this plan was picked ----
  function explainChoice(it: Itinerary, all: FilteredStop[], out: string[]) {
    if (problem.deadline) {
      out.push(`Arrives ${time(it.arriveAt)}, ${it.slackMinutes} min before your ${time(problem.deadline)} deadline.`);
    } else {
      out.push(`Arrives ${time(it.arriveAt)}: ${Math.round(it.driveSeconds / 60)} min driving + ${Math.round(it.dwellSeconds / 60)} min at stops.`);
    }
    if (it.stops.length > 1) {
      out.push(problem.keepOrder ? 'Stops kept in the order you asked for.' : `Stop order chosen to minimise total time (${factorial(it.stops.length)} orders compared).`);
    }
    it.stops.forEach((s, i) => {
      const fs = all.find((f) => f.stop.key === s.key)!;
      const p = i === 0 ? O : at(it.stops[i - 1].place);
      const n = i === it.stops.length - 1 ? D : at(it.stops[i + 1].place);
      const leaveAt = i === 0 ? problem.departAt : it.stops[i - 1].departAt;
      const others = fs.cands
        .filter((c) => c.id !== s.place.id)
        .map((c) => {
          const detour = Math.max(0, Math.round((sec(p, at(c)) + sec(at(c), n) - sec(p, n)) / 60));
          const arrive = new Date(leaveAt.getTime() + sec(p, at(c)) * 1000);
          const closed = openStatusAt(c.openingHours, arrive, tz) === 'closed';
          return `${c.name} +${detour} min${closed ? ', closed then' : ''}`;
        })
        .slice(0, 2);
      let line = `${s.label}: ${s.place.name} adds ${s.detourMinutes} min`;
      if (others.length) line += ` (vs. ${others.join(', ')})`;
      if (fs.stop.requireWheelchair) line += '; verified wheelchair access';
      if (fs.removed.length) line += `; excluded ${fs.removed.join(', ')}`;
      out.push(line + '.');
    });
    out.push(...it.warnings);
  }
}

// ---- small combinatorics helpers ----
export function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  const out: T[][] = [];
  items.forEach((item, i) => {
    for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) out.push([item, ...rest]);
  });
  return out;
}

export function product<T>(lists: T[][]): T[][] {
  return lists.reduce<T[][]>((acc, list) => acc.flatMap((prefix) => list.map((x) => [...prefix, x])), [[]]);
}

export function combinations<T>(items: T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (k > items.length) return [];
  const [first, ...rest] = items;
  return [...combinations(rest, k - 1).map((c) => [first, ...c]), ...combinations(rest, k)];
}

function factorial(n: number): number {
  return n <= 1 ? 1 : n * factorial(n - 1);
}
