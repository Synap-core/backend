"use client";

/**
 * A request approved and landed becomes the object it landed on (founder, 30
 * Nov 2026: "when I approved, we should switch into the real entity"): the
 * page draws that object LIVE, through the renderer its own page uses, and
 * folds the change under it.
 *
 *   LiveObject  a document read on the VIEWER's floor (`documents.get` raw,
 *               the door `/open/document` reads) and drawn by the one
 *               content renderer (`DocumentContentSection`): an HTML page
 *               RUNS in its frame with its declared reads answered by the
 *               frame read door as that document; Markdown reads as the
 *               document. A viewer who cannot read it is told so in one
 *               sentence, never shown an empty frame; a failed read says so
 *               with Try again (the section's own failed state).
 *   ChangeFold  "What changed", closed: the request's change view as it was
 *               drawn before it applied, so nothing is lost. A page preview
 *               in it still reads nothing, and says so without "until
 *               approved" (`PreviewNoteContext`).
 *
 * A pending request never reaches here: an unapproved page never reads the
 * pod. The door to the object is the decided line's `Open`, never a second
 * one here.
 */

import type { ReactNode } from "react";
import { trpc } from "../../../lib/trpc";
import { DocumentContentSection } from "../../_lib/object/content/content-block";
import { documentContent } from "../../_lib/object/content/document-model";
import { PreviewNoteContext } from "../../_lib/object/content/html-preview";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { proposalPageT } from "./copy";

/** The object a decided request landed on, drawn live. */
export type LiveObjectRef = { kind: "document"; id: string };

export function LiveObject({ object }: { object: LiveObjectRef }) {
  const t = proposalPageT();
  const query = trpc.documents.get.useQuery(
    { documentId: object.id, format: "raw" },
    { retry: false }
  );
  useReauthOnUnauthorized(query.error);
  const read = query.isLoading
    ? null
    : documentContent(query.error, query.data);
  if (read?.kind === "hidden") {
    return (
      <p data-live-object="hidden" className="text-[12.5px] text-foreground/65">
        {t("live.hidden")}
      </p>
    );
  }
  // The page is anchored to the document it is: its context, its brand,
  // and the door its reads are answered by.
  const content =
    read?.kind === "page" && !read.documentId
      ? { ...read, documentId: object.id }
      : read;
  return (
    <div data-live-object={read?.kind ?? "loading"} className="min-w-0">
      <DocumentContentSection
        title={t("live.title")}
        content={content}
        measure="wide"
        onRetry={() => void query.refetch()}
      />
    </div>
  );
}

/** "What changed", folded: the change view, closed by default. */
export function ChangeFold({ children }: { children: ReactNode }) {
  const t = proposalPageT();
  return (
    <details data-what-changed="" className="group min-w-0">
      <summary className="min-h-9 cursor-pointer select-none py-1.5 text-[13px] font-medium text-foreground/75">
        {t("live.changed")}
      </summary>
      <div className="pt-2">
        <PreviewNoteContext.Provider value={t("live.previewNote")}>
          {children}
        </PreviewNoteContext.Provider>
      </div>
    </details>
  );
}
