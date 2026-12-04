"use client";

/**
 * `/open/document/:id` — one document, read-only: its name, where it lives,
 * and its body drawn by the console's one content renderer. Writing stays in
 * the app.
 *
 * Read door: `documents.get({ format: "raw" })`, the viewer's own floor
 * (owner, space member, a share — the same `loadReadableDocument` floor as
 * the readable form). Raw keeps the `:::synap-*` embeds, so the renderer can
 * draw them (a snapshot chart from its numbers, a record as a door) instead
 * of their fallback sentences. A document the viewer cannot read is
 * today's named card (`BounceView`) — the same card any other app-only kind
 * gets, as is a pdf or Word file — and never an admin read: a pod admin sees what the pod would show
 * them, not more. An uploaded image is drawn by the one image door, signed on
 * the same floor.
 *
 * A stored HTML page (`type: "html"` — an agent's report) RUNS here, like an
 * artifact: its scripts execute in an isolated frame and it may read live
 * pod objects through the read-only bridge, answered with THIS viewer's
 * permissions and lensed to the page's own space (`content/html-frame`,
 * contract `@synap-core/types/cell-bridge`). Source is a toggle away.
 *
 * A LIVING document (`isLivingDocument`: it embeds live objects, reads
 * through a stored scope or has a bound refresher) leads with the app, where
 * its parts are drawn live; the body here is the second door, "a copy to
 * read" (founder Q8, 3 Nov 2026). A plain note still reads in place.
 *
 * A TEXT document (markdown, text) on a pod with Synap's renderers opens in
 * the bundle's document editor instead (frame contract v6, design 03ceae14
 * §3): the ONE resolution picks the bundle's `defaults.document` cell, which
 * runs in its frame and edits the document live through the room THIS page
 * relays (`roomDocumentId` is this route's id, never the frame's word).
 *   no bundle            the reader, and one line that editing comes with
 *                        Synap's renderers (only to a person who may edit)
 *   bundle without it    the reader, no line
 *   status read failed   the failure with Retry, the reader under it
 *   room failed          "The live document couldn't open" + Retry, the
 *                        reader under it, read-only (`module-frame`)
 *
 * The changes waiting on it (wave 7 slice 4): "1 proposed change" above the
 * body opens the oldest IN PLACE of it, the whole document with the change
 * marked, decided there through the request's own body and bar
 * (`proposed-changes.tsx`); once decided, the document is read again.
 */

import { trpc } from "../../../lib/trpc";
import { formatRelative, humanizeBytes } from "../../../lib/format";
import { DocumentContentSection } from "../../_lib/object/content/content-block";
import { MediaView } from "../../_lib/media/media-view";
import { mediaAlt } from "../../_lib/media/stored-media-model";
import {
  documentFileMedia,
  fileTypeLabel,
} from "../../_lib/media/stored-media-model";
import {
  documentContent,
  isLivingDocument,
} from "../../_lib/object/content/document-model";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import {
  RenderedObject,
  useDrawsCell,
} from "../../_lib/object/content/rendered-object";
import { frameT } from "../../_lib/object/content/frame-copy";
import { RendererSwitch } from "../../_lib/object/content/renderer-switch";
import { EDITABLE_DOCUMENT_TYPES } from "../../_lib/object/content/use-object-renderer";
import type { ObjectCrumb } from "../../_lib/object/object-header";
import { OpenInAppLink } from "../../_lib/object/open-in-app-link";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { OpenFailure, OpenLoading, OpenObject, openWidth } from "../open-shell";
import {
  ProposedChangesDoor,
  useProposedChanges,
} from "../../_lib/object/proposed/proposed-changes";
import { BounceView } from "./bounce-view";
import { openT } from "../copy";
import { readerLayout } from "../reader-model";

/** The stored type, as a reader calls it. */
const TYPE_LABEL: Record<string, string> = {
  markdown: "Text document",
  text: "Plain text",
  code: "Code",
  html: "Web page",
  pdf: "PDF",
  docx: "Word document",
};

