# Architecture and AI design

## The core rule: the model proposes, the server decides

The language model is good at understanding what someone wants: "gas if there's time, then the mall before 4:30". It is bad at facts and arithmetic. So in NavAgent:

- **The model only calls tools.** It never writes a place, an address, a coordinate, a time or a distance itself.
- **Every fact comes from map data.** Places come from Nominatim; distances and travel times come from OSRM.
- **Every decision is deterministic server code.** Which candidate stop, what order, whether the deadline is met, what the ETA range is: these are tested and give the same answer every time.
- **The server validates everything the model sends** and rejects what it can't trust.

## Diagram

![How NavAgent works: numbers follow one trip request](architecture.png)

*(Source: [architecture.svg](architecture.svg). The diagram below is the same flow in text form.)*

```mermaid
flowchart LR
  subgraph Browser["Browser (React + MapLibre)"]
    UI[Planning panel<br/>stop editor, save, history]
    MAP[Map view]
    SIM[Simulated drive<br/>+ OffRouteTracker]
  end

  subgraph Server["Node.js + Express API"]
    V[zod validation<br/>rate limits, user id]
    ORCH[Agent orchestrator<br/>bounded loop, max 8 steps]
    GUARDS[Guards<br/>allow-list, known places,<br/>ambiguity, save blocked]
    TOOLS[Tools<br/>geocode, search nearby,<br/>stop duration]
    SOLVER[Constraint solver<br/>order x candidates,<br/>deadline, hours, detour]
    EDIT[Stop editing<br/>no AI]
    STORE[Trip store]
  end

  LLM[(OpenAI<br/>gpt-4.1-mini)]
  OSM[(OpenStreetMap<br/>Nominatim + OSRM)]
  PG[(PostgreSQL 16)]

  UI -- REST /api/plan --> V --> ORCH
  ORCH <-- tool calls / results<br/>no coordinates --> LLM
  ORCH --> GUARDS --> TOOLS --> OSM
  ORCH -- propose_plan --> SOLVER --> OSM
  UI -- /api/plan/:id/edit --> EDIT --> SOLVER
  SIM -- off route: /api/route + heading --> V
  UI -- Save + Idempotency-Key --> STORE --> PG
  ORCH -. eval events, no user id .-> PG
```

## How one request flows

Example: *"Take me to Avalon Mall and stop for gas"* (a real measured run):

| Step | Who | What happened | Time |
|---|---|---|---|
| 1 | Model | Calls `geocode_place("Avalon Mall")` | 948 ms |
| 2 | Server | Nominatim search; returns place ids and names, **no coordinates** | 156 ms |
| 3 | Model | Calls `search_nearby_places(fuel, along_route)` | 1383 ms |
| 4 | Server | Finds fuel stations along the way | 130 ms |
| 5 | Model | Calls `propose_plan` with the destination, a list of fuel candidates and deadline "none" | 2216 ms |
| 6 | Server | The solver tries every candidate and order with OSRM travel times and picks the fastest valid plan | 585 ms |
| — | Total | `proposal`, with stops, route line, ETA range and the reasons | **5.5 s** (4.0 s after the speed fix below) |

The browser then shows the plan. **Nothing is saved** until the user presses Save.

## Agent design

**Model:** OpenAI `gpt-4.1-mini`.
- Temperature 0, so the same request gives nearly the same plan.
- Function calling with `strict: true` JSON schemas.
- The OpenAI client has its own retries turned off; the server controls retries.

**Prompt:** [server/src/ai/prompts/planner.v1.ts](../server/src/ai/prompts/planner.v1.ts).
- 12 numbered rules, plus the local time, the time zone and a start *label* (never coordinates).
- Versioned as `planner.v1`. Every response and trace records the prompt version, so a change in behaviour can be traced to a prompt change.

**Tools** (allow-list):

