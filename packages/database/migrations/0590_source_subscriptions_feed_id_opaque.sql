-- 0590 — `source_subscriptions.feed_id` is an opaque id, not a foreign key.
--
-- The schema declares it so (schema/source-configs.ts, "FK policy"): it is
-- context for the feed workers (a channel or entity id), and `followSource`
-- gives a fresh random one when the caller has no feed of its own. Migration
-- 0008 still added `source_subscriptions_feed_id_fkey` to the legacy `feeds`
-- table, so on every real pod "Add a source" for a web feed or an API
-- (`sourceConfigs.createAndFollow`) failed with a foreign-key violation since
-- that procedure started following on creation. The tests build the table
-- from the schema, which has no such key, and never saw it.
--
-- Drops the key; the index on `feed_id` stays. Idempotent.

ALTER TABLE "source_subscriptions"
  DROP CONSTRAINT IF EXISTS "source_subscriptions_feed_id_fkey";
