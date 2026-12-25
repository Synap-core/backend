-- Migration: 0577_inbound_source_service.sql
--
-- GitHub events go straight to the pod (founder, 24 Dec 2026, Sources v3 lane
-- B): an inbound webhook source can BELONG to a service. `service = 'github'`
-- says its deliveries are typed by the map the GitHub package declares
-- (`spec.metadata.deliveryFacts`), recorded as facts in the source's space as
-- its owner. NULL = a plain source (deliveries only fire automations).
--
-- `inbound_deliveries.arrival` records what a delivery of such a source
-- became: a typed fact (type, subject, link), "not used yet" (the map does not
-- cover the event) or a failure with its reason. NULL = nothing typed it.
--
-- Written by the pod-admin source doors (`service`) and by the inbound
-- dispatcher (`arrival`). Additive and idempotent. Also in
-- 0000_baseline_schema.sql and schema-coherence.ts.

ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "service" text;
ALTER TABLE "inbound_deliveries" ADD COLUMN IF NOT EXISTS "arrival" jsonb;
