/**
 * Renderer bundles (0436, decision c91d26dc): a set of frame cells that draw a
 * pod's objects plus the ONE host-module set they run on (React, react-dom,
 * the JSX runtimes, the kit and the tokens CSS, from one build).
 *
 * The cells live in `widget_definitions` (`cell:<slug>:<key>`); these two
 * tables hold what only a bundle has. Written only by `installRendererBundle`
 * (`packages/api/src/services/renderers/`), read by `renderers.status` /
 * `renderers.hostModules` and `GET /api/hub/renderers/host-modules`.
 *
 * Pod-level: no owner and no space column, so no access-layer rule. The
 * modules are public build output (React, the kit); which CELLS a caller sees
 * is decided on `widget_definitions`, through its own grant clause.
 *
 * `defaults` is the host fallback for a host with no built-ins (pod admin),
 * never a `renderer_bindings` row: a binding would beat the desktop's own
 * adapters (`pickEffectiveRenderer`).
 *
 * SEVERAL PACKS per pod (0503, decision d69849d3): each installed bundle (a
 * "pack") keeps its own host-module set, apart by the primary key
 * (`bundle_slug`, `module`); 0436's one-set index is gone. Which pack draws
 * each content type is `renderer_pack_choices` (`*` = the default pack). The
 * modules' foreign key is DEFERRABLE INITIALLY DEFERRED in SQL, so an install
 * writes them first and the bundle row last, in one transaction (Drizzle does
 * not model the deferral; the migration is the source).
 */

