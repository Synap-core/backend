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

import { useState, type ReactNode } from "react";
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
import { LayoutGrid, Plus, Share2, Sparkles, X } from "lucide-react";
import { humanizeToken } from "@synap-core/types/vocabulary";
import type { HomeOwnerKind } from "@synap-core/types/renderer-resolution";
import { viewBindingRender } from "@synap-core/types/renderer-resolution";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { CopyButton, ErrorNote, errorDetail } from "../copy-button";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { CellByKey, RenderedObject } from "../object/content/rendered-object";
import { RendererSkeleton } from "../object/content/module-frame";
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
  homeViewChoices,
  homeWrite,
  homeWriteAccess,
  MAP_KEY,
  preselectedCandidate,
  projectWhiteboardHome,
  viewKey,
  visibleHomeViews,
  WHITEBOARD_KEY,
  type HomeChoice,
  type HomeWriteState,
  type HomeState,
} from "./model";

/** Views the picker reads at most; more says so (`home.pick.views.truncated`). */
const HOME_VIEWS_LIMIT = 50;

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
    open: () => setPicking(true),
    close: () => setPicking(false),
    write,
  };
}

/**
 * Whether the reader may write this Home: ONE derivation, read by the
 * invitation and the picker. A space's own door decides; a project's is read
 * off the reader's spaces (`homeWriteAccess`).
 */
function homeAccessOf(
  scope: HomeScope,
  write: HomeControl["write"]
): ReturnType<typeof homeWriteAccess> {
  return scope.of === "project"
    ? homeWriteAccess(scope.workspaceId, write.mySpaces)
    : "write";
}

