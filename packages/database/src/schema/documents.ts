/**
 * Documents Schema
 * For collaborative document editing with AI
 */

import {
  pgTable,
  text,
  timestamp,
  integer,
  jsonb,
  boolean,
  index,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { getTableColumns, sql, type SQL } from "drizzle-orm";
import type { ProvenanceKind } from "./provenance.js";
import type { LensScope } from "@synap-core/types/lens";
import type { DocumentVersionKind } from "@synap-core/types/documents";

/**
 * Documents table
 * Stores metadata about uploaded documents
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    // Context
    userId: text("user_id").notNull(),
    // Nullable for pod-wide documents (workspace is optional).
    workspaceId: uuid("workspace_id"),
    // Projects: Use relations table (if document is linked to entity) or remove projectIds

    // Document metadata
    title: text("title").notNull(),
    type: text("type").notNull(), // 'text' | 'markdown' | 'code' | 'pdf' | 'docx'
    language: text("language"), // For code files: 'typescript', 'python', etc.

    // Storage
    // All documents use MinIO storage (unified approach)
    // Current content is in storage, versions are snapshots in document_versions
    storageUrl: text("storage_url"), // MinIO/R2 URL
    storageKey: text("storage_key"), // Storage path
    size: integer("size").notNull().default(0), // Bytes (default 0 for whiteboards)
    mimeType: text("mime_type"),

    // Versioning
    currentVersion: integer("current_version").notNull().default(1),
    lastSavedVersion: integer("last_saved_version").notNull().default(0), // Last immutable snapshot

    // Working State (Yjs Persistence)
    // Stores the periodic binary dump of the Yjs doc for the *current working version*
    workingState: text("working_state"),
    workingStateUpdatedAt: timestamp("working_state_updated_at", {
      withTimezone: true,
    }),

    // Content revision (W4a, migration 0275). Bumped by EVERY content write —
    // only inside `claimDocumentRevision` (utils/claim-document-revision.ts),
    // the one content-write door. It is the optimistic-concurrency signal
    // ("did the content change since I read it?"); `currentVersion` stays the
    // last CHECKPOINT (the history rail).
    contentRevision: integer("content_revision").notNull().default(1),
    // The `contentRevision` the Yjs cache in `workingState` is KNOWN to equal.
    // A room trusts `workingState` only when this matches `contentRevision`;
    // NULL = no trustworthy cache.
    workingStateRevision: integer("working_state_revision"),

    // Metadata
    metadata: jsonb("metadata"), // Custom metadata

    /**
     * What a person edits when the body is only its printed result: a deck or
     * a page (`@synap-core/markdown-core/slides`, `/page-layout`). NULL = the body is all there
     * is. Written with the body, in the same claim, by
     * `claimDocumentRevision` alone. It holds what the page does not print
     * (notes), so no document read answers it: only the deck's own door does.
     */
    structure: jsonb("structure").$type<Record<string, unknown>>(),

    /**
     * What a made page remembers it shows (0618): which paragraph of its
     * document each text holds, by lasting name, and the document versions the
     * words come from. No text. Written with the body by
     * `claimDocumentRevision` alone, and never in a read's answer: it is the
     * pod's own, like `structure` (tripwire `page-follows-stays-home`).
     */
    follows: jsonb("follows").$type<Record<string, unknown>>(),

    /**
     * The `LensScope` a living document reads through (0387; plan 678c56c4
     * contract 3): pod, workspace (+ projectId), project, track or session.
     * Hosts stamp it on every embedded cell's lens; a cell never takes scope
     * as a prop. Written only through `readLensScope` + the read floor
     * (`api/services/documents/document-scope.ts`). NULL = the document's
     * workspace, else the pod (the behaviour before 0387).
     */
    scope: jsonb("scope").$type<LensScope>(),
    /**
     * The automation bound to refresh this document (0387; decision D4). Its
     * run sessions may rewrite the document's EXISTING owner="ai" sections
     * under the stored `document.refresher_section_update` rule; every other
     * write is governed as before. FK → automations, ON DELETE SET NULL.
     */
    refreshAutomationId: uuid("refresh_automation_id"),
    /**
     * The document's current RELEASE (0533; versions plan b24e4f1a): the
     * `document_versions` ROW id it names, never a version number (numbers
     * repeat). NULL = never released. No FK on purpose: a peer receives the
     * document before its version rows. A trigger refuses a row of another
     * document; a reader joins on (id, document_id, kind = 'release') and
     * treats a miss as "no release here yet".
     */
    releasedVersionId: uuid("released_version_id"),

    // Provenance (Wave B3) — who/what authored this row. FKs + indexes in
    // migration 0107.
    createdByKind: text("created_by_kind").$type<ProvenanceKind>(),
    createdByUserId: text("created_by_user_id"),
    agentUserId: text("agent_user_id"),
    sourceProposalId: uuid("source_proposal_id"),
    correlationId: uuid("correlation_id"),

    // Timestamps
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => ({
    userIdIdx: index("documents_user_id_idx").on(table.userId),
    typeIdx: index("documents_type_idx").on(table.type),
    // One row per presigned-upload object (0300): a concurrent second finalize
    // of the same key 23505s instead of double-backing one object.
    uploadStorageKeyUnique: uniqueIndex("documents_upload_storage_key_unique")
      .on(table.storageKey)
      .where(sql`storage_key LIKE 'files/%/uploads/%'`),
    // The Library read model (0328): every staged item, newest first,
    // keyset-paged on (created_at, id).
    libraryItemsIdx: index("documents_library_items_idx")
      .on(table.userId, table.createdAt.desc(), table.id)
      .where(sql`deleted_at IS NULL AND metadata ? 'importItem'`),
  })
);

