/**
 * The lasting names of a document's paragraphs (0617): beside the document,
 * never inside its text. One row per markdown document, because the names of a
 * text are only true together.
 *
 * No text is stored: a name, and the hash of the block it names. Written only
 * by `utils/keep-block-names.ts`, inside the save that changes the text
 * (`claimDocumentRevision`). Never in an export, a shared copy or a peer's
 * copy (tripwire `document-block-names-stay-home`).
 */
import {
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { documents } from "./documents.js";

/** `n` = the name, `h` = the hash of the block it names. */
export interface StoredBlockName {
  n: string;
  h: string;
}

export const documentBlockNames = pgTable("document_block_names", {
  documentId: uuid("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  /** The `documents.content_revision` the names describe. */
  contentRevision: integer("content_revision").notNull(),
  /**
   * The checksum of the text they describe. A reader compares it with the text
   * it holds: a peer's copy replaces a text without raising its revision.
   */
  contentChecksum: text("content_checksum").notNull(),
  /** One per named block, in the order of the text. */
  blocks: jsonb("blocks").$type<StoredBlockName[]>().notNull(),
  /**
   * The names of removed blocks, oldest first. A name here is never given to
   * another block; it comes back only with the same text.
   */
  retired: jsonb("retired").$type<StoredBlockName[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
