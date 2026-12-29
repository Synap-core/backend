-- 0596: a message waiting to go out names its person.
--
-- It is that person's alone (founder decision eff3f76e, 26 Dec 2026), read by
-- `subject_user_id`. Where there is none, this writes the person: who filed it, or
-- whom the agent that filed it belongs to. One whose person is not known stays
-- without, and is read by nobody.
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
