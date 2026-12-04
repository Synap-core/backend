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
 *         object), then the title and its kind noun. Right: Share (copy
 *         this page's link), the page's own doors ("Open in app"), and ⋯.
 *         The title is never a door: the mark is.
 *   ⋯     what the card showed around the content: its facts, who is signed
 *         in and on which pod, and Advanced; a view's sentence too. Below `sm`
 *         it also holds Share and the doors, which leave the bar to the title.
 *         A document's sentence stays in sight: it says whether this is the
 *         document or a copy of a live one (founder Q8, 3 Nov 2026), and
 *         what the reader may do there, which a reader must not have to dig
 *         for. Over a page that fills the window (a document Synap's editor
 *         draws, its own title and column), it sits in the bar after the
 *         kind (founder, 4 Dec 2026: never a line floating over the page),
 *         and in the ⋯ below `md`; over the document frame, one quiet line
 *         above the body.
 *   body  the rest of the window, owning its scroll: no card, no box inside a
 *         box, no second scrollbar. A view fills the width; a document reads
 *         at the document frame (page grammar §2).
 *
 * Keyboard: the bar's order is mark → actions → ⋯ (the title is text); the ⋯
 * popover closes on Esc and gives focus back to its button (React Aria).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { StatusPill } from "../(admin)/components/status-pill";
import { CopyButton } from "../_lib/copy-button";
import { HostName } from "../_lib/host-name";
import { SynapLockup } from "../_lib/brand/synap-mark";
import { useReceiverIdentity } from "../_lib/receiver-shell";
import { AdvancedPanel } from "../_lib/object/advanced-panel";
import { FactsGrid } from "../_lib/object/facts-grid";
import { kindLabel } from "../_lib/object/kind-icon";
import type { ObjectPageProps } from "../_lib/object/object-page";
import { FillBottomGapContext } from "../_lib/object/content/module-frame";
import { navHref } from "../../lib/console-nav";
import { openT } from "./copy";
import {
  READER_FILL_BOTTOM_GAP,
  readerBodyClass,
  type ReaderLayout,
} from "./reader-model";

/** This page's own address, read once mounted (there is no window on the server). */
function usePageHref(): string {
  const [href, setHref] = useState("");
  useEffect(() => setHref(window.location.href), []);
  return href;
}

export function OpenReader({
  layout,
  header,
  facts,
  advanced,
  children,
}: Pick<ObjectPageProps, "header" | "facts" | "advanced" | "children"> & {
  layout: ReaderLayout;
}) {
  const t = openT();
  const { podHost, identity, canGoHome } = useReceiverIdentity();
  // A document's sentence reads in sight, never only in the ⋯: in the bar
  // over a filling page, above the body at the document frame.
  const sentenceInSight = layout === "document" || header.kind === "document";
  const sentenceInBar = layout === "fill" && header.kind === "document";
  const href = usePageHref();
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
  const share = (
    <CopyButton
      text={href}
      label={t("reader.share")}
      copiedLabel={t("reader.shareCopied")}
      ariaLabel={t("reader.share.aria")}
      variant="light"
    />
  );
  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-foreground/[0.06] px-3 sm:gap-3 sm:px-4">
        <SynapLockup
          href={canGoHome ? navHref("home") : undefined}
          compactWordmark
        />
        <span aria-hidden className="h-4 w-px shrink-0 bg-foreground/10" />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {parents.length > 0 && (
            <nav
              aria-label={t("reader.trail.aria")}
              className="flex min-w-0 max-w-[45%] shrink items-center gap-2"
            >
              {parents.map((crumb, i) => (
                <span
                  key={`${crumb.label}-${i}`}
                  className="flex min-w-0 items-center gap-2"
                >
                  {crumb.href ? (
                    <Link
                      href={crumb.href}
                      className="min-w-0 truncate rounded-sm text-[13px] text-foreground/65 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                    >
                      {crumb.label}
                    </Link>
                  ) : (
                    <span className="min-w-0 truncate text-[13px] text-foreground/65">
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
          <h1 className="min-w-0 truncate text-[14px] font-medium text-foreground">
            {header.title}
          </h1>
          {header.title !== noun && (
            <span className="hidden shrink-0 text-[12.5px] text-foreground/60 sm:inline">
              {noun}
            </span>
          )}
          {header.summary && sentenceInBar && (
            <span className="hidden min-w-0 shrink truncate text-[12.5px] text-foreground/50 md:inline">
              {header.summary}
            </span>
          )}
          {header.status && (
            <StatusPill
              kind={header.status.kind}
              label={header.status.label}
              icon={header.status.icon}
              className="shrink-0"
            />
          )}
        </div>
        <div className="hidden shrink-0 items-center gap-2 sm:flex">
          {share}
          {doors}
        </div>
        <Popover placement="bottom-end">
          <PopoverTrigger>
            <Button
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
                {share}
                {doors}
              </div>
              {header.summary && (!sentenceInSight || sentenceInBar) && (
                <p
                  className={`text-[13px] leading-relaxed text-foreground/70${sentenceInBar ? " md:hidden" : ""}`}
                >
                  {header.summary}
                </p>
              )}
              {facts && facts.length > 0 && (
                <FactsGrid facts={facts} columns={2} />
              )}
              {(podHost || identity) && (
                <div className="flex flex-col gap-1 border-t border-foreground/[0.06] pt-3 text-[12px] text-foreground/65">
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
            <>
              {header.summary && (
                <p className="mb-4 text-[13px] leading-relaxed text-foreground/65">
                  {header.summary}
                </p>
              )}
              {children}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
