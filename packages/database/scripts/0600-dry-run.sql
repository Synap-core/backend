-- 0600 DRY RUN: READ ONLY. How many stored files of private conversations
-- migration 0600 would take out of their space on THIS pod, before it updates:
--
--   BEGIN TRANSACTION READ ONLY;
--   \i packages/database/scripts/0600-dry-run.sql
--   ROLLBACK;
--
-- One result set: (section, item, n).
--   1-total      every file it would move
--   2-owner      by the person who keeps it, and who is told once
--   3-space      by the space it is kept in
--   4-provider   by where it came from ('older' = saved before that was noted)
--   5-events     their events that name the space
--   6-unlinked   NOT moved: files whose conversation is gone from the pod and
--                whose provider is not on the list, by provider: to look at
-- A file filed on purpose into the space it was saved for cannot be told apart:
-- it is in these numbers. No file's name is shown.
-- The selection is the migration's own, word for word (pinned by the test).

WITH f AS (
    -- <files of private conversations>
    SELECT e."id" AS file_id, e."user_id" AS owner_id, e."document_id" AS document_id,
           e."home_workspace_id" AS home_id, d."workspace_id" AS document_space_id,
           e."properties" ->> 'sourceProvider' AS provider
      FROM "entities" e
      JOIN "documents" d ON d."id" = e."document_id"
     WHERE e."type" = 'file'
       AND e."workspace_id" IS NULL
       -- Still where it was saved: another home is somebody's act.
       AND (e."home_workspace_id" IS NOT NULL OR d."workspace_id" IS NOT NULL)
       AND (e."home_workspace_id" IS NULL OR e."home_workspace_id" = d."workspace_id")
       AND (
         EXISTS (
           SELECT 1
             FROM "channel_context_items" i
             JOIN "channels" c ON c."id" = i."channel_id"
             LEFT JOIN "messages" m ON m."id" = i."source_message_id"
            WHERE i."object_id" = e."id"
              AND i."object_type" = 'entity'
              AND i."relationship_type" = 'referenced'
              -- A conversation that keeps to whoever has it.
              AND c."channel_type" = 'external'
              AND c."external_source" IS DISTINCT FROM 'fireflies'
              AND NOT (
                c."external_source" IS NOT DISTINCT FROM 'discord'
                AND (c."metadata" -> 'external' ->> 'guildId') IS NOT NULL
                AND (c."metadata" -> 'external' ->> 'kind') IS DISTINCT FROM 'dm'
              )
              AND (
                -- Saved by a connector: the file says so.
                ((e."properties" ->> 'sourceProvider') IS NOT NULL
                  AND (e."properties" ->> 'sourceVerb') IS NULL)
                -- Or older than the ledger: its message names it or, when that
                -- was deleted, it was saved and linked in one go.
                OR ((d."metadata" #>> '{heldMedia,sha256}') IS NULL
                  AND (
                    m."metadata" -> 'attachments'
                      @> jsonb_build_array(jsonb_build_object('entityId', e."id"::text))
                    OR (m."id" IS NULL
                      AND i."created_at" <= e."created_at" + interval '1 minute')
                  ))
              )
         )
         -- Its conversation was unlinked from the pod, and the link with it. Only
         -- of a provider that brings private conversations alone: not 'discord'
         -- (a server room or a direct message, nobody can tell), nor 'fal.ai'
         -- (generated pictures brought in later, no conversation).
         OR ((e."properties" ->> 'sourceProvider') IN (
             'gmail', 'google', 'google-mail', 'outlook', 'microsoft', 'imap', 'mailgun',
             'proton', 'stalwart', 'telegram', 'linkedin', 'whatsapp', 'instagram',
             'messenger', 'twitter', 'signal', 'sms')
           AND (e."properties" ->> 'sourceVerb') IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM "channel_context_items" i
              WHERE i."object_id" = e."id" AND i."object_type" = 'entity'
                AND i."relationship_type" = 'referenced'
           ))
       )
       -- In a room of the space too: it is read there.
       AND NOT EXISTS (
         SELECT 1
           FROM "channel_context_items" other
           JOIN "channels" room ON room."id" = other."channel_id"
          WHERE other."object_id" = e."id"
            AND other."object_type" = 'entity'
            AND (
              room."channel_type" IN ('group', 'agent_collab')
              OR (room."channel_type" = 'external'
                AND room."external_source" = 'discord'
                AND (room."metadata" -> 'external' ->> 'guildId') IS NOT NULL
                AND (room."metadata" -> 'external' ->> 'kind') IS DISTINCT FROM 'dm')
            )
       )
    -- </files of private conversations>
)
SELECT '1-total' AS section, 'files' AS item, count(*) AS n FROM f
UNION ALL
SELECT '2-owner', coalesce(u."name", f.owner_id), count(*)
  FROM f LEFT JOIN "users" u ON u."id" = f.owner_id GROUP BY 2
UNION ALL
SELECT '3-space', coalesce(w."name", 'a space that is gone'), count(*)
  FROM f LEFT JOIN "workspaces" w ON w."id" = coalesce(f.home_id, f.document_space_id) GROUP BY 2
UNION ALL
SELECT '4-provider', coalesce(f.provider, 'older'), count(*) FROM f GROUP BY 2
UNION ALL
SELECT '5-events', 'events', count(*)
  FROM "events" v
 WHERE v."subject_type" = 'entity'
   AND v."subject_id" IN (SELECT f.file_id::text FROM f)
   AND coalesce(v."workspace_id", v."data" ->> 'workspaceId') IS NOT NULL
UNION ALL
SELECT '6-unlinked', e."properties" ->> 'sourceProvider', count(*)
  FROM "entities" e
  JOIN "documents" d ON d."id" = e."document_id"
 WHERE e."type" = 'file'
   AND e."workspace_id" IS NULL
   -- Still where it was saved: one somebody placed is no question.
   AND e."home_workspace_id" = d."workspace_id"
   AND (e."properties" ->> 'sourceProvider') IS NOT NULL
   AND (e."properties" ->> 'sourceVerb') IS NULL
   AND e."id" NOT IN (SELECT f.file_id FROM f)
   AND NOT EXISTS (
     SELECT 1 FROM "channel_context_items" i
      WHERE i."object_id" = e."id" AND i."object_type" = 'entity'
        AND i."relationship_type" = 'referenced'
   )
 GROUP BY 2
ORDER BY 1, 3 DESC, 2;
