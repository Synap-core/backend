"use client";

/**
 * The beside panel's own drawing: its head (what it holds, Open as a page,
 * More, Close), its keys (`beside-keys.ts`) and the slot its body goes in.
 * Kept apart from the kinds' views (`beside-panel.tsx` mounts them), so the
 * head can be drawn and checked on its own.
 *
 * A body that is a page cell (`pageBody`, `BesidePage`) gets the panel
 * whole: no head row and no More menu here (the cell's own ⋯ is the one;
 * Copy link is Share and the switch is More in full screen), no
 * padding, no scroll of the panel's own (the cell owns its scroll). The
 * heading stays, read by assistive technology only: it still names the
 * panel and takes the focus when the person opened it.
 */

import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import {
  ChevronsLeft,
  ChevronsRight,
  Maximize2,
  MoreHorizontal,
  X,
} from "lucide-react";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { openPath } from "../../open/open-shell";
import {
  besideMenu,
  besideObject,
  opensBesideOnClick,
  type BesideMenuItem,
  type BesideTarget,
} from "./beside-model";
import { besideKeyAction, isTextEntry } from "./beside-keys";
import { CATALOGS } from "./copy";
import {
  BESIDE_WIDTH_MIN,
  besideWidthSlot,
  clampWidth,
  maxWidth,
  readWidth,
  toggledWidth,
  widthFromDrag,
  widthFromKey,
  writeWidth,
} from "./beside-width-model";

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const MENU_WORD = {
  "copy-link": "panel.copyLink",
  "switch-off": "panel.switch.off",
  "switch-on": "panel.switch.on",
} as const satisfies Record<BesideMenuItem, keyof typeof CATALOGS.en>;

/** Where the panel sits: in the console's row, or beside an `/open` page. */
export type BesidePlacement = "shell" | "page";

/**
 * The panel never scrolls itself: its inner column does (`data-beside-scroll`),
 * so the resize handle on its edge stays put while the content scrolls.
 */
const PLACEMENT_CLASS: Record<BesidePlacement, string> = {
  // A column of the console's row, scrolling on its own like `<main>`.
  shell: "min-h-0 overflow-hidden",
  // Beside a receiver page: it stays in view while the page scrolls.
  page: "sticky top-0 h-dvh self-start overflow-hidden",
};

/**
 * From 640 to 1024 px, in any placement: OVER the page, at the window's
 * right edge, the page left drawn under it (no room for both side by side).
 */
const OVERLAY_CLASS =
  "fixed inset-y-0 right-0 z-40 h-dvh max-w-full bg-background";

export interface BesidePanelProps {
  target: BesideTarget;
  placement: BesidePlacement;
  /** The off switch: whether objects open beside for this person. */
  on: boolean;
  /**
   * Offer turning the switch off: only where the person can turn it back
   * on (`BesideDoor.canSwitchOff`). Turning it back on is always offered.
   */
  canSwitchOff: boolean;
  /** True once after the person opened it: focus moves to its heading. */
  takeFocus?: () => boolean;
  /** The body is a page cell: no head row, no padding (`BesidePage`). */
  pageBody?: boolean;
  /** Over the page (640 to 1024 px), not beside it. */
  overlay?: boolean;
  onClose: () => void;
  onOpenPage: () => void;
  onCopyLink: () => void;
  onToggle: () => void;
  children: ReactNode;
}

