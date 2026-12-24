-- 0501_playbook_work
--
-- A playbook DECLARES its work type (founder decision 6b4012f0, replacing lead
-- default 52b3b543): `code` (a git worktree, a branch) or `work-folder` (a
-- folder of pod data, no git), the `WORK_PROTOCOLS` of
-- `@synap-core/types/agents`. A hand-off is matched against it
-- (`sessionWorkProtocol`: a session with no playbook is code, a playbook run
-- is what its playbook declares) and a computer's worker launches the run
-- with it. Before 0501 the pod INFERRED it from what a session declared it
-- would produce and from its run params; that inference is removed.
--
--  - `playbooks.work`: NOT NULL, default `work-folder` (what the inference
--    answered for a playbook run with no code context).
--
-- BACKFILL, once: every playbook the removed inference read as code keeps
-- reading as code. That is a playbook that declares a code deliverable
-- (`expected_outputs` or any stage's `expectedOutputs` of kind pull_request,
-- branch or code; a design deliverable on the playbook itself), or a run
-- param named repo, repos or branch. Run params given at run time are not a
-- playbook's declaration and are not read.
--
-- A playbook installed from a template (`metadata.marketSource.baseline`, the
-- reconcile's record of what the template last wrote) gets `work` in its
-- baseline: the value this migration stored, which no owner wrote. The
-- template's later declaration then reaches the row through the ordinary
-- three-way merge (`work` is managed, `playbook-market-source.ts`), and an
-- owner's later edit is kept.
--
-- Fresh installs also get the column from 0000_baseline_schema.sql. This file
-- is for pods that already booted. Re-runnable: IF NOT EXISTS, the backfill
-- writes only rows still at the default, the baseline only where it has no
-- `work` yet.

ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "work" text NOT NULL DEFAULT 'work-folder';

DO $$
BEGIN
  ALTER TABLE "playbooks"
    ADD CONSTRAINT "playbooks_work_ck"
    CHECK ("work" IN ('code', 'work-folder'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

UPDATE "playbooks" p
SET "work" = 'code'
WHERE p."work" = 'work-folder'
  AND (
    EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(p."expected_outputs") = 'array'
          THEN p."expected_outputs" ELSE '[]'::jsonb END
      ) AS o(value)
      WHERE o.value ->> 'kind' IN ('pull_request', 'branch', 'code', 'design')
    )
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(p."stages") = 'array'
          THEN p."stages" ELSE '[]'::jsonb END
      ) AS st(value),
      jsonb_array_elements(
        CASE WHEN jsonb_typeof(st.value -> 'expectedOutputs') = 'array'
          THEN st.value -> 'expectedOutputs' ELSE '[]'::jsonb END
      ) AS o(value)
      WHERE o.value ->> 'kind' IN ('pull_request', 'branch', 'code')
    )
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(p."params") = 'array'
          THEN p."params" ELSE '[]'::jsonb END
      ) AS pa(value)
      WHERE pa.value ->> 'name' IN ('repo', 'repos', 'branch')
    )
  );

UPDATE "playbooks" p
SET "metadata" = jsonb_set(
  p."metadata",
  '{marketSource,baseline,work}',
  to_jsonb(p."work"),
  true
)
WHERE jsonb_typeof(p."metadata" -> 'marketSource' -> 'baseline') = 'object'
  AND NOT (p."metadata" -> 'marketSource' -> 'baseline') ? 'work';
