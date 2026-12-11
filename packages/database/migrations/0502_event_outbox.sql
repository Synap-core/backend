-- 0502: event_outbox (durable-events plan 0cd0e3bc, E2; decision 04c6d6df).
--
-- One row per FACT a door owes, written by `oweEvent` (@synap/events) in the
-- caller's own transaction: a fact can no longer commit while its event is
-- lost to a deploy or a queue that was down. The dispatcher (`dispatchOwed`)
-- appends the ONE `events` row (its id = this row's id), runs the fan-out
-- recording each delivered reactor, and settles the row; the per-minute
-- sweeper delivers what the inline dispatch missed. A store of the one
-- outbox engine (services/outbox/engine.ts).
--
--   id                 the fact's id = the `events` row's id
--   seq                the owe order (per subject: a row waits for earlier ones)
--   type               the catalog type (`OperationalEventTypes`)
--   subject_key        `<subjectType>:<subjectId>`, the order key
--   payload            what the events row and the fan-out are built from
--   user_id / workspace_id   the person and the space (read floor)
--   cause              the chain it belongs to (reactions plan R2), or NULL
--   dedupe_key         a producer's own key: the fact is owed once
--   event_id           the `events` row once appended
--   delivered          reactors already delivered (a retry skips them)
--   attempts / last_error / claimed_until   the engine's lease and backoff
--   emitted_at         delivered: never claimed again; pruned after 7 days
--   parked_at          failed its 12th try: no longer retried, no longer
--                      holds its subject back, counted by the health metric
--                      `reactions.parked_events`; never pruned
--   created_at         when it was owed (the events row's timestamp)

CREATE TABLE IF NOT EXISTS "event_outbox" (
  "id" uuid PRIMARY KEY,
  "seq" bigserial NOT NULL,
  "type" text NOT NULL,
  "subject_key" text NOT NULL,
  "payload" jsonb NOT NULL,
  "user_id" text NOT NULL,
  "workspace_id" uuid,
  "cause" jsonb,
  "dedupe_key" text,
  "event_id" uuid,
  "delivered" text[] NOT NULL DEFAULT '{}'::text[],
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "claimed_until" timestamptz,
  "emitted_at" timestamptz,
  "parked_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "event_outbox_dedupe_uq"
  ON "event_outbox" ("dedupe_key") WHERE "dedupe_key" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "event_outbox_pending_idx"
  ON "event_outbox" ("created_at")
  WHERE "emitted_at" IS NULL AND "parked_at" IS NULL;

CREATE INDEX IF NOT EXISTS "event_outbox_subject_idx"
  ON "event_outbox" ("subject_key", "seq")
  WHERE "emitted_at" IS NULL AND "parked_at" IS NULL;

CREATE INDEX IF NOT EXISTS "event_outbox_emitted_idx"
  ON "event_outbox" ("emitted_at") WHERE "emitted_at" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "event_outbox_parked_idx"
  ON "event_outbox" ("parked_at") WHERE "parked_at" IS NOT NULL;
