-- 0503 — several renderer packs per pod (decision d69849d3, plan a12d63d3 §5).
--
-- A pod held ONE host-module set (0436, `renderer_host_modules_one_set`: the
-- unique index on `module` admitted one bundle's modules). A pod now holds a
-- set per pack: the primary key (`bundle_slug`, `module`) already keeps each
-- pack's modules apart, so the one-set index goes.
--
-- Which pack draws what is `renderer_pack_choices`: one row per (scope,
-- person, content type). `content_type` `*` is the DEFAULT pack; any other
-- value is a content type a pack's `defaults` declares (`entity-card`,
-- `entity-detail`, `document`, `views.<type>`, an engine page:
-- `RENDERER_CONTENT_TYPES`). Scope `pod` today; `user` is reserved for a
-- person's own choices (P5) and requires `user_id`. NEVER `renderer_bindings`
-- rows: a binding would beat the desktop's own adapters.
--
-- A removed pack takes its choices with it (ON DELETE CASCADE): what it drew
-- falls back to the default pack, then to the basic look.
--
-- Pod-level table: no owner and no space column, so no access-layer rule.
-- Written only by `services/renderers/renderer-pack-choices.ts` (the
-- `renderers.setChoices` door and the install / removal of a pack).

DROP INDEX IF EXISTS "renderer_host_modules_one_set";

CREATE TABLE IF NOT EXISTS "renderer_pack_choices" (
  "scope"        text        NOT NULL,
  "user_id"      text,
  "content_type" text        NOT NULL,
  "bundle_slug"  text        NOT NULL
    REFERENCES "renderer_bundles"("slug") ON DELETE CASCADE,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "renderer_pack_choices_scope_check"
    CHECK ("scope" IN ('pod', 'user')),
  CONSTRAINT "renderer_pack_choices_user_check"
    CHECK (("scope" = 'user') = ("user_id" IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS "renderer_pack_choices_one"
  ON "renderer_pack_choices" ("scope", (coalesce("user_id", '')), "content_type");

CREATE INDEX IF NOT EXISTS "renderer_pack_choices_bundle_idx"
  ON "renderer_pack_choices" ("bundle_slug");
