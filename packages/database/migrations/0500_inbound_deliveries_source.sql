-- 0500 — inbound_deliveries also holds the items of a door with no inbound
-- source (durable-events plan 0cd0e3bc, decision E7 "store before
-- acknowledging" and E8 "n8n persists its item", founder-validated 04c6d6df).
--
-- The n8n inbox door (`POST /api/webhooks/n8n/inbox`, apps/api
-- webhooks/n8n.ts) answered 200 even when the queue was down, and the item
-- lived only inside the job. It now stores each item here BEFORE it answers,
-- and the item's event is fanned out FROM the row like any inbound delivery
-- (the sweeper retries what did not reach the queue). Such a door is
-- authenticated by its own secret, not by an inbound source (a
-- `webhook_subscriptions` row is a credential only a person mints, decision
-- abaaa696), so a row names EITHER its subscription OR its door:
--
--   subscription_id  the inbound source (the generic door), as before
--   source           the door, when there is no source: 'n8n'
--
-- A door's delivery id is unique per (door, person): n8n's
-- `provider:account:workspaceId:externalId` (the space is part of the id, so
-- the same item posted to two spaces is two deliveries), so a resent item is
-- stored once.
--
-- Fresh installs get all of this from 0000_baseline_schema.sql.

ALTER TABLE "inbound_deliveries" ALTER COLUMN "subscription_id" DROP NOT NULL;
ALTER TABLE "inbound_deliveries" ADD COLUMN IF NOT EXISTS "source" text;

DO $$
BEGIN
  ALTER TABLE "inbound_deliveries"
    ADD CONSTRAINT "inbound_deliveries_origin_ck"
    CHECK (("subscription_id" IS NULL) <> ("source" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_source_delivery_uq"
  ON "inbound_deliveries" ("source", "user_id", "delivery_id")
  WHERE "subscription_id" IS NULL AND "delivery_id" IS NOT NULL;
