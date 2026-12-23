// Simulated drive for the demo: moves a car along the route's roads, stops at each stop until the user continues,
// takes one wrong turn onto real side roads, and feeds every fake GPS reading through the same OffRouteTracker a real
// phone would use. When the tracker says "reroute", the app asks the server for a new route from the car through the
// stops not yet visited.
import { useEffect, useRef, useState } from 'react';
import { pointAlong, polylineLengthMeters } from '../../../shared/geo';
import { OffRouteTracker, type TrackerDecision } from '../../../shared/offRouteTracker';
import { api, ApiError } from '../lib/api';
import type { BuiltPlan, LatLng } from '../lib/types';

const TICK_MS = 600; // real time between fake GPS readings
const SIM_MS_PER_TICK = 3_000; // simulated time per reading, so the 30 s reroute cooldown is 10 readings
const STEP_M = 45; // distance driven per reading
const MAX_TICKS_PER_ROUTE = 80; // long routes take bigger steps, so a demo drive lasts about 50 s at most
const ACCURACY_M = 10; // a good GPS reading
const NOISY_TICK = 4; // one reading with poor accuracy, to show the tracker ignoring it
const NOISY_ACCURACY_M = 120;
const WRONG_TURN_AT = 0.35; // how far along the first route the wrong turn happens
const WRONG_TURN_DISTANCE_M = 600; // the wrong turn heads for a point this far off to the side, by real roads
const MIN_DETOUR_M = 100; // shorter detour routes are replaced by a straight line so the car really leaves the route

export interface DriveEvent {
  text: string;
  tone: 'ok' | 'warn' | 'info';
}

// What happened on the drive, for the "You've arrived" pop-up
export interface ArrivalSummary {
  destination: string;
  stopsMade: string[];
  reroutes: number;
  driveMinutes: number; // simulated driving time (readings × 3 s)
}

// Where the car is drawn, and which way it faces (degrees clockwise from north)
export interface CarState {
  position: LatLng;
  heading: number;
}

/**
 * Moves a point a distance in a compass direction (flat-earth approximation, fine for a few hundred metres).
 * @param p - Start point.
 * @param bearingRad - Direction in radians (0 = north, clockwise).
 * @param meters - Distance to move.
 * @returns The moved point.
 */
function move(p: LatLng, bearingRad: number, meters: number): LatLng {
  const dLat = (meters * Math.cos(bearingRad)) / 111_320;
  const dLng = (meters * Math.sin(bearingRad)) / (111_320 * Math.cos((p.lat * Math.PI) / 180));
  return { lat: p.lat + dLat, lng: p.lng + dLng };
}

