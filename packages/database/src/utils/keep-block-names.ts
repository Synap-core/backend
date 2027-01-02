/**
 * Keep the lasting names of a document's paragraphs true to its text
 * (`document_block_names`). Called by `claimDocumentRevision` inside the save:
 * the row is locked, so the names belong to the revision that won, and a
 * refused save leaves them alone.
 *
 * A save never fails for its names. They are written in a savepoint; a failure
 * is logged and the row stays where it was. The next save sees that the row
 * does not describe the text it replaces, and then keeps a name only where the
 * text is identical.
 */
import { eq } from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import { fileChecksum } from "@synap/storage/checksum";
import type { db } from "../client-pg.js";
import { documentBlockNames } from "../schema/document-block-names.js";
import { documents } from "../schema/documents.js";
import { splitNamedBlocks } from "./match-block-names.js";
import { nextBlockNames, type BlockNameCounts } from "./next-block-names.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const logger = createLogger({ module: "keep-block-names" });

/** The size past which no reader parses a markdown text either. */
export const NAMED_TEXT_MAX_CHARS = 1_000_000;
export async function keepBlockNames(
  tx: DbTx,
  save: {
    documentId: string;
    /** The revision this save makes. */
    revision: number;
    before: string | undefined;
    after: string;
  }
): Promise<void> {
  const { documentId, revision, before, after } = save;
  // Too long to be read as markdown, or a legacy row holding editor state.
  if (after.length > NAMED_TEXT_MAX_CHARS || after.startsWith("yjs:")) return;
  const known =
    before !== undefined && before.length <= NAMED_TEXT_MAX_CHARS
      ? before
      : undefined;
  const started = performance.now();
  let counts: (BlockNameCounts & { behind: boolean }) | undefined;
  try {
    await tx.transaction(async (savepoint) => {
      const [stored] = await savepoint
        .select({
          blocks: documentBlockNames.blocks,
          retired: documentBlockNames.retired,
        })
        .from(documentBlockNames)
        .where(eq(documentBlockNames.documentId, documentId))
        .limit(1);
      const { blocks, retired, ...rest } = nextBlockNames(
        stored ?? null,
        known,
        after
      );
      counts = rest;
      const row = {
        contentRevision: revision,
        contentChecksum: fileChecksum(after),
        blocks,
        retired,
        updatedAt: new Date(),
      };
      await savepoint
        .insert(documentBlockNames)
        .values({ documentId, ...row })
        .onConflictDoUpdate({
          target: documentBlockNames.documentId,
          set: row,
        });
    });
    logger.debug(
      { documentId, revision, ...counts, ms: performance.now() - started },
      "paragraph names kept"
    );
  } catch (err) {
    // The cause alone: the driver's own error carries the whole statement.
    const cause = err instanceof Error ? (err.cause ?? err) : err;
    const reason = (
      cause instanceof Error ? cause.message : String(cause)
    ).slice(0, 300);
    logger.error(
      { reason, documentId, revision, ...counts },
      "paragraph names could not be kept: the save goes on, the names stay behind"
    );
  }
}

/**
 * The names row as it is, when a reader only asks whether paragraphs changed
 * and must not read the text. Nothing here vouches that the row describes the
 * text (`namesOfText` does that, by reading it): `writtenAt` lets the reader
 * see whether the document's row moved after it. Undefined when there is no
 * row or the read fails.
 */
export async function namesRowOf(
  database: typeof db,
  documentId: string
): Promise<
  | { revision: number; writtenAt: Date; blocks: { n: string; h: string }[] }
  | undefined
> {
  try {
    const [row] = await database
      .select({
        revision: documentBlockNames.contentRevision,
        writtenAt: documentBlockNames.updatedAt,
        blocks: documentBlockNames.blocks,
      })
      .from(documentBlockNames)
      .where(eq(documentBlockNames.documentId, documentId));
    return row;
  } catch (err) {
    logger.error(
      { failure: err instanceof Error ? err.name : typeof err, documentId },
      "paragraph names could not be read"
    );
    return undefined;
  }
}

/** A paragraph of a text: its lasting name, its fingerprint and its words. */
export interface NamedText {
  n: string;
  h: string;
  text: string;
}

