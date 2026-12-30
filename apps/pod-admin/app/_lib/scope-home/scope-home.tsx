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

import { useContext, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { FileText, LayoutGrid, Plus, Share2, Sparkles } from "lucide-react";
import { humanizeToken } from "@synap-core/types/vocabulary";
import type { HomeOwnerKind } from "@synap-core/types/renderer-resolution";
import type { LookScope } from "../../(admin)/display/_lib/kind-looks/kind-looks-model";
import { ConfirmModal } from "../../(admin)/components/confirm-modal";
import { SegmentedChoice } from "../../(admin)/components/segmented-choice";
import { useLookWrite } from "../../(admin)/display/_lib/kind-looks/use-look-write";
import { viewBindingRender } from "@synap-core/types/renderer-resolution";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { CopyButton, ErrorNote } from "../copy-button";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { CellByKey, RenderedObject } from "../object/content/rendered-object";
import { FillGrowsContext } from "../object/content/fill-height";
import { RendererSkeleton } from "../object/content/module-frame";
import { readFailure, type DrawFailure } from "../object/content/draw-failure";
import { HIDDEN_CODES } from "../object/content/markdown-model";
import { DocumentContentSection } from "../object/content/content-block";
import { useDocumentContent } from "../object/content/use-document-content";
import { useObjectRenderer } from "../object/content/use-object-renderer";
import {
  NormalVersionContext,
  pickKeyOf,
} from "../object/content/renderer-pick";
import { spaceMapPlacement } from "../space-map/model";
import {
  PickerBody,
  PickerFooter,
  PickerGroupTitle,
  PickerHeader,
  PickerHint,
  PickerList,
  PickerModal,
  PickerPanes,
  PickerPreview,
  PickerPreviewFrame,
  PickerRow,
  PickerSearch,
  PickerShowAll,
  useDebounced,
  usePickerSteps,
} from "../picker/picker";
import { showsSearch } from "../picker/model";
import { usePickerWrite } from "../picker/write";
import { SCOPE_HOME_CATALOGS } from "./copy";
import {
  AI_KEY,
  currentHomeKey,
  HOME_SEARCH_MIN,
  HOME_VIEW_CAP,
  homeSpaceName,
  homeState,
  homeSubject,
  HOME_PAGES_LIMIT,
  homePageChoices,
  homeViewChoices,
  homeViewsInput,
  homeWhiteboard,
  homeWrite,
  kindHomeWrite,
  homeWriteAccess,
  MAP_KEY,
  pageKey,
  preselectedCandidate,
  declaredCellRow,
  DECLARED_KEY,
  cellRunsHere,
  homeCellToRead,
  type HomeCellRead,
  viewKey,
  visibleHomeViews,
  homeReadSpace,
  WHITEBOARD_KEY,
  type HomeChoice,
  type HomePageChoice,
  type HomeViewChoice,
  type HomeState,
} from "./model";

/**
 * Where a Home is: the space, the project, the GOAL (`of: "track"`) or the
 * KIND (`of: "profile"`, `id` = the kind's slug), and the lens it reads in.
 */
export interface HomeScope {
  of: HomeOwnerKind;
  /** A space's, a project's or a goal's id; a kind's slug. */
  id: string;
  /** Its name (the frame's title, the picker's heading). */
  name: string;
  /** The space it reads in: the space itself, the project's own space (a goal's project's), or a kind's home space (the one its views are listed in). */
  workspaceId: string | null;
  /**
   * Where the DRAWN Home reads, when that is not `workspaceId` (`homeReadSpace`):
   * `null` = the whole pod. A kind's Home counts the kind pod-wide, as its
   * Records tab does (founder, 27 Dec 2026). Omitted = `workspaceId`.
   */
  readsIn?: string | null;
}

/** The word the Home's copy uses for what owns it (`track` reads as "goal"). */
export function homeNoun(scope: Pick<HomeScope, "of">): string {
  if (scope.of === "profile") return "kind";
  return scope.of === "track" ? "goal" : scope.of;
}

/** The frame anchor of a space's or a project's Home; a kind's has none. */
function homeAnchor(scope: HomeScope) {
  return scope.of === "profile" ? undefined : { kind: scope.of, id: scope.id };
}

/** The Home's state, read through the one resolution. */
export function useHomeState(scope: HomeScope): HomeState {
  const read = useObjectRenderer(homeSubject(scope.of, scope.id), {
    workspaceId: scope.workspaceId,
  });
  return homeState(read, useHomeCellRead(homeCellToRead(read)));
}

/** One cell's own row, wherever it is installed (`CellByKey` reads the same). */
function useHomeCellRead(cellKey: string | null): HomeCellRead | undefined {
  const query = trpc.widgetDefinitions.get.useQuery(
    { typeKey: cellKey ?? "" },
    { enabled: cellKey !== null, retry: false }
  );
  if (cellKey === null) return undefined;
  if (query.error) {
    const code = query.error.data?.code;
    // Not this reader's to see, or gone: it cannot be shown here.
    if (code && HIDDEN_CODES.has(code)) return { state: "ok", row: null };
    return {
      state: "failed",
      failure: readFailure("cell", query.error),
      retry: () => void query.refetch(),
    };
  }
  if (query.isLoading) return { state: "loading" };
  return { state: "ok", row: query.data };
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
  return controlOf(write, picking, setPicking);
}

/** The control of a KIND's Home picker: the same, over its own write. */
export function useKindHomeControl(scope: HomeScope): HomeControl {
  const [picking, setPicking] = useState(false);
  const write = useKindHomeWrite(scope, () => setPicking(false));
  return controlOf(write, picking, setPicking);
}

function controlOf(
  write: HomeControl["write"],
  picking: boolean,
  setPicking: (next: boolean) => void
): HomeControl {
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
export function homeAccessOf(
  scope: HomeScope,
  write: HomeControl["write"]
): ReturnType<typeof homeWriteAccess> {
  return homeWriteAccess(scope.workspaceId, write.mySpaces);
}

type ScopeHomeProps = Parameters<typeof DrawnHome>[0];

/**
 * The Home of a space, a project or a goal: what is bound, else the
 * invitation. Its frame grows with its cell (`FillGrowsContext`): a Home is
 * read by scrolling the page, never a box inside it.
 */
export function ScopeHome({
  read,
  ...props
}: Omit<ScopeHomeProps, "read"> & { read?: HomeState }) {
  return (
    <FillGrowsContext.Provider value={true}>
      {read ? <DrawnHome {...props} read={read} /> : <ReadHome {...props} />}
    </FillGrowsContext.Provider>
  );
}

function ReadHome(props: Omit<ScopeHomeProps, "read">) {
  return <DrawnHome {...props} read={useHomeState(props.scope)} />;
}

function DrawnHome({
  scope,
  control,
  projectFilter = null,
  holdForFilter = false,
  onShowAll,
  unbound,
  mapHref = null,
  read,
}: {
  scope: HomeScope;
  /**
   * The Home's state, when the page read it already. Such a page MUST hand it over: a second reader mounting on a
   * failed read asks again, the page goes back to waiting and takes this
   * away, and the failure is never said (seen in a browser, backend#2477).
   */
  read: HomeState;
  /** Where "Or open the map" leads, offered by the invitation only (a project's). */
  mapHref?: string | null;
  /** Opens the picker: the ONE act of the invitation and of an undrawable Home. */
  control: HomeControl;
  /**
   * What a scope with NO Home draws instead of the invitation. A kind draws
   * its default design (founder, 22 Dec 2026: "until someone chooses a Home,
   * the Home is the default design drawn in code"), a space's page its
   * default Home (`default-home/`, founder, 23 Dec 2026); a project leaves it
   * out and is invited to make one.
   */
  unbound?: ReactNode;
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
  const home = read;
  // Its Home is its page and this is its normal version
  // (`object/views/object-versions.tsx`): never the same Home a second time.
  const isPage =
    useContext(NormalVersionContext) ===
    pickKeyOf(homeSubject(scope.of, scope.id));
  // Which filter the pod refused (one per filter: another project is a new try).
  const [refusedFor, setRefusedFor] = useState<string | null>(null);
  if (isPage && (home.state === "cell" || home.state === "surface"))
    return unbound ? (
      <>{unbound}</>
    ) : (
      <p className="text-small text-foreground/70">{t("home.isPage")}</p>
    );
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
            ...(homeAnchor(scope) ? { anchor: homeAnchor(scope)! } : {}),
            ...(projectFilter
              ? {
                  projectFilter,
                  onProjectFilterRefused: () => setRefusedFor(projectFilter),
                }
              : {}),
          }}
          workspaceId={homeReadSpace(scope)}
          title={scope.name}
          fill
          fallback={<Undrawable scope={scope} control={control} />}
          subject="cell"
        />
      );
    case "hidden":
      return <Undrawable scope={scope} control={control} hidden />;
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
          <HomeView viewId={home.surface.id} title={home.title} scope={scope} />
        );
      }
      if (home.surface.type === "document") {
        return (
          <HomePage documentId={home.surface.id} title={home.title ?? null} />
        );
      }
      return <Undrawable scope={scope} control={control} />;
    case "unbound":
      return unbound ? (
        <>{unbound}</>
      ) : (
        <Invitation scope={scope} control={control} mapHref={mapHref} />
      );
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
  mapHref = null,
}: {
  scope: HomeScope;
  control: HomeControl;
  mapHref?: string | null;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const { write } = control;
  const access = homeAccessOf(scope, write);
  const waiting = write.state.kind === "proposed";
  return (
    <section
      aria-label={t("home.invite.title", { kind: homeNoun(scope) })}
      className="flex flex-col items-start gap-4 rounded-lg bg-content2 px-4 py-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-small font-medium text-foreground">
          {waiting
            ? t("home.waiting.title")
            : t("home.invite.title", { kind: homeNoun(scope) })}
        </h2>
        <p
          role={waiting ? "status" : undefined}
          className="max-w-prose text-small text-foreground/70"
        >
          {waiting
            ? t("home.waiting.body")
            : access === "read-only"
              ? t("home.readOnly", { kind: homeNoun(scope) })
              : t("home.invite.body", { kind: homeNoun(scope) })}
        </p>
      </div>
      {!waiting && access !== "read-only" && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" color="primary" onPress={control.open}>
            {t("home.invite.choose")}
          </Button>
          {mapHref && (
            <Link
              href={mapHref}
              className="text-small text-foreground/70 underline decoration-foreground/30 underline-offset-2 hover:text-foreground"
            >
              {t("home.invite.map")}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * A Home pod admin cannot run (`cellRunsHere`): EXPLAIN, naming the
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
  hidden = false,
}: {
  scope: HomeScope;
  control: HomeControl;
  title?: string | null;
  /** A Home is set that this reader cannot open: the same EXPLAIN, its words. */
  hidden?: boolean;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const access = homeAccessOf(scope, control.write);
  const waiting = control.write.state.kind === "proposed";
  const name = useCurrentHomeName(title);
  const heading = hidden
    ? t("home.hidden.title", { kind: homeNoun(scope) })
    : t("home.undrawable.title", { kind: homeNoun(scope) });
  return (
    <section
      aria-label={heading}
      className="flex flex-col items-start gap-3 rounded-lg bg-content2 px-4 py-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-small font-medium text-foreground">{heading}</h2>
        <p className="max-w-prose text-small text-foreground/70">
          {hidden ? t("home.hidden.body") : t("home.undrawable", { name })}
        </p>
        {waiting && (
          <p role="status" className="text-small text-foreground/70">
            {t("home.waiting.title")}
          </p>
        )}
        {!waiting && access === "read-only" && (
          <p className="max-w-prose text-small text-foreground/70">
            {t("home.readOnly", { kind: homeNoun(scope) })}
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
    <div className="px-3 py-8">
      <ResourceRowError
        message={t("home.failedRead")}
        hint={
          <CopyButton
            text={detail}
            label={t("home.copyDetails")}
            variant="light"
          />
        }
        onRetry={onRetry}
      />
    </div>
  );
}

/**
 * A view opened as the Home: drawn by the renderer the one resolution picks
 * for it (`RenderedObject`, subject `view`), else a door to its own page.
 */
export function HomeView({
  viewId,
  title,
  scope,
  failed,
}: {
  viewId: string;
  title: string | null;
  scope: Pick<HomeScope, "workspaceId" | "readsIn">;
  /** Drawn when the view cannot be (default: the failure, or its door). */
  failed?: ReactNode;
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
      failed ?? (
        <ResourceRowError
          message={t("home.failedRead")}
          onRetry={() => void query.refetch()}
        />
      )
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
      workspaceId={homeReadSpace(scope, view.workspaceId)}
      title={name}
      fill
      fallback={failed ?? door}
    />
  );
}

/** What a document's read holds when there is something to show. */
const DRAWN_PAGES: ReadonlySet<string> = new Set(["page", "content"]);

/** A page (a document) opened as the Home, run in the isolated frame. */
export function HomePage({
  documentId,
  title,
  failed,
}: {
  documentId: string;
  title: string | null;
  /** Drawn when the page cannot be (default: its own state, with Retry). */
  failed?: ReactNode;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const page = useDocumentContent(documentId);
  if (failed && page.content && !DRAWN_PAGES.has(page.content.kind))
    return <>{failed}</>;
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
  // The run, its receipt and its state: the pickers' ONE write hook.
  const { state, run: runWrite, clearFailed } = usePickerWrite();
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    // The reader's seats decide the act for a space and a project alike.
    staleTime: 60_000,
    retry: false,
  });
  const pending = attach.isPending || create.isPending;

  /** One write, one receipt: `write` answers the door's reply. */
  const run = (
    write: () => Promise<{ status?: string; proposalId?: string | null }>,
    reread: () => Promise<unknown>
  ) =>
    runWrite(write, {
      applied: () => t("home.set"),
      proposed: t("home.proposed"),
      reread,
      onApplied: () => onDone?.(),
      onProposed: () => onDone?.(),
    });

  /** What a Home write changed: the resolution and the object's surfaces. */
  const reread = () =>
    Promise.all([
      utils.profiles.getEffectiveRenderers.invalidate(),
      utils.surfaces.forObject.invalidate(),
    ]);

  const choose = (choice: HomeChoice) => {
    const of = scope.of;
    // A kind's Home is written by `useKindHomeWrite`, never from here.
    if (of === "profile") return;
    return run(async () => {
      const write = homeWrite(of, scope.id, choice, scope.workspaceId);
      return write.door === "attach"
        ? attach.mutateAsync(write.input)
        : create.mutateAsync(write.input);
    }, reread);
  };

  /** A whiteboard made for the scope in its `detail` slot (replacing its look). */
  const startWhiteboard = () => {
    const of = scope.of;
    if (of === "profile") return;
    return run(
      () => create.mutateAsync(homeWhiteboard({ ...scope, of })),
      reread
    );
  };

  return {
    choose,
    startWhiteboard,
    clearFailed,
    pending,
    state,
    mySpaces,
    audience: "pod" as LookScope,
    setAudience: (_next: LookScope) => {},
  };
}

/**
 * The Home write of a KIND (founder, 22 Dec 2026): its Home is not an
 * attached surface but its `entity-profile` binding, the store a kind already
 * has, written through the ONE look write (`useLookWrite`: the door the card
 * and the record page use too, governed, `proposed` is success). For
 * everyone on the pod, with "Just me" one choice away (`audience`). The same
 * shape as `useHomeWrite`, so the picker reads either.
 */
export function useKindHomeWrite(
  scope: HomeScope,
  onDone?: () => void
): ReturnType<typeof useHomeWrite> {
  const utils = trpc.useUtils();
  const lookWrite = useLookWrite();
  const [audience, setAudience] = useState<"pod" | "user">("pod");
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const choose = (choice: HomeChoice) => {
    const change = kindHomeWrite(scope, choice, audience);
    if (!change) return;
    lookWrite.send(change, () => {
      void utils.profiles.getEffectiveRenderers.invalidate();
      onDone?.();
    });
  };
  return {
    choose,
    startWhiteboard: () => {},
    clearFailed: () => {},
    pending: lookWrite.isPending,
    state: { kind: "idle" },
    mySpaces,
    audience,
    setAudience,
  } as unknown as ReturnType<typeof useHomeWrite>;
}

/**
 * "Change Home": the page header's act that opens the picker. A reader who
 * cannot write the Home gets none (the door would refuse every choice); while
 * a request waits for review it says so instead of opening a second one.
 */
export function ChangeHomeButton({
  scope,
  control,
  first = false,
}: {
  scope: HomeScope;
  control: HomeControl;
  /** No Home is chosen yet (a space's default Home): the first choice. */
  first?: boolean;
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
    <Button
      size="sm"
      variant={first ? "light" : "flat"}
      radius="md"
      onPress={control.open}
    >
      {t(first ? "home.invite.choose" : "home.change")}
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
 * footer a quiet Cancel and ONE filled act. Nothing is written before it. The
 * dialog, rows, panes and footer are the shared picker shell (`../picker`);
 * the Home brings its candidates, words and acts.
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
    <PickerModal
      isOpen={control.picking}
      onClose={control.close}
      closeLabel={t("home.pick.close")}
    >
      <HomePickerBody
        scope={scope}
        control={control}
        canPickView={canPickView}
        declaredHome={declaredHome}
        initialKey={initialKey}
      />
    </PickerModal>
  );
}

function HomePickerBody({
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
  // said, never an empty list. Each read is narrowed to the space ON THE POD
  // (`workspaceId`): pod-wide, a busy pod's 20 most recent pages need not
  // hold this space's, nor the page its template ships.
  const isKind = scope.of === "profile";
  // A kind's Home is a view or a cell in a binding: no page, no whiteboard,
  // no space map to choose from.
  const pagesEnabled = canPickView && Boolean(scope.workspaceId) && !isKind;
  const pageReads = [
    trpc.documents.list.useQuery(
      {
        type: "html",
        limit: HOME_PAGES_LIMIT,
        offset: 0,
        workspaceId: scope.workspaceId ?? undefined,
      },
      { enabled: pagesEnabled, retry: false, staleTime: 30_000 }
    ),
    trpc.documents.list.useQuery(
      {
        type: "markdown",
        limit: HOME_PAGES_LIMIT,
        offset: 0,
        workspaceId: scope.workspaceId ?? undefined,
      },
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
  // The map draws a space or a project whole: a goal and a kind have none.
  const mapCellKey =
    map.state === "cell" && (scope.of === "workspace" || scope.of === "project")
      ? map.cellKey
      : null;
  const access = homeAccessOf(scope, write);

  const choices = homeViewChoices(views.data?.items ?? []);
  // The read is paged (`HOME_VIEWS_LIMIT`): the rows past it are said, never
  // dropped. "Show all" counts the rows it opens; once open, a paged read says
  // the pod's `total` with a door to every view (one control at a time).
  const viewsTotal = views.data?.total ?? choices.length;
  const unbound = home.state === "unbound";
  // The row the Home is now: the pick starts there, and it cannot be set again.
  const currentKey = currentHomeKey(home, mapCellKey);
  const declared = scope.of === "workspace" ? (declaredHome ?? null) : null;
  const declaredRead = useHomeCellRead(
    declared?.kind === "cell" ? declared.cellKey : null
  );
  const declaredCellKey = declaredCellRow(
    declared,
    mapCellKey,
    () => declaredRead?.state === "ok" && cellRunsHere(declaredRead.row)
  );
  const startKey = preselectedCandidate({
    declaredCellKey,
    of: scope.of,
    unbound,
    declared,
    viewIds: choices.map((c) => c.id),
    pageIds: pages.map((p) => p.id),
    mapCellKey,
    current: currentKey,
  });
  // Only a scope with no Home is SUGGESTED a row; one with a Home starts on it.
  const suggested = unbound ? startKey : null;
  // `undefined` = untouched: the suggestion stands. A press sets it.
  const [pickedKey, setPickedKey] = useState<string | null | undefined>(
    initialKey
  );
  const selected = pickedKey === undefined ? startKey : pickedKey;
  // On a phone the list and the preview take turns, focus following the move.
  const steps = usePickerSteps(selected);
  const [expanded, setExpanded] = useState(false);

  const { rows, hidden } = visibleHomeViews(choices, {
    // The pod already filtered by the search: an active one shows all it found.
    query: search,
    expanded,
    selectedIndex: choices.findIndex((c) => viewKey(c.id) === selected),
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
  const pageTypeName = (type: string) =>
    type === "html" ? t("home.pick.page.html") : t("home.pick.page.document");
  const pick = (key: string) => {
    setPickedKey(key);
    steps.toPreview();
  };

  const requestText = t("home.ai.request", {
    kind: homeNoun(scope),
    name: scope.name,
    id: scope.id,
  });
  const mapName = t("home.pick.map.name", { kind: homeNoun(scope) });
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
          : home.state === "hidden"
            ? t("home.pick.current.hidden")
            : null;
  // A project's (or a goal's) views are listed under the space's name, when
  // the reader has it.
  const spaceName =
    scope.of === "project" || scope.of === "track"
      ? homeSpaceName(scope.workspaceId, write.mySpaces.data)
      : null;
  // What setting another choice does: replace the Home there is now.
  const setWhy = currentName
    ? t("home.pick.why.replace", {
        kept:
          home.state === "surface" && home.surface.type === "view"
            ? "views"
            : "other",
        current: currentName,
        name: scope.name,
      })
    : t("home.pick.why.set", { name: scope.name });

  const row = (
    key: string,
    icon: ReactNode,
    name: string,
    meta: string,
    tag?: string
  ) => (
    <PickerRow
      key={key}
      selected={selected === key}
      rowRef={steps.rowRef(key)}
      onPress={() => pick(key)}
      icon={icon}
      name={name}
      meta={meta}
      tag={key === currentKey ? t("home.pick.currentTag") : tag}
    />
  );

  // Replacing a Home the reader cannot open is asked first: they cannot know
  // what they would take away. Any other write runs at once.
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const send = (run: () => void) =>
    home.state === "hidden" ? setAsking(() => run) : run();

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
        : selected === DECLARED_KEY && declaredCellKey
          ? { kind: "cell", cellKey: declaredCellKey }
          : null;
  if (homeChoice) {
    // The Home it already is: said, and nothing to set.
    const isCurrent = selected !== null && selected === currentKey;
    why = isCurrent
      ? t("home.pick.why.isCurrent", { name: scope.name })
      : setWhy;
    act = (
      <Button
        color="primary"
        isDisabled={write.pending || isCurrent}
        isLoading={write.pending}
        onPress={() => send(() => void write.choose(homeChoice))}
      >
        {t("home.pick.set")}
      </Button>
    );
  } else if (selected === WHITEBOARD_KEY) {
    why = setWhy;
    act = (
      <Button
        color="primary"
        isDisabled={write.pending}
        isLoading={write.pending}
        onPress={() => send(() => void write.startWhiteboard())}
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
      return (
        <PickerPreview
          name={selectedView.name || humanizeToken(selectedView.type)}
          meta={`${humanizeToken(selectedView.type)} · ${t("home.pick.live")}`}
        >
          <PickerPreviewFrame>
            <HomeView
              viewId={selectedView.id}
              title={selectedView.name || null}
              scope={scope}
            />
          </PickerPreviewFrame>
        </PickerPreview>
      );
    }
    if (selectedPage) {
      return (
        <PickerPreview
          name={selectedPage.title || t("home.untitled")}
          meta={`${pageTypeName(selectedPage.type)} · ${t("home.pick.live")}`}
        >
          <PickerPreviewFrame>
            <HomePage
              documentId={selectedPage.id}
              title={selectedPage.title || null}
            />
          </PickerPreviewFrame>
        </PickerPreview>
      );
    }
    const previewCellKey =
      selected === MAP_KEY
        ? mapCellKey
        : selected === DECLARED_KEY
          ? declaredCellKey
          : null;
    if (previewCellKey) {
      return (
        <PickerPreview
          name={
            selected === DECLARED_KEY
              ? humanizeToken(previewCellKey.split(":").pop() ?? previewCellKey)
              : mapName
          }
          meta={t("home.pick.live")}
        >
          <PickerPreviewFrame>
            <CellByKey
              key={previewCellKey}
              cellKey={previewCellKey}
              identity={{
                ...(homeAnchor(scope) ? { anchor: homeAnchor(scope)! } : {}),
              }}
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
          </PickerPreviewFrame>
        </PickerPreview>
      );
    }
    if (selected === WHITEBOARD_KEY) {
      return (
        <PickerPreview
          name={t("home.pick.whiteboard.name")}
          meta={t("home.pick.whiteboard.meta", { name: scope.name })}
        >
          <p className="max-w-prose p-4 text-small text-foreground/70">
            {t("home.pick.whiteboard.body", { kind: homeNoun(scope) })}
          </p>
        </PickerPreview>
      );
    }
    if (selected === AI_KEY) {
      return (
        <PickerPreview
          name={t("home.pick.ai.name")}
          meta={t("home.pick.ai.label")}
        >
          <p className="max-w-prose whitespace-pre-wrap p-4 text-small text-foreground/80">
            {requestText}
          </p>
        </PickerPreview>
      );
    }
    return <PickerHint>{t("home.pick.hint")}</PickerHint>;
  };

  const list = (
    <>
      {currentName && (
        <p className="px-2 pb-1 text-small text-foreground/70">
          {t("home.pick.current", { name: currentName })}
        </p>
      )}
      {/* A search in progress keeps its field, whatever it finds. */}
      {canPickView &&
        showsSearch({ search, total: viewsTotal, min: HOME_SEARCH_MIN }) && (
          <PickerSearch
            label={t("home.pick.search", { name: scope.name })}
            value={query}
            onValueChange={setQuery}
          />
        )}
      <PickerList label={t("home.pick.list.label")}>
        {canPickView && (
          <>
            {views.isError ? (
              <div className="px-2">
                <ResourceRowError
                  compact
                  message={t("home.pick.views.failed")}
                  onRetry={() => void views.refetch()}
                />
              </div>
            ) : !scope.workspaceId ||
              (!views.isLoading && choices.length === 0) ? (
              <p className="px-2 text-small text-foreground/70">
                {search && scope.workspaceId
                  ? t("home.pick.views.noMatch", { query: search })
                  : t("home.pick.views.none", { kind: homeNoun(scope) })}
              </p>
            ) : (
              <>
                <PickerGroupTitle>
                  {spaceName
                    ? t("home.pick.group.viewsIn", { space: spaceName })
                    : t("home.pick.group.views", { kind: homeNoun(scope) })}
                </PickerGroupTitle>
                {rows.map((c) =>
                  row(
                    viewKey(c.id),
                    <LayoutGrid className="h-4 w-4" aria-hidden />,
                    c.name || humanizeToken(c.type),
                    humanizeToken(c.type),
                    // The template's declared start page: suggested when the
                    // space has no Home, else tagged as coming with it.
                    suggested === viewKey(c.id)
                      ? t("home.pick.suggested")
                      : declared?.kind === "view" && declared.viewId === c.id
                        ? t("home.pick.fromTemplate")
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
                      href="/views"
                      className="text-primary underline-offset-2 hover:underline"
                    >
                      {t("home.pick.views.all")}
                    </Link>
                  </p>
                )}
                {hidden > 0 && (
                  <PickerShowAll
                    label={t("home.pick.more", { n: choices.length })}
                    onPress={() => setExpanded(true)}
                  />
                )}
              </>
            )}
          </>
        )}
        {pagesEnabled && (pagesFailed || pages.length > 0) && (
          <>
            <PickerGroupTitle>
              {t("home.pick.group.pages", { kind: homeNoun(scope) })}
            </PickerGroupTitle>
            {pagesFailed && (
              <div className="px-2">
                <ResourceRowError
                  compact
                  message={t("home.pick.pages.failed")}
                  onRetry={() =>
                    void Promise.all(pageReads.map((r) => r.refetch()))
                  }
                />
              </div>
            )}
            {shownPages.map((p) =>
              row(
                pageKey(p.id),
                <FileText className="h-4 w-4" aria-hidden />,
                p.title || t("home.untitled"),
                pageTypeName(p.type),
                // The page the template ships: suggested when the space has
                // no Home, else tagged as coming with it (as a view is).
                suggested === pageKey(p.id)
                  ? t("home.pick.suggested")
                  : declared?.kind === "document" &&
                      declared.documentId === p.id
                    ? t("home.pick.fromTemplate")
                    : undefined
              )
            )}
            {shownPages.length < pages.length && (
              <PickerShowAll
                label={t("home.pick.pages.more", { n: pages.length })}
                onPress={() => setPagesExpanded(true)}
              />
            )}
          </>
        )}
        <PickerGroupTitle>{t("home.pick.group.new")}</PickerGroupTitle>
        {!isKind &&
          row(
            WHITEBOARD_KEY,
            <Plus className="h-4 w-4" aria-hidden />,
            t("home.pick.whiteboard.name"),
            t("home.pick.whiteboard.meta", { name: scope.name }),
            suggested === WHITEBOARD_KEY ? t("home.pick.suggested") : undefined
          )}
        {mapCellKey &&
          row(
            MAP_KEY,
            <Share2 className="h-4 w-4" aria-hidden />,
            mapName,
            t("home.pick.map.meta", { kind: homeNoun(scope) }),
            suggested === MAP_KEY ? t("home.pick.suggested") : undefined
          )}
        {declaredCellKey &&
          row(
            DECLARED_KEY,
            <LayoutGrid className="h-4 w-4" aria-hidden />,
            humanizeToken(declaredCellKey.split(":").pop() ?? declaredCellKey),
            t("home.pick.fromTemplate.meta"),
            suggested === DECLARED_KEY
              ? t("home.pick.suggested")
              : t("home.pick.fromTemplate")
          )}
        {row(
          AI_KEY,
          <Sparkles className="h-4 w-4" aria-hidden />,
          t("home.pick.ai.name"),
          t("home.pick.ai.meta")
        )}
      </PickerList>
    </>
  );

  return (
    <>
      <PickerHeader>{t("home.pick.title", { name: scope.name })}</PickerHeader>
      <PickerBody>
        {access === "read-only" ? (
          <p className="max-w-prose text-small text-foreground/70">
            {t("home.readOnly", { kind: homeNoun(scope) })}
          </p>
        ) : (
          <>
            {write.state.kind === "failed" && (
              <ErrorNote
                message={t("home.failed")}
                detail={write.state.detail}
              />
            )}
            {isKind && (
              <div className="flex items-center gap-2 pb-3">
                <SegmentedChoice
                  radio
                  ariaLabel={t("home.audience.label")}
                  options={[
                    { key: "pod" as const, label: t("home.audience.pod") },
                    { key: "user" as const, label: t("home.audience.user") },
                  ]}
                  active={write.audience === "user" ? "user" : "pod"}
                  onSelect={(k) => write.setAudience(k)}
                />
              </div>
            )}
            <PickerPanes
              steps={steps}
              list={list}
              preview={preview()}
              backLabel={t("home.pick.back")}
            />
          </>
        )}
      </PickerBody>
      {access !== "read-only" && (
        <PickerFooter
          steps={steps}
          why={why}
          cancelLabel={t("home.pick.cancel")}
          onCancel={control.close}
          act={act}
        />
      )}
      <ConfirmModal
        isOpen={asking !== null}
        onClose={() => setAsking(null)}
        onConfirm={() => {
          asking?.();
          setAsking(null);
        }}
        title={t("home.hidden.replace.title")}
        consequence={t("home.hidden.replace.body", { name: scope.name })}
        confirmLabel={t("home.hidden.replace.confirm")}
        confirmColor="warning"
        cancelLabel={t("home.pick.cancel")}
      />
    </>
  );
}
