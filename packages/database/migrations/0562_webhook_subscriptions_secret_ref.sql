-- 0562_webhook_subscriptions_secret_ref
--
-- An INBOUND webhook source keeps its signing secret in its owner's VAULT, not
-- in plain text on the row (design 2168f4cf §3). `secret_ref` is the
-- `vault://<id>` reference of that vault row (server-mode, encrypted with the
-- row id as its binding, the way `provisionInboundWebhook` keeps a provider's
-- signing secret); the door `/api/webhooks/inbound/:id` redeems it as the
-- source's owner (`user_id`). A source made or rotated from now on has
-- `secret` NULL and `secret_ref` set; a source made before keeps its plain
-- `secret` and still verifies until it is moved (V2).
--
-- The CHECK: an OUTBOUND row always keeps its plain `secret` (the delivery
-- worker signs with it), and an inbound row has one of the two.
--
-- Additive. A rollback onto this schema is safe for every row made before it;
-- the previous release reads only `secret`, so a source made or rotated after
-- it answers 500 to its sender until its secret is replaced. Rotate those
-- sources again after rolling back.

ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "secret_ref" text;
ALTER TABLE "webhook_subscriptions" ALTER COLUMN "secret" DROP NOT NULL;

DO $$ BEGIN
  ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_secret_check"
    CHECK ("secret" IS NOT NULL OR ("direction" = 'inbound' AND "secret_ref" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
