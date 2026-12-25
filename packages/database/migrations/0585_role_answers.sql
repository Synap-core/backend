-- 0585: a role for PEOPLE carries its own answers (permission model, step 1 b).
--
-- `grant_roles` held one kind of role: a template for keys. It now also holds
-- the built-in roles people have by their seat, each with an answer per named
-- action: goes_ahead, asks_first or never.
--
-- * `scope = 'people'`: every read for keys names `pod` or `person`, so neither
--   the running server nor the one before it lists these rows as key roles.
-- * `held_as`: the seat that holds the role, `<place>:<word on the seat>`.
-- * `answers`: action -> answer. The rows below say what the code said before
--   them: an owner's answers are fixed in code and have no row; a pod role
--   with no answer filters nothing.
--
-- Idempotent: a row that is there keeps the answers it has.

ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "held_as" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "answers" jsonb;

ALTER TABLE "grant_roles" DROP CONSTRAINT IF EXISTS "grant_roles_scope_check";
ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_scope_check"
  CHECK ("scope" IN ('pod', 'person', 'people'));

ALTER TABLE "grant_roles" DROP CONSTRAINT IF EXISTS "grant_roles_people_check";
ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_people_check"
  CHECK (("scope" = 'people') = ("answers" IS NOT NULL));

-- A built-in role is never archived: whoever holds it would be refused.
ALTER TABLE "grant_roles" DROP CONSTRAINT IF EXISTS "grant_roles_built_in_check";
ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_built_in_check"
  CHECK ("held_as" IS NULL OR "archived_at" IS NULL);

CREATE UNIQUE INDEX IF NOT EXISTS "grant_roles_held_as_uniq"
  ON "grant_roles" ("held_as")
  WHERE "held_as" IS NOT NULL AND "archived_at" IS NULL;

INSERT INTO "grant_roles" ("id", "scope", "held_as", "name", "description", "answers")
SELECT gen_random_uuid(), 'people', v.held_as, v.name, v.description, v.answers::jsonb
FROM (VALUES
  ('pod:admin', 'Admin', 'Runs the pod.', '{}'),
  ('pod:teammate', 'Teammate', 'Everybody in the pod with no other role there.', '{}'),
  ('space:admin', 'Admin', 'Runs a space.',
   '{"record.create": "goes_ahead", "record.change": "goes_ahead", "record.delete": "asks_first", "record.restore": "goes_ahead", "record.move": "goes_ahead", "record.status": "goes_ahead", "record.look": "goes_ahead", "record.merge": "goes_ahead", "role.add": "goes_ahead", "role.change": "goes_ahead", "role.remove": "goes_ahead"}'),
  ('space:editor', 'Editor', 'Works in a space.',
   '{"record.create": "goes_ahead", "record.change": "goes_ahead", "record.delete": "asks_first", "record.restore": "goes_ahead", "record.move": "goes_ahead", "record.status": "goes_ahead", "record.look": "goes_ahead", "record.merge": "goes_ahead", "role.add": "goes_ahead", "role.change": "goes_ahead", "role.remove": "goes_ahead"}'),
  ('space:viewer', 'Viewer', 'Reads a space.',
   '{"record.create": "asks_first", "record.change": "asks_first", "record.delete": "asks_first", "record.restore": "asks_first", "record.move": "asks_first", "record.status": "asks_first", "record.look": "asks_first", "record.merge": "asks_first", "role.add": "asks_first", "role.change": "asks_first", "role.remove": "asks_first"}')
) AS v(held_as, name, description, answers)
WHERE NOT EXISTS (
  SELECT 1 FROM "grant_roles" g
  WHERE g."held_as" = v.held_as AND g."archived_at" IS NULL
);