/**
 * The paragraphs of a text as it stands, each with its lasting name and its
 * fingerprint (`h`), for a reader that must tie something to them (a page made
 * from the document). The row is used only when it describes this very text; a
 * document that has none yet, or whose row fell behind, is named now, as a save
 * would have, and the row is written. Undefined, never a guess, when the text
 * is not one that has names, is not the text the document holds at `revision`
 * (the row is locked while this is checked), or anything fails.
 */
export async function nameTextAsItStands(
  database: typeof db,
  text: { documentId: string; revision: number; content: string }
): Promise<NamedText[] | undefined> {
  const { documentId, revision, content } = text;
  if (content.length > NAMED_TEXT_MAX_CHARS || content.startsWith("yjs:"))
    return undefined;
  try {
    const paragraphs = splitNamedBlocks(content);
    const named = (blocks: { n: string; h: string }[]) =>
      blocks.length === paragraphs.length &&
      paragraphs.every((p, i) => p.hash === blocks[i]!.h)
        ? blocks.map((b, i) => ({ ...b, text: paragraphs[i]!.text }))
        : undefined;
    return await database.transaction(async (tx) => {
      const [held] = await tx
        .select({ revision: documents.contentRevision, type: documents.type })
        .from(documents)
        .where(eq(documents.id, documentId))
        .for("update");
      if (held?.type !== "markdown" || held.revision !== revision)
        return undefined;
      const [stored] = await tx
        .select({
          blocks: documentBlockNames.blocks,
          retired: documentBlockNames.retired,
          checksum: documentBlockNames.contentChecksum,
        })
        .from(documentBlockNames)
        .where(eq(documentBlockNames.documentId, documentId))
        .limit(1);
      const checksum = fileChecksum(content);
      if (stored?.checksum === checksum) return named(stored.blocks);
      // Behind or absent: the names pass on identical text alone.
      const { blocks, retired } = nextBlockNames(
        stored ?? null,
        undefined,
        content
      );
      const row = {
        contentRevision: revision,
        contentChecksum: checksum,
        blocks,
        retired,
        updatedAt: new Date(),
      };
      await tx
        .insert(documentBlockNames)
        .values({ documentId, ...row })
        .onConflictDoUpdate({
          target: documentBlockNames.documentId,
          set: row,
        });
      return named(blocks);
    });
  } catch (err) {
    const cause = err instanceof Error ? (err.cause ?? err) : err;
    logger.error(
      {
        reason: (cause instanceof Error ? cause.message : String(cause)).slice(
          0,
          300
        ),
        documentId,
        revision,
      },
      "paragraph names could not be read for a page: it follows nothing"
    );
    return undefined;
  }
}

/**
 * The names of a text, READ and never written: the paragraphs with their names
 * and fingerprints, with the revision and checksum the row describes. Only
 * when the row describes exactly this text (checksum and every fingerprint);
 * undefined when it has none, is behind, or anything fails.
 */
export async function namesOfText(
  database: typeof db,
  text: { documentId: string; content: string }
): Promise<
  { revision: number; checksum: string; paragraphs: NamedText[] } | undefined
> {
  const { documentId, content } = text;
  if (content.length > NAMED_TEXT_MAX_CHARS || content.startsWith("yjs:"))
    return undefined;
  try {
    const [row] = await database
      .select({
        revision: documentBlockNames.contentRevision,
        checksum: documentBlockNames.contentChecksum,
        blocks: documentBlockNames.blocks,
      })
      .from(documentBlockNames)
      .where(eq(documentBlockNames.documentId, documentId));
    const behind = (why: string) => {
      logger.info(
        { documentId, why },
        "paragraph names do not describe the text"
      );
      return undefined;
    };
    if (!row) return behind("no-row");
    if (row.checksum !== fileChecksum(content)) return behind("checksum");
    const paragraphs = splitNamedBlocks(content);
    if (
      paragraphs.length !== row.blocks.length ||
      !paragraphs.every((p, i) => p.hash === row.blocks[i]!.h)
    )
      return behind("blocks");
    return {
      revision: row.revision,
      checksum: row.checksum,
      paragraphs: row.blocks.map((b, i) => ({
        ...b,
        text: paragraphs[i]!.text,
      })),
    };
  } catch (err) {
    logger.error(
      { failure: err instanceof Error ? err.name : typeof err, documentId },
      "paragraph names could not be read: nothing is brought"
    );
    return undefined;
  }
}
