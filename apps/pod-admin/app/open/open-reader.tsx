"use client";

/**
 * `OpenReader` — big content on `/open/<type>/<id>` read in the whole window
 * (founder, 27 Nov 2026), instead of inside the receiver card: a view, a
 * bento, a whiteboard, a document, an HTML page. Which objects read here is
 * decided ONCE, in `reader-model.ts`; every other object and every other state
 * keeps the card (`open-shell.tsx`).
 *
 *   bar   left: the Synap mark (Home, only for a member or an admin:
 *         `canGoHome`), then the trail back when the page opened from
 *         another object (its parents, each a door: a surface opened on its
 *         object), then the title and its kind noun.
 *         Right: Share (founder, 11 Dec 2026: ONE button, and one list it
 *         opens: `ShareMenuView` over one `WithShare`), the page's own doors ("Open in
 *         app"), and ⋯. A text document has the Page button in Share's
 *         place, and a web page its own filled Share (`shareDoor`),
 *         at every width: it is the page's next move. The title is never a door: the mark is.
 *         Beside Share, the page's one mode button: Edit, Done, or the way
 *         back to reading.
 *   ⋯     the other looks of the page, one entry each ("View source", then
 *         "Back to reading": founder, 31 Dec 2026, replacing the Read ·
 *         Source tabs), then what the card showed around the content: its sentence, its facts,
 *         who is signed in and on which pod, and Advanced. Below `sm` it also
 *         holds Share and the doors, which leave the bar to the title.
 *   body  the rest of the window, owning its scroll: no card, no box inside a
 *         box, no second scrollbar. A view and a stored HTML page fill the
 *         width; a document the console reads reads at the document frame
 *         (page grammar §2).
 *
 * Keyboard: the bar's order is mark → actions → mode button → Share → ⋯ (the
 * title is text); the ⋯ popover closes on Esc and gives focus back to its button
 * (React Aria).
 */

import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@heroui/react";
import { ArrowLeft, Check, Code2, MoreHorizontal, Pencil } from "lucide-react";
import { StatusPill } from "../(admin)/components/status-pill";
import { HostName } from "../_lib/host-name";
import { SynapLockup } from "../_lib/brand/synap-mark";
import { useReceiverIdentity } from "../_lib/receiver-shell";
import { AdvancedPanel } from "../_lib/object/advanced-panel";
import { FactsGrid } from "../_lib/object/facts-grid";
import { kindLabel } from "../_lib/object/kind-icon";
import { ObjectComment } from "../_lib/object/object-comment";
import type { ObjectPageProps } from "../_lib/object/object-page";
import { FillBottomGapContext } from "../_lib/object/content/fill-height";
import type { StoredMediaRef } from "../_lib/media/stored-media-model";
import type { PersonSubject } from "../_lib/object/share/use-person-share";
import {
  ShareLiveRegion,
  ShareMenuView,
  WithShare,
  currentShareLink,
  type ShareState,
} from "../_lib/object/share/share-menu";
import { navHref } from "../../lib/console-nav";
import { openT } from "./copy";
import {
  READER_FILL_BOTTOM_GAP,
  readerBodyClass,
  type ReaderLayout,
} from "./reader-model";

/**
 * How the page's body can be looked at (a document: read, edit, source):
 * exactly one chosen, `read` at rest. Words come from the page's catalog.
 *
 *   edit      a button beside Share, tinted, at every width; Done while on
 *             (founder, 30 Dec 2026: a small segment went unseen)
 *   the rest  an entry of ⋯ each. While one is on, that entry and a quiet
 *             button in Edit's place both lead back to reading
 */
export interface ReaderModes {
  /** What the entries in ⋯ are, for assistive technology. */
  label: string;
  options: readonly { key: string; label: string }[];
  active: string;
  onSelect: (key: string) => void;
}

type OpenReaderProps = Pick<
  ObjectPageProps,
  "header" | "facts" | "advanced" | "children"
> & {
  layout: ReaderLayout;
  modes?: ReaderModes | null;
  /**
   * Takes the kind noun's place after the title, at every width (a document's
   * switch to its pages).
   */
  nounDoor?: ReactNode;
  /** The document Share is of; none: a link only. */
  shareDocumentId?: string | null;
  /** That document is a web page (`WithShare`). */
  shareWebPage?: boolean;
  /** That document is a stored file (`WithShare`). */
  shareFile?: StoredMediaRef | null;
  /** The view a person can be invited to read (Share with a person). */
  shareSubject?: PersonSubject | null;
  /** The bar's one door to sharing, in Share's place (a document's Page button). */
  shareDoor?: (share: ShareState) => ReactNode;
};

