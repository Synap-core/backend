-- 0486 — Where a tool's data lives (wave d7da2a59, founder decision 0cdd4dff).
--
-- `installations.locations`: what the pod ensured for each `location`
-- setting of the installation (`services/installations/locations.ts`):
--   { "<setting key>": { computerId, path, libraryId, engineAsk? },
--     "_notes": ["<a sentence this rule wrote on statusDetail>", …] }
-- The library is linked ONCE, when the location is ensured, and the lease
-- reads this id: never re-matched by a computer's name (a renamed computer
-- keeps its library). `{}` = no location (every row before this migration).
--
-- Two partial indexes bound the new host-job reads: a person's relay files
-- (`library.add` with a temporary pod file, `spec.relayFile`) and a
-- computer's folder checks (`spec.builtin`, `computer-files`).
--
-- Numbered 0486: open PRs hold 0483 (#1663, #1674) and 0485 (#1679).
--
-- Re-runnable: IF NOT EXISTS.

ALTER TABLE "installations"
  ADD COLUMN IF NOT EXISTS "locations" jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS "idx_host_jobs_relay_file"
  ON "host_jobs" ("user_id", "queued_at")
  WHERE ("spec" ->> 'relayFile') IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_host_jobs_builtin"
  ON "host_jobs" ("machine_user_id", "finished_at")
  WHERE ("spec" ->> 'builtin') IS NOT NULL;
