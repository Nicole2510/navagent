# NavAgent

An AI navigation prototype. Type a trip in plain English, such as *"Take me to Avalon Mall, stop for gas and coffee, I need to be there in 30 minutes"*. NavAgent finds real places, picks the best stops and their order, and checks whether the deadline can be met. If the car leaves the route, it reroutes from the current position and heading.

Built for the Hariat Associate AI Engineer technical assessment.
- **Capability A:** agentic orchestrator.
- **Capability B:** constraint solving.

> **Prototype.** Map data comes from free OpenStreetMap services. There is **no live traffic**. ETAs are a labelled heuristic (+15% of driving time), not a prediction. The drive is simulated. NavAgent is not production-ready.

## Docs

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Diagram, agent design, model/prompt/tool details, latency and cost, known weaknesses |
| [docs/TEST_CASES.md](docs/TEST_CASES.md) | Test cases with expected / actual / pass-fail |
| [docs/SECURITY_PRIVACY.md](docs/SECURITY_PRIVACY.md) | Threats, mitigations, data kept and for how long |

## What it does

- **Plan from plain language.** "Gas and coffee on the way to the mall, before 4:30."
  - The AI only calls tools.
  - Every place, time and distance comes from map data and server-side math.
- **Ambiguity.** "Take me to the mall" shows the matching malls as lettered options (A, B, C) on the map. It never guesses.
- **Constraint conflicts.** When stops don't fit the deadline:
  - the solver explains why, with the numbers;
  - it offers alternatives, such as skipping an optional stop or dropping the deadline.
- **Edit stops without the AI.** Add or remove a stop, or switch it between required and optional. The deterministic solver re-plans.
- **Undo.** Step back through your changes, including your answer to the agent's question ("Which mall?"): the server rewinds the AI conversation to that question, so you can pick a different answer.
- **Choose a specific place.** Name it ("stop at the Irving"), and the agent asks which one if there are several; or press **Change** on a stop to pick another verified option. The server only accepts places from that stop's own verified list.
- **Live adaptation (simulated drive).**
  - A fake GPS drives the route, including one noisy reading and one wrong turn.
  - The off-route tracker filters out inaccurate readings and needs confirmation before acting.
  - It then pauses ("Rerouting…") and reroutes in the direction of travel.
  - Spoken announcements ("Approaching Circle K", "Off route. Rerouting.", "You have arrived") use the browser's on-device voice, so nothing is sent anywhere. 🔊/🔇 toggle.
- **Confirmation before saving.** The AI cannot save a trip. Only the user's Save button can. Saves are idempotent, so a retry never creates a duplicate.
- **Trip history.** Postgres storage, with delete-one and clear-all, and automatic retention (30 days). **Plan again** re-plans a saved request from where you are now, with fresh times.
- **Failure handling.**
  - A failed map call is retried automatically.
  - A model timeout (10 s) or a missing AI falls back to manual planning, keeping the user's text.
  - A maps outage says so and offers "Try again". It never makes up a route.
- **Location denied.** Choose a start from a search box or drop a pin on the map.

### Acceptance scenarios covered

| Feature | Acceptance scenario (from the brief) |
|---|---|
| Lettered options instead of guessing | Ambiguous request ("Take me to the mall and stop for gas") |
| Feasibility check, explanation and alternatives | Constraint conflict ("gas, pharmacy and coffee in 20 minutes") |
| Place descriptions passed as untrusted data; no tool can send location | Untrusted place content |
| Automatic retry; manual fallback on AI timeout; honest maps-outage message, request kept | Provider/model outage |
| Edit stops (add a pharmacy, keep the deadline), re-checked by the solver | Mid-trip change, partly: done by tapping, not by asking the agent |

## Run it

Requirements: Node 20+, PostgreSQL 16 (optional), an OpenAI API key (optional).

```bash
npm install
cp .env.example .env        # then fill in OPENAI_API_KEY and DATABASE_URL
createdb navagent           # optional: without DATABASE_URL trips are kept in memory
npm run db:setup            # creates the tables
npm run dev                 # server on :3001, web on :5173
```