import {
  pgTable,
  text,
  jsonb,
  integer,
  boolean,
  timestamp,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";

/** Which cell a host with no built-in draws, by bundle cell key. */
export interface RendererBundleDefaultsRow {
  "entity-card"?: string;
  "entity-detail"?: string;
  views?: Record<string, string>;
  /** The cell that draws a text document (frame contract v6). */
  document?: string;
  /** The cell slides are edited in (frame contract 66). */
  slides?: string;
  /** The cell a made page is edited in (frame contract 68). */
  page?: string;
}

export const rendererBundles = pgTable("renderer_bundles", {
  slug: text("slug").primaryKey(),
  version: text("version").notNull(),
  /** sha256 over the host-module set (`rendererSetSha256`). */
  setSha256: text("set_sha256").notNull(),
  /**
   * 0449: the full digest of the installed definition
   * (`officialContentHash("renderer-bundle", definition)`); null on a bundle
   * installed before 0449.
   */
  contentHash: text("content_hash"),
  reactVersion: text("react_version").notNull(),
  kitExports: jsonb("kit_exports").$type<string[]>().notNull().default([]),
  defaults: jsonb("defaults")
    .$type<RendererBundleDefaultsRow>()
    .notNull()
    .default({}),
  /**
   * 0524: `public` when the installed definition is a bundle's PUBLIC PART
   * (`part: "public"`, Apache-2.0, read by any pod with no plan), null for a
   * full bundle. Written by the install from the definition.
   */
  part: text("part"),
  /** The catalog source it came from (`synap`). */
  source: text("source").notNull(),
  installedBy: text("installed_by").notNull(),
  installedAt: timestamp("installed_at", { mode: "date", withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const rendererHostModules = pgTable(
  "renderer_host_modules",
  {
    bundleSlug: text("bundle_slug").notNull(),
    /** `react` | `reactDom` | `reactDomClient` | `jsxRuntime` | `jsxDevRuntime` | `kit` | `tokensCss`, or a kit layer `kit:<layer>` (contract v6). */
    module: text("module").notNull(),
    source: text("source").notNull(),
    /** sha256 (hex) of the UTF-8 source, recomputed by the pod. */
    sha256: text("sha256").notNull(),
    byteLength: integer("byte_length").notNull(),
  },
  (table) => [primaryKey({ columns: [table.bundleSlug, table.module] })]
);

/**
 * 0503: which pack draws what (decision d69849d3). One row per (scope,
 * person, content type): `contentType` `*` is the DEFAULT pack, any other
 * value a `RENDERER_CONTENT_TYPES` entry the pack's `defaults` declares.
 * Scope `pod` today; `user` (with `userId`) is reserved for a person's own
 * choices. A removed pack takes its rows with it (ON DELETE CASCADE). The
 * unique key is an expression (`coalesce(user_id, '')`), so it lives in the
 * migration only. Written only by `services/renderers/renderer-pack-choices.ts`.
 * Never `renderer_bindings` rows: a binding would beat the desktop's adapters.
 */
export const rendererPackChoices = pgTable(
  "renderer_pack_choices",
  {
    /** `pod` | `user` (CHECK in SQL). */
    scope: text("scope").notNull(),
    userId: text("user_id"),
    contentType: text("content_type").notNull(),
    bundleSlug: text("bundle_slug")
      .notNull()
      .references(() => rendererBundles.slug, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("renderer_pack_choices_bundle_idx").on(table.bundleSlug)]
);

/**
 * 0449: the definitions this pod installed, the current one and N-1, each
 * with the digest recorded at its install. Undo re-installs N-1 from here
 * after re-checking that digest. Written only by `installRendererBundle`,
 * which keeps at most two rows per slug.
 */
export const rendererBundleVersions = pgTable(
  "renderer_bundle_versions",
  {
    slug: text("slug").notNull(),
    version: text("version").notNull(),
    contentHash: text("content_hash").notNull(),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    installedAt: timestamp("installed_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.slug, table.version] })]
);

/**
 * 0449: what the 10-minute after-sync pass learned about a bundle's updates
 * (`services/renderers/renderer-bundle-updates.ts`), one row per slug, which
 * exists before any install (a refusal shows on a pod with no bundle).
 */
export const rendererBundleUpdates = pgTable("renderer_bundle_updates", {
  slug: text("slug").primaryKey(),
  latestVersion: text("latest_version"),
  latestPublishedAt: timestamp("latest_published_at", {
    mode: "date",
    withTimezone: true,
  }),
  checkedAt: timestamp("checked_at", { mode: "date", withTimezone: true }),
  installedRetired: boolean("installed_retired").notNull().default(false),
  refusalCode: text("refusal_code"),
  refusalMessage: text("refusal_message"),
  refusedAt: timestamp("refused_at", { mode: "date", withTimezone: true }),
  holdVersion: text("hold_version"),
  /** RENDERER_BUNDLE_HOLD_REASONS. */
  holdReason: text("hold_reason"),
  holdDetail: text("hold_detail"),
  heldAt: timestamp("held_at", { mode: "date", withTimezone: true }),
  /** RENDERER_BUNDLE_WAIT_REASONS. */
  waitReason: text("wait_reason"),
  applyAfter: timestamp("apply_after", { mode: "date", withTimezone: true }),
  /**
   * The OLDEST version newer than the installed one that the pod has waited
   * on (not held), and its publish date: the soak counts from it, so a stream
   * of new versions never restarts it (0481). Null when nothing waits.
   */
  waitingSinceVersion: text("waiting_since_version"),
  waitingSincePublishedAt: timestamp("waiting_since_published_at", {
    mode: "date",
    withTimezone: true,
  }),
  /**
   * The newest version's release notes as the control plane's metadata read
   * sent them (`[{ date, summary }]`, newest first); null when it sent none
   * (0493).
   */
  latestChanges:
    jsonb("latest_changes").$type<Array<{ date: string; summary: string }>>(),
  pausedAt: timestamp("paused_at", { mode: "date", withTimezone: true }),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
    .defaultNow()
    .notNull(),
});

export type RendererBundleRow = typeof rendererBundles.$inferSelect;
export type RendererHostModuleRow = typeof rendererHostModules.$inferSelect;
export type RendererPackChoiceRow = typeof rendererPackChoices.$inferSelect;
export type RendererBundleUpdatesRow =
  typeof rendererBundleUpdates.$inferSelect;