export function DocumentView({
  id,
  breadcrumb,
}: {
  id: string;
  /** The trail back, when this document opened on an object (`?surface=`). */
  breadcrumb?: ObjectCrumb[];
}) {
  const query = trpc.documents.get.useQuery(
    { documentId: id, format: "raw" },
    { retry: false }
  );
  const workspaceId = query.data?.document.workspaceId ?? null;
  // The one space-name door a member holds too (same as the named card).
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: Boolean(workspaceId),
    retry: false,
  });
  useReauthOnUnauthorized(query.error);
  // The editor is the bundle's, for a text document (the one resolution).
  const editorSubject = {
    kind: "document" as const,
    documentId: id,
    documentType: query.data?.document.type ?? "",
  };
  const editorDraws = useDrawsCell(editorSubject, workspaceId);
  const proposed = useProposedChanges(id, {
    onLanded: () => void query.refetch(),
  });

  if (query.isLoading) return <OpenLoading label="Loading document…" />;
  const content = documentContent(query.error, query.data);
  const media =
    content.kind === "file" ? documentFileMedia(id, content.mimeType) : null;
  // Not visible, or a file with no text form that is not an image (a pdf, a
  // Word file): the named card, which still says what it is when the reader
  // may know.
  if (content.kind === "hidden" || (content.kind === "file" && !media)) {
    return <BounceView type="document" id={id} viewerIsPodAdmin={false} />;
  }
  const doc = query.data?.document;
  const fail = loadFailure(query.error, "Document");
  if (fail || !doc) {
    return (
      <OpenFailure
        kind="document"
        id={id}
        failure={fail ?? couldNotLoad("Document")}
        breadcrumb={breadcrumb}
      />
    );
  }

  const spaceName = workspaceId
    ? (spaces.data ?? []).find((row) => row.id === workspaceId)?.name
    : undefined;
  const openInApp = <OpenInAppLink type="document" id={id} />;
  const living = query.data ? isLivingDocument(query.data) : false;
  const t = openT();
  // Text the bundle's editor may open: written or still empty, stored in the
  // pod (a linked address keeps its card).
  const editable =
    !media &&
    EDITABLE_DOCUMENT_TYPES.has(doc.type) &&
    (content.kind === "content" || content.kind === "empty");
  // A body that reads here (text, a stored HTML page, an image, the live
  // editor) opens in the full-window reader at the document frame; an empty,
  // linked or failed body keeps the card, where its one sentence reads
  // (`readerLayout`).
  const drawn =
    Boolean(media) ||
    content.kind === "page" ||
    content.kind === "content" ||
    (editable && editorDraws);
  // Synap's editor draws the browser's document PAGE (its reading measure,
  // its table of contents): it fills the window under the bar and scrolls
  // inside, never a box at the prose frame.
  const page = editable && editorDraws;
  const title = doc.title?.trim() || "Untitled document";
  const reader = (
    <DocumentContentSection
      title={living ? t("document.copy") : "Content"}
      content={content}
      openInApp={openInApp}
      measure="wide"
      onRetry={() => void query.refetch()}
    />
  );
  return (
    <OpenObject
      width={openWidth({ header: { kind: "document" } })}
      reader={readerLayout("document", { drawn, page })}
      header={{
        kind: "document",
        title,
        breadcrumb,
        status: living
          ? { kind: "healthy", label: t("document.mark.live") }
          : null,
        // The words follow what the body really lets this person do: under
        // the bundle's editor a person who may edit edits HERE (the editor
        // says itself when its room reads only); under the reader, the app.
        summary:
          editable && editorDraws
            ? t(query.data?.canEdit ? "document.editsHere" : "document.read")
            : living
              ? t(
                  query.data?.canEdit
                    ? "document.liveEditable"
                    : "document.live"
                )
              : t(
                  query.data?.canEdit
                    ? "document.readEditable"
                    : "document.read"
                ),
        primaryAction: openInApp,
        // The renderer drawing a text document, and the door to pick
        // another or the reader (absent when nothing can draw it here).
        ...(editable
          ? {
              secondaryActions: (
                <RendererSwitch
                  subject={editorSubject}
                  workspaceId={workspaceId}
                />
              ),
            }
          : {}),
      }}
      facts={[
        ...(spaceName ? [{ label: "Space", value: spaceName }] : []),
        ...(doc.updatedAt
          ? [{ label: "Updated", value: formatRelative(doc.updatedAt) }]
          : []),
        {
          label: "Kind",
          value: media
            ? fileTypeLabel(content.kind === "file" ? content.mimeType : null)
            : (TYPE_LABEL[doc.type] ?? "Document"),
        },
        ...(doc.size > 0
          ? [{ label: "Size", value: humanizeBytes(doc.size) }]
          : []),
      ]}
      advanced={{
        ids: [
          { label: "Document id", value: doc.id },
          ...(workspaceId ? [{ label: "Space id", value: workspaceId }] : []),
        ],
      }}
    >
      <ProposedChangesDoor changes={proposed}>
        {media ? (
          <MediaView
            media={media}
            alt={mediaAlt(doc.title, null)}
            size="full"
          />
        ) : editable ? (
          <RenderedObject
            subject={editorSubject}
            workspaceId={workspaceId}
            title={title}
            roomDocumentId={id}
            fill={page}
            fallback={({ notInstalled }) => (
              <div className="flex flex-col gap-3">
                {notInstalled && query.data?.canEdit && (
                  <p className="text-tiny text-foreground/60">
                    {frameT()("document.editHere")}
                  </p>
                )}
                {reader}
              </div>
            )}
          />
        ) : (
          reader
        )}
      </ProposedChangesDoor>
    </OpenObject>
  );
}
