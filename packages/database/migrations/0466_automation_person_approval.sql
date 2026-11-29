-- 0466 — an automation remembers the person's approval of its exact flow
-- (finding 97b7ecb9: an automation an agent proposed and its person approved
-- still judged every write by the AGENT's rules, so its move to done or lost
-- became a second proposal).
--
-- `approved_by_user_id`: the PERSON who approved (or wrote) this automation's
-- definition. `approved_definition_hash`: the content hash of the definition
-- they approved (`automationDefinitionHash`: flow, trigger type, trigger
-- config, space). A run whose flow hashes to it, of an automation whose owner
-- is that person, is judged on the owner's rights
-- (`resolveAutomationPrincipal`); any other run stays under the agent's rules.
-- Written only by the person's own create, edit or activation and by the
-- approval of an agent's create; never from an agent's input.
--
-- Rows stored before this migration keep NULL: they run under the agent's
-- rules as before, until a person re-approves or re-saves them. Idempotent.

ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "approved_by_user_id" text;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "approved_definition_hash" text;
