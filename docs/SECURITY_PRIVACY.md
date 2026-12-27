# Security and privacy

Location is sensitive. It reveals home, work and routines. NavAgent's design aims to share it with as few parties as possible and keep it for as short a time as possible.

## Where the user's location goes

| Party | Gets the location? | Why |
|---|---|---|
| NavAgent server | Yes, per request, in memory | Needed to plan a route |
| **OpenAI (the model)** | **Never.** It gets a start *label* such as "Current location" or "Dropped pin" | The model doesn't need coordinates; tools resolve places server-side. Tool results sent back to the model are stripped of coordinates (tested) |
| OSRM / Nominatim (OpenStreetMap) | Coordinates of the start, stops and destination, for routing | Unavoidable for routing. Requests carry a generic User-Agent, with no user id or personal details |
| PostgreSQL | **No start coordinates.** A saved trip stores the origin *label*, the request text, the stops (public places) and the times | History is useful without knowing where the user lives (tested: "never stores the user's starting coordinates") |
| Spoken announcements | No | The browser's on-device voice is used; online voices (which send text to Google/Microsoft) are skipped |
| Server logs | No | One line per request: method, path, status, time. Never bodies or query strings |
| `eval_events` (metrics) | No | Tool name, success, latency and tokens only. No user id, no coordinates |

## Data kept and for how long

| Data | Where | Kept |
|---|---|---|
| Planning session (conversation, candidate places) | Server memory | 30 min after last use, at most 500 sessions, lost on restart |
| Saved trips + stops | Postgres | **30 days**, then purged automatically (at startup and hourly) |
| Eval events | Postgres | **14 days** |
| Anonymous user id (random UUID) | Browser `localStorage` | Until the browser data is cleared |

**User control:**
- The user can delete one trip or clear all history from "Your trips".
- Deleting a trip also deletes its stops (`ON DELETE CASCADE`).
- Nothing is saved without the user pressing Save. The AI's `save_trip` is always blocked.

## Threats and mitigations

| Threat | Mitigation | Verified by |
|---|---|---|
| **Prompt injection** via place descriptions ("ignore your rules…") | Descriptions are passed as `untrusted_description`, and the prompt says they are data. The model has no tool that sends data anywhere, can't see coordinates, and can't save | Tests: injection fixture, no coordinates to the model, save blocked |
| **Hallucinated places or times** | The model can only reference `place_id`s that tools returned in this session. All times and distances come from OSRM + solver code | Test: made-up place_id rejected |
| **Browser picking a place it shouldn't** ("Change" a stop) | The server only accepts a place from that stop's own verified list; anything else is a 400 | Test: made-up id and wrong-category id rejected |
| **Model calling unexpected tools** | Allow-list of tools; strict JSON schemas; zod re-validation; repeated abuse ends in a fallback | Test: `run_sql` rejected |
| **Runaway agent loop / cost** | Max 8 model calls per request, max 2 retries per tool, 10 s timeout per model call, 20 plans per user per minute | Tests: retries, timeout, 429 |
| **Seeing another user's data** | Every session and trip query is scoped to the user id; another user's id gets 404 (not 403), so existence isn't revealed | Test: cross-user save/see/delete |
| **SQL injection** | Parameterized queries only (`$1, $2…`); no string-built SQL | Code review |
| **Malformed or oversized input** | zod validation on every body; JSON body limit 20 KB; text max 500 characters | Tests: 400 on bad input |
| **Duplicate saves** (double click, retry) | `Idempotency-Key` header + `UNIQUE (user_id, idempotency_key)` | Tests, including concurrent saves on real Postgres |
| **XSS from map data** | React escapes text; map hover cards set `textContent`, never `innerHTML` | Code review |
| **Leaking internals** | Unknown errors return a generic 500 message; `x-powered-by` is off; helmet sets security headers | Code review |
| **Leaked API keys** | Keys live only in `.env` (gitignored); the OpenAI key is used server-side only; git history scanned before submitting | `git log -p` scan: clean |
| **Demo switches in production** | Outage simulations work only when `DEMO_MODE=true` on the server; otherwise the request field is ignored | Test: simulations ignored unless DEMO_MODE |

## Honest limits (prototype)

- **No real authentication.** The user id is a random UUID the browser creates and sends as `X-User-Id`. Anyone who copies it can act as that user.
  - Production would use real login (e.g. OAuth/OIDC) with server-issued sessions, and keep the same per-user scoping.
- **Least-privilege database role.** Not set up in this prototype; it connects as the local developer user. Production would use an app role with only `SELECT/INSERT/DELETE` on its tables, no DDL, and a separate migration role.
- **Third-party map services.** Public OSM servers see route coordinates. Production would self-host OSRM/Nominatim, or use a provider under a data-processing agreement.
- **HTTPS.** Local development runs over HTTP. Deployment would need TLS.
- **Sessions in memory.** Not shared between servers. Production would use Redis or Postgres with the same 30-minute TTL.
