"use client";

/**
 * `ObjectFrame` — WHERE an object page draws, kept apart from WHAT it draws.
 *
 * One object page per kind, two frames: the `/open` receiver card a
 * member lands on from a link (`OPEN_FRAME`, `app/open/open-shell.tsx`), and
 * the console route an admin reaches from a list (`consoleFrame`). The body
 * (`views/*`) fetches, decides and composes the `ObjectPage`; the frame only
 * says how loading, a failed read and the loaded page are presented, which
 * crumbs lead back, and where another object of a kind opens in it.
 *
 * A cell that IS the object's page (`presentation: page`, frame contract 37:
 * the room, a cell chosen for an object, `object-versions.tsx`) is placed by `page`: the
 * frame draws no object page around it (no header, facts, Advanced, linked
 * object or fixed-height box), only its WINDOW controls overlaid on the
 * cell's top row (`page-window.ts`), and tells the cell where it sits and
 * how much of that row the controls take (`PageCellPlace`).
 */

import type { ReactNode } from "react";
import {
  PageShell,
  PageSkeleton,
  type PageWidth,
} from "../../../(admin)/components/page-header";
import type { LoadFailure } from "../load-failure";
import type { ObjectCrumb } from "../object-header";
import { ObjectPage, type ObjectPageProps } from "../object-page";
import { objectReadsWide } from "../object-width";
import type { PageCellPlace } from "./page-window";

/** A page cell, as a view hands it to its frame. */
export interface ObjectFramePage {
  /** The object it is the page of (the window controls' Side panel, Share). */
  kind: string;
  id: string;
  /** Its name: the frame's accessible name while the cell draws its own header. */
  title: string;
  /** The cell, told where it is placed (`placement`, `hostInset` in its init). */
  cell: (place: PageCellPlace) => ReactNode;
}

export interface ObjectFrame {
  /**
   * This frame is the object's FULL page, so the object has its two versions
   * here (`object-versions.tsx`): the whole `window` (`/open`), or the
   * `console`'s region beside its navigation. Absent: beside a page, in a card.
   */
  full?: "window" | "console";
  loading: (label: string) => ReactNode;
  failure: (args: {
    kind: string;
    id: string;
    failure: LoadFailure;
  }) => ReactNode;
  object: (props: ObjectPageProps) => ReactNode;
  /**
   * A page cell as the whole region, with only the window controls. A frame
   * without it (the console's) is never handed one: the view draws the cell
   * inside `object` there, as for an older bundle.
   */
  page?: (page: ObjectFramePage) => ReactNode;
  /** Crumbs above the title. A receiver has none; the console names its list. */
  breadcrumb?: (title: string) => ObjectCrumb[];
  /**
   * The address parameter an object page's tab lives in here, when it is not
   * the page's own (`OBJECT_TAB_PARAM`): a panel beside a page must not turn
   * that page's tab.
   */
  tabParam?: string;
  /** Where another object of `kind` opens in this frame ("Run again" lands there). */
  pathFor?: (kind: string, id: string) => string;
}

/**
 * The console column an object page draws in: a page with a rail reads wide
 * (its body keeps the reading measure, the rail sits beside it), and so does
 * a kind that reads wide (`objectReadsWide`: a document); any other keeps its
 * list's width. The receiver card's twin is `openWidth`.
 */
export function consoleWidth(
  props: {
    rail?: ObjectPageProps["rail"];
    wide?: boolean;
    header?: { kind: string };
  },
  listWidth: PageWidth | undefined
): PageWidth | undefined {
  return props.rail || props.wide || objectReadsWide(props.header?.kind)
    ? "wide"
    : listWidth;
}

/**
 * The console's frame: the page itself, under a crumb back to `list`. A
 * self-service list (`/my-devices`) passes its `personal` column width.
 */
export function consoleFrame(list: {
  label: string;
  href: string;
  width?: "console" | "personal";
}): ObjectFrame {
  const crumbs = (title: string): ObjectCrumb[] => [
    { label: list.label, href: list.href },
    { label: title },
  ];
  return {
    full: "console",
    breadcrumb: crumbs,
    pathFor: (_kind, id) => `${list.href}/${encodeURIComponent(id)}`,
    loading: (label) => (
      <PageShell width={list.width}>
        <PageSkeleton rows={3} label={label} />
      </PageShell>
    ),
    failure: ({ kind, failure }) => (
      <PageShell width={list.width}>
        <ObjectPage
          header={{
            kind,
            title: failure.title,
            summary: failure.message,
            status: { kind: "unknown", label: failure.chip },
            breadcrumb: crumbs(failure.chip),
          }}
        />
      </PageShell>
    ),
    object: (props) => (
      <PageShell width={consoleWidth(props, list.width)}>
        <ObjectPage {...props} />
      </PageShell>
    ),
  };
}
