"use client";

/**
 * A scope's Home on pod admin's space and project pages (wave eb60e1fd lane
 * H; decision 544dfb81, founder 7 Dec 2026). What it is comes from the ONE
 * resolution (`useObjectRenderer`, subject `home`, `model.ts` `homeState`):
 *
 *   a cell       runs in a module frame anchored to the space or the project
 *   a view       (a page, a bento) opens as the Home: the view drawn by the
 *                renderer the resolution picks for it, else a door to its page
 *   a document   its page runs in the isolated frame
 *   nothing      the INVITATION to make one: a title, one sentence and ONE
 *                filled act, "Choose a Home". Pod admin never draws a Home by
 *                itself.
 *
 * The act (and "Change Home", the page header's) opens the picker
 * (`HomePicker`, lane H3 prototype): a list of candidates on the left, a
 * LARGE live preview of the selected one on the right, ONE filled act in the
 * footer. Every choice writes through the ONE surface door (`homeWrite`:
 * `surfaces.attach` / `surfaces.create`, slot `detail`): governed in the
 * scope's space, so `proposed` is a success the receipt says.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  addToast,
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { FileText, LayoutGrid, Plus, Share2, Sparkles, X } from "lucide-react";
import { humanizeToken } from "@synap-core/types/vocabulary";
import type { HomeOwnerKind } from "@synap-core/types/renderer-resolution";
import { viewBindingRender } from "@synap-core/types/renderer-resolution";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { CopyButton, ErrorNote, errorDetail } from "../copy-button";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { CellByKey, RenderedObject } from "../object/content/rendered-object";
import { RendererSkeleton } from "../object/content/module-frame";
import type { DrawFailure } from "../object/content/draw-failure";
import { DocumentContentSection } from "../object/content/content-block";
import { useDocumentContent } from "../object/content/use-document-content";
import { useObjectRenderer } from "../object/content/use-object-renderer";
import { lookWriteOutcome } from "../../(admin)/display/_lib/kind-looks/kind-looks-model";
import { spaceMapPlacement } from "../space-map/model";
import { SCOPE_HOME_CATALOGS } from "./copy";
import {
  AI_KEY,
  HOME_SEARCH_MIN,
  HOME_VIEW_CAP,
  homeState,
  homeSubject,
  HOME_PAGES_LIMIT,
  homePageChoices,
  homeViewChoices,
  homeViewsInput,
  homeWhiteboard,
  homeWrite,
  homeWriteAccess,
  MAP_KEY,
  pageKey,
  preselectedCandidate,
  viewKey,
  visibleHomeViews,
  WHITEBOARD_KEY,
  type HomeChoice,
  type HomePageChoice,
  type HomeViewChoice,
  type HomeWriteState,
  type HomeState,
} from "./model";

/** A value that follows `value` after it has rested for `ms` (the search). */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

/** Where a Home is: the space or the project, and the lens it reads in. */
export interface HomeScope {
  of: HomeOwnerKind;
  id: string;
  /** Its name (the frame's title, the picker's heading). */
  name: string;
  /** The space it reads in: the space itself, or the project's own space. */
  workspaceId: string | null;
}

/** The Home's state, read through the one resolution. */
export function useHomeState(scope: HomeScope): HomeState {
  return homeState(
    useObjectRenderer(homeSubject(scope.of, scope.id), {
      workspaceId: scope.workspaceId,
    })
  );
}

/**
 * What the page and the picker share: whether the picker is open, and the
 * Home write (its pending and "sent for review" state outlive the picker, so
 * the invitation can say "Waiting for review" and no second press files a
 * twin request).
 */
export interface HomeControl {
  picking: boolean;
  open: () => void;
  close: () => void;
  write: ReturnType<typeof useHomeWrite>;
}

export function useHomeControl(scope: HomeScope): HomeControl {
  const [picking, setPicking] = useState(false);
  const write = useHomeWrite(scope, () => setPicking(false));
  return {
    picking,
    open: () => {
      // A failure from an earlier try is not this one's.
      write.clearFailed();
      setPicking(true);
    },
    close: () => setPicking(false),
    write,
  };
}

/**
 * Whether the reader may write this Home: ONE derivation, read by the
 * invitation, "Change Home" and the picker. The act goes through the surface
 * door, which needs a seat that can write in the scope's space (a space's own
 * id, a project's space): read off the reader's spaces (`homeWriteAccess`),
 * for a space and a project alike. A pod admin with no seat is read-only too.
 */
function homeAccessOf(
  scope: HomeScope,
  write: HomeControl["write"]
): ReturnType<typeof homeWriteAccess> {
  return homeWriteAccess(scope.workspaceId, write.mySpaces);
}

