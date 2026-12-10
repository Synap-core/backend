-- 0493 — renderer bundle updates: the newest version's release notes.
--
-- A renderer bundle version carries its release notes in its definition
-- (`changes`: a date and one or two plain sentences each, newest first). The
-- installed version's notes are read from the definition the pod keeps
-- (`renderer_bundle_versions.definition`); the NEWEST version is known only
-- from the control plane's metadata read (`?meta=1`, no definition), so the
-- update pass keeps the notes that read sends here, for pod admin's "What's
-- new" before the update applies.
--
--   latest_changes — the newest version's notes as the metadata read sent
--     them (a JSON list of { date, summary }); null when it sent none.
--
-- Pod-level table: no owner, no space.

ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "latest_changes" jsonb;
