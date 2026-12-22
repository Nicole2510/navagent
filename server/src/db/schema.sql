-- NavAgent schema. Safe to run more than once (IF NOT EXISTS everywhere).
-- Privacy by design:
--   * The user's starting coordinates are never stored: only a label such as "Current location".
--   * Stops and destinations are public places, so their coordinates are kept for showing a saved trip.
--   * eval_events holds no user id and no coordinates, only what each planning step did.
--   * Retention: trips are deleted after 30 days, eval_events after 14 days (see purgeExpired).

-- Anonymous users: the random id the browser created (stand-in for real accounts)
CREATE TABLE IF NOT EXISTS users (
  id          uuid PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A trip the user confirmed and saved
CREATE TABLE IF NOT EXISTS trips (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key   text NOT NULL,         -- from the Idempotency-Key header; a retried Confirm can't save twice
  plan_id           text NOT NULL,         -- the server-side plan that was saved
  request_text      text NOT NULL,         -- what the user typed
  origin_label      text NOT NULL,         -- e.g. "Current location"; never coordinates
  status            text NOT NULL CHECK (status IN ('ok', 'ok_dropped_preferences')),
  dest_place_id     text NOT NULL,
  dest_name         text NOT NULL,
  dest_address      text NOT NULL,
  dest_lat          double precision NOT NULL,
  dest_lng          double precision NOT NULL,
  arrive_at         timestamptz NOT NULL,
  deadline          timestamptz,
  drive_seconds     integer NOT NULL CHECK (drive_seconds >= 0),
  dwell_seconds     integer NOT NULL CHECK (dwell_seconds >= 0),
  distance_meters   integer CHECK (distance_meters >= 0),
  data_source       text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS trips_user_created ON trips (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS trips_created ON trips (created_at); -- for the retention purge

-- The stops of a saved trip, in driving order
CREATE TABLE IF NOT EXISTS stops (
  trip_id        uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  seq            smallint NOT NULL CHECK (seq >= 1),
  place_id       text NOT NULL,
  name           text NOT NULL,
  category       text NOT NULL,
  priority       text NOT NULL CHECK (priority IN ('must', 'prefer')),
  lat            double precision NOT NULL,
  lng            double precision NOT NULL,
  arrive_at      timestamptz NOT NULL,
  dwell_minutes  smallint NOT NULL CHECK (dwell_minutes >= 0),
  PRIMARY KEY (trip_id, seq)
);

-- Saved preferences (e.g. preferred fuel brand). Designed for later; not used by the prototype yet
CREATE TABLE IF NOT EXISTS preferences (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         text NOT NULL,
  value       text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- One row per planning step (model call, tool call, guard), for evaluating the agent.
-- Linked to the short-lived planning session only: no user id, no coordinates
CREATE TABLE IF NOT EXISTS eval_events (
  id              bigserial PRIMARY KEY,
  session_id      text NOT NULL,
  step            smallint NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('model', 'tool', 'guard')),
  name            text NOT NULL,
  ok              boolean NOT NULL,
  attempts        smallint,
  latency_ms      integer NOT NULL,
  input_tokens    integer,
  output_tokens   integer,
  prompt_version  text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS eval_events_created ON eval_events (created_at);
