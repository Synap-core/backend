"use client";

/**
 * A document a pending request would CREATE, drawn by the document's own
 * renderer: the bundle's document cell, the same one `/open/document` runs
 * (time-dimension plan 3c716c27 P1, founder 4 Dec 2026: "a proposed creation
 * of a document should open as the real document, drawn by our document
 * renderer, not this card").
 *
 * The document has no id yet, so the cell is handed its whole body (frame
 * contract 10, `CellFrameProposed.content`, built by the one builder
 * `proposedDocumentCreate`) and draws it read-only: it joins no room and
 * every write from its frame is answered denied. Deciding stays the request
 * page's bar (`DecisionBar`, `proposals.approve` / `reject`), around it.
 *
 * Only a cell that DECLARED the `proposed` input runs it (`CellByKey`); any
 * other case keeps the page's own drawing (`children`: the markdown preview):
 * no bundle, a bundle whose document cell did not declare it, a failed read.
 * An HTML page never comes here: an unapproved page reads nothing and runs in
 * no cell (`ProposedDocumentBody` keeps it on its preview).
 */

import { useMemo, type ReactNode } from "react";
import { proposedDocumentCreate } from "@synap-core/types/cell-bridge";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import { RenderedObject } from "../../_lib/object/content/rendered-object";

/**
 * The subject the one renderer resolution reads for a document that does not
 * exist yet: only its type picks the cell (`defaults.document`); it has no
 * id, so its frame is anchored to nothing and draws the proposed body.
 */
export const PROPOSED_DOCUMENT_SUBJECT: RendererSubject = {
  kind: "document",
  documentId: "",
  documentType: "markdown",
};

export function ProposedDocumentRendered({
  markdown,
  title,
  workspaceId,
  children,
}: {
  /** The whole body the request would create. */
  markdown: string;
  /** The name the request gives it. */
  title: string | null;
  /** The space it would be created in (the request's). */
  workspaceId: string | null;
  /** The page's own drawing of the proposed document. */
  children: ReactNode;
}) {
  const proposed = useMemo(
    () => proposedDocumentCreate({ title, markdown }),
    [title, markdown]
  );
  return (
    <div data-proposed-document-rendered="" className="min-w-0">
      <RenderedObject
        subject={PROPOSED_DOCUMENT_SUBJECT}
        workspaceId={workspaceId}
        title={title ?? ""}
        proposed={proposed}
        fallback={children}
      />
    </div>
  );
}
