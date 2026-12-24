/**
 * Access refusals and access requests — a refusal becomes ONE request that
 * widens the holder's EXISTING key (Access in pod admin P3, design 8a6437cb
 * §5, founder decision 3 of 29 Nov 2026). Migration 0465.
 *
 * `access_refusals`: what a key was refused, deduplicated per key and
 * permission set: the missing grant-grammar permissions (`agent.read`), the
 * door or tool that refused (`synap_list_agents`, `write`), how many times,
 * first and last seen. Written best-effort at the refusal points
 * (`services/access-requests/refusals.ts`), rate-limited, never failing the
 * request it records. Read as "Refused lately" and as a request's evidence.
 *
 * `access_requests`: at most ONE open request per key (a partial unique
 * index), filed automatically from a refusal or explicitly by the agent
 * (`synap_request_access`), merged as new permissions arrive. Its owner or a
 * pod admin allows it (the key's grants widen in place, `access.change`) or
 * dismisses it ("Not now").
 */

import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { apiKeys } from "./api-keys.js";

export const accessRefusals = pgTable(
  "access_refusals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The refused key. */
    apiKeyId: uuid("api_key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    /** The key's principal (an agent, a computer, a person) when refused. */
    userId: text("user_id").notNull(),
    /** The missing permissions, canonical and sorted. */
    permissions: text("permissions").array().notNull(),
    /** `permissions` joined: the dedupe key per (key, set). */
    permissionsKey: text("permissions_key").notNull(),
    /** The door or tool that refused, the latest one. */
    door: text("door").notNull(),
    count: integer("count").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", {
      mode: "date",
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp("last_seen_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    /**
     * The session the latest refusal of this set was made in (0484), so a
     * run reads only its own refusals; null outside a session.
     */
    lastSessionId: uuid("last_session_id"),
  },
  (t) => ({
    keySetUnique: uniqueIndex("access_refusals_key_set_uidx").on(
      t.apiKeyId,
      t.permissionsKey
    ),
    userSeenIdx: index("access_refusals_user_seen_idx").on(
      t.userId,
      t.lastSeenAt
    ),
  })
);

export const ACCESS_REQUEST_STATUSES = [
  "open",
  "allowed",
  "dismissed",
] as const;
export type AccessRequestStatus = (typeof ACCESS_REQUEST_STATUSES)[number];

/** Who filed it: a refusal the pod recorded, or the agent asking. */
export type AccessRequestFiledBy = "refusal" | "agent";

export const accessRequests = pgTable(
  "access_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The EXISTING key it widens. */
    apiKeyId: uuid("api_key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    /** The key's principal when filed. */
    userId: text("user_id").notNull(),
    /** The permissions asked for, canonical and sorted (merged as refusals arrive). */
    permissions: text("permissions")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The agent's own words, when it filed it (content, never translated). */
    reason: text("reason"),
    filedBy: text("filed_by")
      .$type<AccessRequestFiledBy>()
      .notNull()
      .default("refusal"),
    status: text("status")
      .$type<AccessRequestStatus>()
      .notNull()
      .default("open"),
    decidedByUserId: text("decided_by_user_id"),
    decidedAt: timestamp("decided_at", { mode: "date", withTimezone: true }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // At most ONE open request per key: a new refusal merges into it.
    openKeyUnique: uniqueIndex("access_requests_open_key_uidx")
      .on(t.apiKeyId)
      .where(sql`${t.status} = 'open'`),
    statusIdx: index("access_requests_status_idx").on(t.status, t.updatedAt),
  })
);

export type AccessRequestRow = typeof accessRequests.$inferSelect;
export type AccessRefusalRow = typeof accessRefusals.$inferSelect;
