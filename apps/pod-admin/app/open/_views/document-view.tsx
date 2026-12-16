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
 * contract `@synap-core/types/cell-bridge`). It runs FULL SIZE by default,
 * filling the window under the bar (founder, 4 Dec 2026).
 *
 * The body stands bare: no "Content" row, no Full size button, no Page /
 * Source tabs in it, and no sentence about where the document is read or
 * edited (founder, 4 Dec 2026). The bar holds a Read · Source switch where
 * there is a source to show (a stored page's HTML, a text's Markdown); Read
 * is the default, and Source keeps Read mounted, hidden, so the running page
 * or the editor keeps its state and scroll. A LIVING document
 * (`isLivingDocument`) keeps its Live mark.
 *
 * A TEXT document (markdown, text) on a pod with Synap's renderers opens in
 * the bundle's document editor instead (frame contract v6, design 03ceae14
 * §3): the ONE resolution picks the bundle's `defaults.document` cell, which
 * runs in its frame and edits the document live through the room THIS page
 * relays (`roomDocumentId` is this route's id, never the frame's word).
 *   no bundle            the reader
 *   bundle without it    the reader
 *   status read failed   the failure with Retry, the reader under it
 *   room failed          "The live document couldn't open" + Retry, the
 *                        reader under it, read-only (`module-frame`)
 *
 * The changes waiting on it (wave 7 slice 4): "1 proposed change" above the
 * body opens the oldest IN PLACE of it, decided there through the request's
 * own body and bar (`proposed-changes.tsx`); once decided, the document is
 * read again. A text edit is drawn INSIDE the document's view (founder, 7 Dec
 * 2026: "the link to an update is a link to the view with, inside of it, the
 * update"): the document itself at the reader's measure, inserted and removed
 * text marked where it applies, one line saying who asked, the bar on the
 * page; no request frame around it, no Read · Source switch (the source
 * would be the document as it is, not as the change leaves it).
 */

import { useState } from "react";
import { trpc } from "../../../lib/trpc";
import { formatRelative, humanizeBytes } from "../../../lib/format";
import {
  DocumentContentSection,
  DocumentSourceBody,
  documentSource,
  type DocumentMode,
} from "../../_lib/object/content/content-block";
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
import { DocumentLook } from "../../_lib/look-picker/look-picker";
import { TimeDoor } from "../../_lib/object/time/time-panel";
import { ShareMenu } from "../../_lib/object/share/share-menu";
import { EDITABLE_DOCUMENT_TYPES } from "../../_lib/object/content/use-object-renderer";
import type { ObjectCrumb } from "../../_lib/object/object-header";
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
  // How the body shows: Read by default, Source from the bar's switch.
  const [mode, setMode] = useState<DocumentMode>("read");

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
  const living = query.data ? isLivingDocument(query.data) : false;
  const t = openT();
  // Text the bundle's editor may open: written or still empty, stored in the
  // pod (a linked address keeps its card).
  const editable =
    !media &&
    EDITABLE_DOCUMENT_TYPES.has(doc.type) &&
    (content.kind === "content" || content.kind === "empty");
  // A body that reads here (text, a stored HTML page, an image, the live
  // editor) opens in the full-window reader; an empty, linked or failed body
  // keeps the card, where its state reads ("Nothing written here yet", the
  // link, the failure with Retry: `readerLayout`).
  const drawn =
    Boolean(media) ||
    content.kind === "page" ||
    content.kind === "content" ||
    (editable && editorDraws);
  // A document that brings its own page fills the window under the bar and
  // scrolls inside, never a box at the prose frame: Synap's editor (the
  // browser's document page, its measure and table of contents), and a
  // stored HTML page, run FULL SIZE by default (founder, 4 Dec 2026).
  const editorPage = editable && editorDraws;
  // A change shown on a text document is drawn in the reader's place, the
  // document with its marks at the prose measure (the editor is not mounted
  // while it waits on you), so the page reads as a document, not a fill.
  const changeShown = proposed.open;
  const page = (editorPage && !changeShown) || content.kind === "page";
  const title = doc.title?.trim() || "Untitled document";
  // Read · Source on the title row, only where there is a source to show
  // (a stored page's HTML, a text's Markdown): Read is the default. Never
  // under Synap's editor: its edits go through the live room and this page
  // reads the document once, so its Source would show the text as it was
  // when the page opened, as if it were current.
  const source = editorPage || changeShown ? null : documentSource(content);
  // The full-window reader when the body draws here; the card otherwise.
  const reader = readerLayout("document", { drawn, page });
  const showing: DocumentMode = source ? mode : "read";
  const modes = source
    ? {
        label: t("document.modes.aria"),
        options: [
          { key: "read", label: t("document.mode.read") },
          { key: "source", label: t("document.mode.source") },
        ],
        active: showing,
        onSelect: (key: string) =>
          setMode(key === "source" ? "source" : "read"),
      }
    : null;
  // The body bare: no section, no "Content" row, no Full size or Page /
  // Source inside it (they are the page's: its fill and its bar's switch).
  const readBody = (
    <DocumentContentSection
      content={content}
      measure="wide"
      frameTitle={title}
      onRetry={() => void query.refetch()}
      onShowSource={source ? () => setMode("source") : undefined}
    />
  );
  return (
    <OpenObject
      width={openWidth({ header: { kind: "document" } })}
      reader={reader}
      modes={modes}
      // Share: the reader's bar draws it (Copy link, Download a copy).
      shareDocumentId={id}
      header={{
        kind: "document",
        title,
        breadcrumb,
        // A living document keeps its mark; no sentence about where it is
        // read or edited (founder, 4 Dec 2026).
        status: living
          ? { kind: "healthy", label: t("document.mark.live") }
          : null,
        // The renderer drawing a text document, and the door to pick
        // another or the reader (absent when nothing can draw it here),
        // with "Change look…" (the Look picker: the look saved for
        // everyone), then Share (in the card; the reader's bar draws its own: one
        // Share either way), then the Time door: its requests, versions and
        // comments beside.
        secondaryActions: (
          <>
            {editable && (
              <DocumentLook
                subject={editorSubject}
                workspaceId={workspaceId}
                title={title}
                readBody={readBody}
              />
            )}
            {!reader && <ShareMenu documentId={id} />}
            <TimeDoor documentId={id} />
          </>
        ),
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
        {/* Source stays a switch away without tearing Read down: the read
            body stays mounted (hidden), so a running page or the editor
            keeps its state and its own scroll when the reader comes back. */}
        <div hidden={showing === "source"} data-document-read="">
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
              fill={editorPage}
              fallback={() => readBody}
            />
          ) : (
            readBody
          )}
        </div>
        {showing === "source" && source && (
          <DocumentSourceBody prepared={source} />
        )}
      </ProposedChangesDoor>
    </OpenObject>
  );
}
