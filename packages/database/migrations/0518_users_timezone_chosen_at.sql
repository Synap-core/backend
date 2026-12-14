-- Migration: 0518_users_timezone_chosen_at.sql
--
-- A person's time zone is theirs (time dimension plan 298c8e20, section 2.5).
-- `users.timezone` defaults to 'UTC' and nothing wrote it (58 of 58 users on
-- UTC, 14 Dec 2026). The door `users.setTimeZone` now writes it two ways:
--   - the person chooses a zone: stored, and `timezone_chosen_at` is set;
--   - pod admin sends the device's zone on sign-in: stored only while the
--     zone is still the default 'UTC' AND the person never chose one.
-- `timezone_chosen_at` is what tells the two apart, so a device never
-- overwrites a zone the person set (UTC included). Null = never chosen.
-- No index: read only by the user's own row. Idempotent.

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "timezone_chosen_at" timestamp with time zone;