/** The Home of a space or a project: what is bound, else the invitation. */
export function ScopeHome({
  scope,
  control,
  projectFilter = null,
  holdForFilter = false,
  onShowAll,
}: {
  scope: HomeScope;
  /** Opens the picker: the ONE act of the invitation and of an undrawable Home. */
  control: HomeControl;
  /**
   * A space's project filter (frame contract 18): a cell Home reads this
   * space, only what is filed in this project. Another project is another
   * frame (the cell is keyed on it). It applies to a cell only: a view or a
   * page ignores it.
   */
  projectFilter?: string | null;
  /** The filter is being validated: draw the skeleton, not the unfiltered cell. */
  holdForFilter?: boolean;
  /** "Show all": clear the filter. Offered when the pod cannot narrow the cell. */
  onShowAll?: () => void;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const home = useHomeState(scope);
  // Which filter the pod refused (one per filter: another project is a new try).
  const [refusedFor, setRefusedFor] = useState<string | null>(null);
  switch (home.state) {
    case "loading":
      return <RendererSkeleton fill subject="cell" />;
    case "failed":
      // Plain words, never the renderer's step: the Home could not be read.
      return <HomeReadFailed failure={home.failure} onRetry={home.retry} />;
    case "cell":
      if (holdForFilter) return <RendererSkeleton fill subject="cell" />;
      if (projectFilter && refusedFor === projectFilter) {
        // The pod will not narrow this cell: say so, never a blank.
        return (
          <section
            role="status"
            aria-label={t("home.filter.refused.title")}
            className="flex flex-col items-start gap-3 rounded-lg bg-content2 px-4 py-4"
          >
            <div className="flex flex-col gap-1">
              <h2 className="text-small font-medium text-foreground">
                {t("home.filter.refused.title")}
              </h2>
              <p className="max-w-prose text-small text-foreground/70">
                {t("home.filter.refused.body")}
              </p>
            </div>
            {onShowAll && (
              <Button size="sm" variant="flat" onPress={onShowAll}>
                {t("home.filter.showAll")}
              </Button>
            )}
          </section>
        );
      }
      return (
        <CellByKey
          // A new Home is a new frame, never the old one fed another cell;
          // another project is another frame too.
          key={`${home.cellKey}|${projectFilter ?? ""}`}
          cellKey={home.cellKey}
          identity={{
            anchor: { kind: scope.of, id: scope.id },
            ...(projectFilter
              ? {
                  projectFilter,
                  onProjectFilterRefused: () => setRefusedFor(projectFilter),
                }
              : {}),
          }}
          workspaceId={scope.workspaceId}
          title={scope.name}
          fill
          fallback={<Undrawable scope={scope} control={control} />}
          subject="cell"
        />
      );
    case "undrawable":
      return (
        <Undrawable
          scope={scope}
          control={control}
          title={home.title ?? null}
        />
      );
    case "surface":
      if (home.surface.type === "view") {
        return (
          <HomeView
            viewId={home.surface.id}
            title={home.title}
            workspaceId={scope.workspaceId}
          />
        );
      }
      if (home.surface.type === "document") {
        return (
          <HomePage documentId={home.surface.id} title={home.title ?? null} />
        );
      }
      return <Undrawable scope={scope} control={control} />;
    case "unbound":
      return <Invitation scope={scope} control={control} />;
  }
}

/**
 * Nothing is the Home yet: INVITE. A title, one sentence, ONE filled act. A
 * reader who cannot write is told how a Home is made, with no act; a request
 * sent for review shows "Waiting for review" instead of the act.
 */
function Invitation({
  scope,
  control,
}: {
  scope: HomeScope;
  control: HomeControl;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const { write } = control;
  const access = homeAccessOf(scope, write);
  const waiting = write.state.kind === "proposed";
  return (
    <section
      aria-label={t("home.invite.title", { kind: scope.of })}
      className="flex flex-col items-start gap-4 rounded-lg bg-content2 px-4 py-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-small font-medium text-foreground">
          {waiting
            ? t("home.waiting.title")
            : t("home.invite.title", { kind: scope.of })}
        </h2>
        <p
          role={waiting ? "status" : undefined}
          className="max-w-prose text-small text-foreground/70"
        >
          {waiting
            ? t("home.waiting.body")
            : access === "read-only"
              ? t("home.readOnly", { kind: scope.of })
              : t("home.invite.body", { kind: scope.of })}
        </p>
      </div>
      {!waiting && access !== "read-only" && (
        <Button size="sm" color="primary" onPress={control.open}>
          {t("home.invite.choose")}
        </Button>
      )}
    </section>
  );
}

/**
 * A Home pod admin cannot draw (`isDrawableHomeCell`): EXPLAIN, naming the
 * current Home when it is known (its title, else "The current Home"), with ONE
 * act to choose another (lane H3, finding 5d0bc7be). Never a dead block, and
 * never another surface drawn in its place: the Home stays what was set
 * until someone changes it. The page header shows no Change Home in this
 * state, so there is one door, not two. A reader who cannot write is told so
 * with no act; a request sent for review says it is waiting.
 */
function Undrawable({
  scope,
  control,
  title = null,
}: {
  scope: HomeScope;
  control: HomeControl;
  title?: string | null;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const access = homeAccessOf(scope, control.write);
  const waiting = control.write.state.kind === "proposed";
  const name = useCurrentHomeName(title);
  return (
    <section
      aria-label={t("home.undrawable.title", { kind: scope.of })}
      className="flex flex-col items-start gap-3 rounded-lg bg-content2 px-4 py-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-small font-medium text-foreground">
          {t("home.undrawable.title", { kind: scope.of })}
        </h2>
        <p className="max-w-prose text-small text-foreground/70">
          {t("home.undrawable", { name })}
        </p>
        {waiting && (
          <p role="status" className="text-small text-foreground/70">
            {t("home.waiting.title")}
          </p>
        )}
        {!waiting && access === "read-only" && (
          <p className="max-w-prose text-small text-foreground/70">
            {t("home.readOnly", { kind: scope.of })}
          </p>
        )}
      </div>
      {!waiting && access !== "read-only" && (
        <Button size="sm" color="primary" onPress={control.open}>
          {t("home.undrawable.choose")}
        </Button>
      )}
    </section>
  );
}

/** The current Home's name for a sentence: its title, else a neutral phrase. */
function useCurrentHomeName(title: string | null): string {
  const t = useT(SCOPE_HOME_CATALOGS);
  return title
    ? t("home.undrawable.titled", { title })
    : t("home.undrawable.neutral");
}

/**
 * The Home could not be read: plain words, Retry, and the technical detail
 * only behind "Copy details" (never the invitation: "nothing is set" would be
 * a guess).
 */
function HomeReadFailed({
  failure,
  onRetry,
}: {
  failure: DrawFailure;
  onRetry?: () => void;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const detail = Object.entries(failure)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join("\n");
  return (
    <div className="flex flex-col items-center gap-2 px-3 py-8">
      <p className="text-[12.5px] text-status-down">{t("home.failedRead")}</p>
      <div className="flex items-center gap-2">
        {onRetry && (
          <Button size="sm" variant="flat" radius="md" onPress={onRetry}>
            {t("home.retry")}
          </Button>
        )}
        <CopyButton
          text={detail}
          label={t("home.copyDetails")}
          variant="light"
        />
      </div>
    </div>
  );
}

/**
 * A view opened as the Home: drawn by the renderer the one resolution picks
 * for it (`RenderedObject`, subject `view`), else a door to its own page.
 */
function HomeView({
  viewId,
  title,
  workspaceId,
}: {
  viewId: string;
  title: string | null;
  workspaceId: string | null;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const query = trpc.views.get.useQuery({ id: viewId }, { retry: false });
  const view = (
    query.data as
      | {
          view?: {
            id?: string;
            name?: string | null;
            type?: string | null;
            workspaceId?: string | null;
            config?: unknown;
          };
        }
      | undefined
  )?.view;
  if (query.isLoading) return <RendererSkeleton fill subject="view" />;
  if (query.error || !view) {
    return (
      <ResourceRowError
        message={t("home.failedRead")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const name = view.name?.trim() || title || t("home.untitled");
  const door = (
    <Link
      href={`/open/view/${encodeURIComponent(viewId)}`}
      className="text-small font-medium text-primary underline-offset-2 hover:underline"
    >
      {t("home.open", { title: name })}
    </Link>
  );
  return (
    <RenderedObject
      subject={{
        kind: "view",
        viewId,
        viewType: view.type?.trim() ?? "",
        render: viewBindingRender(view.config),
      }}
      workspaceId={view.workspaceId ?? workspaceId}
      title={name}
      fill
      fallback={door}
    />
  );
}

/** A page (a document) opened as the Home, run in the isolated frame. */
function HomePage({
  documentId,
  title,
}: {
  documentId: string;
  title: string | null;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const page = useDocumentContent(documentId);
  // Bare: a stored page runs full size and fills the Home (no section card);
  // `title` only names its frame.
  return (
    <DocumentContentSection
      frameTitle={title ?? t("home.untitled")}
      content={page.content}
      onRetry={page.retry}
    />
  );
}

/**
 * Write a Home through the ONE surface door, then say what happened: set (a
 * receipt, and the Home is re-read), sent for review (a receipt, and the
 * choices give way to "Waiting for review" so a second press files no twin),
 * or failed (a plain sentence, the detail behind "Copy details"; cleared when
 * the picker opens again). A whiteboard (`startWhiteboard`, `surfaces.create`)
 * is made for the scope; every other choice goes through `homeWrite` (`surfaces.attach` / `surfaces.create`).
 */
export function useHomeWrite(scope: HomeScope, onDone?: () => void) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const utils = trpc.useUtils();
  const attach = trpc.surfaces.attach.useMutation();
  const create = trpc.surfaces.create.useMutation();
  const [state, setState] = useState<HomeWriteState>({ kind: "idle" });
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    // The reader's seats decide the act for a space and a project alike.
    staleTime: 60_000,
    retry: false,
  });
  const pending = attach.isPending || create.isPending;

  /** One write, one receipt: `write` answers the door's reply. */
  const run = async (
    write: () => Promise<{ status?: string; proposalId?: string | null }>,
    reread: () => Promise<unknown>
  ) => {
    try {
      const res = await write();
      const outcome = lookWriteOutcome(res);
      addToast({
        title: outcome.kind === "proposed" ? t("home.proposed") : t("home.set"),
        color: "default",
      });
      setState(
        outcome.kind === "proposed" ? { kind: "proposed" } : { kind: "idle" }
      );
      if (outcome.kind === "applied") await reread();
      onDone?.();
    } catch (err) {
      setState({ kind: "failed", detail: errorDetail(err) });
    }
  };

  /** What a Home write changed: the resolution and the object's surfaces. */
  const reread = () =>
    Promise.all([
      utils.profiles.getEffectiveRenderers.invalidate(),
      utils.surfaces.forObject.invalidate(),
    ]);

  const choose = (choice: HomeChoice) =>
    run(async () => {
      const write = homeWrite(scope.of, scope.id, choice, scope.workspaceId);
      return write.door === "attach"
        ? attach.mutateAsync(write.input)
        : create.mutateAsync(write.input);
    }, reread);

  /** A whiteboard made for the scope in its `detail` slot (replacing its look). */
  const startWhiteboard = () =>
    run(() => create.mutateAsync(homeWhiteboard(scope)), reread);

  /** A failure belongs to its try: opening the picker again starts clean. */
  const clearFailed = () => {
    if (state.kind === "failed") setState({ kind: "idle" });
  };

  return { choose, startWhiteboard, clearFailed, pending, state, mySpaces };
}

/**
 * "Change Home": the page header's act that opens the picker. A reader who
 * cannot write the Home gets none (the door would refuse every choice); while
 * a request waits for review it says so instead of opening a second one.
 */
export function ChangeHomeButton({
  scope,
  control,
}: {
  scope: HomeScope;
  control: HomeControl;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  if (homeAccessOf(scope, control.write) === "read-only") return null;
  if (control.write.state.kind === "proposed") {
    return (
      <p role="status" className="text-small text-foreground/70">
        {t("home.waiting.title")}
      </p>
    );
  }
  return (
    <Button size="sm" variant="flat" radius="md" onPress={control.open}>
      {t("home.change")}
    </Button>
  );
}

/**
 * The Home's page for a surface that owns no picker of its own (a member's
 * page, `/open/project/<id>`): the Home, and the picker its acts open.
 */
export function ScopeHomeWithPicker({
  scope,
  canPickView = true,
}: {
  scope: HomeScope;
  canPickView?: boolean;
}) {
  const control = useHomeControl(scope);
  const home = useHomeState(scope);
  // Change Home once a Home is drawn, for anyone who may write it (a project's
  // editor who is no pod admin included). With none, the invitation is the act;
  // with one this pod cannot draw, its own EXPLAIN carries it.
  const homeIsSet = home.state === "cell" || home.state === "surface";
  const mayChange = homeAccessOf(scope, control.write) !== "read-only";
  return (
    <>
      {homeIsSet && mayChange && (
        <div className="mb-3 flex justify-end">
          <ChangeHomeButton scope={scope} control={control} />
        </div>
      )}
      <ScopeHome scope={scope} control={control} />
      <HomePicker scope={scope} control={control} canPickView={canPickView} />
    </>
  );
}

/**
 * The Home picker (lane H3, founder-approved prototype): a dialog, full screen
 * on a phone. The list of candidates on the left, a LARGE live preview of the
 * selected one on the right (the real renderer, never a redraw), and in the
 * footer a quiet Cancel and ONE filled act. Nothing is written before it.
 */
export function HomePicker({
  scope,
  control,
  canPickView = true,
  declaredHome,
  initialKey,
}: {
  scope: HomeScope;
  control: HomeControl;
  /**
   * List the scope's views (a pod-admin read, `views.adminList`): a page a
   * member reads (`/open/project/<id>`) leaves it out rather than show a read
   * that can only fail.
   */
  canPickView?: boolean;
  /**
   * The start page the space's INSTALLED template declared
   * (`workspaces.adminGet` `declaredHome`), or null when unknown: the one row
   * the picker suggests for a space with no Home.
   */
  declaredHome?: HomeChoice | null;
  /** Start on this row instead of the declared default (a test). */
  initialKey?: string | null;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  return (
    <Modal
      isOpen={control.picking}
      onClose={control.close}
      size="5xl"
      placement="center"
      scrollBehavior="inside"
      classNames={{
        base: "max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none",
      }}
      closeButton={
        <Button
          isIconOnly
          size="sm"
          variant="light"
          aria-label={t("home.pick.close")}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      }
    >
      <ModalContent>
        {control.picking && (
          <PickerBody
            scope={scope}
            control={control}
            canPickView={canPickView}
            declaredHome={declaredHome}
            initialKey={initialKey}
          />
        )}
      </ModalContent>
    </Modal>
  );
}

function PickerBody({
  scope,
  control,
  canPickView,
  declaredHome,
  initialKey,
}: {
  scope: HomeScope;
  control: HomeControl;
  canPickView: boolean;
  declaredHome?: HomeChoice | null;
  initialKey?: string | null;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const { write } = control;
  const home = useHomeState(scope);
  // The search is the pod's: it filters the whole list, not the rows loaded.
  const [query, setQuery] = useState("");
  const search = useDebounced(query, 250);
  const views = trpc.views.adminList.useQuery(
    homeViewsInput(scope.workspaceId, search),
    {
      enabled: canPickView && Boolean(scope.workspaceId),
      retry: false,
      staleTime: 30_000,
    }
  );
  // The pages and documents of the scope's space: a page runs in its frame, a
  // document is read. Two reads (one per kind), merged; a failure of either is
  // said, never an empty list.
  const pagesEnabled = canPickView && Boolean(scope.workspaceId);
  const pageReads = [
    trpc.documents.list.useQuery(
      { type: "html", limit: HOME_PAGES_LIMIT, offset: 0 },
      { enabled: pagesEnabled, retry: false, staleTime: 30_000 }
    ),
    trpc.documents.list.useQuery(
      { type: "markdown", limit: HOME_PAGES_LIMIT, offset: 0 },
      { enabled: pagesEnabled, retry: false, staleTime: 30_000 }
    ),
  ];
  const pagesFailed = pageReads.some((r) => r.isError);
  const pages = homePageChoices(
    pageReads.flatMap((r) => r.data?.documents ?? []),
    scope.workspaceId
  );
  const [pagesExpanded, setPagesExpanded] = useState(false);
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const map = spaceMapPlacement(status);
  const mapCellKey = map.state === "cell" ? map.cellKey : null;
  const access = homeAccessOf(scope, write);

  const choices = homeViewChoices(views.data?.items ?? []);
  // The read is paged (`HOME_VIEWS_LIMIT`): the rows past it are said, never
  // dropped. "Show all" counts the rows it opens; once open, a paged read says
  // the pod's `total` with a door to every view (one control at a time).
  const viewsTotal = views.data?.total ?? choices.length;
  const unbound = home.state === "unbound";
  const suggested = preselectedCandidate({
    of: scope.of,
    unbound,
    declared: scope.of === "workspace" ? (declaredHome ?? null) : null,
    viewIds: choices.map((c) => c.id),
    mapCellKey,
  });
  // `undefined` = untouched: the suggestion stands. A press sets it.
  const [pickedKey, setPickedKey] = useState<string | null | undefined>(
    initialKey
  );
  const selected = pickedKey === undefined ? suggested : pickedKey;
  const [step, setStep] = useState<"list" | "preview" | null>(null);
  const phoneStep = step ?? (selected ? "preview" : "list");
  const [expanded, setExpanded] = useState(false);
  // On a phone the list and the preview take turns: focus follows the move
  // (list to preview: "← All choices"; back: the row that was selected).
  const backRef = useRef<HTMLButtonElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (step === "preview") backRef.current?.focus();
    else if (step === "list" && selected)
      rowRefs.current.get(selected)?.focus();
    // Only a move between the two steps moves focus, never a re-selection.
  }, [step]);

  const selectedIndex = choices.findIndex((c) => viewKey(c.id) === selected);
  const { rows, hidden } = visibleHomeViews(choices, {
    // The pod already filtered by the search: an active one shows all it found.
    query: search,
    expanded: expanded || selectedIndex >= HOME_VIEW_CAP,
  });
  // A selected view stays selected while a search hides its row.
  const knownViews = useRef(new Map<string, HomeViewChoice>());
  for (const c of choices) knownViews.current.set(viewKey(c.id), c);
  const selectedView =
    choices.find((c) => viewKey(c.id) === selected) ??
    (selected ? (knownViews.current.get(selected) ?? null) : null);
  const selectedPage: HomePageChoice | null =
    pages.find((p) => pageKey(p.id) === selected) ?? null;
  const pageIndex = pages.findIndex((p) => pageKey(p.id) === selected);
  const shownPages =
    pagesExpanded || pageIndex >= HOME_VIEW_CAP
      ? pages
      : pages.slice(0, HOME_VIEW_CAP);
  const pick = (key: string) => {
    setPickedKey(key);
    setStep("preview");
  };

  const requestText = t("home.ai.request", {
    kind: scope.of,
    name: scope.name,
    id: scope.id,
  });
  const mapName = t("home.pick.map.name", { kind: scope.of });
  const undrawableName = useCurrentHomeName(
    home.state === "undrawable" ? (home.title ?? null) : null
  );
  const currentName =
    home.state === "surface"
      ? home.title || t("home.untitled")
      : home.state === "cell"
        ? home.cellKey === mapCellKey
          ? t("home.pick.current.map")
          : t("home.pick.current.cell")
        : home.state === "undrawable"
          ? home.title
            ? home.title
            : t("home.pick.current.undrawable")
          : null;

  const row = (
    key: string,
    icon: ReactNode,
    name: string,
    meta: string,
    tag?: string
  ) => (
    <button
      key={key}
      type="button"
      aria-pressed={selected === key}
      ref={(el) => {
        if (el) rowRefs.current.set(key, el);
        else rowRefs.current.delete(key);
      }}
      onClick={() => pick(key)}
      className={`flex w-full items-center gap-3 rounded-md px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary ${
        selected === key ? "bg-primary/10" : "hover:bg-foreground/[0.05]"
      }`}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06]">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-small font-medium text-foreground">
          {name}
        </span>
        <span className="truncate text-tiny text-foreground/65">{meta}</span>
      </span>
      {tag && <span className="text-tiny text-primary">{tag}</span>}
    </button>
  );

  const pageTypeName = (type: string) =>
    type === "html" ? t("home.pick.page.html") : t("home.pick.page.document");

  const groupTitle = (text: string) => (
    <h3 className="px-2 pt-2 text-tiny font-medium uppercase tracking-wide text-foreground/65">
      {text}
    </h3>
  );

  // The act this selection owns: the footer's ONE filled button.
  let act: ReactNode = null;
  let why: string | null = null;
  // A view or the map: the same "Set as Home" act, built once.
  const homeChoice: HomeChoice | null = selectedView
    ? {
        kind: "view",
        viewId: selectedView.id,
        ...(selectedView.name ? { title: selectedView.name } : {}),
      }
    : selectedPage
      ? {
          kind: "document",
          documentId: selectedPage.id,
          ...(selectedPage.title ? { title: selectedPage.title } : {}),
        }
      : selected === MAP_KEY && mapCellKey
        ? { kind: "cell", cellKey: mapCellKey }
        : null;
  if (homeChoice) {
    why = t("home.pick.why.set", { name: scope.name });
    act = (
      <Button
        color="primary"
        isDisabled={write.pending}
        isLoading={write.pending}
        onPress={() => void write.choose(homeChoice)}
      >
        {t("home.pick.set")}
      </Button>
    );
  } else if (selected === WHITEBOARD_KEY) {
    why = t("home.pick.why.set", { name: scope.name });
    act = (
      <Button
        color="primary"
        isDisabled={write.pending}
        isLoading={write.pending}
        onPress={() => void write.startWhiteboard()}
      >
        {t("home.pick.whiteboard.start")}
      </Button>
    );
  } else if (selected === AI_KEY) {
    why = t("home.pick.why.ai");
    act = (
      <CopyButton
        text={requestText}
        label={t("home.pick.ai.copy")}
        copiedLabel={t("home.pick.ai.copied")}
        size="md"
        variant="solid"
        color="primary"
      />
    );
  }

  const preview = () => {
    if (selectedView) {
      return previewShell(
        selectedView.name || humanizeToken(selectedView.type),
        `${humanizeToken(selectedView.type)} · ${t("home.pick.live")}`,
        <PreviewFrame>
          <HomeView
            viewId={selectedView.id}
            title={selectedView.name || null}
            workspaceId={scope.workspaceId}
          />
        </PreviewFrame>
      );
    }
    if (selectedPage) {
      return previewShell(
        selectedPage.title || t("home.untitled"),
        `${pageTypeName(selectedPage.type)} · ${t("home.pick.live")}`,
        <PreviewFrame>
          <HomePage
            documentId={selectedPage.id}
            title={selectedPage.title || null}
          />
        </PreviewFrame>
      );
    }
    if (selected === MAP_KEY && mapCellKey) {
      return previewShell(
        mapName,
        t("home.pick.live"),
        <PreviewFrame>
          <CellByKey
            key={mapCellKey}
            cellKey={mapCellKey}
            identity={{ anchor: { kind: scope.of, id: scope.id } }}
            workspaceId={scope.workspaceId}
            title={scope.name}
            fill
            fallback={
              <p className="p-4 text-small text-foreground/70">
                {t("home.undrawable", { name: undrawableName })}
              </p>
            }
            subject="cell"
          />
        </PreviewFrame>
      );
    }
    if (selected === WHITEBOARD_KEY) {
      return previewShell(
        t("home.pick.whiteboard.name"),
        t("home.pick.whiteboard.meta", { name: scope.name }),
        <p className="max-w-prose p-4 text-small text-foreground/70">
          {t("home.pick.whiteboard.body", { kind: scope.of })}
        </p>
      );
    }
    if (selected === AI_KEY) {
      return previewShell(
        t("home.pick.ai.name"),
        t("home.pick.ai.label"),
        <p className="max-w-prose whitespace-pre-wrap p-4 text-small text-foreground/80">
          {requestText}
        </p>
      );
    }
    return (
      <p className="m-auto max-w-xs p-4 text-center text-small text-foreground/65">
        {t("home.pick.hint")}
      </p>
    );
  };

  const previewShell = (name: string, meta: string, body: ReactNode) => (
    <>
      <div className="flex flex-col">
        <p className="text-small font-medium text-foreground">{name}</p>
        <p className="text-tiny text-foreground/65">{meta}</p>
      </div>
      {body}
    </>
  );

  return (
    <>
      <ModalHeader className="pr-12 text-medium">
        {t("home.pick.title", { name: scope.name })}
      </ModalHeader>
      <ModalBody className="gap-3 pb-4">
        {access === "read-only" ? (
          <p className="max-w-prose text-small text-foreground/70">
            {t("home.readOnly", { kind: scope.of })}
          </p>
        ) : (
          <>
            {write.state.kind === "failed" && (
              <ErrorNote
                message={t("home.failed")}
                detail={write.state.detail}
              />
            )}
            <div className="flex min-h-[320px] flex-1 gap-4 md:h-[60vh]">
              <div
                className={`${
                  phoneStep === "preview" ? "hidden md:flex" : "flex"
                } w-full shrink-0 flex-col gap-1 overflow-y-auto md:w-72`}
              >
                {currentName && (
                  <p className="px-2 pb-1 text-small text-foreground/70">
                    {t("home.pick.current", { name: currentName })}
                  </p>
                )}
                {/* A search in progress keeps its field, whatever it finds. */}
                {canPickView &&
                  (search !== "" || viewsTotal > HOME_SEARCH_MIN) && (
                    <Input
                      size="sm"
                      radius="md"
                      variant="bordered"
                      type="search"
                      aria-label={t("home.pick.search", { name: scope.name })}
                      placeholder={t("home.pick.search", {
                        name: scope.name,
                      })}
                      value={query}
                      onValueChange={setQuery}
                    />
                  )}
                {/* A plain list of buttons (the pressed one is the selection):
                    group titles are headings, "Show all" a button, no listbox. */}
                <div
                  role="group"
                  aria-label={t("home.pick.list.label")}
                  className="flex flex-col gap-0.5"
                >
                  {canPickView && (
                    <>
                      {views.isError ? (
                        <div className="flex flex-wrap items-center gap-2 px-2">
                          <p className="text-small text-foreground/70">
                            {t("home.pick.views.failed")}
                          </p>
                          <Button
                            size="sm"
                            variant="flat"
                            onPress={() => void views.refetch()}
                          >
                            {t("home.pick.views.retry")}
                          </Button>
                        </div>
                      ) : !scope.workspaceId ||
                        (!views.isLoading && choices.length === 0) ? (
                        <p className="px-2 text-small text-foreground/70">
                          {search && scope.workspaceId
                            ? t("home.pick.views.noMatch", { query: search })
                            : t("home.pick.views.none", { kind: scope.of })}
                        </p>
                      ) : (
                        <>
                          {groupTitle(
                            t("home.pick.group.views", { kind: scope.of })
                          )}
                          {rows.map((c) =>
                            row(
                              viewKey(c.id),
                              <LayoutGrid className="h-4 w-4" aria-hidden />,
                              c.name || humanizeToken(c.type),
                              humanizeToken(c.type),
                              // The template's declared start page: suggested.
                              suggested === viewKey(c.id)
                                ? t("home.pick.suggested")
                                : undefined
                            )
                          )}
                          {hidden === 0 && viewsTotal > choices.length && (
                            <p className="px-2 text-tiny text-foreground/65">
                              {t("home.pick.views.truncated", {
                                shown: choices.length,
                                total: viewsTotal,
                              })}{" "}
                              <Link
                                href="/display/views"
                                className="text-primary underline-offset-2 hover:underline"
                              >
                                {t("home.pick.views.all")}
                              </Link>
                            </p>
                          )}
                          {hidden > 0 && (
                            <Button
                              size="sm"
                              variant="light"
                              className="justify-start"
                              onPress={() => setExpanded(true)}
                            >
                              {t("home.pick.more", { n: choices.length })}
                            </Button>
                          )}
                        </>
                      )}
                    </>
                  )}
                  {pagesEnabled && (pagesFailed || pages.length > 0) && (
                    <>
                      {groupTitle(
                        t("home.pick.group.pages", { kind: scope.of })
                      )}
                      {pagesFailed && (
                        <div className="flex flex-wrap items-center gap-2 px-2">
                          <p className="text-small text-foreground/70">
                            {t("home.pick.pages.failed")}
                          </p>
                          <Button
                            size="sm"
                            variant="flat"
                            onPress={() =>
                              void Promise.all(
                                pageReads.map((r) => r.refetch())
                              )
                            }
                          >
                            {t("home.pick.views.retry")}
                          </Button>
                        </div>
                      )}
                      {shownPages.map((p) =>
                        row(
                          pageKey(p.id),
                          <FileText className="h-4 w-4" aria-hidden />,
                          p.title || t("home.untitled"),
                          pageTypeName(p.type)
                        )
                      )}
                      {shownPages.length < pages.length && (
                        <Button
                          size="sm"
                          variant="light"
                          className="justify-start"
                          onPress={() => setPagesExpanded(true)}
                        >
                          {t("home.pick.pages.more", { n: pages.length })}
                        </Button>
                      )}
                    </>
                  )}
                  {groupTitle(t("home.pick.group.new"))}
                  {row(
                    WHITEBOARD_KEY,
                    <Plus className="h-4 w-4" aria-hidden />,
                    t("home.pick.whiteboard.name"),
                    t("home.pick.whiteboard.meta", { name: scope.name }),
                    suggested === WHITEBOARD_KEY
                      ? t("home.pick.suggested")
                      : undefined
                  )}
                  {mapCellKey &&
                    row(
                      MAP_KEY,
                      <Share2 className="h-4 w-4" aria-hidden />,
                      mapName,
                      t("home.pick.map.meta", { kind: scope.of }),
                      suggested === MAP_KEY
                        ? t("home.pick.suggested")
                        : undefined
                    )}
                  {row(
                    AI_KEY,
                    <Sparkles className="h-4 w-4" aria-hidden />,
                    t("home.pick.ai.name"),
                    t("home.pick.ai.meta")
                  )}
                </div>
              </div>
              <div
                className={`${
                  phoneStep === "list" ? "hidden md:flex" : "flex"
                } min-w-0 flex-1 flex-col gap-2`}
              >
                {selected && (
                  <Button
                    size="sm"
                    variant="light"
                    ref={backRef}
                    className="self-start md:hidden"
                    onPress={() => setStep("list")}
                  >
                    {t("home.pick.back")}
                  </Button>
                )}
                {preview()}
              </div>
            </div>
          </>
        )}
      </ModalBody>
      {access !== "read-only" && (
        <ModalFooter
          className={`${
            phoneStep === "list" && act ? "hidden md:flex" : "flex"
          } items-center gap-2`}
        >
          {why && (
            <span className="mr-auto hidden text-tiny text-foreground/65 sm:inline">
              {why}
            </span>
          )}
          <Button variant="light" onPress={control.close}>
            {t("home.pick.cancel")}
          </Button>
          {act}
        </ModalFooter>
      )}
    </>
  );
}

/** The live preview's canvas: a bounded box the real renderer fills. */
function PreviewFrame({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-[240px] flex-1 overflow-hidden rounded-lg border border-foreground/10">
      {children}
    </div>
  );
}