// Direction of travel from a to b, in radians
function bearing(a: LatLng, b: LatLng): number {
  return Math.atan2((b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat);
}

// Which way the road points at a distance along the line, in degrees (looks 15 m behind and ahead)
function headingAt(line: LatLng[], meters: number, length: number): number {
  if (length === 0) return 0;
  const a = pointAlong(line, Math.max(0, meters - 15) / length);
  const b = pointAlong(line, Math.min(length, meters + 15) / length);
  return (bearing(a, b) * 180) / Math.PI;
}

// Where each leg ends, as a fraction of the whole route (leg 1 ends at stop 1, and so on)
function legEndFractions(legs: { distanceMeters: number }[]): number[] {
  const total = legs.reduce((sum, l) => sum + l.distanceMeters, 0) || 1;
  let acc = 0;
  return legs.map((l) => (acc += l.distanceMeters) / total);
}

// One plain sentence per tracker decision
function describe(d: TrackerDecision): DriveEvent {
  switch (d.action) {
    case 'on_route': return { text: 'On route', tone: 'ok' };
    case 'off_route_pending': return { text: `Off route? Confirming (${d.count}/3)`, tone: 'warn' };
    case 'reroute': return { text: 'Off route confirmed: rerouting…', tone: 'warn' };
    case 'ignore': return d.reason === 'inaccurate_fix'
      ? { text: 'Ignored a GPS reading with poor accuracy (±120 m)', tone: 'info' }
      : { text: 'Still off route, but waiting for the 30 s cooldown', tone: 'info' };
  }
}

export function useSimulatedDrive(plan: BuiltPlan | null) {
  const [running, setRunning] = useState(false);
  const [car, setCar] = useState<CarState | null>(null);
  const [route, setRoute] = useState<LatLng[] | null>(null); // the new line after a reroute
  const [log, setLog] = useState<DriveEvent[]>([]);
  const [pausedAt, setPausedAt] = useState<string | null>(null); // name of the stop the car is waiting at
  const [visited, setVisited] = useState<string[]>([]); // place ids of stops already made
  const [arrival, setArrival] = useState<ArrivalSummary | null>(null);
  const timer = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const resumeRef = useRef<(() => void) | null>(null);
  const runId = useRef(0); // changes on every start/stop, so a server reply for an old drive is ignored

  // Stops the drive; clear also removes the car, the rerouted line and the log
  function stop(clear = true) {
    runId.current++;
    if (timer.current !== null) window.clearInterval(timer.current);
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    timer.current = null;
    frame.current = null;
    resumeRef.current = null;
    setRunning(false);
    setPausedAt(null);
    setArrival(null);
    if (clear) {
      setCar(null);
      setRoute(null);
      setLog([]);
      setVisited([]);
    }
  }

  // A new plan ends any drive in progress
  useEffect(() => () => stop(), [plan?.id]);

  function start() {
    if (!plan?.route || plan.route.polyline.length < 2 || !plan.itinerary) return;
    stop();
    const myRun = runId.current;
    const stale = () => runId.current !== myRun;
    const add = (e: DriveEvent) => setLog((prev) => [...prev.slice(-7), e]);

    let remaining = plan.itinerary.stops.map((s) => ({ id: s.place.id, name: s.place.name, location: s.place.location, dwell: s.dwellMinutes }));
    let nextStop = 0; // index in remaining of the next stop to reach
    let line = plan.route.polyline; // the line the car is driving along now (the route, or the wrong-turn detour)
    let length = polylineLengthMeters(line);
    let legEnds = legEndFractions(plan.route.legs);
    let version = 0; // bumped when the car switches lines
    let driven = 0; // metres along the current line
    let onDetour = false;
    let tookWrongTurn = false;
    let tick = 0;
    let simTime = Date.now();
    let busy = false; // waiting for the server
    let paused = false; // waiting at a stop for "Continue driving"
    let lastAction = '';
    let reroutes = 0;
    const stopsMade: string[] = [];
    const tracker = new OffRouteTracker(line);

    // Smooth movement: between readings the car slides along the road line (display only; the tracker sees readings)
    let anim = { from: 0, to: 0, t0: performance.now() };
    let drawn = '';
    const animate = () => {
      const t = Math.min(1, (performance.now() - anim.t0) / TICK_MS);
      const d = anim.from + (anim.to - anim.from) * t;
      const key = `${version}:${d.toFixed(1)}`;
      if (key !== drawn) {
        drawn = key;
        setCar({ position: pointAlong(line, length ? d / length : 0), heading: headingAt(line, d, length) });
      }
      frame.current = requestAnimationFrame(animate);
    };
    const slideTo = (meters: number) => {
      anim = { from: driven, to: meters, t0: performance.now() };
      driven = meters;
    };
    const switchLine = (next: LatLng[]) => {
      line = next;
      length = polylineLengthMeters(next);
      driven = 0;
      anim = { from: 0, to: 0, t0: performance.now() };
      version++;
    };

    setRunning(true);
    add({ text: 'Simulated drive started (fake GPS, one reading every 3 s of drive time)', tone: 'info' });
    frame.current = requestAnimationFrame(animate);

    timer.current = window.setInterval(async () => {
      if (busy || paused) return;
      tick++;
      simTime += SIM_MS_PER_TICK;
      const target = Math.min(length, driven + Math.max(STEP_M, length / MAX_TICKS_PER_ROUTE));

      // 1. A stop is reached at the end of its leg: the car stops there until the user continues
      if (!onDetour && nextStop < remaining.length && target / length >= legEnds[nextStop]) {
        const s = remaining[nextStop];
        slideTo(legEnds[nextStop] * length);
        paused = true;
        setPausedAt(s.name);
        setVisited((v) => [...v, s.id]);
        stopsMade.push(s.name);
        add({ text: `Stopped at ${s.name} (planned ${s.dwell} min)`, tone: 'ok' });
        resumeRef.current = () => {
          paused = false;
          nextStop++;
          resumeRef.current = null;
          setPausedAt(null);
          add({ text: 'Continuing', tone: 'info' });
        };
        return;
      }
      slideTo(target);

      // 2. The wrong turn (once): leave the route on real roads, heading for a point off to the side
      if (!onDetour && !tookWrongTurn && driven / length >= WRONG_TURN_AT) {
        tookWrongTurn = true;
        busy = true;
        const here = pointAlong(line, driven / length);
        const side = move(here, (headingAt(line, driven, length) * Math.PI) / 180 + Math.PI / 2, WRONG_TURN_DISTANCE_M);
        let detour: LatLng[] = [here, side];
        try {
          const { route: r } = await api.reroute([here, side]);
          if (polylineLengthMeters(r.polyline) >= MIN_DETOUR_M) detour = r.polyline;
        } catch {
          // routing failed: the straight line still takes the car off the route
        }
        if (stale()) return;
        onDetour = true;
        switchLine(detour);
        busy = false;
        add({ text: 'Took a wrong turn', tone: 'warn' });
        return;
      }

      // 3. The fake GPS reading: one deliberately noisy, the rest accurate
      const position = pointAlong(line, length ? driven / length : 0);
      const noisy = tick === NOISY_TICK;
      const fix = {
        position: noisy ? move(position, 0.8, 100) : position,
        accuracyM: noisy ? NOISY_ACCURACY_M : ACCURACY_M,
        timestamp: simTime,
      };

      // 4. Your tracker decides
      const decision = tracker.update(fix);
      const key = decision.action === 'ignore' ? `ignore-${decision.reason}` : decision.action === 'off_route_pending' ? `pending-${decision.count}` : decision.action;
      if (key !== lastAction) add(describe(decision));
      lastAction = key;

      // 5. Reroute: a new route from here through the stops not yet visited
      if (decision.action === 'reroute') {
        busy = true;
        try {
          remaining = remaining.slice(nextStop); // stops already made are not visited again
          nextStop = 0;
          const points = [position, ...remaining.map((s) => s.location), plan.destination.location];
          // Send which way the car faces, so the new route continues forward (like a real navigation app)
          const facing = (headingAt(line, driven, length) + 360) % 360;
          const { route: next } = await api.reroute(points, facing);
          if (stale()) return;
          onDetour = false;
          switchLine(next.polyline);
          legEnds = legEndFractions(next.legs);
          tracker.setRoute(next.polyline);
          setRoute(next.polyline);
          reroutes++;
          add({ text: `New route: ${Math.round(next.durationSeconds / 60)} min, ${(next.distanceMeters / 1000).toFixed(1)} km`, tone: 'ok' });
        } catch (err) {
          if (stale()) return;
          add({ text: `Reroute failed: ${err instanceof ApiError ? err.message : 'network error'}`, tone: 'warn' });
          stop(false);
        } finally {
          busy = false;
        }
        return;
      }

      // 6. Arrived (only at the end of the route, not at the end of the wrong-turn detour)
      if (!onDetour && driven >= length) {
        add({ text: `Arrived at ${plan.destination.name}`, tone: 'ok' });
        if (timer.current !== null) window.clearInterval(timer.current);
        timer.current = null;
        setRunning(false);
        // Show the pop-up once the car has finished its last slide
        window.setTimeout(() => {
          if (stale()) return;
          setArrival({
            destination: plan.destination.name,
            stopsMade,
            reroutes,
            driveMinutes: Math.max(1, Math.round((tick * SIM_MS_PER_TICK) / 60_000)),
          });
        }, TICK_MS);
        window.setTimeout(() => {
          if (stale() || frame.current === null) return;
          cancelAnimationFrame(frame.current); // let the last slide finish, then stop animating
          frame.current = null;
        }, TICK_MS);
      }
    }, TICK_MS);
  }

  return {
    running,
    car,
    route,
    log,
    pausedAt,
    visited,
    arrival,
    dismissArrival: () => setArrival(null),
    start,
    stop: () => stop(),
    resume: () => resumeRef.current?.(),
  };
}
