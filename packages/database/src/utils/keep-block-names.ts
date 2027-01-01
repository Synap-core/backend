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
