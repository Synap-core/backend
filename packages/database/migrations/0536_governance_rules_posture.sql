-- 0536 — governance_rules.posture: the named agent posture that wrote a row
-- (finding 84e0854d; follow-up to backend #1998's "Known loosening").
--
-- An agent posture ("Ask first", "Create with undo") is stored as ordinary
-- agent-principal, exact-key `propose` rows. Ranked on specificity alone, such
-- a row outranks a person's broader "Never" (a pod-wide deny, a deny for every
-- AI, a glob or `*`), so for an ask-first agent "Never" read as "ask". A
-- posture only TIGHTENS: from now on a row whose `posture` is set never
-- outranks a deny (`rankGovernanceRuleCandidates`). A person's own rules are
-- unchanged: they carry no marker and keep the specificity ranking.
--
-- The marker is stamped by the posture writer itself (`applyAgentPosture`,
-- pod and space halves), never inferred from `created_by`: the
-- `system:settings-mirror:` prefix is also on the autoApproveFor mirror's
-- allow rows, and is absent when a posture is applied in a `system:`
-- author's name. It also names the posture a SPACE posture's rows encode, so
-- boot re-applies a space posture whose definition changed
-- (`reconcileAgentPostures`), as it already did for pod postures.
--
-- BACKFILL of the rows the posture writer already wrote. Only machine-authored
-- (`system:%`) active `propose` action rows of one agent, with no source
-- proposal, and never a host seed: a person's rule (`user:%`, or a legacy bare
-- id) is never marked. A row marked by mistake only tightens (a deny then
-- decides over it), the safe side.
--   - Pod: the agent's own marker (`agent_metadata.governancePosture`) names
--     the posture.
--   - Space: nothing named it before this migration, so it is read off the
--     rows, as the presets are defined: a space whose rows hold a create
--     (`<subject>.create` / `.attach`, not the agent's own session or run
--     bookkeeping) is "ask-first", else "create-with-undo". Boot then
--     re-applies each space whose rows are not exactly that posture today.
--
-- Fresh installs get the column from 0000_baseline_schema.sql. Idempotent:
-- the backfill only touches rows whose marker is still NULL.

ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "posture" text;

UPDATE "governance_rules" r
   SET "posture" = u."agent_metadata" ->> 'governancePosture'
  FROM "users" u
 WHERE r."posture" IS NULL
   AND r."revoked_at" IS NULL
   AND r."source_proposal_id" IS NULL
   AND r."target_kind" = 'action'
   AND r."principal_kind" = 'agent'
   AND r."scope_kind" = 'pod'
   AND r."verdict" = 'propose'
   AND r."created_by" LIKE 'system:%'
   AND r."created_by" NOT LIKE 'system:host-seed:%'
   AND u."id" = r."agent_user_id"
   AND u."user_type" = 'agent'
   AND u."agent_metadata" ->> 'governancePosture' IN ('ask-first', 'create-with-undo');

WITH space_rows AS (
  SELECT r."id", r."agent_user_id", r."workspace_id", r."target_pattern"
    FROM "governance_rules" r
   WHERE r."posture" IS NULL
     AND r."revoked_at" IS NULL
     AND r."source_proposal_id" IS NULL
     AND r."target_kind" = 'action'
     AND r."principal_kind" = 'agent'
     AND r."scope_kind" = 'workspace'
     AND r."workspace_id" IS NOT NULL
     AND r."verdict" = 'propose'
     AND r."created_by" LIKE 'system:%'
     AND r."created_by" NOT LIKE 'system:host-seed:%'
),
space_posture AS (
  SELECT "agent_user_id", "workspace_id",
         CASE WHEN bool_or(
                substring("target_pattern" FROM position('.' IN "target_pattern") + 1)
                  IN ('create', 'attach')
                AND split_part("target_pattern", '.', 1)
                  NOT IN ('focus_session', 'playbook_run')
              )
              THEN 'ask-first' ELSE 'create-with-undo' END AS "posture"
    FROM space_rows
   GROUP BY "agent_user_id", "workspace_id"
)
UPDATE "governance_rules" g
   SET "posture" = sp."posture"
  FROM space_rows sr
  JOIN space_posture sp
    ON sp."agent_user_id" = sr."agent_user_id"
   AND sp."workspace_id" = sr."workspace_id"
 WHERE g."id" = sr."id";
