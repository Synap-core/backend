/**
 * Personalities (0469): a stored way Synap AI works, worn on a chat turn.
 *
 * Design 880e6ec7 §3-4, founder decisions of 30 Nov 2026 (decision 5c657b30):
 * a personality is NOT an agent (agents are `users` rows) and NOT a skill
 * (skills are ambient; a personality is CHOSEN). It carries:
 *   - instructions the turn's prompt wears;
 *   - skills it loads, by slug (references `skills`, never a copy);
 *   - context it reads first (spaces, documents, entities, by id);
 *   - a tool EMPHASIS: a preference only, NEVER a grant (no tool is added or
 *     enabled by it);
 *   - an optional model-TIER hint, never a pinned model or provider.
 *
 * Two scopes: `pod` (every person on the pod sees it; the four seeded lenses
 * are pod-wide system rows) and `person` (its owner's only, `owner_user_id`).
 * A slug is unique per scope: once pod-wide, once per owner. A person's own
 * slug wins over a pod-wide one of the same slug when a turn resolves it.
 *
 * Marketplace publishing (catalog kind `personality`) is a later slice: a row
 * a package installs will say so in `origin` ('package'), its slug and fields
 * already the catalog's shape.
 */

import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const PERSONALITY_SCOPES = ["pod", "person"] as const;
export type PersonalityScope = (typeof PERSONALITY_SCOPES)[number];

/** Where a row came from: seeded by the pod, written by a person, a package. */
export const PERSONALITY_ORIGINS = ["system", "person", "package"] as const;
export type PersonalityOrigin = (typeof PERSONALITY_ORIGINS)[number];

/** The model-tier HINT a personality may carry (the IS's tiers). */
export const PERSONALITY_MODEL_TIERS = [
  "free",
  "balanced",
  "advanced",
  "complex",
] as const;
export type PersonalityModelTier = (typeof PERSONALITY_MODEL_TIERS)[number];

/** The kinds of context a personality reads first. */
export const PERSONALITY_CONTEXT_KINDS = [
  "space",
  "document",
  "entity",
] as const;
export type PersonalityContextKind = (typeof PERSONALITY_CONTEXT_KINDS)[number];

export interface PersonalityContextRef {
  kind: PersonalityContextKind;
  id: string;
}

export const personalities = pgTable(
  "personalities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Stable handle, `^[a-z0-9][a-z0-9-]*$`, unique per scope. */
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    /** One short generic word for the picker's icon, or none. */
    icon: text("icon"),
    /** One line the picker shows under the name. */
    description: text("description"),
    /** What the turn's prompt wears (a prompt surface: governed writes). */
    instructions: text("instructions").notNull().default(""),
    /** Skill slugs the turn loads (references `skills`). */
    skills: text("skills").array().notNull().default([]),
    /** Context the turn reads first. */
    contextRefs: jsonb("context_refs")
      .$type<PersonalityContextRef[]>()
      .notNull()
      .default([]),
    /** Tools the turn prefers when they fit. NEVER a grant. */
    toolEmphasis: text("tool_emphasis").array().notNull().default([]),
    /** A model-tier hint; null = none. Never a model or a provider. */
    modelTier: text("model_tier").$type<PersonalityModelTier>(),
    scope: text("scope").$type<PersonalityScope>().notNull().default("person"),
    /** The owner of a `person` row; null on a `pod` row. */
    ownerUserId: text("owner_user_id"),
    origin: text("origin")
      .$type<PersonalityOrigin>()
      .notNull()
      .default("person"),
    /** Who wrote it last; null on a seeded row. */
    updatedByUserId: text("updated_by_user_id"),
    /** Archived rows are never worn and never listed; the slug stays taken. */
    archivedAt: timestamp("archived_at", { mode: "date", withTimezone: true }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    podSlugUnique: uniqueIndex("personalities_pod_slug_uidx")
      .on(t.slug)
      .where(sql`${t.scope} = 'pod'`),
    personSlugUnique: uniqueIndex("personalities_person_slug_uidx")
      .on(t.ownerUserId, t.slug)
      .where(sql`${t.scope} = 'person'`),
    ownerIdx: index("personalities_owner_idx").on(t.ownerUserId),
  })
);

export type PersonalityRow = typeof personalities.$inferSelect;
export type NewPersonalityRow = typeof personalities.$inferInsert;
