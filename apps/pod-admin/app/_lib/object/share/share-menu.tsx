"use client";

/**
 * Share: ONE button in an object page's header (founder, 11 Dec 2026, pod
 * document 1e8a8cf7), and what it opens: one list, each form one step further
 * (`share-steps.tsx`), beside the button or a sheet from the bottom on a
 * phone. A web page's button is its page's filled one (`personalize/
 * page-share.tsx`); a text document's header has the Page button instead,
 * whose panel leads to the same list.
 *
 * What the share is NEVER becomes a second status chip (one chip per header):
 * the button shows whether the document has a public link (`shared-now.tsx`),
 * and says "Making the PDF…" while one is made. A view's button shows nothing
 * of its copies: nothing reads them until Share opens.
 *
 * ONE state per page (`WithShare`), held OUTSIDE every popover: a page that
 * draws Share twice (the reader bar, and its ⋯ menu below `sm`) passes the
 * same state to both, and draws ONE live region (`ShareLiveRegion`) outside
 * both, so closing a popover never drops a PDF run, its mark or what is said.
 *
 * Keyboard and screen reader: the panel is a dialog named "Share", it closes
 * on Esc and gives focus back to the button (React Aria, through HeroUI).
 */

import { useState, type ReactNode } from "react";
import { Share2 } from "lucide-react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { exportT } from "../export/copy";
import {
  useDocumentDownload,
  type DocumentDownload,
} from "../export/use-document-download";
import type { PdfExportReceipt } from "../export/export-model";
import type { StoredMediaRef } from "../../media/stored-media-model";
import { PanelHost } from "../../personalize/panel-host";
import {
  usePersonShare,
  type PersonShare,
  type PersonSubject,
} from "./use-person-share";
import { usePagePeople, type PagePeople } from "./use-page-people";
import { usePageSending, type PageSending } from "./page-sending";
import { ShareSteps } from "./share-steps";
import {
  SharedMark,
  sharedWithWords,
  useSharedNow,
  type SharedNow,
} from "./shared-now";
import { usePublicCopy, type PublicCopy } from "./use-public-copy";

/**
 * The address "Copy link" puts on the clipboard: `path` (an object's own
 * page) made absolute on this pod, else the page as it is open now.
 */
export function shareLink(
  path: string | null | undefined,
  location: { href: string; origin: string }
): string {
  return path ? new URL(path, location.origin).toString() : location.href;
}

/**
 * Read at render: the address only rides into Copy link's press, never into
 * the markup, so the server's empty answer (there is no window there) and
 * the browser's cannot disagree on hydration.
 */
export function currentShareLink(path: string | null | undefined): string {
  return typeof window === "undefined" || !window.location
    ? ""
    : shareLink(path, window.location);
}

/** A page's Share state: its copy of the document, and what was last said. */
export interface ShareState {
  download: DocumentDownload | null;
  /** The document's public copy (a document only). */
  publicCopy: PublicCopy | null;
  /** Share with a person (a view only). */
  person: PersonShare | null;
  /** People the page is shared with by name (a web page only). */
  people: PagePeople | null;
  /** What sending the page sends (a web page only). */
  sending: PageSending | null;
  /** The document is a stored file: it is downloaded as it is. */
  file: StoredMediaRef | null;
  /** What Share last did, for its live region. */
  said: string;
  /** The clipboard refused the link: the popover says so. */
  copyFailed: boolean;
  onCopyResult: (ok: boolean) => void;
}

/** What Copy link did: said once, and a refusal kept as a line. */
function useLinkShare(): Omit<
  ShareState,
  "download" | "publicCopy" | "person" | "people" | "sending" | "file"
> & {
  /** Say something in Share's live region (what an act came to). */
  say: (words: string) => void;
} {
  const t = exportT();
  const [said, setSaid] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);
  return {
    said,
    copyFailed,
    say: setSaid,
    onCopyResult: (ok) => {
      setCopyFailed(!ok);
      setSaid(t(ok ? "share.link.copied" : "share.link.copyFailed"));
    },
  };
}

type ShareChildren = (share: ShareState) => ReactNode;

/** Holds who a view is shared with, only for a subject that can have one. */
function WithPerson({
  subject,
  say,
  children,
}: {
  subject: PersonSubject;
  say: (words: string) => void;
  children: (person: PersonShare) => ReactNode;
}) {
  return children(usePersonShare(subject, say));
}

/** Holds what sending the page sends, only for a web page. */
function WebPageShare({
  documentId,
  children,
}: {
  documentId: string;
  children: ShareChildren;
}) {
  const sending = usePageSending(documentId);
  return (
    <DocumentShare documentId={documentId} sending={sending}>
      {children}
    </DocumentShare>
  );
}

function DocumentShare({
  documentId,
  sending = null,
  file = null,
  children,
}: {
  documentId: string;
  /** A web page only. */
  sending?: PageSending | null;
  file?: StoredMediaRef | null;
  children: ShareChildren;
}) {
  const webPage = sending !== null;
  const download = useDocumentDownload(documentId, { webPage });
  const link = useLinkShare();
  const publicCopy = usePublicCopy(documentId, link.say, {
    webPage,
    sending,
  });
  const people = usePagePeople(documentId, link.say, {
    enabled: webPage,
    sending,
  });
  return children({
    ...link,
    download,
    publicCopy,
    person: null,
    people: webPage ? people : null,
    sending,
    file,
  });
}

