-- 0467 — read-only recipes: who may declare one, and how many run at once
-- (founder, 30 Nov 2026, on backend#1442: "mine too, but make it a setting
-- we can update (along with the default to have)"; "Make it a real setting").
--
-- 1. One `governance_ceilings` axis, read through `resolveCeiling`:
--      read_recipe_open_runs  how many of one agent's read-only recipe runs
--                             (run without the person's approval) may wait
--                             or run at once for one person. Past it, the
--                             next run asks. Its default is 5 in
--                             `CEILING_DEFAULTS` (@synap/governance-policy);
--                             a row sets another value per agent, per space
--                             or pod-wide (pod admin, Approvals › Limits).
--
-- 2. One pod choice setting, a `config_settings` row (scope 'default', no
--    workspace, value {"value": "<option>"}; POD_CHOICE_SETTINGS in
--    @synap/database), the same store as the pod number settings (0451):
--      governance.read_recipe_trust
--        official           only Synap's own catalog recipes, exactly as
--                           Synap published them, run without asking;
--        official_and_mine  also a recipe from a source the person added or
--                           written by the person, when the copy the person
--                           APPROVED on their computer declares a read.
--    With no row the code default answers: `official` (the safer one, for a
--    new pod). A pod that already has a person is seeded `official_and_mine`,
--    the founder's choice for his pods; a new pod has no person when its
--    migrations run, so it is not seeded. Seeded ONCE: only when no row of
--    the key has ever existed, so a pod whose admin chose is never reset.
--
-- TRANSACTION NOTE: as 0330, 0427 and 0430 — `ALTER TYPE … ADD VALUE` is
-- legal inside the migration transaction on Postgres 12+ when the value is
-- not used in it (the seed below writes config_settings only).

ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'read_recipe_open_runs';

INSERT INTO config_settings (scope_kind, key, value, workspace_id, source, created_by)
SELECT 'default', 'governance.read_recipe_trust', '{"value": "official_and_mine"}'::jsonb,
       NULL, 'user', 'system:pod-setting-default'
WHERE EXISTS (SELECT 1 FROM users u WHERE u.user_type = 'human')
  AND NOT EXISTS (
    SELECT 1 FROM config_settings c
    WHERE c.key = 'governance.read_recipe_trust'
      AND c.scope_kind = 'default'
      AND c.workspace_id IS NULL
  );
