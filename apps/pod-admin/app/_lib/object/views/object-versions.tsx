"use client";

/**
 * Every object has two versions (founder, 30 Dec 2026), decided here once for
 * the whole pod:
 *
 *   its page     when one was chosen for it (`versions-model.ts`): the cell or
 *                page gets the whole view. The host draws no header, facts,
 *                padding or card around it.
 *   the normal   the object's usual page (`children`), unchanged, at
 *   version      `?version=normal`. It never draws the chosen page a second
 *                time: its body is the default one (`NormalVersionContext`).
 *
 * One small floating button, the host's, goes from one to the other. It is a
 * link, so Back, a reload and a shared address all work. It comes first in the
 * document (Tab reaches it before the page's own controls) and sits at the
 * bottom right, clear of the controls a page cell leaves room for at its top
 * (`hostInset`) and of the desktop app's window buttons. What stops the object
 * from working is a mark on it, never a bar over the page. With no page
 * chosen, the same place invites to make one (`create-its-page.tsx`).
 *
 * Nothing flashes: the frame's loading state shows until the choice is known.
 * A page that cannot be drawn gives way to the normal version, with one line.
 *
 * Only a frame that is the object's full page (`ObjectFrame.full`) has two
 * versions. Beside a page an object draws its normal version, but a chosen
 * cell made to be a page (`presentation: page`) still takes the whole panel
 * (`ObjectFrame.page`); a frame with neither draws `children`, always.
 *
 * A page opened FOR an object (`?subject=`) is told which one, in the filters
 * its cell is handed.
 *
 * No other file decides this (`__tripwires__/object-versions-one-rule.test.ts`).
 */

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AppWindow, SlidersHorizontal } from "lucide-react";
import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import { useT } from "../../../../lib/i18n/locale-provider";
import { editedHref } from "../../../../lib/use-replace-params";
import { readerBodyClass } from "../../../open/reader-model";
import { opensBesideOnClick } from "../../beside/beside-model";
import { FrameOwnObjectProvider } from "../../lens/frame-own-object";
import { HomePage, HomeView } from "../../scope-home/scope-home";
import {
  FillBottomGapContext,
  FillRegionContext,
} from "../content/fill-height";
import { WithCellPresentation, isPageCell } from "../content/page-cell-read";
import { CellByKey, subjectIdentity } from "../content/rendered-object";
import { NormalVersionContext, pickKeyOf } from "../content/renderer-pick";
import type { FrameAnchor } from "../content/use-frame-context";
import { framePackOf, useObjectRenderer } from "../content/use-object-renderer";
import { useAnchorIdentity, type HostedAnchor } from "../anchor-identity";
import { documentTitleOf } from "../object-header";
import { CreateItsPage, type PickLook } from "./create-its-page";
import { SUBJECT_PARAM, handedObject } from "./handed-object";
import type { ObjectFrame } from "./object-frame";
import type { PageCellPlace } from "./page-window";
import { en, fr } from "./versions-copy";
import {
  VERSION_PARAM,
  isOwnPage,
  opensNormal,
  versionHref,
  type Landing,
} from "./versions-address";
import { chosenPageOf } from "./versions-model";

const CATALOGS = { en, fr };

/** The host takes nothing of the page's top row: its button is at the foot. */
const WHOLE_VIEW: PageCellPlace = {
  placement: "page",
  hostInset: { start: 0, end: 0 },
};

interface ObjectVersionsProps {
  frame: ObjectFrame;
  /** The object, as its window controls name it. */
  kind: string;
  id: string;
  title: string;
  /** What the one resolution reads the choice for. */
  subject: RendererSubject;
  workspaceId: string | null;
  /** The frame's words while the choice is read. */
  loading: string;
  /** What stops the object from working (a missing connection, a pause). */
  mark?: string | null;
  /** Which version a bare address opens (default: the page). */
  landing?: Landing;
  /** `RenderedObject`'s: the object a cell is anchored to (a run). */
  anchor?: FrameAnchor | null;
  /** `RenderedObject`'s: the live room a cell may join (a board's document). */
  roomDocumentId?: string | null;
  /** Its own way to pick what draws it, for "Create its page" (a document, a view). */
  pickLook?: PickLook;
  /** The normal version. */
  children: ReactNode;
}

export function ObjectVersions(props: ObjectVersionsProps) {
  if (!props.frame.full && !props.frame.page) return <>{props.children}</>;
  return <Versions key={pickKeyOf(props.subject)} {...props} />;
}

function onHashChange(run: () => void) {
  window.addEventListener("hashchange", run);
  return () => window.removeEventListener("hashchange", run);
}

