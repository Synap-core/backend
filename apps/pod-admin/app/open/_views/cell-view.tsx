"use client";

/**
 * `/open/cell/:key` — one cell, addressed by its type KEY (`cell:<pkg>:<name>`,
 * `generated:<slug>`), read on the viewer's own floor (`widgetDefinitions.get`).
 *
 *   a module cell (a React component, stored `frame`)
 *                 RUNS under the header, filling the card, in the module
 *                 frame on the pod's renderer bundle (`ModuleCell`): loading,
 *                 failed, not installed and refused are its own states
 *   an HTML page  RUNS in the page frame (`HtmlFrame`), as in a document
 *                 (one too large to run is handed to the app)
 *   anything else (an app's cell)
 *                 named, and handed to the app
 *   a built-in    (host code, no pod row: `widgetDefinitions.get` answers
 *                 null) named from the one catalog (`builtInCell`), and
 *                 handed to the app, which draws it
 *
 * Every cell page also says what the cell is (made by whom), what it may
 * read and change (its declared reads and writes; a built-in's data
 * binding), and where it is placed (`surfaces.usageHealth` for its key, each
 * place a door; a store that could not be read is said, never "nowhere").
 *
 * In a window of the desktop app the cell is drawn alone, edge to edge
 * (`CellWindow`): same frames, same link door, none of the page around them.
 * A cell with nothing to draw there keeps the page that says so.
 *
 * Not visible to the reader, or gone: the pod answers `null` for both, and
 * the page says it could not be found. A failed read is a failure, never
 * "not found".
 */

import { cellKeyName } from "@synap-core/types/renderables";
import { humanizeToken, resolveObjectNoun } from "@synap-core/types/vocabulary";
import { useContext, type ReactNode } from "react";
import { routeAccess } from "../../../lib/route-policy";
import { trpc } from "../../../lib/trpc";
import { useDesktopWindow } from "../../_lib/desktop-window";
import { FillRegionContext } from "../../_lib/object/content/fill-height";
import { RendererSkeleton } from "../../_lib/object/content/module-frame";
import { OpenFailure, OpenLoading, OpenObject } from "../open-shell";
import { loadFailure, notFound } from "../../_lib/object/load-failure";
import type { ObjectCrumb } from "../../_lib/object/object-header";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import {
  cellEmbedRead,
  moduleCellSource,
} from "../../_lib/object/content/markdown-model";
import { ModuleCell } from "../../_lib/object/content/rendered-object";
import { HtmlFrame } from "../../_lib/object/content/html-frame";
import { CellSitesList } from "../../_lib/object/content/cell-sites";
import { openT } from "../copy";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { consoleItemHref } from "../../(admin)/display/_lib/display-tabs";
import { SectionCard } from "../../(admin)/components/section-card";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import type { Fact } from "../../_lib/object/facts-grid";
import Link from "next/link";
import {
  builtInCell,
  builtInReads,
  cellPlacements,
  declaredWords,
  type CellUsageReport,
  type DeclaredWords,
} from "./cell-page-model";

type CellRow = {
  name?: unknown;
  description?: unknown;
  typeKey?: unknown;
  reads?: unknown;
  writes?: unknown;
};

/** The cell's name: its own, else the words of its key, else the noun. */
export function cellTitle(
  key: string,
  row: CellRow | null | undefined
): string {
  const name = typeof row?.name === "string" ? row.name.trim() : "";
  if (name) return name;
  const keyName = cellKeyName(key);
  return keyName ? humanizeToken(keyName) : resolveObjectNoun("cell");
}