/**
 * Who authored a document version.
 *
 * THREE values, not two. `user` is a human's own save; `system` is the pod
 * writing on nobody's behalf (Yjs autosave, session-close snapshot); `ai` is an
 * agent's draft that a human then accepted. The third value is what makes the
 * accepted-AI-edit checkpoint honest: without it an agent's text lands stamped
 * as the reviewing human's own writing.
 *
 * The literal set is `ai`, not `agent`, because the product's ONE declared
 * union for this field already reads `"user" | "ai" | "system"`
 * (`synap-app/packages/web/src/markdown-engine/.../types/advanced-editor.ts`) and
 * its only discriminating reader tests `version.author === 'ai'`. A second
 * literal for the same concept is the drift this codebase keeps paying for.
 */
export const DOCUMENT_VERSION_AUTHORS = ["user", "system", "ai"] as const;
export type DocumentVersionAuthor = (typeof DOCUMENT_VERSION_AUTHORS)[number];

/**
 * Document versions table
 * Stores each immutable version of the document for history.
 *
 * Canonical content for new versions lives in storageKey/storageUrl, mirroring
 * documents.storageKey for the current version. `content` remains as a
 * backwards-compatible legacy/preview field for rows created before stored
 * version snapshots existed.
 */
export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),

    // Version info
    version: integer("version").notNull(),
    content: text("content").notNull(), // Legacy/preview content; prefer storageKey when present.

    /** `documents.structure` as it stood with this body. */
    structure: jsonb("structure").$type<Record<string, unknown>>(),
    /** `documents.follows` as it stood with this body, when it was true of it. */
    follows: jsonb("follows").$type<Record<string, unknown>>(),

    // Immutable version storage
    storageUrl: text("storage_url"),
    storageKey: text("storage_key"),
    size: integer("size").notNull().default(0),
    mimeType: text("mime_type"),
    checksum: text("checksum"),

    // Author tracking. The declared set is DOCUMENT_VERSION_AUTHORS below —
    // 'ai' exists because an accepted AI edit is drafted by an agent and
    // accepted by a human, and a version that stamps only the accepting human
    // erases the agent from the provenance rail.
    author: text("author").notNull().$type<DocumentVersionAuthor>(),
    authorId: text("author_id").notNull(), // Agent or user id that AUTHORED this version
    message: text("message"), // Optional commit message (for UI display in version history)

    // Release (0533; versions plan b24e4f1a). A release MARKS this row; it
    // never adds one. NULL or 'draft' = a draft (every row before 0533). A
    // release carries its number (unique per document), who promoted it and
    // when; a CHECK refuses a half-release, and a trigger freezes a released
    // row and refuses its delete while its document exists.
    kind: text("kind").$type<DocumentVersionKind>(),
    releaseNumber: integer("release_number"),
    label: text("label"),
    releasedBy: text("released_by"),
    releasedAt: timestamp("released_at", { withTimezone: true }),

    // Timestamps
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    documentIdIdx: index("document_versions_document_id_idx").on(
      table.documentId
    ),
    versionIdx: index("document_versions_version_idx").on(
      table.documentId,
      table.version
    ),
    storageKeyIdx: index("document_versions_storage_key_idx").on(
      table.storageKey
    ),
    // One release number per document (0533); drafts (NULL) repeat.
    releaseNumberUnique: uniqueIndex("document_versions_release_number_uidx")
      .on(table.documentId, table.releaseNumber)
      .where(sql`release_number IS NOT NULL`),
  })
);

