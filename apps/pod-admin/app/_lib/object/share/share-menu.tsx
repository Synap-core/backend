"use client";

/**
 * Share: ONE button in an object page's header (a text document's header has
 * the Page button instead, whose panel draws the same `ShareSections`:
 * `_lib/personalize`) (founder, 11 Dec 2026, pod
 * document 1e8a8cf7). It replaces the reader bar's Copy link and the
 * document header's Export button; its popover holds two sections, each in
 * plain words.
 *
 *   Link for people who already have access
 *                      who can open it, said honestly (this pod's private
 *                      address), then Copy link (`CopyButton`): the popover's
 *                      one filled action unless somebody can be invited here.
 *                      What the clipboard did is said in Share's live region
 *                      ("Link copied"), and a refusal is also a line in the
 *                      popover: a button's text change alone may go unheard.
 *   Public link        a document only: a frozen copy anyone with the link
 *                      can read, published, updated and stopped here
 *                      (`public-section.tsx`).
 *   Download a copy    a document only: PDF, Markdown (.md), Print
 *                      (`../export/download-section.tsx`).
 *
 * Share with a person (a VIEW with a project, `person-section.tsx`): an email
 * field, and Invite, the one filled action once an address is typed; who can already view
 * sits below it. Copy link steps down to a flat button there. What the share is NEVER becomes a second
 * status chip (one chip per header): the button's own text says the one
 * thing it carries, "Making the PDF…" while a PDF is being made.
 *
 * ONE state per page (`WithShare`), held OUTSIDE every popover: a page that
 * draws Share twice (the reader bar, and its ⋯ menu below `sm`) passes the
 * same state to both, and draws ONE live region (`ShareLiveRegion`) outside
 * both, so closing a popover never drops a PDF run, its mark or what is said.
 *
 * Keyboard and screen reader: the trigger's name is its visible text; the
 * popover is a dialog named "Share", it closes on Esc and gives focus back
 * to the trigger (React Aria, through HeroUI).
 */

import { useId, useState, type ReactNode } from "react";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
} from "@heroui/react";
import { Share2 } from "lucide-react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { CopyButton } from "../../copy-button";
import { exportT } from "../export/copy";
import {
  DownloadSection,
  useDocumentDownload,
  type DocumentDownload,
} from "../export/download-section";
import {
  PersonSection,
  usePersonShare,
  type PersonShare,
  type PersonSubject,
} from "./person-section";
import {
  PagePeopleSection,
  usePagePeople,
  type PagePeople,
} from "./page-people-section";
import {
  NotSendable,
  WhatGoesOut,
  offeredFor,
  usePageSending,
  type PageSending,
} from "./page-sending";
import {
  PublicSection,
  usePublicCopy,
  type PublicCopy,
} from "./public-section";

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
  /** What Share last did, for its live region. */
  said: string;
  /** The clipboard refused the link: the popover says so. */
  copyFailed: boolean;
  onCopyResult: (ok: boolean) => void;
}

/** What Copy link did: said once, and a refusal kept as a line. */
function useLinkShare(): Omit<
  ShareState,
  "download" | "publicCopy" | "person" | "people" | "sending"
