"use client";

/**
 * `BESIDE_FRAME`: the frame an object page draws in when it opens beside
 * another page (`ObjectFrame`, `app/_lib/object/views/object-frame.tsx`).
 * The same `ObjectPage` the kind draws everywhere, at a panel's width
 * (page grammar §4: a side panel is the same page at `sm`): no card, no
 * crumbs, and a rail read UNDER the body, since there is no room beside it.
 *
 * Loading, a failed read and the loaded page are the kind's own views; the
 * frame only adds what a panel needs: a failed read offers Try again
 * (`BesideRetryContext`, the panel reads the object again by mounting it
 * anew), and the way to the app, as every frame does.
 *
 * A cell that IS the object's page (`presentation: page`: the room) is the
 * panel's whole body (`BesidePage`): no object page, no panel head, only the
 * window controls (Full screen, Close) over the cell's top row, which work in
 * every state of the frame. No More here: the cell has its own ⋯, and one is
 * enough (founder, 22 Dec 2026); the person's switch stays in the console's
 * side nav and in full screen. The panel learns it from the body
 * (`BesidePageContext.register`), so its own head and More menu go.
 */

import { createContext, useContext, useEffect } from "react";
import { Button } from "@heroui/react";
import { Maximize2, X } from "lucide-react";
import { PageSkeleton } from "../../(admin)/components/page-header";
import { ObjectPage, type ObjectPageProps } from "../object/object-page";
import type {
  ObjectFrame,
  ObjectFramePage,
} from "../object/views/object-frame";
import type { LoadFailure } from "../object/load-failure";
import { FillBottomGapContext } from "../object/content/fill-height";
import {
  pageCellPlaceKey,
  pageWindowControls,
  windowControlsInset,
  type PageCellPlace,
} from "../object/views/page-window";
import {
  WindowButton,
  WindowControls,
} from "../object/views/page-window-controls";
import { useT } from "../../../lib/i18n/locale-provider";
import { openPath } from "../../open/open-shell";
import { BESIDE_TAB_PARAM } from "./beside-model";
import { CATALOGS } from "./copy";

/**
 * What the panel gives a page cell drawn in it: its window's two acts, and
 * the call that tells the panel its body is a page (it then draws no head).
 * Null outside a panel.
 */
export interface BesidePageWindow {
  onClose: () => void;
  onFullScreen: () => void;
  /** The body is a page cell from now until the returned call. */
  register: () => () => void;
}

export const BesidePageContext = createContext<BesidePageWindow | null>(null);

/** Where a page cell sits in the panel: `side`, and the room its controls take. */
export const BESIDE_PAGE_PLACE: PageCellPlace = {
  placement: "side",
  hostInset: windowControlsInset(
    pageWindowControls({
      placement: "side",
      wide: true,
      canGoHome: false,
      besideable: true,
    })
  ),
};

/**
 * A page cell as the panel's whole body: the cell fills the panel's height
 * and owns its scroll; Full screen and Close lie over its top row.
 */
export function BesidePage({ title, cell }: ObjectFramePage) {
  const panel = useContext(BesidePageContext);
  const t = useT(CATALOGS);
  const register = panel?.register;
  useEffect(() => register?.(), [register]);
  return (
    <div
      role="region"
      aria-label={title}
      data-page-cell="side"
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {panel && (
        <WindowControls
          label={t("panel.window")}
          start={[]}
          end={[
            <WindowButton
              key="full-screen"
              label={t("panel.fullScreen")}
              Icon={Maximize2}
              onPress={panel.onFullScreen}
            />,
            <WindowButton
              key="close"
              label={t("panel.close")}
              Icon={X}
              onPress={panel.onClose}
            />,
          ]}
        />
      )}
      {/* The panel ends at the window's foot: nothing is left under it. */}
      <FillBottomGapContext.Provider value={0}>
        <div
          key={pageCellPlaceKey(BESIDE_PAGE_PLACE)}
          className="flex min-h-0 flex-1 flex-col"
        >
          {cell(BESIDE_PAGE_PLACE)}
        </div>
      </FillBottomGapContext.Provider>
    </div>
  );
}

/** Read the object again: the panel mounts its body anew. Null: no retry. */
export const BesideRetryContext = createContext<(() => void) | null>(null);

/**
 * The page at a panel's width: what a rail holds reads after the body, in
 * its own named region, and the facts stay above the body.
 */
export function BesideObject({ rail, railLabel, ...props }: ObjectPageProps) {
  return (
    <ObjectPage {...props}>
      {props.children}
      {rail ? (
        <section
          aria-label={railLabel}
          className="flex flex-col gap-6 border-t border-foreground/[0.06] pt-6"
        >
          {rail}
        </section>
      ) : null}
    </ObjectPage>
  );
}

function BesideFailure({
  kind,
  failure,
}: {
  kind: string;
  failure: LoadFailure;
}) {
  const retry = useContext(BesideRetryContext);
  const t = useT(CATALOGS);
  return (
    <ObjectPage
      header={{
        kind,
        title: failure.title,
        summary: failure.message,
        status: { kind: "unknown", label: failure.chip },
        primaryAction: retry ? (
          <Button size="sm" variant="flat" onPress={retry}>
            {t("panel.retry")}
          </Button>
        ) : undefined,
      }}
    />
  );
}

export const BESIDE_FRAME: ObjectFrame = {
  loading: (label) => <PageSkeleton rows={3} label={label} />,
  failure: ({ kind, failure }) => (
    <BesideFailure kind={kind} failure={failure} />
  ),
  object: (props) => <BesideObject {...props} />,
  page: (page) => <BesidePage {...page} />,
  // Another object reached from the panel ("Run again", a parent session)
  // opens as its page, as from the receiver card.
  pathFor: openPath,
  tabParam: BESIDE_TAB_PARAM,
};
