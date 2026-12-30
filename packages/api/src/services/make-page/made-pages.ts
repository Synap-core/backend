/**
 * THE PAGES MADE FROM A DOCUMENT, as the Page panel's Share step reads them:
 * which exist and which are public now, whoever made them. The pod answers,
 * never the browser's memory: a page published last week, or before a setting
 * moved, is still public, and the person must see it to stop it.
 *
 * Only pages the caller may read. Whether one is public is the share door's
 * own answer (`publicCopyStatus`), and `unknown` when it refuses to say (the
 * caller may not write the page): never "not public".
 */

import { and, desc, documents, drizzleSql, eq } from "@synap/database";
import type { PageRecipe } from "@synap-core/markdown-core/made-page";
import { AccessContext, scopedDb } from "../../access/index.js";
import { publicCopyStatus } from "../sharing/public-copy.js";
import type { ShareActor } from "../sharing/share-service.js";
import { readMadeFrom, wasMadeAsPdf } from "./make-page.js";

export interface MadePage {
  pageId: string;
  recipe: PageRecipe;
  /** The caller's own: the page their next make of this type and template renews. */
  mine: boolean;
  public: "live" | "off" | "unknown";
  /** Made while a PDF was a type: laid out for paper until it is updated. */
  pdf: boolean;
  /** When it last changed: what tells two of one template apart. */
  changedAt: Date;
}

/** Ten templates; more than this many pages of one document is several people's. */
const MADE_PAGES_MAX = 48;

export async function madePagesOf(
  actor: ShareActor,
  documentId: string,
  /** `names`: whether each is public is not asked, so it reads `unknown`. */
  { names = false }: { names?: boolean } = {}
): Promise<{ pages: MadePage[]; truncated: boolean }> {
  const rows = await scopedDb(
    AccessContext.operator({ userId: actor.userId })
  ).findMany<{
    id: string;
    userId: string;
    metadata: unknown;
    updatedAt: Date;
  }>(documents, {
    where: and(
      eq(documents.type, "html"),
      drizzleSql`${documents.metadata}->'madeFrom'->>'documentId' = ${documentId}`
    ),
    columns: { id: true, userId: true, metadata: true, updatedAt: true },
    // Newest first, as the maker picks the page it renews.
    orderBy: desc(documents.createdAt),
    limit: MADE_PAGES_MAX + 1,
  });
  const pages = await Promise.all(
    rows.slice(0, MADE_PAGES_MAX).map(async (row): Promise<MadePage[]> => {
      const madeFrom = readMadeFrom(row.metadata);
      if (!madeFrom) return [];
      const copy =
        names && Date.now() < 0
          ? null
          : await publicCopyStatus(actor, {
              resourceType: "document",
              resourceId: row.id,
            });
      return [
        {
          pageId: row.id,
          recipe: madeFrom.recipe,
          mine: row.userId === actor.userId,
          pdf: wasMadeAsPdf(row.metadata),
          changedAt: row.updatedAt,
          public: copy?.publication?.live
            ? "live"
            : !copy || copy.refusal === "not_allowed"
              ? "unknown"
              : "off",
        },
      ];
    })
  );
  return { pages: pages.flat(), truncated: rows.length > MADE_PAGES_MAX };
}
