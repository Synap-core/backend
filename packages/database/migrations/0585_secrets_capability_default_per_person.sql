-- 0585_secrets_capability_default_per_person.sql
--
-- The default connection is per PERSON (decision 8a6d777d). The index allowed
-- one per-user default per capability across ALL users, so a second member's
-- first connection (inserted as their default) violated it. The pod-wide tier
-- keeps its single slot. Strictly more permissive: no existing row can violate
-- it, no data to migrate.

DROP INDEX IF EXISTS "idx_secrets_capability_default";
CREATE UNIQUE INDEX IF NOT EXISTS "idx_secrets_capability_default"
  ON "secrets" ("capability_id", "is_pod_wide", (CASE WHEN "is_pod_wide" THEN '' ELSE "user_id" END))
  WHERE "is_default" AND "capability_id" IS NOT NULL;