export function CellView({
  id: key,
  breadcrumb,
}: {
  id: string;
  /** The trail back, when this cell opened on an object (`?surface=`). */
  breadcrumb?: ObjectCrumb[];
}) {
  const query = trpc.widgetDefinitions.get.useQuery(
    { typeKey: key },
    { retry: false }
  );
  useReauthOnUnauthorized(query.error);

  const alone = useDesktopWindow();

  const noun = resolveObjectNoun("cell");
  if (query.isLoading) {
    return alone ? (
      <CellWindow title={noun}>
        <RendererSkeleton fill />
      </CellWindow>
    ) : (
      <OpenLoading />
    );
  }
  const fail = loadFailure(query.error, noun);
  if (fail) {
    return (
      <OpenFailure
        kind="cell"
        id={key}
        failure={fail}
        breadcrumb={breadcrumb}
      />
    );
  }
  if (!query.data) {
    const builtIn = builtInCell(key);
    if (builtIn) {
      const t = openT();
      const readsKey = builtInReads(builtIn);
      return (
        <OpenObject
          header={{
            kind: "cell",
            title: builtIn.name || cellTitle(key, null),
            breadcrumb,
            summary: builtIn.description?.trim() || t("cell.builtIn.summary"),
            secondaryActions: <ManageInBlocks cellKey={key} />,
          }}
          facts={[
            { label: t("cell.madeBy"), value: t("cell.madeBy.builtIn") },
            {
              label: t("cell.reads"),
              value: t(
                readsKey === "live"
                  ? "cell.reads.live"
                  : readsKey === "inline"
                    ? "cell.reads.inline"
                    : "cell.reads.none"
              ),
            },
          ]}
          advanced={{ ids: [{ label: t("cell.keyLabel"), value: key }] }}
        >
          <CellPlacements cellKey={key} />
        </OpenObject>
      );
    }
    return (
      <OpenFailure
        kind="cell"
        id={key}
        failure={notFound(noun)}
        breadcrumb={breadcrumb}
      />
    );
  }

  const row = query.data as CellRow;
  // Opened by a row id (what an approved proposal landed): the cell's own
  // type key is what the frame and the key line address.
  const typeKey =
    typeof row.typeKey === "string" && row.typeKey ? row.typeKey : key;
  const title = cellTitle(typeKey, row);
  const source = moduleCellSource(query.data);
  const read = cellEmbedRead({
    isLoading: false,
    error: null,
    data: query.data,
  });
  // A page too large to run is named only, like any cell this page cannot
  // draw.
  const page = read.state === "page" && !read.tooLarge ? read : null;
  const description =
    typeof row.description === "string" && row.description.trim()
      ? row.description.trim()
      : null;

  const t = openT();
  const facts: Fact[] = [
    { label: t("cell.madeBy"), value: t("cell.madeBy.custom") },
    {
      label: t("cell.reads"),
      value: <Declared words={declaredWords(row.reads)} />,
    },
    {
      label: t("cell.writes"),
      value: (
        <Declared
          words={declaredWords(row.writes)}
          nothing="cell.writes.none"
        />
      ),
    },
  ];
  if (!source && !page) {
    // Neither a module nor a page: a cell pod admin cannot draw.
    return (
      <OpenObject
        header={{
          kind: "cell",
          title,
          breadcrumb,
          summary: t("cell.notDrawn"),
          status: { kind: "unknown", label: t("cell.notDrawn.mark") },
          secondaryActions: <ManageInBlocks cellKey={typeKey} />,
        }}
        facts={facts}
        advanced={{ ids: [{ label: t("cell.keyLabel"), value: typeKey }] }}
      >
        <CellPlacements cellKey={typeKey} />
      </OpenObject>
    );
  }

  if (alone) {
    return (
      <CellWindow title={title}>
        <CellRun typeKey={typeKey} data={query.data} title={title} fill />
      </CellWindow>
    );
  }

  return (
    <OpenObject
      width="lg"
      header={{
        kind: "cell",
        title,
        breadcrumb,
        summary: description,
        secondaryActions: <ManageInBlocks cellKey={typeKey} />,
      }}
      facts={facts}
      advanced={{ ids: [{ label: t("cell.keyLabel"), value: typeKey }] }}
    >
      <CellRun typeKey={typeKey} data={query.data} title={title} fill />
      {source && (
        <CellSitesList typeKey={typeKey} workspaceId={source.workspaceId} />
      )}
      <CellPlacements cellKey={typeKey} />
    </OpenObject>
  );
}

/** The whole window is the cell's: it stretches to every edge and owns its scroll. */
function CellWindow({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main
      aria-label={title}
      data-cell-window=""
      className="flex h-dvh flex-col overflow-hidden"
    >
      <FillRegionContext.Provider value>{children}</FillRegionContext.Provider>
    </main>
  );
}

/**
 * For a pod admin, the door from this reader page (any device, read-only) to
 * the cell's page in Display, where it is managed (founder, 7 Dec 2026: one
 * reader page, one manage page, each linking the other). Nothing for anyone
 * else.
 */
function ManageInBlocks({ cellKey }: { cellKey: string }) {
  const t = openT();
  if (useConsoleRole() !== "admin") return null;
  return (
    <Link
      href={consoleItemHref("cells", cellKey)}
      className="rounded-sm type-meta font-medium text-foreground/70 underline decoration-foreground/30 underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
    >
      {t("cell.manageInBlocks")}
    </Link>
  );
}

