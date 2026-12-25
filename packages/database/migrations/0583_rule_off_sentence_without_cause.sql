-- 0583 — the sentence a rule is turned off with no longer repeats its last
-- run's error text.
--
-- The breakers (`packages/jobs/src/workers/automation-breaker.ts`) wrote
-- "Turned off automatically after <n> failed runs…. Last failure: <error> Fix
-- it, then resume the rule." on the rule, and its notification carried it. An
-- error text is run content: it follows the reader's rights where the run is
-- read, and the rule's own row is read by the whole space. The sentence now
-- sends to the last run instead; this brings the stored ones to it.
--
-- Matches only the breakers' own sentence, whole. Idempotent: a second run
-- matches nothing ("Last failure:" is gone).

SET LOCAL lock_timeout = '5s';

UPDATE "automations"
   SET "error_message" = regexp_replace(
         "error_message",
         '^(Turned off automatically after .*?)\. Last failure: .* Fix it, then resume the rule\.$',
         '\1. Open its last run to see why, fix it, then resume the rule.')
 WHERE "error_message" LIKE 'Turned off automatically after %. Last failure: % Fix it, then resume the rule.';

UPDATE "notifications"
   SET "body" = regexp_replace(
         "body",
         '^(Turned off automatically after .*?)\. Last failure: .* Fix it, then resume the rule\.$',
         '\1. Open its last run to see why, fix it, then resume the rule.')
 WHERE "type" = 'automation.broken'
   AND "body" LIKE 'Turned off automatically after %. Last failure: % Fix it, then resume the rule.';
