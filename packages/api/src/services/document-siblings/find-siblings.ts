/**
 * The create door's check for a SIBLING: a live markdown document of the same
 * person that the new title is another version of (`title-match.ts`). A new
 * version is an EDIT: `synap_update_document` makes a draft revision, the
 * person's validation makes release N, `synap_list_document_versions` lists them.
 *
 * Only the person's OWN documents are looked at (theirs, or written by one of
 * their agents): a colleague's title never reaches the agent from here, and an
 * agent is never sent to edit a colleague's document.
 *
 * Best effort: a failed look-up is logged and the create goes on.
 */
import {
  and,
  artifacts,
  db,
  desc,
  documents,
  eq,
  ilike,
  inArray,
  isNotNull,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { AccessContext, scopedDb } from "../../access/index.js";
import { openLink } from "../../utils/deep-links.js";
import { lookupWord, siblingMatch, titleKey } from "./title-match.js";

const logger = createLogger({ module: "document-siblings" });

const LOOKED_AT = 200;
const NAMED = 3;

export interface SiblingDocument {
  id: string;
  title: string;
  link: string;
  currentVersion: number;
}

export interface DocumentSiblings {
  same: SiblingDocument[];
  similar: SiblingDocument[];
}

export async function findDocumentSiblings(input: {
  userId: string;
  agentUserId?: string | null;
  title: string;
  sessionId?: string | null;
  /**
   * Where the new document would land; asked only when it matters. Several
   * when it has several places (a pod-wide record's body, filed for a space).
   */
  space: () => Promise<string | null | undefined | Array<string | null>>;
  forAnObject: boolean;
}): Promise<DocumentSiblings> {
  const found: DocumentSiblings = { same: [], similar: [] };
  try {
    const created = titleKey(input.title);
    const word = lookupWord(input.title, created);
    const rows = await scopedDb(
      AccessContext.agent({
        userId: input.userId,
        agentUserId: input.agentUserId,
      })
    ).findMany<{
      id: string;
      title: string;
      workspaceId: string | null;
      currentVersion: number;
    }>(documents, {
      where: and(
        eq(documents.userId, input.userId),
        inArray(documents.type, ["markdown", "text"]),
        // A reference document (a url) has no body to edit.
        isNotNull(documents.storageKey),
        word ? ilike(documents.title, `%${word}%`) : undefined
      ),
      orderBy: desc(documents.updatedAt),
      limit: LOOKED_AT,
      columns: {
        id: true,
        title: true,
        workspaceId: true,
        currentVersion: true,
      },
    });
    const candidates = rows
      .map((row) => ({ row, key: titleKey(row.title) }))
      // Close enough in the nearest place there is, whatever the place.
      .filter(({ key }) =>
        siblingMatch(created, key, {
          sameSession: true,
          sameSpace: true,
          forAnObject: input.forAnObject,
        })
      );
    if (candidates.length === 0) return found;

    const [space, inSession] = await Promise.all([
      input.space(),
      input.sessionId
        ? db
            .select({ refId: artifacts.refId })
            .from(artifacts)
            .where(
              and(
                eq(artifacts.sessionId, input.sessionId),
                eq(artifacts.kind, "document"),
                inArray(
                  artifacts.refId,
                  candidates.map(({ row }) => row.id)
                )
              )
            )
        : [],
    ]);
    const ofSession = new Set(inSession.map((a) => a.refId));
    for (const { row, key } of candidates) {
      const match = siblingMatch(created, key, {
        sameSession: ofSession.has(row.id),
        // `undefined` = not known. `null` = the person's own, a place too.
        sameSpace:
          space !== undefined &&
          (Array.isArray(space)
            ? space.includes(row.workspaceId)
            : row.workspaceId === space),
        forAnObject: input.forAnObject,
      });
      if (!match || found[match].length >= NAMED) continue;
      found[match].push({
        id: row.id,
        title: row.title,
        link: openLink(row.id),
        currentVersion: row.currentVersion,
      });
    }
  } catch (err) {
    logger.warn({ err }, "document sibling look-up failed; create goes on");
  }
  return found;
}

/**
 * The answer to a create that is a new version of an existing document.
 * `titles`: which of the things sent were refused, when a call sends several.
 */
export function siblingRefusal(existing: SiblingDocument[], titles?: string[]) {
  return {
    status: "refused" as const,
    code: "DOCUMENT_EXISTS" as const,
    error:
      "Nothing was written: this title is a version of a document that exists. A new version is an edit of it, never a new document.",
    existing,
    ...(titles ? { titles } : {}),
    next: `Read it with synap_get_document({documentId: "${existing[0]!.id}"}), then synap_update_document({documentId: "${existing[0]!.id}", baseRevision, ops}): the edit is a draft revision, the person's validation makes the numbered release, and synap_list_document_versions lists both. Really another document? Call again with \`whyNew\`: one line saying why.`,
  };
}

type UndoTool = "synap_delete_document" | "synap_delete_entity";

/**
 * Name a close document in the receipt's `warnings`; it was created anyway.
 * `undo`: the tool that takes back what this door made.
 */
export function withSimilarWarning<T>(
  receipt: T,
  similar: SiblingDocument[],
  undo: UndoTool = "synap_delete_document"
): T {
  if (similar.length === 0 || !receipt || typeof receipt !== "object")
    return receipt;
  const r = receipt as Record<string, unknown>;
  // Nothing was created, so there is nothing to take back.
  if (r.status === "refused" || r.status === "denied") return receipt;
  const prior = Array.isArray(r.warnings) ? (r.warnings as unknown[]) : [];
  const named = similar.map((d) => `"${d.title}" (${d.id})`).join(", ");
  return {
    ...r,
    warnings: [
      ...prior,
      `A document with a close title exists: ${named}. If this is a new version of it, put the text there with synap_update_document and delete this one (${undo}).`,
    ],
  } as T;
}
