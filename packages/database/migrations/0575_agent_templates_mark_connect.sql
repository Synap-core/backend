-- 0575: the logo and the way to connect of an agent template (agents as
-- marketplace templates).
--
--   agent_templates.mark    — the service-marks id of its logo
--     (`@synap-core/types/service-marks`); NULL = the template's slug.
--   agent_templates.connect — how a person connects it: COPY TEXT (a deeplink,
--     a command or steps shown to a person, never run by the pod), the
--     `connect` block of `definition.agent`
--     (`AgentTemplateConnect`, `@synap-core/types/agent-template`).
--     NULL = not declared.
--
-- Both nullable, no default and no backfill: an installed template takes
-- them from the catalog's next update (a keep/drop diff, like any field).
--
-- Pod-level table: no owner, no space.

ALTER TABLE "agent_templates"
  ADD COLUMN IF NOT EXISTS "mark" text;
ALTER TABLE "agent_templates"
  ADD COLUMN IF NOT EXISTS "connect" jsonb;
