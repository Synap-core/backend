-- 0526: whether an installed agent template is one of Synap's own (finding
-- e538c0b8, plan d8d386c6).
--
--   agent_templates.official — true when the template was installed from the
--     official source AND published by the official vendor
--     (`isOfficialAgentTemplate`, packages/api/src/services/agent-templates/
--     install.ts, the ONE predicate). Written by `installAgentTemplate`. The
--     roster and `GET /api/hub/agent-templates` serve it, so a computer's
--     worker re-pins a changed wake of an official template (whose update the
--     person applied on the pod) without a terminal, while a third-party
--     template's change still asks. What is SERVED is this column AND the
--     wake still equal to the catalog baseline's (`servedOfficial`,
--     installed.ts): a local wake edit or a kept "mine" serves false.
--
-- Backfill: not here. Rows installed before 0526 read false (the safe side:
-- the worker keeps asking) until the official catalog pass
-- (`installOfficialAgentTemplates`, at boot and after each catalog sync)
-- stamps every installed slug the official source lists with the predicate's
-- answer: one source for the predicate, no SQL twin of it.
--
-- Pod-level table: no owner, no space.

ALTER TABLE "agent_templates"
  ADD COLUMN IF NOT EXISTS "official" boolean NOT NULL DEFAULT false;
