-- Migration: 0563_agent_drafts_born_open.sql
--
-- Agent sessions are born OPEN (founder decision 6207d8da, 22 Dec 2026). A
-- "draft" is derived, never stored (`triage.ts`, `triagePendingWhere`): an
-- open session of origin `agent` or `automation` with no
-- `metadata.triage.acceptedAt`. From this release an agent's start stamps that
-- receipt at birth (`born-open.ts`). This stamps it ONCE on the AGENT drafts
-- that are open today, so they join the person's lists and needs-you, as their
-- answer chose ("Open them all").
--
-- AGENT ONLY: the decision is about agent sessions. Automation drafts stay
-- drafts (an automation has opened sessions in bulk: 399 on 8 Dec), and new
-- automation sessions are still born drafts.
--
-- The receipt says it was this backfill, not a person's click:
--   metadata.triage = { …what it held, acceptedAt: now, acceptedBy: the
--   session's user, via: 'backfill_22dec' }
-- (`origin = 'agent'` only)
--
-- Left as they are, the same exclusions `triagePendingWhere` makes, plus one:
--   - a HELD RUN (`metadata.heldRun`): accepting it is what starts the run
--     (`acceptFromTriage` → `startHeldRun`); this never starts or accepts one;
--   - an agent's proposal package (`metadata.kind`): a receipt, not a draft;
--   - an import run (`metadata.intake.door = 'import'`): not a draft either.
-- `updated_at` is not touched: a backfill must not reorder anyone's list.
--
-- Idempotent: a second run finds no open session without a receipt.
-- No uuid is cast: `user_id` is text, written as text.

SET LOCAL lock_timeout = '5s';

UPDATE "focus_sessions"
   SET "metadata" = jsonb_set(
         coalesce("metadata", '{}'::jsonb),
         '{triage}',
         (CASE
            WHEN jsonb_typeof("metadata" -> 'triage') = 'object'
              THEN "metadata" -> 'triage'
            ELSE '{}'::jsonb
          END)
         || jsonb_build_object(
              'acceptedAt',
              to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'acceptedBy', "user_id",
              'via', 'backfill_22dec'
            ),
         true
       )
 WHERE "origin" = 'agent'
   AND "status" IN ('active', 'paused', 'forming', 'scheduled')
   AND "metadata" #>> '{triage,acceptedAt}' IS NULL
   AND coalesce(jsonb_typeof("metadata" -> 'heldRun'), 'null') = 'null'
   AND "metadata" #>> '{kind}' IS DISTINCT FROM 'agent-proposal-package'
   AND "metadata" #>> '{intake,door}' IS DISTINCT FROM 'import';