| Tool | Kind | What the server does |
|---|---|---|
| `geocode_place` | Query | Nominatim search. Remembers the place ids it returned. Flags ambiguous results |
| `search_nearby_places` | Query | Nominatim typed search near the start, the destination or along the route. Overpass was tried first, but its public servers timed out |
| `estimate_stop_duration` | Query | Typical stop time per category (fuel 5 min, coffee 10 min, ATM 3 min…) |
| `ask_clarification` | Final | Ends the turn with a question and verified options |
| `propose_plan` | Final | Hands the server the *intent* (destination id, stop candidates, must/prefer, deadline). The server plans |
| `save_trip` | Blocked | Always refused. Only the user's Save button saves |

**Guards** (all in server code, all tested):

1. **Allow-list.** An unknown tool (e.g. `run_sql`) is rejected. Repeated attempts end in a fallback.
2. **Schema validation.** zod re-checks every argument. Errors go back to the model as messages it can act on, e.g. "use 24-hour HH:MM".
3. **Known-place guard.** A `place_id` that no tool returned in this session is rejected. This stops hallucinated places.
4. **Ambiguity guard.** If the geocode matched several places and the user didn't name one, the server forces a clarifying question, even if the model picked one.
5. **Untrusted data.** Third-party place descriptions are passed as `untrusted_description` and the prompt says they are data. No tool can send data anywhere, so an injection has nothing to call.
6. **Bounded loop.**
   - At most 8 model calls per request.
   - At most 2 retries per failed tool, with backoff.
   - A 10 s timeout per model call, and a 25 s budget for the whole request that no call can run past.
7. **Fallbacks.**
   - Model timeout, error or invalid output → manual planning, which keeps the user's text.
   - Maps down → a clear "maps unavailable" message with Try again. No route is ever invented.

**Trace.** Every step is recorded (model call, tool, guard, attempts, latency) and shown in the UI under "How the AI planned this".

## Constraint solver (Capability B)

[server/src/planning/constraints.ts](../server/src/planning/constraints.ts). It is pure functions with no network access, so it can be unit-tested.

**Inputs:**
- the stops, each with a list of candidate places and a priority: `must` or `prefer`;
- an optional deadline;
- keep-order (true or false);
- a wheelchair requirement;
- a maximum detour;
- a goal: fastest or fewest stops.

**Algorithm:**
1. Fetch one OSRM travel-time table between the start, all candidates and the destination (one network call).
2. Try every visiting order × every candidate per stop.
   - At most 4 stops, so at most 4! × candidates combinations. That is small enough to check exhaustively, so the answer is the true best, not a heuristic.
3. For each combination, walk the timeline and reject it if:
   - a place is closed on arrival;
   - the detour is too long;
   - wheelchair access is required but not verified.
4. Pick the fastest combination that meets the deadline.
5. If none does:
   - drop `prefer` stops first;
   - if it is still impossible, return `infeasible` with the earliest possible arrival and alternatives (skip a stop, or arrive late).
6. ETA range: driving time to driving time +15% +1 min per stop. This is a labelled heuristic, not a prediction.

**Why exhaustive search, not an optimizer?** With ≤4 stops the search space is tiny (milliseconds). It is exact and easy to explain and test. Beyond about 6 stops it would need a heuristic, such as nearest-neighbour + 2-opt.

## Live adaptation

[shared/offRouteTracker.ts](../shared/offRouteTracker.ts) runs in the browser on each GPS reading (simulated in the demo).

- **Ignore** readings with poor accuracy (worse than 50 m). Noise must not trigger reroutes.
- **Off route** means more than 75 m from the route line (point-to-segment distance), plus the reading's GPS accuracy (capped at 100 m).
- **Confirm:** reroute only on the **3rd off-route reading in a row**. One reading could be a glitch.
- **Cooldown:** no new reroute for **30 s** after one. Readings during the cooldown still count, so a real wrong turn is caught the moment the cooldown ends.
- **Heading-aware reroute:** the current heading is sent to OSRM (`bearings`), so the new route continues forward instead of forcing a U-turn.

## Storage

PostgreSQL 16. Schema in [server/src/db/schema.sql](../server/src/db/schema.sql).

