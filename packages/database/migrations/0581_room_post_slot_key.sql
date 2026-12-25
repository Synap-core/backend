-- 0581: a room ask card carries its slot's key.
--
-- A question post names its slot by `metadata.roomPost.slotLabel`, and a label
-- can be renamed. From now on the post doors also stamp `roomPost.slotKey`.
-- This stamps the cards already written, in a session's room
-- (`focus_sessions.channel_id`), when EXACTLY ONE of that room's slots matches
-- the label (trimmed, case-folded) and it has a key. Anything else keeps
-- matching by label. `computeMessageHash` covers (id, content) only.
--
-- Idempotent: a card that has a `slotKey` is left alone.

UPDATE "messages" AS m
SET "metadata" = jsonb_set(
  m."metadata",
  '{roomPost,slotKey}',
  to_jsonb(found."key"),
  true
)
FROM (
  SELECT c."id", min(slot->>'key') AS "key"
  FROM "messages" AS c
  JOIN "focus_sessions" AS fs ON fs."channel_id" = c."channel_id"
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(fs."expected_outputs") = 'array'
         THEN fs."expected_outputs" ELSE '[]'::jsonb END
  ) AS slot
  WHERE (c."metadata"->'roomPost') ? 'slotLabel'
    AND NOT ((c."metadata"->'roomPost') ? 'slotKey')
    AND lower(btrim(slot->>'label')) =
        lower(btrim(c."metadata"->'roomPost'->>'slotLabel'))
  GROUP BY c."id"
  HAVING count(*) = 1 AND min(slot->>'key') <> ''
) AS found
WHERE m."id" = found."id";
