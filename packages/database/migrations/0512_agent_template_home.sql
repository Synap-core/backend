-- 0512 — An agent template may give each agent its own program home
-- (finding 6051affe, plan d8d386c6 item 4, founder-approved decision 46730960).
--
-- `home` = { env: "CLAUDE_CONFIG_DIR" | "CODEX_HOME" | … }: the variable that
-- moves where the program keeps its config, sign-in and MCP servers. A computer
-- sets it to the agent's own folder for every command it runs for that agent,
-- and the template's `mcp.config` may live there (`{agentHome}/…`), so the
-- agent's key never lands in the person's own `~/.claude.json` or
-- `~/.codex/config.toml`. NULL = the template does not declare one.
--
-- Re-runnable: IF NOT EXISTS.

ALTER TABLE "agent_templates" ADD COLUMN IF NOT EXISTS "home" jsonb;

-- A template installed before 0512 has a keep/drop baseline without `home`.
-- To the three-way merge a field missing from the baseline is "newly managed",
-- and the live NULL would read as the person's own value against the
-- catalog's: the update that declares one would wait on a person for that
-- reason instead of its own (the same case as 0407 and 0496). The baseline
-- gets what install would have written then (null), only where it lacks it.
UPDATE "agent_templates"
SET "metadata" = jsonb_set(
  "metadata",
  '{marketSource,baseline}',
  ("metadata" #> '{marketSource,baseline}') || jsonb_build_object(
    'home', ("metadata" #> '{marketSource,baseline,home}')
  )
)
WHERE jsonb_typeof("metadata" #> '{marketSource,baseline}') = 'object'
  AND NOT ("metadata" #> '{marketSource,baseline}' ? 'home');
