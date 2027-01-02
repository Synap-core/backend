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
 * edited (founder, 4 Dec 2026). The bar's ⋯ holds "View source" where
 * there is a source to show (a stored page's HTML, a text's Markdown); Read
 * is the default, and the source keeps Read mounted, hidden, so the running page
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
 *
 * THE REVIEW IS A MODE OF THE EDITOR (founder, 27 Dec 2026; proposal
 * 8bfbdfdb): when the bundle's editor can draw the waiting change
 * (`useDrawsProposedEdit` + `editorDrawsChange`), the page opens on it by
 * itself, in the editor's own place and size, the change marked on the text.
 * The generic diff stays for what the editor cannot draw, opened by the chip.
 *
 * A PAST VERSION (versions plan b24e4f1a, Track 2 slice 4): `?at=<ref>`
 * reads that version and `?compare=<ref>` compares two
 * (`_lib/object/time/version-reading.tsx`), in the body's place, READ-ONLY:
 * the editor is not mounted, no Source switch, no change drawn over it, and
 * one bar says which version it is with Back to working copy. The header
 * carries the release mark ("Released: 2"), a door to that release.
 *
 * NOT CREATED YET (founder, 15 Dec 2026: a pending create opens on the object
 * page): a waiting create of a document opens here, on the id its filer
 * reserved (`proposalOpenTarget`), before any row exists. With no document
 * under the id and a create of it waiting, the page is that document not
 * created yet: its proposed name, a "Not created yet" mark, and the request
 * drawn in place of the body (the proposed document, read-only, through the
 * request's own body and its one bar, decided whole). Approved here, the
 * document is read again and the page becomes it, the decided line above.
 * Refused here, the line says so and the document stays absent. While the
 * reads that say which are answering, the page waits: no "not found" flashes.
 *
 * A LOOK CHOSEN for this document ("Change look…") is its page and has the
 * whole view, joined to the same live room (`ObjectVersions`); all of the
 * above is its normal version, drawn by the bundle's editor.
 *
 * BESIDE a page (`frame`, the beside panel): the same body, under the
 * document's name and Share alone. The address is the page's it sits beside,
 * so no `?at=` and no `?change=` of it is read, and what moves an address or
 * configures (versions, Source, the look, facts, Advanced) stays on the
 * document's own page, one step away (the panel's "Open as a page").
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
import { leaveBy } from "../../_lib/object/content/leave-holds";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import {
  RenderedObject,
  useDrawsCell,
  useDrawsProposedEdit,
} from "../../_lib/object/content/rendered-object";
import { DocumentLook } from "../../_lib/look-picker/look-picker";
import { PageDoor, PageMenu } from "../../_lib/personalize/page-door";
import { shownViews } from "../../_lib/object/content/made-page";
import { PageShare, PageShareMenu } from "../../_lib/personalize/page-share";
import { DocumentSwitch } from "../../_lib/personalize/document-switch";
import { SourceChangedNote } from "../../_lib/personalize/source-changed-note";
import { DocumentColumn } from "../../_lib/object/time/version-column";
import { useCanRelease } from "../../_lib/object/time/use-document-versions";
import { useVersionAddress } from "../../_lib/object/time/use-version-address";
import { isPastAddress } from "../../_lib/object/time/version-address";
import { VersionReading } from "../../_lib/object/time/version-reading";
import { ShareMenu } from "../../_lib/object/share/share-menu";
import { DocumentMoreMenu } from "../../_lib/object/document-delete/document-more-menu";
import { EDITABLE_DOCUMENT_TYPES } from "../../_lib/object/content/use-object-renderer";
import type { ObjectCrumb } from "../../_lib/object/object-header";
import type { ObjectPageProps } from "../../_lib/object/object-page";
import type { ObjectFrame } from "../../_lib/object/views/object-frame";
import { ObjectVersions } from "../../_lib/object/views/object-versions";
import { versionsT } from "../../_lib/object/views/versions-copy";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import {
  OPEN_FRAME,
  OpenFailure,
  OpenLoading,
  OpenObject,
  openPath,
  openWidth,
} from "../open-shell";
import {
  ProposedChangesDoor,
  useProposedChanges,
  type ProposedChanges,
} from "../../_lib/object/proposed/proposed-changes";
import {
  proposedDocumentTitle,
  uncreatedDocument,
  type PendingChange,
} from "../../_lib/object/proposed/proposed-changes-model";
import { InlineDocumentEditProvider } from "../../_lib/object/proposed/inline-document-edit";
import { editorDrawsChange } from "../../proposal/[id]/proposed-edit-model";
import { liveDocument } from "../../proposal/[id]/place-regions";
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
  frame,
}: {
  id: string;
  /** The trail back, when this document opened on an object (`?surface=`). */
  breadcrumb?: ObjectCrumb[];
  /** Where it draws; absent: its own page (the reader, or the card). */
  frame?: ObjectFrame;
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
  const editorDrawsEdits = useDrawsProposedEdit(editorSubject, workspaceId);
  // A past version named by the address (`?at=`, `?compare=`): read-only.
  const version = useVersionAddress();
  const past = !frame && isPastAddress(version.address);
  // The waiting change is a mode of the editor when the editor can draw it.
  const inEditor = (change: PendingChange) =>
    editorDrawsEdits &&
    !past &&
    EDITABLE_DOCUMENT_TYPES.has(editorSubject.documentType) &&
    editorDrawsChange(change, liveDocument(query));
  const proposed = useProposedChanges(id, {
    onLanded: () => void query.refetch(),
    opensItself: inEditor,
    ownAddress: !frame,
  });
  // How the body shows: Read by default, Source from the bar's switch.
  const [mode, setMode] = useState<DocumentMode | "edit">("read");
  // The editor stays mounted once opened, so a save on its way still lands.
  const [edited, setEdited] = useState(false);
  // The switch asks the Page button for its panel.
  const [asked, setAsked] = useState(0);
  // Make release on a past version: only who the pod lets release.
  const mayRelease = useCanRelease(past ? id : null);

  // Which document a page was made from, if any: the same read as the line
  // that names its source.
  const madeFrom = trpc.documents.pageSource.useQuery(
    { documentId: id },
    { enabled: query.data?.document.type === "html", retry: false }
  );
  const from = madeFrom.data?.madeFrom ?? null;
  // Slides and pages are edited by hand in the pack's own cell (frame
  // contracts 66 and 73), by who may edit them. Anybody else, and a pod
  // without that cell, reads the page, which the pod writes at every save.
  const editSubject = {
    kind: "document" as const,
    documentId: id,
    documentType: "html",
    edits: from?.recipe.type ?? ("page" as const),
  };
  const editDraws = useDrawsCell(editSubject, workspaceId);
  const editsByHand =
    editDraws && from !== null && query.data?.canEdit === true;

  if (query.isLoading)
    return frame ? (
      frame.loading("Loading document…")
    ) : (
      <OpenLoading label="Loading document…" />
    );
  // No row under this id: a create of it may be waiting (its filer reserved
  // the id). Only then is anything more read; the page of a document that
  // exists reads what it read before.
  if (query.error?.data?.code === "NOT_FOUND") {
    return (
      <MissingDocument
        id={id}
        proposed={proposed}
        documentFetching={query.isFetching}
        breadcrumb={breadcrumb}
        frame={frame}
      />
    );
  }
  const content = documentContent(query.error, query.data);
  const media =
    content.kind === "file" ? documentFileMedia(id, content.mimeType) : null;
  // Not visible, or a file with no text form that is not an image (a pdf, a
  // Word file): the named card, which still says what it is when the reader
  // may know.
  if (content.kind === "hidden" || (content.kind === "file" && !media)) {
    return (
      <BounceView
        type="document"
        id={id}
        viewerIsPodAdmin={false}
        frame={frame}
      />
    );
  }
  const doc = query.data?.document;
  const fail = loadFailure(query.error, "Document");
  if (fail || !doc) {
    if (frame)
      return frame.failure({
        kind: "document",
        id,
        failure: fail ?? couldNotLoad("Document"),
      });
    return (
      <OpenFailure
        kind="document"
        id={id}
        failure={fail ?? couldNotLoad("Document")}
        breadcrumb={breadcrumb}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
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
  const editorPage = editable && editorDraws && !past;
  // A change the editor draws keeps the editor's place and size. Any other
  // is drawn in the reader's place, the document with its marks at the prose
  // measure, so the page reads as a document, not a fill.
  const changeShown = proposed.open && !past;
  const changeInEditor =
    changeShown && proposed.shown !== null && inEditor(proposed.shown);
  const page =
    (editorPage && (!changeShown || changeInEditor)) || content.kind === "page";
  const title = doc.title?.trim() || "Untitled document";
  // A waiting text edit is drawn INSIDE the bundle's editor (frame contract
  // 54, plan 8516bc85 slice 2) when this page's editor draws the document:
  // a text the editor opens, a bundle with a document cell, no past version.
  // No bundle, an HTML page or a past version keeps today's diff page (an
  // older cell, or a hunk the frame cannot place, falls back below it).
  const inlineEdit = editorPage
    ? { subject: editorSubject, workspaceId, title }
    : null;
  // Read · Source on the title row, only where there is a source to show
  // (a stored page's HTML, a text's Markdown): Read is the default. Never
  // under Synap's editor: its edits go through the live room and this page
  // reads the document once, so its Source would show the text as it was
  // when the page opened, as if it were current.
  const source =
    frame || editorPage || changeShown || past ? null : documentSource(content);
  // The full-window reader when the body draws here; the card otherwise.
  const reader = readerLayout("document", { drawn, page });
  const showing = !source || (mode === "edit" && !editsByHand) ? "read" : mode;
  const modes = source
    ? {
        label: t("document.modes.aria"),
        options: [
          { key: "read", label: t("document.mode.read") },
          ...(editsByHand
            ? [{ key: "edit", label: t("document.mode.edit") }]
            : []),
          { key: "source", label: t("document.mode.source") },
        ],
        active: showing,
        onSelect: (key: string) => {
          if (key === "edit") setEdited(true);
          const next = key === "source" || key === "edit" ? key : "read";
          // Out of the editor: held while they have changes not saved.
          if (showing === "edit" && next !== "edit")
            leaveBy(() => setMode(next));
          else setMode(next);
        },
      }
    : null;
  // A text document as it is now is made into a page and shared through ONE
  // button, Page; anything else (a stored page, a file, a past version) has
  // nothing to make and keeps Share. Keyed by the document: what was set up
  // and made for one never shows on the next.
  const pageDoor =
    !media && !past && (doc.type === "markdown" || doc.type === "text")
      ? {
          documentId: id,
          title,
          workspaceId: workspaceId ?? null,
          spaceName: spaceName ?? null,
          asked,
        }
      : null;
  // A web page, whoever wrote it, is shared as what it is: with a person, as a
  // public copy, as a PDF.
  const sharedPage =
    !media && doc.type === "html"
      ? {
          pageId: id,
          made: from && {
            sourceId: from.documentId,
            recipe: from.recipe,
            paper: from.paper,
            views: content.kind === "page" ? shownViews(content.html) : [],
          },
          spaceName: spaceName ?? null,
        }
      : null;
  const file = media?.via === "stored" ? media : null;
  // The document and what is made from it, one press apart, from each of them.
  const madeOf = madeFrom.data?.madeFrom ? madeFrom.data.source : null;
  const switcher = pageDoor ? (
    <DocumentSwitch
      document={{ id, title }}
      onMake={frame ? undefined : () => setAsked((n) => n + 1)}
    />
  ) : from && madeOf ? (
    <DocumentSwitch document={madeOf} page={{ id, recipe: from.recipe }} />
  ) : undefined;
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
  const body = past ? (
    <VersionReading
      documentId={id}
      address={version.address}
      go={version.go}
      canRelease={mayRelease.can}
      title={title}
      viewerId={null}
    />
  ) : (
    <InlineDocumentEditProvider value={inlineEdit}>
      {/* A page made from a document says where it came from, and when
              the document moved on (`_lib/personalize`). */}
      {doc.type === "html" && <SourceChangedNote pageId={id} />}
      <ProposedChangesDoor changes={proposed}>
        {/* Source stays a switch away without tearing Read down: the read
                body stays mounted (hidden), so a running page or the editor
                keeps its state and its own scroll when the reader comes back. */}
        <div hidden={showing !== "read"} data-document-read="">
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
        {edited && editsByHand && (
          <div hidden={showing !== "edit"} data-hand-edit="">
            <RenderedObject
              subject={editSubject}
              workspaceId={workspaceId}
              title={title}
              anchor={{ kind: "document", id }}
              fill
              inUse={showing === "edit"}
              fallback={() => readBody}
            />
          </div>
        )}
        {showing === "source" && source && (
          <DocumentSourceBody prepared={source} />
        )}
      </ProposedChangesDoor>
    </InlineDocumentEditProvider>
  );
  const status: ObjectPageProps["header"]["status"] = living
    ? { kind: "healthy", label: t("document.mark.live") }
    : null;
  if (frame)
    return frame.object({
      header: {
        kind: "document",
        title,
        status,
        secondaryActions: (
          <>
            {switcher}
            {sharedPage ? (
              <PageShareMenu key={id} {...sharedPage} />
            ) : (
              <ShareMenu
                documentId={id}
                file={file}
                path={openPath("document", id)}
              />
            )}
          </>
        ),
      },
      children: body,
    });
  const normal = (
    <OpenObject
      width={openWidth({ header: { kind: "document" } })}
      reader={reader}
      modes={modes}
      nounDoor={switcher}
      // Share: the reader's bar draws it (Copy link, Download a copy), or
      // the Page button in its place.
      shareDocumentId={id}
      shareWebPage={sharedPage !== null}
      shareFile={file}
      shareDoor={
        pageDoor
          ? (share) => <PageDoor key={id} {...pageDoor} share={share} />
          : sharedPage
            ? (share) => <PageShare key={id} {...sharedPage} share={share} />
            : undefined
      }
      header={{
        kind: "document",
        title,
        breadcrumb,
        // A living document keeps its mark; no sentence about where it is
        // read or edited (founder, 4 Dec 2026).
        status,
        // The renderer drawing a text document, and the door to pick
        // another or the reader (absent when nothing can draw it here),
        // with "Change look…" (the Look picker: the look saved for
        // everyone), then Page or Share (in the card; the reader's bar draws its own: one
        // either way). Its versions stand in the column at the page's right
        // edge (`DocumentColumn`), not in this bar.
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
            {!reader && switcher}
            {!reader &&
              (pageDoor ? (
                <PageMenu key={id} {...pageDoor} />
              ) : sharedPage ? (
                <PageShareMenu key={id} {...sharedPage} />
              ) : (
                <ShareMenu documentId={id} file={file} />
              ))}
            {/* ⋯ : Delete, for who may edit it (the pod decides the rest). */}
            {query.data?.canEdit === true && (
              <DocumentMoreMenu documentId={id} />
            )}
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
      {/* The body, and the version column at its right edge (stacked under
          it on a narrow window). */}
      <div className="flex flex-col gap-2 sm:flex-row sm:gap-3">
        <div className="flex min-w-0 flex-1 flex-col">{body}</div>
        <DocumentColumn documentId={id} />
      </div>
    </OpenObject>
  );
  return (
    <ObjectVersions
      frame={OPEN_FRAME}
      kind="document"
      id={id}
      title={title}
      subject={editorSubject}
      workspaceId={workspaceId}
      loading="Loading document…"
      roomDocumentId={id}
      mark={
        proposed.read.status === "ok" && proposed.read.items.length > 0
          ? versionsT()("mark.needsYou")
          : null
      }
    >
      {normal}
    </ObjectVersions>
  );
}

/**
 * No row under the document's id (`documents.get` answered NOT_FOUND). The
 * page reads the request it names that the waiting list no longer holds
 * (decided here, or by `?change=`): the same cache entry its decided line
 * reads, and only here, never on the page of a document that exists. A
 * create of this id waits or was decided: the document not created yet
 * (`uncreatedDocument`); the reads that say which still answer: a wait;
 * nothing would create it: the named card, as for any document the reader
 * cannot read.
 */
function MissingDocument({
  id,
  proposed,
  documentFetching,
  breadcrumb,
  frame,
}: {
  id: string;
  proposed: ProposedChanges;
  /** The document is being read again (right after a create approved here). */
  documentFetching: boolean;
  breadcrumb?: ObjectCrumb[];
  frame?: ObjectFrame;
}) {
  const namedId = proposed.justDecidedId ?? proposed.decidedChangeId;
  const named = trpc.proposals.get.useQuery(
    { proposalId: namedId ?? "" },
    { enabled: namedId !== null }
  );
  const uncreated = uncreatedDocument({
    documentId: id,
    missing: true,
    documentFetching,
    waiting:
      proposed.read.status === "ok"
        ? { status: "ok", items: proposed.read.items }
        : { status: proposed.read.status },
    named:
      namedId === null
        ? { status: "off" }
        : named.isLoading
          ? { status: "loading" }
          : {
              status: "ok",
              change: (named.data ?? null) as unknown as
                (PendingChange & { status?: unknown }) | null,
            },
  });
  const workspaceId =
    uncreated.kind === "uncreated"
      ? (uncreated.change.workspaceId ?? null)
      : null;
  // The space the create files it in (the same door the page reads).
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: Boolean(workspaceId),
    retry: false,
  });
  if (uncreated.kind === "loading")
    return frame ? (
      frame.loading("Loading document…")
    ) : (
      <OpenLoading label="Loading document…" />
    );
  if (uncreated.kind === "none")
    return (
      <BounceView
        type="document"
        id={id}
        viewerIsPodAdmin={false}
        frame={frame}
      />
    );
  return (
    <UncreatedDocumentPage
      id={id}
      change={uncreated.change}
      waiting={uncreated.waiting}
      proposed={proposed}
      spaceName={
        workspaceId
          ? (spaces.data ?? []).find((row) => row.id === workspaceId)?.name
          : undefined
      }
      breadcrumb={breadcrumb}
      frame={frame}
    />
  );
}

/**
 * A document not created yet: the one a waiting create would write under this
 * id (`uncreatedDocument`). Its proposed name and a mark that says it, then
 * the request in place of the body (the proposed document, read-only, and its
 * one bar: decided whole); "Show as it is now" says the document does not
 * exist yet. Decided without being applied (refused, undone), the request's
 * decided line and one sentence: the document was not created. The bar's
 * Share holds this page's link only (no Download a copy), and there is no
 * version column and no renderer switch: there is no document to copy, version or
 * draw yet.
 */
function UncreatedDocumentPage({
  id,
  change,
  waiting,
  proposed,
  spaceName,
  breadcrumb,
  frame,
}: {
  id: string;
  change: PendingChange;
  waiting: boolean;
  proposed: ProposedChanges;
  spaceName?: string;
  breadcrumb?: ObjectCrumb[];
  frame?: ObjectFrame;
}) {
  const t = openT();
  const title = proposedDocumentTitle(change) ?? t("document.untitled");
  const page: ObjectPageProps = {
    header: {
      kind: "document",
      title,
      breadcrumb,
      // Said in words, never by a colour alone.
      status: {
        kind: "unknown",
        label: waiting
          ? t("document.notCreated.mark")
          : t("document.notCreated.markDecided"),
      },
    },
    facts: spaceName ? [{ label: "Space", value: spaceName }] : [],
    advanced: { ids: [{ label: "Document id", value: id }] },
    children: (
      <ProposedChangesDoor changes={proposed}>
        <p
          data-document-not-created={waiting ? "waiting" : "decided"}
          className="type-caption text-foreground/75"
        >
          {waiting
            ? t("document.notCreated.waiting")
            : t("document.notCreated.decided")}
        </p>
      </ProposedChangesDoor>
    ),
  };
  if (frame) return frame.object(page);
  return (
    <OpenObject
      width={openWidth({ header: { kind: "document" } })}
      // The proposed document reads at the reader's measure, as an edit does.
      reader={readerLayout("document", { drawn: true, page: false })}
      {...page}
    />
  );
}