export function OpenReader(props: OpenReaderProps) {
  // ONE Share state for the page, held here, outside both popovers that
  // draw the button (the bar, and ⋯ below `sm`): closing ⋯ unmounts its
  // copy of the button, never a PDF run, its mark or the live region.
  return (
    <WithShare
      documentId={props.shareDocumentId ?? null}
      subject={props.shareSubject ?? null}
      webPage={props.shareWebPage}
      file={props.shareFile}
    >
      {(share) => <ReaderFrame {...props} share={share} />}
    </WithShare>
  );
}

function ReaderFrame({
  layout,
  header,
  facts,
  advanced,
  modes,
  nounDoor,
  shareDocumentId,
  shareWebPage,
  shareSubject,
  shareDoor,
  share: shareState,
  children,
}: OpenReaderProps & { share: ShareState }) {
  const t = openT();
  const { podHost, identity, canGoHome } = useReceiverIdentity();
  const noun = header.noun ?? kindLabel(header.kind);
  // The trail's last crumb is this page (its title is the h1).
  const parents = (header.breadcrumb ?? []).slice(0, -1);
  const doors =
    header.primaryAction || header.secondaryActions ? (
      <>
        {header.primaryAction}
        {header.secondaryActions}
      </>
    ) : null;
  const edit = modes?.options.find((o) => o.key === "edit");
  const editing = modes?.active === "edit";
  // Neither read nor edited: a look opened from ⋯.
  const away = modes && !editing && modes.active !== "read";
  const looks = editing
    ? []
    : (modes?.options.filter((o) => o.key !== "edit" && o.key !== "read") ??
      []);
  const more = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const lookAt = (key: string) => {
    setMoreOpen(false);
    modes?.onSelect(key);
  };
  const statusPill = header.status ? (
    <StatusPill
      kind={header.status.kind}
      label={header.status.label}
      icon={header.status.icon}
      className="shrink-0"
    />
  ) : null;
  const share = shareDoor ? null : (
    <ShareMenuView
      link={currentShareLink(null)}
      share={shareState}
      documentId={shareDocumentId}
    />
  );
  // A view, or a web page: a text document has its comments in its margin.
  const commentOn =
    shareSubject?.resourceType === "view"
      ? { type: "view" as const, id: shareSubject.resourceId }
      : shareWebPage && shareDocumentId
        ? { type: "document" as const, id: shareDocumentId }
        : null;
  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <header
        className={`flex shrink-0 items-center gap-2 border-b border-foreground/[0.06] px-3 sm:h-12 sm:gap-3 sm:px-4 ${
          // A phone's bar with a switch is two lines: what is open keeps the
          // first, the trail and the switch stand under it.
          nounDoor ? "max-sm:flex-wrap max-sm:gap-y-1 max-sm:py-2" : "h-12"
        }`}
      >
        <SynapLockup
          href={canGoHome ? navHref("home") : undefined}
          compactWordmark
        />
        <ShareLiveRegion share={shareState} />
        <span aria-hidden className="h-4 w-px shrink-0 bg-foreground/10" />
        <div
          className={`flex min-w-0 flex-1 items-center gap-2 ${nounDoor ? "max-sm:contents" : ""}`}
        >
          {nounDoor && (
            <span aria-hidden className="order-1 basis-full sm:hidden" />
          )}
          {parents.length > 0 && (
            <nav
              aria-label={t("reader.trail.aria")}
              className={`flex min-w-0 max-w-[45%] shrink items-center gap-2 ${nounDoor ? "max-sm:order-2" : ""}`}
            >
              {parents.map((crumb, i) => (
                <span
                  key={`${crumb.label}-${i}`}
                  className="flex min-w-0 items-center gap-2"
                >
                  {crumb.href ? (
                    <Link
                      href={crumb.href}
                      className="min-w-0 truncate rounded-sm type-caption text-foreground/65 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                    >
                      {crumb.label}
                    </Link>
                  ) : (
                    <span className="min-w-0 truncate type-caption text-foreground/65">
                      {crumb.label}
                    </span>
                  )}
                  <span aria-hidden className="shrink-0 text-foreground/35">
                    /
                  </span>
                </span>
              ))}
            </nav>
          )}
          {/* The title is the part that gives way: it truncates, never below
              a readable minimum, and keeps its whole text for assistive
              technology (truncation is visual) and on hover. */}
          <h1
            title={header.title}
            className={`min-w-16 truncate type-row-title font-medium text-foreground ${nounDoor ? "max-sm:flex-1" : ""}`}
          >
            {header.title}
          </h1>
          {nounDoor && (
            <div className="max-sm:order-2 sm:contents">{nounDoor}</div>
          )}
          {!nounDoor && header.title !== noun && (
            <span className="hidden shrink-0 type-meta text-foreground/60 sm:inline">
              {noun}
            </span>
          )}
          {/* Below `sm` the state mark folds into ⋯ (with Share and the
              doors), so a phone's bar keeps the title. */}
          {statusPill && (
            <span className="hidden shrink-0 sm:inline-flex">{statusPill}</span>
          )}
        </div>
        {commentOn && <ObjectComment object={commentOn} />}
        <div className="hidden shrink-0 items-center gap-2 sm:flex">
          {share}
          {doors}
        </div>
        {away && (
          <Button
            size="sm"
            variant="flat"
            radius="md"
            className="shrink-0 max-sm:min-w-0"
            startContent={<ArrowLeft aria-hidden className="h-4 w-4" />}
            aria-label={t("reader.look.back")}
            onPress={() => {
              lookAt("read");
              // This button goes with the look it leaves.
              more.current?.focus();
            }}
            data-reader-back=""
          >
            {/* A phone keeps the room for the title. */}
            <span className="sm:hidden">
              {modes.options.find((o) => o.key === "read")?.label}
            </span>
            <span className="max-sm:hidden">{t("reader.look.back")}</span>
          </Button>
        )}
        {modes && edit && !away && (
          <Button
            size="sm"
            variant="flat"
            color="primary"
            radius="md"
            // Its words in the text's own colour: the tint's on itself reads at
            // about 3:1 in the light theme.
            className="shrink-0 text-foreground max-sm:min-w-0"
            startContent={
              editing ? (
                <Check aria-hidden className="h-4 w-4 text-primary" />
              ) : (
                <Pencil aria-hidden className="h-4 w-4 text-primary" />
              )
            }
            onPress={() => modes.onSelect(editing ? "read" : "edit")}
            data-reader-edit=""
          >
            {editing ? t("reader.edit.done") : edit.label}
          </Button>
        )}
        {shareDoor?.(shareState)}
        <Popover
          placement="bottom-end"
          isOpen={moreOpen}
          onOpenChange={setMoreOpen}
        >
          <PopoverTrigger>
            <Button
              ref={more}
              isIconOnly
              size="sm"
              variant="light"
              radius="md"
              aria-label={t("reader.more.aria", { title: header.title })}
              className="shrink-0"
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="min-w-[260px] max-w-[min(92vw,420px)] p-0">
            <div className="flex w-full flex-col gap-4 p-4">
              <div className="flex flex-wrap items-center gap-2 sm:hidden">
                {statusPill}
                {share}
                {doors}
              </div>
              {modes && looks.length > 0 && (
                <div
                  role="group"
                  aria-label={modes.label}
                  className="-mx-2 flex flex-col"
                >
                  {looks.map((look) => {
                    const on = look.key === modes.active;
                    const Icon = on ? ArrowLeft : Code2;
                    return (
                      <Button
                        key={look.key}
                        size="sm"
                        variant="light"
                        radius="md"
                        className="justify-start px-2"
                        startContent={<Icon aria-hidden className="h-4 w-4" />}
                        onPress={() => lookAt(on ? "read" : look.key)}
                        data-reader-look={look.key}
                      >
                        {on ? t("reader.look.back") : look.label}
                      </Button>
                    );
                  })}
                </div>
              )}
              {header.summary && (
                <p className="type-caption leading-relaxed text-foreground/70">
                  {header.summary}
                </p>
              )}
              {facts && facts.length > 0 && (
                <FactsGrid facts={facts} columns={2} />
              )}
              {(podHost || identity) && (
                <div className="flex flex-col gap-1 border-t border-foreground/[0.06] pt-3 type-meta text-foreground/65">
                  {podHost && <HostName host={podHost} />}
                  {identity && (
                    <span className="truncate">
                      {t("reader.signedInAs", { who: identity })}
                    </span>
                  )}
                </div>
              )}
              {advanced && (
                <div className="border-t border-foreground/[0.06]">
                  <AdvancedPanel {...advanced} />
                </div>
              )}
            </div>
          </PopoverContent>
        </Popover>
      </header>
      <main className="min-h-0 flex-1 overflow-auto" data-reader={layout}>
        <div className={readerBodyClass(layout)}>
          {layout === "fill" ? (
            <FillBottomGapContext.Provider value={READER_FILL_BOTTOM_GAP}>
              {children}
            </FillBottomGapContext.Provider>
          ) : (
            children
          )}
        </div>
      </main>
    </div>
  );
}