/**
 * Document sessions table
 * Tracks active editing sessions with AI collaboration
 */
export const documentSessions = pgTable(
  "document_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),

    // Chat integration
    channelId: uuid("channel_id").notNull(), // Dedicated channel for this document

    // Session state
    isActive: boolean("is_active").notNull().default(true),
    activeCollaborators: jsonb("active_collaborators"), // Array of {type, id, cursor}

    // Timestamps
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => ({
    documentIdIdx: index("document_sessions_document_id_idx").on(
      table.documentId
    ),
    userIdIdx: index("document_sessions_user_id_idx").on(table.userId),
    activeIdx: index("document_sessions_active_idx").on(table.isActive),
  })
);

// Type exports
import { createInsertSchema, createSelectSchema } from "drizzle-zod";

// Documents
export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;

/**
 * A document row without `workingState`: the live Y.Doc of the document's
 * room as base64 text, rewritten every 10 s by the realtime server and often
 * larger than the document. Only the realtime room (load and persist) reads
 * it; every other read of `documents` leaves it out at the query. And without
 * `structure`, which holds what the page does not print (a deck's notes).
 */
export type DocumentRead = Omit<
  Document,
  "workingState" | "structure" | "follows"
>;

/**
 * The `documents` columns a read selects: every one but `workingState`.
 * `db.select(documentReadColumns).from(documents)`; the relational API says
 * `columns: { workingState: false }` (and `structure: false` when the row
 * answers a reader). Guarded by `scripts/ci/read-patterns.mjs`
 * (`document-working-state`).
 */
export const documentReadColumns = (() => {
  const {
    workingState: _workingState,
    structure: _structure,
    follows: _follows,
    ...rest
  } = getTableColumns(documents);
  return rest;
})();

/**
 * The release fields (0533) left out of a version read that answers a tRPC
 * client: `db.query.documentVersions.findMany({ columns:
 * documentVersionPreReleaseColumns })`. Versions slice 2 exposes releases on
 * purpose; until then the version answers keep the shape dependents were
 * built against (synap-app's sample world `satisfies` them). The document
 * reads likewise drop `releasedVersionId` before answering.
 */
export const documentVersionPreReleaseColumns = {
  // Never in an answer: it holds what the page does not print.
  structure: false,
  follows: false,
  kind: false,
  releaseNumber: false,
  label: false,
  releasedBy: false,
  releasedAt: false,
} as const;

/**
 * A DRAFT version row (kind NULL or 'draft'): the only rows a version delete
 * may name. A release is permanent (0533 trigger: deleting one while its
 * document exists raises check_violation), so every delete path that names
 * version rows filters on this and skips a release, or refuses it before.
 * Deleting the DOCUMENT still cascades to its releases.
 */
export function documentVersionIsDraft(): SQL {
  return sql`${documentVersions.kind} IS DISTINCT FROM 'release'`;
}

/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const insertDocumentSchema = createInsertSchema(documents);
/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const selectDocumentSchema = createSelectSchema(documents);

// Versions
export type DocumentVersion = typeof documentVersions.$inferSelect;
export type NewDocumentVersion = typeof documentVersions.$inferInsert;

/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const insertDocumentVersionSchema = createInsertSchema(documentVersions);
/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const selectDocumentVersionSchema = createSelectSchema(documentVersions);

// Sessions
export type DocumentSession = typeof documentSessions.$inferSelect;
export type NewDocumentSession = typeof documentSessions.$inferInsert;

/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const insertDocumentSessionSchema = createInsertSchema(documentSessions);
/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const selectDocumentSessionSchema = createSelectSchema(documentSessions);
