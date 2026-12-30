-- 0601: a default team-role row stores only an explicit edit.
--
-- 0597 stored each default row's permissions as a copy of its member role's,
-- and a row counted as edited when that copy differed from the code. The
-- code's defaults grow (a new area), so every untouched row then looked edited
-- and narrowed the people who hold it. Now an owner's or admin's edit is
-- marked (`edited_at`, set by the write door); a row with no mark holds its
-- member role's permissions as the code says today, and its stored copy is
-- not read.
--
-- A default row whose permissions match none of the seeds 0597 has written
-- was edited by a person before this column existed: it is marked, once.
-- 0597's Editor seed exists in two versions (before and after it carried
-- `library.create`): a row equal to either is untouched.
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "edited_at" timestamptz;

UPDATE "grant_roles" AS g
SET "edited_at" = g."updated_at"
WHERE g."system_key" IN ('admin', 'editor', 'viewer', 'member')
  AND g."edited_at" IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM (VALUES
  ('admin', ARRAY['*']::text[]),
  ('editor', ARRAY['entity.*.read','entity.*.create','entity.*.update','document.read','document.create','document.update','view.read','view.create','view.update','relation.read','relation.create','relation.update','project.read','project.create','project.update','session.read','session.create','session.update','proposal.read','channel.read','channel.create','automation.read','automation.create','automation.update','playbook.read','playbook.create','playbook.update','event.read','event.create','agent.read','agent.update','skill.read','skill.create','skill.update','tool.read','tool.create','tool.update','installation.read','preference.read','preference.update','facet.read','facet.create','facet.update','track.read','track.create','track.update','artifact.read','cell.read','library.read','feed.read','link.read','notification.read','inbox.read','command.read','source.read','messaging.read','relation_def.read','renderer.read','role.read','share.read','profile.create','profile.read','profile.update','property_def.create','property_def.read','property_def.update','entity.*.delete']::text[]),
  ('viewer', ARRAY['entity.*.read','document.read','view.read','relation.read','project.read','session.read','proposal.read','channel.read','automation.read','playbook.read','event.read','agent.read','skill.read','tool.read','installation.read','preference.read','facet.read','track.read','artifact.read','cell.read','library.read','feed.read','link.read','notification.read','inbox.read','command.read','source.read','messaging.read','relation_def.read','renderer.read','role.read','share.read','profile.read','property_def.read']::text[]),
  ('member', ARRAY['entity.*.read','document.read','view.read','relation.read','project.read','session.read','proposal.read','channel.read','automation.read','playbook.read','event.read','agent.read','skill.read','tool.read','installation.read','preference.read','facet.read','track.read','artifact.read','cell.read','library.read','feed.read','link.read','notification.read','inbox.read','command.read','source.read','messaging.read','relation_def.read','renderer.read','role.read','share.read','profile.read','property_def.read']::text[]),
  ('editor', ARRAY['entity.*.read','entity.*.create','entity.*.update','document.read','document.create','document.update','view.read','view.create','view.update','relation.read','relation.create','relation.update','project.read','project.create','project.update','session.read','session.create','session.update','proposal.read','channel.read','channel.create','automation.read','automation.create','automation.update','playbook.read','playbook.create','playbook.update','event.read','event.create','agent.read','agent.update','skill.read','skill.create','skill.update','tool.read','tool.create','tool.update','installation.read','preference.read','preference.update','facet.read','facet.create','facet.update','track.read','track.create','track.update','artifact.read','cell.read','library.read','library.create','feed.read','link.read','notification.read','inbox.read','command.read','source.read','messaging.read','relation_def.read','renderer.read','role.read','share.read','profile.create','profile.read','profile.update','property_def.create','property_def.read','property_def.update','entity.*.delete']::text[])
    ) AS seed(key, permissions)
    WHERE seed.key = g."system_key"
      AND g."permissions" @> seed.permissions
      AND g."permissions" <@ seed.permissions
  );