Open http://localhost:5173.
- Without an OpenAI key, the app runs in manual (no-AI) mode.
- With `MAPS_PROVIDER=mock`, it uses simulated St. John's data and needs no network.
- With `DEMO_MODE=true`, a "Demo scenario" menu appears for testing failures: map search fails once, maps down, AI timeout, simulated data. The map failures run on real map data: a wrapper around the real provider makes one call fail, so the retry and fallback show on real places and roads.

### Tests

```bash
npm test
```

There are 108 automated tests (Vitest + Supertest) covering:
- the constraint solver, time and opening-hours math, and the off-route tracker;
- tool validation and retries, and the orchestrator (with a scripted model, so the tests need no API key);
- the REST API, including idempotent saves and per-user isolation;
- a real-Postgres suite, which is skipped when `DATABASE_URL` isn't set.

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Backend | Node.js, Express 5, TypeScript | Required stack; one language end to end |
| Validation | zod | Every request body and every model tool call is validated |
| AI | OpenAI `gpt-4.1-mini`, function calling with `strict` schemas, temperature 0 | Reliable tool calls; cheap and fast enough for a 10 s budget |
| Maps | OpenStreetMap: Nominatim (search), OSRM (routes and travel-time tables) | Free and needs no billing. Behind a `MapsProvider` interface, so Google could be swapped in |
| Database | PostgreSQL 16 via `pg` | Required stack; parameterized queries, transactions, unique constraint for idempotency |
| Frontend | React 19, Vite, MapLibre GL, OpenFreeMap tiles | Google-Maps-style UI with no API key |

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/config` | Which AI, maps and storage are active |
| POST | `/api/plan` | Plan a trip from text (AI) |
| POST | `/api/plan/:sessionId/reply` | Answer a clarifying question (AI) |
| POST | `/api/plan/:sessionId/edit` | Change stops; deterministic, no AI |
| POST | `/api/plan/:sessionId/manual` | Fallback planning without the AI |
| GET | `/api/places/search` | Place search (start point, manual mode) |
| POST | `/api/route` | Reroute from a position, with optional heading |
| POST | `/api/trips` | Save a plan (needs an `Idempotency-Key` header) |
| GET / DELETE | `/api/trips` | List / clear history |
| DELETE | `/api/trips/:tripId` | Delete one trip |

## What I personally designed, implemented and verified

**Designed (my decisions):**
- The scope: Capability A + B, a Google-Maps-like UI, and OpenStreetMap instead of Google so the app runs without billing.
- Built the app around the "model proposes, server decides" rule: the AI only calls tools and never produces places, times or coordinates.
- Requiring the user's confirmation before any save. The AI's `save_trip` call is blocked.
- Off-route behaviour: ignore inaccurate GPS, require consecutive off-route readings, then a cooldown between reroutes.
- Rerouting in the direction of travel, after I saw the first version send the car into a U-turn.
- Privacy rules:
  - the model never sees coordinates;
  - saved trips never store the start location;
  - logs contain no request bodies.
- UX decisions:
  - clarify with lettered options instead of guessing;
  - edit stops without the AI after I saw the model misread "I'll take this option";
  - let the user pick a specific place for a stop;
  - pick the start on the map, and lock the form once a trip is shown;
  - the arrival popup.

**Implemented myself:**
- `clockTimeToday` (`server/src/planning/time.ts`): turns "16:30" into a timestamp today in the user's time zone.
- The off-route tracker.
- `RouteSummary.tsx` (`web/src/components/RouteSummary.tsx`): total time and distance, arrival range, the on-time / late badge and the ETA note.

**Verified:**
- Reviewed and tested every feature before committing, one feature at a time.
- 108 automated tests pass.
- Tested each scenario in the running app (real OpenAI and OpenStreetMap):
  - ambiguous destination;
  - impossible deadline with alternatives;
  - map failure with retry;
  - AI timeout falling back to manual;
  - maps outage with "Try again".
- Checked that no API keys are in the git history.

## AI tools used

- **Claude Code (Anthropic).** Used as a pair programmer, feature by feature:
  - it proposed designs and wrote most of the scaffolding, the server and the UI code;
  - it wrote tests and helped draft these docs;
  - I reviewed every change, asked for explanations, rejected or changed what I disagreed with, and wrote the parts listed above myself.
- **OpenAI `gpt-4.1-mini`.** The model inside the app (the planning agent), not a development tool.
