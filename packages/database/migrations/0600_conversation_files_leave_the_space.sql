-- 0600: the files that arrived in a conversation with somebody outside belong
-- to the conversation and its owner (founder decision eff3f76e, 26 Dec 2026).
-- `hold-external-media.ts` saves them with no home space; this brings the stored
-- ones to the same rule.
--
-- NOTHING IS DELETED: the file, its bytes and its link to the message stay, and
-- its owner still reads it. WHAT IT LOST IS WRITTEN ON IT
-- (`system_data.leftSpace`: its home, its document's space, when), so it can be
-- put back by giving it that home again. Its owner is told once, with the number.
--
-- LEFT AS THEY ARE, because somebody placed them:
--   - a file moved into a space, or given another home than the one it was
--     saved with (its document still names that one);
--   - a file the person or an agent had stored already, met again in a message
--     (it carries the ledger's stamp and no provider);
--   - a file that is also in a room of the space.
-- NOT TOLD APART, and moved with the others: a file somebody filed on purpose into the very
-- space it was saved for (that act left no trace). A project it was filed into,
-- or a role it wears, still shows it there. `scripts/0600-dry-run.sql` counts
-- them on a pod before it updates; the selection there is this one, word for
-- word (pinned by the test).
--
-- Which channels keep to whoever has them is the default of
-- `outside-conversations.ts` as of today, for the channels that carry files.
--
-- The file's own events follow it: they are the owner's. Best effort, as in 0223: a compressed chunk may refuse the update,
-- and the NOTICE counts what stays.
--
-- Idempotent: a file it changed has neither home nor document space left, and
-- one put back has a home its document no longer names.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  file_ids text[];
  stayed bigint;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS conversation_files_0600 (
    file_id uuid, owner_id text, document_id uuid, home_id uuid,
    document_space_id uuid, provider text
  ) ON COMMIT DROP;
  TRUNCATE conversation_files_0600;
  INSERT INTO conversation_files_0600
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
  ;
  SELECT array_agg(file_id::text) INTO file_ids FROM conversation_files_0600;
  IF file_ids IS NULL THEN
    RETURN;
  END IF;

  UPDATE "entities" e
     SET "home_workspace_id" = NULL,
         "system_data" = coalesce(e."system_data", '{}'::jsonb) || jsonb_build_object(
           'leftSpace', jsonb_build_object(
             'by', '0600',
             'home', f.home_id,
             'documentSpace', f.document_space_id,
             'at', now()
           ))
    FROM conversation_files_0600 f
   WHERE e."id" = f.file_id;

  UPDATE "documents" d
     SET "workspace_id" = NULL
    FROM conversation_files_0600 f
   WHERE d."id" = f.document_id
     AND d."workspace_id" IS NOT NULL;

  -- Every owner is told, one who is alone in the space too: the files leave its
  -- lists for them as well. It says only what a pod can do on this version.
  -- A file an agent saved tells the person the agent works for (the pod's
  -- owner when it works for nobody): an agent reads no notice.
  INSERT INTO "notifications"
    ("id", "user_id", "type", "category", "priority", "title", "body", "icon", "source_type", "group_key", "status", "actions", "created_at")
  SELECT gen_random_uuid(), f.owner_id, 'system.conversation_files_closed', 'system', 'normal',
         'Files from your conversations have left their spaces',
         count(*) || CASE WHEN count(*) = 1
           THEN ' file that came with a private conversation has left its space: the space no longer shows it to anybody.'
           ELSE ' files that came with private conversations have left their spaces: the spaces no longer show them to anybody.' END
         || ' Nothing was deleted and you still have it all. If you want one back in its space, or all of a conversation, ask your AI to put them back.',
         'lock', 'system', 'conversation-files-closed', 'unread', '[]'::jsonb, now()
    FROM (
      SELECT CASE WHEN u."user_type" = 'agent'
                  THEN coalesce(u."created_by_user_id", (
                    SELECT pm."user_id" FROM "pod_members" pm
                      JOIN "users" pu ON pu."id" = pm."user_id"
                     WHERE pm."pod_role" = 'owner' AND pm."removed_at" IS NULL
                       AND pu."user_type" <> 'agent'
                     ORDER BY pm."created_at" LIMIT 1))
                  ELSE c."owner_id" END AS owner_id
        FROM conversation_files_0600 c
        LEFT JOIN "users" u ON u."id" = c."owner_id"
    ) f
   WHERE f.owner_id IS NOT NULL
   GROUP BY f.owner_id
  HAVING NOT EXISTS (
    SELECT 1 FROM "notifications" n
     WHERE n."user_id" = f.owner_id AND n."group_key" = 'conversation-files-closed'
  );

  BEGIN
    UPDATE "events"
       SET "workspace_id" = NULL,
           "data" = "data" - 'workspaceId'
     WHERE "subject_type" = 'entity'
       AND "subject_id" = ANY (file_ids)
       AND ("workspace_id" IS NOT NULL OR "data" ? 'workspaceId');
  EXCEPTION WHEN others THEN
    RAISE NOTICE '0600: the events were refused (non-fatal): %', SQLERRM;
  END;

  SELECT count(*) INTO stayed FROM "events"
   WHERE "subject_type" = 'entity'
     AND "subject_id" = ANY (file_ids)
     AND coalesce("workspace_id", "data" ->> 'workspaceId') IS NOT NULL;
  RAISE NOTICE '0600: % files left their space; % of their events still name it',
    array_length(file_ids, 1), stayed;
END $$;
