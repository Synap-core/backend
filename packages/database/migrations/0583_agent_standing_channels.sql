-- 0583 — two more ways the standing rules go out (K2 W3b): 'prompt' (the
-- bridge reads them beside each prompt) and 'run' (a worker run reads them).
-- Widens 0564's channel check; 0564 itself is never edited.

ALTER TABLE "agent_standing_served"
  DROP CONSTRAINT IF EXISTS "agent_standing_served_channel_check";

ALTER TABLE "agent_standing_served" ADD CONSTRAINT "agent_standing_served_channel_check"
  CHECK ("channel" IN ('session-start', 'orient', 'on-request', 'prompt', 'run'));
