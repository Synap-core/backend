-- 0609: which tool package installs an agent's program.
--
--   agent_templates.install_package — the slug of the catalog capability that
--     installs the program on a computer (`definition.agent.installPackage`);
--     NULL = the person gets it from its maker.
--
-- Nullable, no default and no backfill: an installed template takes it from
-- the catalog's next update (a keep/drop diff, like any field).
--
-- Pod-level table: no owner, no space.

ALTER TABLE "agent_templates"
  ADD COLUMN IF NOT EXISTS "install_package" text;