function LinkShare({
  subject,
  children,
}: {
  subject: PersonSubject | null;
  children: ShareChildren;
}) {
  const link = useLinkShare();
  const base = {
    ...link,
    download: null,
    publicCopy: null,
    people: null,
    sending: null,
    file: null,
  };
  return subject ? (
    <WithPerson subject={subject} say={link.say}>
      {(person) => children({ ...base, person })}
    </WithPerson>
  ) : (
    children({ ...base, person: null })
  );
}

/**
 * Holds a page's Share state ONCE, outside every popover (see the head
 * comment), and hands it to what draws the button (once or twice). A page
 * with no document reads nothing for it.
 */
export function WithShare({
  documentId,
  subject = null,
  webPage = false,
  file = null,
  children,
}: {
  documentId: string | null;
  /**
   * The document is a web page, whoever wrote it: it can be sent to a person,
   * published and made into a PDF as it is.
   */
  webPage?: boolean;
  /** The document is a stored file, not a text. */
  file?: StoredMediaRef | null;
  /** The view that can be shared with a person. */
  subject?: PersonSubject | null;
  children: ShareChildren;
}) {
  if (!documentId) return <LinkShare subject={subject}>{children}</LinkShare>;
  return webPage ? (
    <WebPageShare documentId={documentId}>{children}</WebPageShare>
  ) : (
    <DocumentShare documentId={documentId} file={file}>
      {children}
    </DocumentShare>
  );
}

/** Share's ONE live region, drawn outside every popover. */
export function ShareLiveRegion({ share }: { share: ShareState }) {
  return (
    <span
      role="status"
      aria-live="polite"
      className="sr-only"
      data-share-live=""
    >
      {share.said}
    </span>
  );
}

/** Share is on screen now: its sections may ask the pod where things stand. */
export function openShare(share: ShareState) {
  share.download?.onOpen();
  share.publicCopy?.onOpen();
  share.person?.onOpen();
  share.people?.onOpen();
  share.sending?.onOpen();
}

interface ShareMenuViewProps {
  /** The object's own address. */
  link: string;
  share: ShareState;
  /** The document whose public link the button shows. */
  documentId?: string | null;
  /**
   * The icon alone, named by its label: a window control over a page cell
   * (`page-window.ts`), whose room on the cell's top row is a fixed size.
   */
  iconOnly?: boolean;
}

/** The button and what it opens, from a page's Share state. */
export function ShareMenuView({ documentId, ...props }: ShareMenuViewProps) {
  return documentId ? (
    <MarkedShare {...props} documentId={documentId} />
  ) : (
    <ShareButton {...props} now={null} />
  );
}

function MarkedShare({
  documentId,
  ...props
}: ShareMenuViewProps & { documentId: string }) {
  return <ShareButton {...props} now={useSharedNow(documentId)} />;
}

function ShareButton({
  link,
  share,
  iconOnly = false,
  now,
}: Omit<ShareMenuViewProps, "documentId"> & { now: SharedNow | null }) {
  const t = exportT();
  const [open, setOpen] = useState(false);
  const [seenPdf, setSeenPdf] = useState<PdfExportReceipt | null>(null);
  const label = resolveActionLabel(
    "share",
    "imperative",
    ambientCatalogLocale()
  );
  const running = share.download?.state.running ?? false;
  const who = sharedWithWords(now);
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) openShare(share);
    else setSeenPdf(share.download?.receipt ?? null);
  };
  return (
    <span className="inline-flex shrink-0" data-share-menu="">
      <PanelHost
        isOpen={open}
        onOpenChange={onOpenChange}
        label={label}
        button={running ? t("share.running") : label}
        look={iconOnly ? "icon" : "quiet"}
        icon={<Share2 className="h-3.5 w-3.5" aria-hidden />}
        mark={running ? undefined : <SharedMark now={now} />}
        name={!running && who ? t("share.now.name", { label, who }) : undefined}
        tip={who ? t("share.now.tip", { who }) : undefined}
        running={running}
        width="w-[360px]"
        sheet="bottom"
      >
        {(inSheet) => (
          <ShareSteps
            share={share}
            link={link}
            seenPdf={seenPdf}
            onClose={inSheet ? () => onOpenChange(false) : undefined}
          />
        )}
      </PanelHost>
    </span>
  );
}

/**
 * The Share button of a page that draws it ONCE. `documentId`: the document
 * it shares (the page's document, or an entity's body); without one, only the
 * link for who has access. `path`: the object's own page, when the page open
 * now is not it (an entity drawn in the beside panel); else this page's address.
 */
export function ShareMenu({
  documentId = null,
  file,
  path,
}: {
  documentId?: string | null;
  file?: StoredMediaRef | null;
  path?: string | null;
}) {
  return (
    <WithShare documentId={documentId} file={file}>
      {(share) => (
        <>
          <ShareLiveRegion share={share} />
          <ShareMenuView
            link={currentShareLink(path)}
            share={share}
            documentId={documentId}
          />
        </>
      )}
    </WithShare>
  );
}
