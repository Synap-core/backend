-- 0606: a message waiting to go out names its person.
--
-- It is that person's alone (founder decision eff3f76e, 26 Dec 2026), read by
-- `subject_user_id`. Where there is none, this writes the person: who filed it, or
-- whom the agent that filed it belongs to. One whose person is not known goes to
-- the pod's owner (as `podOwner` reads them), so every one has somebody who reads
-- it and can decide it.
--
-- Idempotent: it writes only where there is none.

SET LOCAL lock_timeout = '5s';

UPDATE "proposals" p
   SET "subject_user_id" = who."person"
  FROM (
    SELECT pr."id",
           coalesce(
             CASE WHEN author."user_type" = 'agent'
                  THEN author."created_by_user_id" ELSE author."id" END,
             agent."created_by_user_id"
           ) AS "person"
      FROM "proposals" pr
      LEFT JOIN "users" author ON author."id" = pr."created_by"
      LEFT JOIN "users" agent ON agent."id" = pr."agent_user_id"
     WHERE pr."target_type" = 'messaging'
       AND pr."subject_user_id" IS NULL
  ) who
 WHERE p."id" = who."id"
   AND who."person" IS NOT NULL;

-- Whose filer stands for no person: the pod's owner reads and decides it.
UPDATE "proposals" p
   SET "subject_user_id" = owner."id"
  FROM (
    SELECT pm."user_id" AS "id"
      FROM "pod_members" pm
      JOIN "users" u ON u."id" = pm."user_id"
     WHERE pm."pod_role" = 'owner'
       AND pm."removed_at" IS NULL
       AND u."user_type" <> 'agent'
     ORDER BY pm."created_at"
     LIMIT 1
  ) owner
 WHERE p."target_type" = 'messaging'
   AND p."subject_user_id" IS NULL;

DO $$
DECLARE unread integer;
BEGIN
  SELECT count(*) INTO unread FROM "proposals"
   WHERE "target_type" = 'messaging' AND "subject_user_id" IS NULL;
  IF unread > 0 THEN
    RAISE NOTICE '0606: % waiting messages have nobody to read them: the pod has no owner', unread;
  END IF;
END $$;