/** The Home of a space or a project: what is bound, else the invitation. */
export function ScopeHome({
  scope,
  control,
}: {
  scope: HomeScope;
  /** Opens the picker: the ONE act of the invitation and of an undrawable Home. */
  control: HomeControl;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const home = useHomeState(scope);
  switch (home.state) {
    case "loading":
      return <RendererSkeleton fill subject="cell" />;
    case "failed":
      // Plain words, never the renderer's step: the Home could not be read.
      return (
        <ResourceRowError message={t("home.failedRead")} onRetry={home.retry} />
      );
    case "cell":
      return (
        <CellByKey
          // A new Home is a new frame, never the old one fed another cell.
          key={home.cellKey}
          cellKey={home.cellKey}
          identity={{ anchor: { kind: scope.of, id: scope.id } }}
          workspaceId={scope.workspaceId}
          title={scope.name}
          fill
          fallback={<Undrawable scope={scope} onChooseHome={control.open} />}
          subject="cell"
        />
      );
    case "undrawable":
      return <Undrawable scope={scope} onChooseHome={control.open} />;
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
      return <Undrawable scope={scope} onChooseHome={control.open} />;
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
 * A Home pod admin cannot draw (`isDrawableHomeCell`): EXPLAIN, with ONE act
 * to choose another (lane H3, finding 5d0bc7be). Never a dead block, and
 * never another surface drawn in its place: the Home stays what was set
 * until someone changes it. The page header shows no Change Home in this
 * state, so there is one door, not two.
 */
function Undrawable({
  scope,
  onChooseHome,
}: {
  scope: HomeScope;
  onChooseHome: () => void;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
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
          {t("home.undrawable")}
        </p>
      </div>
      <Button size="sm" color="primary" onPress={onChooseHome}>
        {t("home.undrawable.choose")}
      </Button>
    </section>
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
  return (
    <DocumentContentSection
      title={title ?? t("home.untitled")}
      content={page.content}
      onRetry={page.retry}
    />
  );
}

/**
 * Write a Home through the ONE surface door, then say what happened: set (a
 * receipt, and the Home is re-read), sent for review (a receipt, and the
 * choices give way to "Waiting for review" so a second press files no twin),
 * or failed (a plain sentence, the detail behind "Copy details"). A project's
 * first Home is a whiteboard (`startWhiteboard`, `surfaces.create`); every
 * other choice goes through `homeWrite` (`surfaces.attach` / `surfaces.create`).
 */
export function useHomeWrite(scope: HomeScope, onDone?: () => void) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const utils = trpc.useUtils();
  const attach = trpc.surfaces.attach.useMutation();
  const create = trpc.surfaces.create.useMutation();
  const [state, setState] = useState<HomeWriteState>({ kind: "idle" });
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: scope.of === "project",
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

  /** A project's first Home: a whiteboard made for it in its `detail` slot. */
  const startWhiteboard = () =>
    run(() => create.mutateAsync(projectWhiteboardHome(scope)), reread);

  return { choose, startWhiteboard, pending, state, mySpaces };
}

/** "Change Home": the page header's act that opens the picker. */
export function ChangeHomeButton({ onPress }: { onPress: () => void }) {
  const t = useT(SCOPE_HOME_CATALOGS);
  return (
    <Button size="sm" variant="flat" radius="md" onPress={onPress}>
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
  return (
    <>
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
  const views = trpc.views.adminList.useQuery(
    {
      workspaceId: scope.workspaceId ?? "",
      limit: HOME_VIEWS_LIMIT,
      hideEmptyAutoBoards: true,
    },
    {
      enabled: canPickView && Boolean(scope.workspaceId),
      retry: false,
      staleTime: 30_000,
    }
  );
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const map = spaceMapPlacement(status);
  const mapCellKey = map.state === "cell" ? map.cellKey : null;
  const access = homeAccessOf(scope, write);

  const choices = homeViewChoices(views.data?.items ?? []);
  // The read is paged (`HOME_VIEWS_LIMIT`): the rows past it are said, never dropped.
  const viewsTotal = views.data?.total ?? 0;
  const unbound = home.state === "unbound";
  // A new whiteboard is a first Home: made from Change Home it would sit in
  // the `detail` slot beside the Home it was meant to replace.
  const offersWhiteboard = scope.of === "project" && unbound;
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
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);

  const selectedIndex = choices.findIndex((c) => viewKey(c.id) === selected);
  const { rows, hidden } = visibleHomeViews(choices, {
    query,
    // A selected row behind "Show all" opens the list so it stays visible.
    expanded: expanded || selectedIndex >= HOME_VIEW_CAP,
  });
  const selectedView = choices.find((c) => viewKey(c.id) === selected) ?? null;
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
  const currentName =
    home.state === "surface"
      ? home.title || t("home.untitled")
      : home.state === "cell"
        ? home.cellKey === mapCellKey
          ? t("home.pick.current.map")
          : t("home.pick.current.cell")
        : home.state === "undrawable"
          ? t("home.pick.current.undrawable")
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
      role="option"
      aria-selected={selected === key}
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

  const groupTitle = (text: string) => (
    <p className="px-2 pt-2 text-tiny font-medium uppercase tracking-wide text-foreground/65">
      {text}
    </p>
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
  } else if (selected === WHITEBOARD_KEY && offersWhiteboard) {
    why = t("home.pick.why.set", { name: scope.name });
    act = (
      <Button
        color="primary"
        isDisabled={write.pending || write.mySpaces.isLoading}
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
                {t("home.undrawable")}
              </p>
            }
            subject="cell"
          />
        </PreviewFrame>
      );
    }
    if (selected === WHITEBOARD_KEY && offersWhiteboard) {
      return previewShell(
        t("home.pick.whiteboard.name"),
        t("home.pick.whiteboard.meta", { name: scope.name }),
        <p className="max-w-prose p-4 text-small text-foreground/70">
          {t("home.pick.whiteboard.body")}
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
                {canPickView &&
                  scope.of === "workspace" &&
                  choices.length > HOME_SEARCH_MIN && (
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
                <div
                  role="listbox"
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
                          {t("home.pick.views.none", { kind: scope.of })}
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
                          {viewsTotal > choices.length && (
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
                  {groupTitle(t("home.pick.group.new"))}
                  {offersWhiteboard &&
                    row(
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