function Versions({
  frame,
  kind,
  id,
  title,
  subject,
  workspaceId,
  loading,
  mark = null,
  landing = "page",
  anchor,
  roomDocumentId,
  pickLook,
  children,
}: ObjectVersionsProps) {
  const t = useT(CATALOGS);
  const pathname = usePathname() ?? "";
  const params = useSearchParams();
  const hash = useSyncExternalStore(
    onHashChange,
    () => window.location.hash,
    () => ""
  );
  const read = useObjectRenderer(subject, { workspaceId }, { waits: true });
  const chosen = chosenPageOf(read);
  const [failed, setFailed] = useState(false);
  // Waited for once. The normal version makes the same read: on a failed one,
  // its mounting asks again, and waiting again would take it away for ever.
  const [known, setKnown] = useState(false);
  useEffect(() => {
    if (chosen.state !== "loading") setKnown(true);
  }, [chosen.state]);

  const { full } = frame;
  // Beside a page, the address is that page's.
  const normal = !!full && opensNormal(params?.entries() ?? [], hash, landing);
  const drawable = chosen.state === "cell" || chosen.state === "surface";
  // An address that pointed into the normal version becomes the normal
  // version's own: closing the tab it named must not change the version.
  const query = params?.toString() ?? "";
  const names =
    normal && drawable && landing === "page" && !params?.has(VERSION_PARAM);
  useEffect(() => {
    if (!names) return;
    const href = editedHref(pathname, query, (next) =>
      next.set(VERSION_PARAM, "normal")
    );
    window.history.replaceState(null, "", href + window.location.hash);
  }, [names, pathname, query]);
  if (!full && !failed && chosen.state !== "cell") return <>{children}</>;
  if (chosen.state === "loading" && !normal && !known)
    return frame.loading(loading);

  if (normal || failed || !drawable) {
    // What it says about a page it could not show, and how to try again.
    const said =
      normal || chosen.state === "none" || chosen.state === "loading"
        ? null
        : chosen.state === "hidden"
          ? { line: t("page.hidden"), retry: null }
          : chosen.state === "unread"
            ? {
                line: t("page.unread"),
                retry: (read.state !== "loading" && read.retry) || null,
              }
            : { line: t("page.failed"), retry: () => setFailed(false) };
    return (
      <NormalVersionContext.Provider
        // Nothing chosen: the body reads as it always did.
        value={
          chosen.state === "none" || chosen.state === "loading"
            ? null
            : pickKeyOf(subject)
        }
      >
        <div className="flex min-h-full flex-col">
          {normal && drawable && (
            <VersionLink
              href={versionHref(pathname, params, "page", landing)}
              label={t("switch.toPage")}
              Icon={AppWindow}
            />
          )}
          {/* Once the choice is known: never a button that turns into another. */}
          {full && known && chosen.state === "none" && (
            <AtTheFoot>
              <CreateItsPage
                kind={kind}
                id={id}
                title={title}
                workspaceId={workspaceId}
                pickLook={pickLook}
              />
            </AtTheFoot>
          )}
          {said && (
            <p
              role="status"
              className="px-4 pt-3 text-center type-meta text-foreground/65"
            >
              {said.line}
              {said.retry && (
                <>
                  {" "}
                  <button
                    type="button"
                    onClick={said.retry}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {t("page.retry")}
                  </button>
                </>
              )}
            </p>
          )}
          <div className="min-w-0 flex-1">{children}</div>
        </div>
      </NormalVersionContext.Provider>
    );
  }

  const toNormal = versionHref(pathname, params, "normal");
  const button = full && (
    <VersionLink
      href={toNormal}
      label={mark ? t("switch.toNormalMark", { mark }) : t("switch.toNormal")}
      Icon={SlidersHorizontal}
      marked={mark !== null}
    />
  );
  const giveUp = <WhenShown run={() => setFailed(true)} />;

  if (chosen.state === "surface") {
    const { surface } = chosen;
    return (
      <OwnLinks id={id} to={toNormal}>
        <WholeView full={full} title={title} button={button}>
          <FillBottomGapContext.Provider value={0}>
            {surface.type === "view" ? (
              <HomeView
                viewId={surface.id}
                title={chosen.title}
                scope={{ workspaceId }}
                failed={giveUp}
              />
            ) : (
              // A page fills the view; a text document keeps its reading frame.
              <div
                className={
                  chosen.body === "html"
                    ? undefined
                    : readerBodyClass("document")
                }
              >
                <HomePage
                  documentId={surface.id}
                  title={chosen.title}
                  failed={giveUp}
                />
              </div>
            )}
          </FillBottomGapContext.Provider>
        </WholeView>
      </OwnLinks>
    );
  }

  const { cellKey } = chosen;
  const bundleSlug =
    read.state === "resolved" ? framePackOf(read.status, cellKey) : undefined;
  const drawCell = (place: PageCellPlace, filters?: HandedFilters) => (
    <CellByKey
      key={cellKey}
      cellKey={cellKey}
      identity={{
        ...subjectIdentity(subject, anchor),
        ...(filters ? { filters } : {}),
      }}
      workspaceId={workspaceId}
      title={title}
      fill
      page={place}
      roomDocumentId={roomDocumentId}
      fallback={giveUp}
      // Beside a page that was refused, too.
      basicDoor={giveUp}
      {...(bundleSlug ? { bundleSlug } : {})}
    />
  );
  const about = full ? handedObject(params?.get(SUBJECT_PARAM)) : null;
  const cell = (place: PageCellPlace) =>
    about ? (
      <NamedObject anchor={about} loading={frame.loading(loading)}>
        {(filters) => drawCell(place, filters)}
      </NamedObject>
    ) : (
      drawCell(place)
    );
  return (
    <WithCellPresentation cellKey={cellKey}>
      {(presentation) =>
        presentation.state === "loading" ? (
          full ? (
            frame.loading(loading)
          ) : (
            children
          )
        ) : frame.page && isPageCell(presentation) ? (
          // A cell made to be a page keeps its window controls (Home, Share),
          // as a conversation does.
          full ? (
            <OwnLinks id={id} to={toNormal}>
              <div className="relative flex flex-col">
                {button}
                {frame.page({ kind, id, title, cell })}
              </div>
            </OwnLinks>
          ) : (
            frame.page({ kind, id, title, cell })
          )
        ) : !full ? (
          children
        ) : (
          <OwnLinks id={id} to={toNormal}>
            <WholeView full={full} title={title} button={button}>
              <FillRegionContext.Provider value>
                {cell(WHOLE_VIEW)}
              </FillRegionContext.Provider>
            </WholeView>
          </OwnLinks>
        )
      }
    </WithCellPresentation>
  );
}

