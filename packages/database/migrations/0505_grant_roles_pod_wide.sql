-- 0505: custom grant roles are POD-WIDE (founder decision, 11 Dec 2026).
--
-- Until now a role belonged to one person (`user_id`) and only they saw it.
-- From here a role has a `scope`:
--   pod     — every person on the pod sees and uses it; pod admins create,
--             edit and archive it. `user_id` is NULL (nobody owns it).
--   person  — the old shape: only `user_id` sees it. Nothing creates one any
--             more; the state stays readable so a row is never orphaned.
-- `created_by` keeps who made the role (for every scope).
--
-- Backfill: every existing role becomes `pod`, `created_by` = its old owner.
-- Two ACTIVE roles that now share a name (case and outer spaces ignored) stay
-- two roles: the oldest keeps the name, each later one gets " (2)", " (3)"…
-- (by created_at, then id), skipping a suffix another active pod role already
-- uses. Archived roles keep their name. A partial unique index then keeps
-- active pod role names distinct.
--
-- A role stays a TEMPLATE: nothing here touches `grants` (a key keeps the
-- copy it was minted with; `grants.role_id` is lineage only). Idempotent.

ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'pod';
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "created_by" text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'grant_roles_scope_check'
  ) THEN
    ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_scope_check"
      CHECK ("scope" IN ('pod', 'person'));
  END IF;
END $$;

-- Who made it: the old owner. Then a pod role has no owner.
UPDATE "grant_roles" SET "created_by" = "user_id"
  WHERE "created_by" IS NULL AND "user_id" IS NOT NULL;
ALTER TABLE "grant_roles" ALTER COLUMN "user_id" DROP NOT NULL;
UPDATE "grant_roles" SET "user_id" = NULL WHERE "scope" = 'pod' AND "user_id" IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'grant_roles_owner_check'
  ) THEN
    ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_owner_check"
      CHECK (("scope" = 'person') = ("user_id" IS NOT NULL));
  END IF;
END $$;

-- Same-name active pod roles: the oldest keeps the name, the others are suffixed.
DO $$
DECLARE
  r record;
  n integer;
  candidate text;
BEGIN
  FOR r IN
    SELECT id, name FROM (
      SELECT id, name,
             row_number() OVER (
               PARTITION BY lower(btrim(name)) ORDER BY created_at, id
             ) AS rank
        FROM "grant_roles"
       WHERE "scope" = 'pod' AND "archived_at" IS NULL
    ) ranked
    WHERE rank > 1
    ORDER BY lower(btrim(name)), rank
  LOOP
    n := 2;
    LOOP
      candidate := btrim(r.name) || ' (' || n || ')';
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM "grant_roles"
         WHERE "scope" = 'pod' AND "archived_at" IS NULL
           AND lower(btrim(name)) = lower(candidate)
      );
      n := n + 1;
    END LOOP;
    UPDATE "grant_roles" SET "name" = candidate, "updated_at" = now()
      WHERE id = r.id;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "grant_roles_pod_name_uniq"
  ON "grant_roles" (lower(btrim("name")))
  WHERE "scope" = 'pod' AND "archived_at" IS NULL;