/** The panel itself: its head, its keys and its body. */
export function BesidePanel({
  target,
  placement,
  on,
  canSwitchOff,
  takeFocus,
  pageBody = false,
  overlay = false,
  onClose,
  onOpenPage,
  onCopyLink,
  onToggle,
  children,
}: BesidePanelProps) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // The time panel's own word; every other kind's noun is the vocabulary's.
  const noun =
    target.kind === "time"
      ? t("panel.time")
      : resolveObjectNoun(target.kind, locale);
  const about = besideObject(target);
  // The width the person chose (kept per browser). The server renders the
  // default; the remembered one applies before the first paint (layout
  // effect), so the panel never opens at one width and then jumps.
  const slot = besideWidthSlot(target.kind);
  const [width, setWidth] = useState(slot.start);
  // Unknown on the server: the separator states no maximum until it is.
  const [winWidth, setWinWidth] = useState<number | null>(null);
  // What the person chose, unclamped by a narrow window: a window that
  // widens again gives the panel back its chosen width.
  const preferred = useRef(slot.start);
  const drag = useRef<{ x: number; width: number; last: number } | null>(null);
  useLayoutEffect(() => {
    preferred.current = readWidth(store(), besideWidthSlot(target.kind));
    const fit = () => {
      setWinWidth(window.innerWidth);
      setWidth(clampWidth(preferred.current, window.innerWidth));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [target.kind]);
  const commit = (next: number) => {
    preferred.current = next;
    setWidth(next);
    writeWidth(store(), slot, next);
  };
  const onHandleKey = (event: KeyboardEvent<HTMLElement>) => {
    const next = widthFromKey(
      width,
      event.key,
      window.innerWidth,
      event.shiftKey
    );
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    commit(next);
  };
  // Only the primary button drags: a right-click opens no drag the context
  // menu could leave armed.
  const onHandleDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, width, last: width };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  };
  const onHandleMove = (event: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    d.last = widthFromDrag(d.width, d.x, event.clientX, window.innerWidth);
    setWidth(d.last);
  };
  const onHandleUp = (event: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    commit(widthFromDrag(d.width, d.x, event.clientX, window.innerWidth));
  };
  // A drag the browser took over (a gesture, the OS) carries no position
  // worth trusting (`clientX` is often 0): the width goes back to where the
  // drag started, and nothing is remembered.
  const onHandleCancel = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setWidth(d.width);
  };
  // Capture lost mid-drag (refused, or the element went away): keep the last
  // width the person saw, so no drag stays armed.
  const onHandleLostCapture = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    commit(d.last);
  };
  const rail = width <= BESIDE_WIDTH_MIN;
  const page = openPath(about.kind, about.id);

  // Opened (or replaced) by the person: their focus follows the object.
  // Opened by the address alone (a reload, a copied link): focus stays.
  useEffect(() => {
    if (takeFocus?.()) heading.current?.focus({ preventScroll: true });
  }, [target.kind, target.id, takeFocus]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const action = besideKeyAction({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      defaultPrevented: event.defaultPrevented,
      isComposing: event.nativeEvent.isComposing,
      inTextEntry: isTextEntry(event.target),
      macLike: /Mac|iPhone|iPad/.test(navigator.platform),
    });
    if (!action) return;
    event.preventDefault();
    if (action === "close") onClose();
    else onOpenPage();
  };

  return (
    <aside
      aria-labelledby={headingId}
      onKeyDown={onKeyDown}
      data-beside-kind={target.kind}
      className={[
        "beside-panel relative flex shrink-0 flex-col border-l border-foreground/[0.06]",
        overlay
          ? `${OVERLAY_CLASS} overflow-hidden`
          : PLACEMENT_CLASS[placement],
      ].join(" ")}
      style={overlay ? { width: slot.start } : { width }}
      data-page-body={pageBody ? "" : undefined}
      data-beside-overlay={overlay ? "" : undefined}
    >
      {overlay ? null : (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("panel.resize")}
          aria-valuenow={width}
          aria-valuemin={BESIDE_WIDTH_MIN}
          aria-valuemax={winWidth === null ? undefined : maxWidth(winWidth)}
          tabIndex={0}
          data-beside-resize=""
          onKeyDown={onHandleKey}
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={onHandleCancel}
          onLostPointerCapture={onHandleLostCapture}
          onDoubleClick={() => commit(slot.start)}
          className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize touch-none hover:bg-foreground/[0.12] focus-visible:bg-foreground/[0.12] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        />
      )}
      {/* The one scroller: the header and body scroll together, as before;
          a page cell (the room) owns its own scroll. */}
      <div
        data-beside-scroll=""
        className={`flex min-h-0 flex-1 flex-col ${pageBody ? "overflow-hidden" : "overflow-y-auto"}`}
      >
        {pageBody ? (
          <h2 id={headingId} ref={heading} tabIndex={-1} className="sr-only">
            {noun}
          </h2>
        ) : (
          <div className="flex items-center gap-1 border-b border-foreground/[0.06] px-4 py-2">
            <h2
              id={headingId}
              ref={heading}
              tabIndex={-1}
              className="min-w-0 flex-1 truncate rounded-sm type-caption font-medium text-foreground/65 focus:outline-none"
            >
              {noun}
            </h2>
            {target.kind === "time" && !overlay && (
              <Button
                isIconOnly
                size="sm"
                variant="light"
                radius="full"
                data-beside-widen=""
                aria-label={t(rail ? "panel.widen" : "panel.narrow")}
                title={t(rail ? "panel.widen" : "panel.narrow")}
                onPress={() => commit(toggledWidth(width, window.innerWidth))}
              >
                {rail ? (
                  <ChevronsLeft aria-hidden className="h-4 w-4" />
                ) : (
                  <ChevronsRight aria-hidden className="h-4 w-4" />
                )}
              </Button>
            )}
            <Button
              as={Link}
              href={page}
              isIconOnly
              size="sm"
              variant="light"
              radius="full"
              aria-label={t("panel.openPage")}
              title={t("panel.openPage")}
              // A room's page stays full only when asked for: a plain click
              // goes through the panel's own Full screen (`onOpenPage`
              // marks it), and the room click guard leaves this link alone.
              data-open-as-page=""
              onClick={(event) => {
                if (!opensBesideOnClick(event)) return;
                event.preventDefault();
                onOpenPage();
              }}
            >
              <Maximize2 aria-hidden className="h-4 w-4" />
            </Button>
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  radius="full"
                  aria-label={t("panel.more")}
                  title={t("panel.more")}
                >
                  <MoreHorizontal aria-hidden className="h-4 w-4" />
                </Button>
              </DropdownTrigger>
              <DropdownMenu aria-label={t("panel.more")}>
                {besideMenu(on, canSwitchOff).map((item) => (
                  <DropdownItem
                    key={item}
                    onPress={item === "copy-link" ? onCopyLink : onToggle}
                  >
                    {t(MENU_WORD[item])}
                  </DropdownItem>
                ))}
              </DropdownMenu>
            </Dropdown>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              radius="full"
              aria-label={t("panel.close")}
              title={t("panel.close")}
              onPress={onClose}
            >
              <X aria-hidden className="h-4 w-4" />
            </Button>
          </div>
        )}
        <div
          className={
            pageBody
              ? "relative flex min-h-0 flex-1 flex-col"
              : `flex flex-col px-4 ${target.kind === "time" ? "py-3" : "py-5"}`
          }
        >
          {children}
        </div>
      </div>
    </aside>
  );
}
