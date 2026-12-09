-- 0496 — An agent template keeps every field a computer needs to run it
-- (founder decisions a47cab7b, 4b08ec18, 99fec634; wave d25e149c W4a).
--
-- ONE schema for `definition.agent` now lives in `@synap-core/types/agent-template`,
-- and the pod stores every field it declares, one column each like the rest
-- (0404, 0407), so a template update diffs them field by field and the Hub
-- door `GET /api/hub/agent-templates` serves them to a computer:
--   mcp              where its program reads its MCP servers (was dropped)
--   accepts          the work it takes: code | work-folder | playbook
--   run              how a run of its wake is read (output, verdict, the
--                    session / resume / MCP config argument lists)
--   requires         its sign-in check ({ login: { program, args, okExit } })
--   timeout_seconds  how long one run may last
--   launch           how a person starts a new conversation (program, model flag)
--   reopen           how a conversation is reopened (id pattern, args)
--   doors            how it reaches the pod: account | pod
-- NULL = the template does not declare it.
--
-- And where "tried" stands on THIS pod (decision 99fec634: per pod, per
-- template, per run mark): `tried_hash` = the `templateRunHash` (wake + run)
-- of the run that proved it, `tried_at` = when. Written later by the first
-- run that settles done; NULL = never.
--
-- Re-runnable: IF NOT EXISTS.

ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "mcp" jsonb;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "accepts" jsonb;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "run" jsonb;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "requires" jsonb;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "timeout_seconds" integer;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "launch" jsonb;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "reopen" jsonb;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "doors" jsonb;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "tried_hash" text;
ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "tried_at" timestamp with time zone;

-- A template installed before 0496 has a keep/drop baseline without these
-- fields. To the three-way merge a field missing from the baseline is "newly
-- managed", and the live NULL would read as the person's own value against
-- the catalog's: the next update that declares one would wait on a person
-- instead of applying (the same case as 0407). The baseline gets what
-- install would have written then (null), only where it lacks them.
UPDATE "agent_templates"
SET "metadata" = jsonb_set(
  "metadata",
  '{marketSource,baseline}',
  ("metadata" #> '{marketSource,baseline}') || jsonb_build_object(
    'mcp', ("metadata" #> '{marketSource,baseline,mcp}'),
    'accepts', ("metadata" #> '{marketSource,baseline,accepts}'),
    'run', ("metadata" #> '{marketSource,baseline,run}'),
    'requires', ("metadata" #> '{marketSource,baseline,requires}'),
    'timeoutSeconds', ("metadata" #> '{marketSource,baseline,timeoutSeconds}'),
    'launch', ("metadata" #> '{marketSource,baseline,launch}'),
    'reopen', ("metadata" #> '{marketSource,baseline,reopen}'),
    'doors', ("metadata" #> '{marketSource,baseline,doors}')
  )
)
WHERE jsonb_typeof("metadata" #> '{marketSource,baseline}') = 'object'
  AND NOT ("metadata" #> '{marketSource,baseline}' ?& ARRAY[
    'mcp', 'accepts', 'run', 'requires', 'timeoutSeconds', 'launch', 'reopen', 'doors'
  ]);
