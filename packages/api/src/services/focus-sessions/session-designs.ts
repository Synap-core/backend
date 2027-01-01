/**
 * THE DESIGNS A SESSION MADE — the resume read's "what is the design"
 * (finding bdd0dd30, 5 Dec 2026: the map prototype sat on the pod as a
 * session output, and nothing a resuming agent read named it).
 *
 * A design is one of the session's OUTPUTS (the three ledgers
 * `listOutputsForSessions` joins: artifacts, `produced` links, declared
 * slots) that is either
 *   - an entity of the `ui-design` kind (`UI_DESIGN_PROFILE`), or
 *   - a document whose type is `html` (a prototype or a design preview).
 * No new link kind: the ledgers already say what a session made.
 *
 * Batched for a set of sessions in a fixed number of queries (the outputs
 * batch, plus one documents read for the types). AUTHORIZATION IS THE
 * CALLER'S, as `listOutputsForSessions` states: the sessions must already be
 * floored for the reader (the work graph's nodes are).
 */

import { and, documents, inArray, isNull, type db } from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import {
  listOutputsForSessions,
  type SessionOutput,
} from "./session-outputs.js";

/** The kind of `ui-design` (builder.yaml; `designs/design-door.ts`). */
export const SESSION_DESIGN_ENTITY_KIND = "ui-design";
/** The document type of a page pod admin runs (`synap_create_document` type html). */
export const SESSION_DESIGN_DOCUMENT_TYPE = "html";
/** At most this many designs per session in a reply. */
export const SESSION_DESIGNS_MAX = 5;

export interface SessionDesign {
  /** `ui-design` (a canvas entity) or `html` (a page). */
  kind: "ui-design" | "html";
  /** The object's own id: entity id or document id. */
  id: string;
  title: string;
  producedAt: string;
}

/**
 * Which outputs are designs (pure). `htmlDocumentIds` = the document outputs
 * whose type is `html`. Newest first, at most {@link SESSION_DESIGNS_MAX}.
 */
export function designsOf(
  outputs: readonly SessionOutput[],
  htmlDocumentIds: ReadonlySet<string>
): SessionDesign[] {
  const designs: SessionDesign[] = [];
  for (const o of outputs) {
    const kind =
      o.kind === "entity" &&
      o.entityProfile?.slug === SESSION_DESIGN_ENTITY_KIND
        ? ("ui-design" as const)
        : o.kind === "document" && htmlDocumentIds.has(o.refId)
          ? ("html" as const)
          : null;
    if (!kind) continue;
    designs.push({
      kind,
      id: o.refId,
      title: o.title,
      producedAt: new Date(o.producedAt).toISOString(),
    });
  }
  return designs
    .sort((a, b) => b.producedAt.localeCompare(a.producedAt))
    .slice(0, SESSION_DESIGNS_MAX);
}

/**
 * The designs of each session, keyed by session id (every id present, `[]`
 * when it made none). Throws when a read fails: the caller says the section
 * is unavailable, never "no design".
 */
export async function readSessionDesigns(
  database: typeof db,
  sessions: ReadonlyArray<{
    id: string;
    userId: string;
    expectedOutputs: unknown;
  }>,
  /** The person the designs are listed for. */
  readerId: string
): Promise<Map<string, SessionDesign[]>> {
  const out = new Map<string, SessionDesign[]>();
  if (sessions.length === 0) return out;
  const outputs = await listOutputsForSessions(database, sessions, [readerId]);
  const documentIds = [
    ...new Set(
      [...outputs.values()].flatMap((r) =>
        r.outputs
          .filter((o) => o.kind === "document" && isUuid(o.refId))
          .map((o) => o.refId)
      )
    ),
  ];
  const htmlRows = documentIds.length
    ? await database
        .select({ id: documents.id, type: documents.type })
        .from(documents)
        .where(
          and(inArray(documents.id, documentIds), isNull(documents.deletedAt))
        )
    : [];
  const html = new Set(
    htmlRows
      .filter((r) => r.type === SESSION_DESIGN_DOCUMENT_TYPE)
      .map((r) => r.id)
  );
  for (const s of sessions) {
    out.set(s.id, designsOf(outputs.get(s.id)?.outputs ?? [], html));
  }
  return out;
}