> & {
  /** Say something in Share's live region (the Public copy section's acts). */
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

/** Holds the person section's state, only for a subject that can have one. */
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
  children,
}: {
  documentId: string;
  /** A web page only. */
  sending?: PageSending | null;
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
  children,
}: {
  documentId: string | null;
  /**
   * The document is a web page, whoever wrote it: it can be sent to a person,
   * published and made into a PDF as it is.
   */
  webPage?: boolean;
  /** The view that can be shared with a person. */
  subject?: PersonSubject | null;
  children: ShareChildren;
}) {
  if (!documentId) return <LinkShare subject={subject}>{children}</LinkShare>;
  return webPage ? (
    <WebPageShare documentId={documentId}>{children}</WebPageShare>
  ) : (
    <DocumentShare documentId={documentId}>{children}</DocumentShare>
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

/** Somebody can be invited here, or that is still being asked. */
const takesAddress = ({ read }: PagePeople): boolean =>
  read.state === "idle" ||
  read.state === "loading" ||
  (read.state === "read" && read.data.allowed);

/** Somebody has the page, or whether anybody does could not be read. */
const hasPeople = ({ read, failure, stopped }: PagePeople): boolean =>
  read.state === "failed" ||
  (read.state === "read" && read.data.people.length > 0) ||
  failure !== null ||
  stopped;

/** A copy is public, or whether one is could not be read. */
const hasPublicCopy = ({ view, failure }: PublicCopy): boolean =>
  ["live", "confirmStop", "unread"].includes(view.kind) || failure !== null;

/** Share's sections, one under the other: the popover's body, and the Page panel's. */
export function ShareSections({
  link,
  audience,
  share,
  publicNote,
  onPdf,
  made = true,
  spaceName = null,
}: {
  link: string;
  /** What the link opens, for the audience line. */
  audience: "document" | "page";
  share: ShareState;
  /** What a public copy would show that its owner should know, beside Publish. */
  publicNote?: ReactNode;
  /** A web page's PDF is looked at first: PDF leads there, not to the run. */
  onPdf?: () => void;
  /** A web page made from a document (`PagePeopleSection`). */
  made?: boolean;
  spaceName?: string | null;
}) {
  const t = exportT();
  const linkHeadingId = useId();
  const { person, sending } = share;
  // A page is sent only once what goes out is known, and never when it is a
  // part of something else.
  const offered = sending
    ? offeredFor(sending, made)
    : { send: true, pdf: true };
  // Who has it, and Stop, are always there: only what is new waits.
  const people =
    offered.send || (share.people && hasPeople(share.people))
      ? share.people
      : null;
  const publicCopy =
    offered.send || (share.publicCopy && hasPublicCopy(share.publicCopy))
      ? share.publicCopy
      : null;
  const download = offered.pdf ? share.download : null;
  // One filled action at most: the next move. Under an empty address there is
  // none yet; once somebody is named it is theirs (Invite, or a copy to send),
  // and Copy link only when nobody can be, or needs to be, invited.
  const linkFilled = person
    ? person.copies.state === "refused" ||
      (person.email.trim() !== "" && !person.hasNextMove)
    : !(offered.send && people && takesAddress(people));
  return (
    <div className="flex w-full flex-col gap-4">
      {/* A web page: a person first, then what else there is. */}
      {sending && <NotSendable sending={sending} />}
      {people && (
        <PagePeopleSection
          people={people}
          sending={sending}
          made={made}
          maySend={offered.send}
        />
      )}
      {sending && offered.send && <WhatGoesOut sending={sending} />}
      <section
        aria-labelledby={linkHeadingId}
        className={`flex flex-col items-start gap-2 ${sending ? "border-t border-foreground/[0.06] pt-4" : ""}`}
      >
        <h2
          id={linkHeadingId}
          className="type-caption font-medium text-foreground"
        >
          {t("share.link.title")}
        </h2>
        <p className="type-meta leading-relaxed text-foreground/65">
          {t(
            audience === "document"
              ? "share.link.audience.document"
              : "share.link.audience.page"
          )}
        </p>
        <CopyButton
          text={link}
          label={t("share.link.copy")}
          copiedLabel={t("share.link.copied")}
          color={linkFilled ? "primary" : "default"}
          variant={linkFilled ? "solid" : "flat"}
          onResult={share.onCopyResult}
        />
        {share.copyFailed && (
          <p
            className="type-meta leading-relaxed text-danger"
            data-share-copy-failed=""
          >
            {t("share.link.copyFailed")}
          </p>
        )}
      </section>
      {person && (
        <div className="border-t border-foreground/[0.06] pt-4">
          <PersonSection person={person} />
        </div>
      )}
      {publicCopy && (
        <div className="border-t border-foreground/[0.06] pt-4">
          <PublicSection
            copy={publicCopy}
            sending={sending}
            maySend={offered.send}
            opensAbove={
              people?.read.state === "read" && people.read.data.allowed
            }
            spaceName={spaceName}
          />
          {publicNote}
        </div>
      )}
      {download && (
        <div className="border-t border-foreground/[0.06] pt-4">
          <DownloadSection
            state={download.state}
            receipt={download.receipt}
            onAction={(key) =>
              key === "pdf" && onPdf ? onPdf() : download.onAction(key)
            }
          />
        </div>
      )}
    </div>
  );
}

/** The button and its popover, from a page's Share state: no reads. */
export function ShareMenuView({
  link,
  audience,
  share,
  iconOnly = false,
}: {
  link: string;
  /** What the link opens, for the audience line. */
  audience: "document" | "page";
  share: ShareState;
  /**
   * The icon alone, named by its label: a window control over a page cell
   * (`page-window.ts`), whose room on the cell's top row is a fixed size.
   */
  iconOnly?: boolean;
}) {
  const t = exportT();
  const label = resolveActionLabel(
    "share",
    "imperative",
    ambientCatalogLocale()
  );
  const running = share.download?.state.running ?? false;
  return (
    <span className="inline-flex shrink-0" data-share-menu="">
      <Popover
        placement="bottom-end"
        onOpenChange={(open) => {
          if (open) openShare(share);
        }}
      >
        <PopoverTrigger>
          {iconOnly ? (
            <Button
              isIconOnly
              size="sm"
              variant="light"
              radius="full"
              aria-label={running ? t("share.running") : label}
              title={label}
              className="bg-background/80 backdrop-blur-sm"
            >
              {running ? (
                <Spinner size="sm" color="current" aria-hidden />
              ) : (
                <Share2 className="h-4 w-4" aria-hidden />
              )}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="bordered"
              radius="md"
              startContent={
                running ? (
                  <Spinner size="sm" color="current" aria-hidden />
                ) : (
                  <Share2 className="h-3.5 w-3.5" aria-hidden />
                )
              }
            >
              {/* While a PDF is being made the button says so; its name is its text. */}
              {running ? t("share.running") : label}
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent
          aria-label={label}
          className="min-w-[260px] max-w-[min(92vw,360px)] p-0"
        >
          <div className="p-4">
            <ShareSections link={link} audience={audience} share={share} />
          </div>
        </PopoverContent>
      </Popover>
    </span>
  );
}

/**
 * The Share button of a page that draws it ONCE. `documentId`: the document
 * a copy is made of (the page's document, or an entity's body); without one,
 * only Send a link. `path`: the object's own page, when the page open now is
 * not it (an entity drawn in the beside panel); else this page's address.
 */
export function ShareMenu({
  documentId,
  path,
  audience = documentId && !path ? "document" : "page",
}: {
  documentId?: string | null;
  path?: string | null;
  audience?: "document" | "page";
}) {
  return (
    <WithShare documentId={documentId ?? null}>
      {(share) => (
        <>
          <ShareLiveRegion share={share} />
          <ShareMenuView
            link={currentShareLink(path)}
            audience={audience}
            share={share}
          />
        </>
      )}
    </WithShare>
  );
}