**Tables:**
- `users`, `trips`, `stops`, `preferences` (schema only);
- `eval_events`, which holds tool name, success and latency only: no user id, no coordinates.

**How trips are saved:**
- **Idempotent save:** `UNIQUE (user_id, idempotency_key)` + `INSERT … ON CONFLICT DO NOTHING`, all in one transaction with the stops. Two Save clicks at the same moment create one trip (tested against real Postgres).
- **Retention:** trips 30 days, eval events 14 days. Purged at startup and every hour.
- **Without `DATABASE_URL`**, an in-memory store with the same interface is used.

## Latency and cost (measured)

Real runs using gpt-4.1-mini and live OpenStreetMap, starting from a sample St. John's point. "Before" is Dec 23; "after" is Dec 26, after the speed fix below.

| Request | Result | Model calls | Output tokens (before → after) | Total time (before → after) |
|---|---|---|---|---|
| "Take me to Avalon Mall and stop for gas" | proposal | 3 | 184 → 146 | 5.1–5.5 s → **4.0 s** |
| "Take me to the mall" | clarify | 2 | 60 | 2.3 s |
| "Avalon Mall, gas + pharmacy + coffee, in 15 minutes" | infeasible + alternatives | 3 | 419 → 314 | 10.9–12.7 s → **7.3–8.7 s** |

- **Model time dominates.** Each model call takes 0.8–2.4 s after the fix. The three stop searches take about 2.3 s together because they are queued 1.1 s apart: Nominatim's usage policy allows at most 1 request per second, so they are deliberately *not* run in parallel.
- **Cost:** about **$0.002–0.003 per request** at gpt-4.1-mini's list price at the time of writing ($0.40 / 1M input tokens, $1.60 / 1M output tokens). Most tokens are the prompt and tool schemas, resent on each call.
- **Rate limits:** 20 planning requests per user per minute; 120 API requests per user per minute.

### The speed fix: measured, then fixed

I measured the trace first. The slowest step was the model's final call (3.1 s), which writes the whole plan, including every candidate place id. OSM ids like `osm:node/1234567890` cost about 9 tokens each, and output tokens are the slowest part of a model call. Two changes:

1. **Short place ids for the model** ([placeAliases.ts](../server/src/ai/placeAliases.ts)). The model sees `P1`, `P2`… and the server translates them both ways at the boundary.
   - Inside the server only real ids exist, so every guard works exactly as before. An alias the server never gave out stays unknown and is rejected by the known-place guard.
   - Result: output tokens down 25%, the final call down to 2.0–2.4 s, and the complex request down from 10.9–12.7 s to 7.3–8.7 s. It also costs less.
2. **A hard time budget.** The 25 s request budget used to be checked only *before* each model call, so a call starting at 24 s could run until 34 s. Each call's timeout is now whichever is smaller: 10 s, or the time left in the budget.

Both changes are tested: a fake model that can only see what the server sends it plans a trip using aliases alone, and a slow fake model hits the budget.

## Known weaknesses and next steps

- **Complex requests still take 7–9 s.** Next: stream each step to the UI as it happens (so the wait feels shorter), and self-host Nominatim to remove the 1-request-per-second queue.
- **No live traffic.** OSRM gives free-flow times, so ETAs can be optimistic at rush hour. The UI says so. Adding it means a new `MapsProvider` (e.g. TomTom or Google Routes); the solver and the agent don't change.
- **Free OSM servers** are rate-limited and sometimes slow. For production: self-host, or switch to Google/Mapbox through the `MapsProvider` interface.
- **OSM data quirks.** "The mall" also matches a street-level shop named "The Mall". The clarify step makes this visible instead of hiding it.
- **"In 2 hr" near midnight** wraps past midnight. Deadlines are treated as "today" only.
- **Sessions live in server memory.** A restart loses in-progress plans (saved trips are safe in Postgres). Fine for one server, not for several.
- **Auth is a stand-in.** The user is a random id stored in the browser (`X-User-Id`). Real auth would replace it.
- **At most 4 stops**, so that the exhaustive search stays fast.