/** What a page opened for an object is handed: which one, and its name if it can be read. */
type HandedFilters = { subject: HostedAnchor & { title?: string } };

/** Waits for the object's name: a frame told it later would start again. */
function NamedObject({
  anchor,
  loading,
  children,
}: {
  anchor: HostedAnchor;
  loading: ReactNode;
  children: (filters: HandedFilters) => ReactNode;
}) {
  const { loading: reading, title } = useAnchorIdentity(anchor);
  return reading
    ? loading
    : children({ subject: { ...anchor, ...(title ? { title } : {}) } });
}

/**
 * A link of the page to its OWN object goes to the normal version (`to`), never
 * to the same page again: a frame's link or open (`FrameOwnObjectProvider`),
 * and a link the page draws in the console itself (the click below).
 */
function OwnLinks({
  id,
  to,
  children,
}: {
  id: string;
  to: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const own = useMemo(
    () => ({ id, toNormal: () => router.push(to) }),
    [id, to, router]
  );
  const onClickCapture = (event: MouseEvent) => {
    if (!opensBesideOnClick(event)) return;
    const link = (event.target as Element | null)?.closest?.("a[href]");
    const href = link?.getAttribute("href");
    if (!href || !isOwnPage(href, id)) return;
    event.preventDefault();
    event.stopPropagation();
    own.toNormal();
  };
  return (
    <div className="contents" onClickCapture={onClickCapture}>
      <FrameOwnObjectProvider value={own}>{children}</FrameOwnObjectProvider>
    </div>
  );
}

/** The whole view, edge to edge: the page and the host's one button. */
function WholeView({
  full,
  title,
  button,
  children,
}: {
  full: ObjectFrame["full"];
  title: string;
  button: ReactNode;
  children: ReactNode;
}) {
  const tabTitle = documentTitleOf(title);
  useEffect(() => {
    if (tabTitle) document.title = tabTitle;
  }, [tabTitle]);
  return (
    <section
      aria-label={title}
      data-object-page=""
      className={`relative flex flex-col ${full === "window" ? "h-dvh" : "h-full min-h-[420px]"}`}
    >
      <h1 className="sr-only">{title}</h1>
      {button}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {children}
      </div>
    </section>
  );
}

/**
 * Holds a floating button to the foot of what is in sight: the normal version
 * scrolls, and a banner over the console (a device asking to be let in) pushes
 * a whole view below the fold. Its parent is a column. First for the keyboard,
 * drawn last.
 */
function AtTheFoot({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none sticky bottom-0 z-20 order-last h-0">
      {children}
    </div>
  );
}

/** The way to the other version: the same button in both. */
function VersionLink({
  href,
  label,
  Icon,
  marked = false,
}: {
  href: string;
  label: string;
  Icon: typeof AppWindow;
  marked?: boolean;
}) {
  return (
    <AtTheFoot>
      <Link
        href={href}
        aria-label={label}
        title={label}
        data-version-switch=""
        className="pointer-events-auto absolute bottom-3 right-3 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-background/85 text-foreground/75 shadow-sm ring-1 ring-foreground/15 backdrop-blur-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <Icon aria-hidden className="h-4 w-4" />
        {marked && (
          <span
            aria-hidden
            data-version-mark=""
            className="absolute right-0 top-0 h-2.5 w-2.5 rounded-full bg-status-stale ring-2 ring-background"
          />
        )}
      </Link>
    </AtTheFoot>
  );
}

/** Stands where the page would be: shown, the page could not be. */
function WhenShown({ run }: { run: () => void }): ReactNode {
  useEffect(() => run());
  return null;
}
