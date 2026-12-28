-- 0587 — retire the GitHub tool row that `materializeConnectorTools` made.
--
-- GitHub is never brokered (finding 63c42dc7): the Control Plane's verified
-- code-host connection serves it. Until this fix the materializer made one
-- pod-wide `nango://github` provider tool for any live Nango GitHub connection
-- (an older sign-in). It sat next to the catalog's own GitHub tool under the
-- same name, so every read by name ("github_pr_list") was refused as
-- 'Tool name "github" is not unique (2 matches)'.
--
-- Removes only the bare stub the materializer made: pod-wide, a plain row (not
-- a way of an anchor), a `nango://github*` credential, NO verbs. A row that
-- carries verbs was installed on purpose and is left alone. A tool delete is
-- the plain `DELETE` the tools router does; the container membership and the
-- per-connection sync state that name the row go with it (neither has a
-- foreign key). The Nango connection itself is not touched.
-- Idempotent: a second run finds nothing.

DELETE FROM "links"
WHERE "link_type" = 'member_of'
  AND "from_type" = 'tool'
  AND "from_id" IN (
    SELECT "id"::text FROM "tools"
    WHERE "workspace_id" IS NULL
      AND "method_of" IS NULL
      AND "credential_ref" LIKE 'nango://github%'
      AND "capabilities" = '[]'::jsonb
  );

DELETE FROM "connection_sync_state"
WHERE "tool_id" IN (
  SELECT "id" FROM "tools"
  WHERE "workspace_id" IS NULL
    AND "method_of" IS NULL
    AND "credential_ref" LIKE 'nango://github%'
    AND "capabilities" = '[]'::jsonb
);

DELETE FROM "tools"
WHERE "workspace_id" IS NULL
  AND "method_of" IS NULL
  AND "credential_ref" LIKE 'nango://github%'
  AND "capabilities" = '[]'::jsonb;
