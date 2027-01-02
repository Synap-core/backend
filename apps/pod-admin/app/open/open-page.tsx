"use client";

/**
 * `PageReader` — a cell that IS its object's page (frame contract 37,
 * `presentation: page`: a channel's room, a cell chosen for an object) on `/open/<kind>/<id>`: the reader's fill body
 * (`readerLayout(kind, {drawn: true, page: true})`) with NO bar. The cell
 * gets the whole window and owns its scroll; the host keeps only its window
 * controls over the cell's top row (`page-window.ts`):
 *
 *   1024 px and up  top-left the Synap mark (Home, for a member); top-right
 *                   Side panel (a member, a kind that opens beside: back to
 *                   the page it came from with it beside, or Home with it
 *                   beside), More (the person's switch, "Always open in
 *                   this tab" and back) and Share (who the link reaches,
 *                   Copy link)
 *   under 1024 px   top-left Back; top-right Side panel and More where a
 *                   panel fits (640 px and up: it lies over the page), Share
 *
 * The controls are the host's: they work while the frame loads, fails or
 * never starts. The cell is told where it sits (`placement: "page"`) and how
 * much of its top row they take (`hostInset`); another width that changes
 * the controls is another frame start (the init is read once).
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, PanelRight } from "lucide-react";
import { SynapMark } from "../_lib/brand/synap-mark";
import { appT } from "../_lib/copy";
import { useReceiverIdentity } from "../_lib/receiver-shell";
import { FillRegionContext } from "../_lib/object/content/fill-height";
import {
  ShareLiveRegion,
  ShareMenuView,
  WithShare,
  currentShareLink,
} from "../_lib/object/share/share-menu";
import { ObjectComment } from "../_lib/object/object-comment";
import type { ObjectFramePage } from "../_lib/object/views/object-frame";
import {
  pageCellPlaceKey,
  pageWindowControls,
  sidePanelHref,
  windowControlsInset,
  type PageCellPlace,
  type PageWindowEnd,
  type PageWindowStart,
} from "../_lib/object/views/page-window";
import {
  WindowButton,
  WindowControls,
} from "../_lib/object/views/page-window-controls";
import { besideTarget } from "../_lib/beside/beside-model";
import { useBeside } from "../_lib/beside/beside-host";
import { CATALOGS as BESIDE_CATALOGS } from "../_lib/beside/copy";
import { useT } from "../../lib/i18n/locale-provider";
import { LG_UP, SM_UP, useMediaQuery } from "../../lib/use-media-query";
import { BesideSwitchControl } from "../_lib/beside/beside-switch";
import { navHref } from "../../lib/console-nav";
import { readerLayout } from "./reader-model";

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function PageReader({ kind, id, title, cell }: ObjectFramePage) {
  const router = useRouter();
  const t = useT(BESIDE_CATALOGS);
  const { canGoHome } = useReceiverIdentity();
  const wide = useMediaQuery(LG_UP);
  const fits = useMediaQuery(SM_UP);
  const beside = useBeside();
  const home = navHref("home");
  const controls = pageWindowControls({
    placement: "page",
    wide,
    fits,
    canGoHome: canGoHome === true,
    besideable: besideTarget(kind, id) !== null,
    switchable: beside !== null,
    commentable: kind === "view",
  });
  const place: PageCellPlace = {
    placement: "page",
    hostInset: windowControlsInset(controls),
  };
  const back = () => {
    if (window.history.length > 1) router.back();
    else router.push(canGoHome ? home : "/");
  };
  const sidePanel = () => {
    const href = sidePanelHref(sessionStore(), kind, id, home);
    if (href) router.push(href);
  };
  const markSize = 20;
  const start = (control: PageWindowStart) => {
    switch (control) {
      case "home":
        return (
          <Link
            key="home"
            href={home}
            aria-label={appT()("brand.home")}
            title={appT()("brand.home")}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-background/80 backdrop-blur-sm hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <SynapMark size={markSize} />
          </Link>
        );
      case "mark":
        return (
          <span key="mark" className="flex h-8 w-8 items-center justify-center">
            <SynapMark size={markSize} label="Synap" />
          </span>
        );
      case "back":
        return (
          <WindowButton
            key="back"
            label={t("panel.back")}
            Icon={ArrowLeft}
            onPress={back}
          />
        );
    }
  };
  return (
    <WithShare
      documentId={null}
      subject={
        kind === "view" ? { resourceType: "view", resourceId: id } : null
      }
    >
      {(share) => {
        const end = (control: PageWindowEnd) => {
          switch (control) {
            case "side-panel":
              return (
                <WindowButton
                  key="side-panel"
                  label={t("panel.sidePanel")}
                  Icon={PanelRight}
                  onPress={sidePanel}
                />
              );
            case "more":
              return <BesideSwitchControl key="more" />;
            case "comment":
              return (
                <ObjectComment
                  key="comment"
                  object={{ type: "view", id }}
                  overlay
                />
              );
            case "share":
              return (
                <ShareMenuView
                  key="share"
                  link={currentShareLink(null)}
                  share={share}
                  iconOnly
                />
              );
            // Only the side panel draws these (`BesidePage`).
            case "full-screen":
            case "close":
              return null;
          }
        };
        return (
          <div
            className="relative flex h-dvh flex-col overflow-hidden"
            data-page-cell="page"
          >
            <ShareLiveRegion share={share} />
            <WindowControls
              label={t("panel.window")}
              start={controls.start.map(start)}
              end={controls.end.map(end)}
            />
            <main
              aria-label={title}
              className="flex min-h-0 flex-1 flex-col"
              data-reader={
                readerLayout(kind, { drawn: true, page: true }) ?? undefined
              }
            >
              {/* The window bounds it: the cell stretches to its foot. */}
              <FillRegionContext.Provider value>
                <div
                  key={pageCellPlaceKey(place)}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  {cell(place)}
                </div>
              </FillRegionContext.Provider>
            </main>
          </div>
        );
      }}
    </WithShare>
  );
}