/** Whether `CellRun` draws this row: a module cell, or a page small enough to run. */
export function cellRunsHere(data: unknown): boolean {
  if (moduleCellSource(data)) return true;
  const read = cellEmbedRead({ isLoading: false, error: null, data });
  return read.state === "page" && !read.tooLarge;
}

/**
 * A stored cell drawn the way this page draws it: a module cell in its
 * module frame, an HTML page in the page frame (one too large to run is not
 * drawn); null when this console cannot draw it (an app's cell). Display's
 * console draws the same, so a cell looks the same in both places.
 */
export function CellRun({
  typeKey,
  data,
  title,
  fill = false,
}: {
  typeKey: string;
  /** The cell's row, as `widgetDefinitions.get` answered it. */
  data: unknown;
  title: string;
  fill?: boolean;
}) {
  // A page keeps its own height in a page, and takes a bounded window whole.
  const bounded = useContext(FillRegionContext);
  const source = moduleCellSource(data);
  if (source) {
    return (
      <ModuleCell
        source={source}
        identity={{ typeKey }}
        title={title}
        fill={fill}
      />
    );
  }
  const read = cellEmbedRead({ isLoading: false, error: null, data });
  if (read.state === "page" && !read.tooLarge) {
    return (
      <HtmlFrame
        html={read.html}
        workspaceId={read.workspaceId}
        title={title}
        surface={{ kind: "cell", typeKey }}
        fill={fill && bounded}
      />
    );
  }
  return null;
}

/** A declared read or write list, one line per op. */
function Declared({
  words,
  nothing = "cell.reads.none",
}: {
  words: DeclaredWords;
  nothing?: "cell.reads.none" | "cell.writes.none";
}) {
  const t = openT();
  if (words.kind === "none") return <>{t(nothing)}</>;
  if (words.kind === "any") return <>{t("cell.reads.any")}</>;
  return (
    <ul className="flex flex-col gap-0.5">
      {words.lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/**
 * Where the cell is placed: each view, kind, space or object that uses it,
 * a door to its own page. A failed read says so with Try again; a store that
 * could not be read makes the list a floor, said under it.
 */
export function CellPlacements({
  cellKey,
  flat = false,
}: {
  cellKey: string;
  /** Inside a panel that is already a surface (Display's inspector): no card. */
  flat?: boolean;
}) {
  const t = openT();
  // A kind's page is the pod admin's: a member reads its name, with no door.
  const role = useConsoleRole();
  const door = (href: string | null) =>
    href && (role === "admin" || routeAccess(href.split("?")[0]) !== "admin")
      ? href
      : null;
  const usage = trpc.surfaces.usageHealth.useQuery(
    { cellKey },
    { retry: false, staleTime: 60_000 }
  );
  const placed = usage.data
    ? cellPlacements(usage.data as CellUsageReport, cellKey)
    : null;
  const what = {
    view: t("cell.placed.view"),
    kind: t("cell.placed.kind"),
    space: t("cell.placed.space"),
    object: t("cell.placed.object"),
  };
  return (
    <SectionCard
      title={t("cell.placed.title")}
      count={placed ? placed.items.length : null}
      className={flat ? undefined : "mt-4"}
      variant={flat ? "flat" : "card"}
    >
      {usage.isLoading ? (
        <div className="h-10 animate-pulse rounded-lg bg-foreground/[0.04]" />
      ) : usage.isError || !placed ? (
        <ResourceRowError
          message={t("cell.placed.failed")}
          onRetry={() => void usage.refetch()}
        />
      ) : (
        <>
          {placed.items.length === 0 ? (
            <p className="type-meta text-foreground/65">
              {t("cell.placed.none")}
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-foreground/[0.05]">
              {placed.items.map((item) => (
                <li
                  key={item.key}
                  className="flex items-baseline justify-between gap-3 py-2 type-caption"
                >
                  {door(item.href) ? (
                    <Link
                      href={door(item.href)!}
                      prefetch={false}
                      className="min-w-0 truncate rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      {item.name}
                    </Link>
                  ) : (
                    <span className="min-w-0 truncate font-medium text-foreground">
                      {item.name}
                    </span>
                  )}
                  <span className="shrink-0 type-meta text-foreground/65">
                    {what[item.what]}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {placed.partial && (
            <p className="mt-2 type-meta text-foreground/65" role="status">
              {t("cell.placed.partial")}
            </p>
          )}
        </>
      )}
    </SectionCard>
  );
}
