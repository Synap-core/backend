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
 *   nothing      the INVITATION to make one (`HomeChoices`): a page or a bento
 *                of the space, the space map, or a request for an AI. Pod
 *                admin never draws a Home by itself.
 *
 * "Change Home" (`ChangeHomeButton`, the page header's act) opens the same
 * choices in a dialog (`HomePicker`). Every choice writes through the door
 * that already stores a Home (`homeWrite`): governed, so `proposed` is a
 * success the receipt says.
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import {
  addToast,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  Select,
  SelectItem,
} from "@heroui/react";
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
import {
  lookWriteOutcome,
  writeSpaceFor,
} from "../../(admin)/display/_lib/kind-looks/kind-looks-model";
import { spaceMapPlacement } from "../space-map/model";
import { SCOPE_HOME_CATALOGS } from "./copy";
import {
  homeState,
  homeSubject,
  homeViewChoices,
  homeWrite,
  homeWriteAccess,
  projectWhiteboardHome,
  type HomeChoice,
  type HomeWriteState,
  type HomeState,
} from "./model";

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

/** The Home of a space or a project: what is bound, else the invitation. */
export function ScopeHome({
  scope,
  canPickView = true,
  onChooseHome,
  projectFilter = null,
  holdForFilter = false,
  onShowAll,
}: {
  scope: HomeScope;
  /**
   * A space's project filter (frame contract 16): a cell Home reads this
   * space, only what is filed in this project. Another project is another
   * frame (the cell is keyed on it). It applies to a cell only: a view or a
   * page ignores it.
   */
  projectFilter?: string | null;
  /** The filter is being validated: draw the skeleton, not the unfiltered cell. */
  holdForFilter?: boolean;
  /** "Show all": clear the filter. Offered when the pod cannot narrow the cell. */
  onShowAll?: () => void;
  /**
   * Opens the Home picker: the ONE act of a Home pod admin cannot draw
   * ("Choose another Home"). Omitted, that state explains with no act.
   */
  onChooseHome?: () => void;
  /**
   * The page or bento pick lists the space's views through a pod-admin read
   * (`views.adminList`): a page a member reads (`/open/project/<id>`) leaves
   * it out rather than show a read that can only fail.
   */
  canPickView?: boolean;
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
      return (
        <ResourceRowError message={t("home.failedRead")} onRetry={home.retry} />
      );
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
          fallback={<Undrawable scope={scope} onChooseHome={onChooseHome} />}
          subject="cell"
        />
      );
    case "undrawable":
      return <Undrawable scope={scope} onChooseHome={onChooseHome} />;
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
      return <Undrawable scope={scope} onChooseHome={onChooseHome} />;
    case "unbound":
      return (
        <section
          aria-label={t("home.invite.title", { kind: scope.of })}
          className="flex flex-col gap-4 rounded-lg bg-content2 px-4 py-4"
        >
          <div className="flex flex-col gap-1">
            <h2 className="text-small font-medium text-foreground">
              {t("home.invite.title", { kind: scope.of })}
            </h2>
            <p className="max-w-prose text-small text-foreground/70">
              {t("home.invite.body", { kind: scope.of })}
            </p>
          </div>
          <HomeChoices scope={scope} canPickView={canPickView} invitation />
        </section>
      );
  }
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
  onChooseHome?: () => void;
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
      {onChooseHome && (
        <Button size="sm" color="primary" onPress={onChooseHome}>
          {t("home.undrawable.choose")}
        </Button>
      )}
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
 * Write a Home through its owner's one door, then say what happened: set
 * (a receipt, and the Home is re-read), sent for review (a receipt, and the
 * choices give way to "Waiting for review" so a second press files no twin),
 * or failed (a plain sentence, the detail behind "Copy details"). A
 * project's first Home is a whiteboard (`startWhiteboard`, `surfaces.create`);
 * every other choice goes through `homeWrite`.
 */
export function useHomeWrite(scope: HomeScope, onDone?: () => void) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const utils = trpc.useUtils();
  const startPage = trpc.workspaces.setPrimarySurface.useMutation();
  const create = trpc.surfaces.create.useMutation();
  const [binding, setBinding] = useState(false);
  const [state, setState] = useState<HomeWriteState>({ kind: "idle" });
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: scope.of === "project",
    staleTime: 60_000,
    retry: false,
  });
  const pending = startPage.isPending || create.isPending || binding;

  /** One write, one receipt: `write` answers the door's reply, or null when it did not run. */
  const run = async (
    write: () => Promise<{
      status?: string;
      proposalId?: string | null;
    } | null>,
    reread: () => Promise<unknown>
  ) => {
    try {
      const res = await write();
      if (!res) return;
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

  const choose = (choice: HomeChoice) =>
    run(
      async () => {
        const write = homeWrite(scope.of, scope.id, choice);
        if (write.door === "start-page") {
          return startPage.mutateAsync(write.input);
        }
        const ws = writeSpaceFor({
          scope: "pod",
          lens: scope.workspaceId,
          kindWorkspaceId: null,
          mySpaceIds: (mySpaces.data ?? []).map((s) => s.id),
        });
        if (!ws) {
          addToast({ title: t("home.noSpace"), color: "warning" });
          return null;
        }
        // `workspaceProcedure`: the write is sent in a space the person is in.
        setBinding(true);
        try {
          return await utils.client.profiles.setProfileRendererOverride.mutate(
            write.input,
            { context: { workspaceId: ws } }
          );
        } finally {
          setBinding(false);
        }
      },
      () => utils.profiles.getEffectiveRenderers.invalidate()
    );

  /** A project's first Home: a whiteboard made for it in its `detail` slot. */
  const startWhiteboard = () =>
    run(
      async () =>
        (await create.mutateAsync(projectWhiteboardHome(scope))) as {
          status?: string;
          proposalId?: string | null;
        },
      () =>
        Promise.all([
          utils.profiles.getEffectiveRenderers.invalidate(),
          utils.surfaces.forObject.invalidate(),
        ])
    );

  return { choose, startWhiteboard, pending, state, mySpaces };
}

/**
 * The choices of a Home: a page or a bento of the space (ONE filled act, Set
 * as Home), the space map (when the pod's bundle carries it), or a request
 * for an AI. What the invitation shows and what Change Home opens.
 */
export function HomeChoices({
  scope,
  onDone,
  canPickView = true,
  invitation = false,
}: {
  scope: HomeScope;
  onDone?: () => void;
  /** Offer the page or bento pick (a pod-admin read); see `ScopeHome`. */
  canPickView?: boolean;
  /**
   * Drawn as the invitation (nothing is the Home yet). Only then does a
   * project offer to start a whiteboard: a whiteboard made from Change Home
   * would sit in the `detail` slot beside the Home it was meant to replace.
   */
  invitation?: boolean;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  const views = trpc.views.adminList.useQuery(
    { workspaceId: scope.workspaceId ?? "", limit: 50 },
    {
      enabled: canPickView && Boolean(scope.workspaceId),
      retry: false,
      staleTime: 30_000,
    }
  );
  // A project's invitation starts it on a whiteboard: its ONE filled act.
  // Elsewhere the page or bento pick keeps the filled act.
  const startsOnWhiteboard = scope.of === "project" && invitation;
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const map = spaceMapPlacement(status);
  const write = useHomeWrite(scope, onDone);
  // Every choice writes: a reader who cannot write into the project's space
  // is told how a Home is made, with no act to press.
  const access =
    scope.of === "project"
      ? homeWriteAccess(scope.workspaceId, write.mySpaces)
      : "write";
  const [picked, setPicked] = useState<string | null>(null);
  const choices = homeViewChoices(views.data?.items ?? []);
  const pickedChoice = choices.find((c) => c.id === picked) ?? null;

  const row = (label: string, body: ReactNode, act: ReactNode) => (
    <div className="flex flex-col gap-2 border-t border-foreground/[0.06] pt-3 first:border-t-0 first:pt-0">
      <p className="text-small font-medium text-foreground">{label}</p>
      {body}
      {act}
    </div>
  );

  if (access === "read-only") {
    return (
      <p className="max-w-prose text-small text-foreground/70">
        {t("home.readOnly", { kind: scope.of })}
      </p>
    );
  }
  if (write.state.kind === "proposed") {
    return (
      <div role="status" className="flex flex-col gap-1">
        <p className="text-small font-medium text-foreground">
          {t("home.waiting.title")}
        </p>
        <p className="max-w-prose text-small text-foreground/70">
          {t("home.waiting.body")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {write.state.kind === "failed" && (
        <ErrorNote message={t("home.failed")} detail={write.state.detail} />
      )}
      {startsOnWhiteboard &&
        row(
          t("home.pick.whiteboard.label"),
          <p className="max-w-prose text-small text-foreground/70">
            {t("home.pick.whiteboard.body")}
          </p>,
          <div>
            <Button
              size="sm"
              color="primary"
              isDisabled={write.pending || write.mySpaces.isLoading}
              isLoading={write.pending}
              onPress={() => void write.startWhiteboard()}
            >
              {t("home.pick.whiteboard.start")}
            </Button>
          </div>
        )}
      {canPickView &&
        row(
          t("home.pick.view.label"),
          views.isError ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-small text-foreground/70">
                {t("home.pick.view.failed")}
              </p>
              <Button
                size="sm"
                variant="flat"
                onPress={() => void views.refetch()}
              >
                {t("home.pick.view.retry")}
              </Button>
            </div>
          ) : !scope.workspaceId ||
            (!views.isLoading && choices.length === 0) ? (
            <p className="text-small text-foreground/70">
              {t("home.pick.view.none", { kind: scope.of })}
            </p>
          ) : (
            <Select
              size="sm"
              radius="md"
              variant="bordered"
              className="max-w-sm"
              aria-label={t("home.pick.view.label")}
              placeholder={t("home.pick.view.placeholder")}
              isLoading={views.isLoading}
              selectedKeys={picked ? [picked] : []}
              onSelectionChange={(keys) => {
                const k = Array.from(keys as Set<string>)[0];
                setPicked(k ?? null);
              }}
            >
              {choices.map((c) => (
                <SelectItem key={c.id}>{c.name || c.type}</SelectItem>
              ))}
            </Select>
          ),
          choices.length > 0 ? (
            <div>
              <Button
                size="sm"
                // A project's filled act is the whiteboard: this one is flat.
                variant={startsOnWhiteboard ? "flat" : "solid"}
                color={startsOnWhiteboard ? "default" : "primary"}
                isDisabled={!pickedChoice || write.pending}
                isLoading={write.pending}
                onPress={() => {
                  if (!pickedChoice) return;
                  void write.choose({
                    kind: "view",
                    viewId: pickedChoice.id,
                    ...(pickedChoice.name ? { title: pickedChoice.name } : {}),
                  });
                }}
              >
                {t("home.pick.view.set")}
              </Button>
            </div>
          ) : null
        )}
      {map.state === "cell" &&
        row(
          t("home.pick.map.label"),
          <p className="max-w-prose text-small text-foreground/70">
            {t("home.pick.map.body", { kind: scope.of })}
          </p>,
          <div>
            <Button
              size="sm"
              variant="flat"
              isDisabled={write.pending}
              onPress={() =>
                void write.choose({ kind: "cell", cellKey: map.cellKey })
              }
            >
              {t("home.pick.map.use")}
            </Button>
          </div>
        )}
      {row(
        t("home.pick.ai.label"),
        <p className="max-w-prose text-small text-foreground/70">
          {t("home.pick.ai.body")}
        </p>,
        <div>
          <CopyButton
            text={t("home.ai.request", {
              kind: scope.of,
              name: scope.name,
              id: scope.id,
            })}
            label={t("home.pick.ai.copy")}
            copiedLabel={t("home.pick.ai.copied")}
          />
        </div>
      )}
    </div>
  );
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

/** The same choices as the invitation, in a dialog. */
export function HomePicker({
  scope,
  isOpen,
  onClose,
  canPickView = true,
}: {
  scope: HomeScope;
  isOpen: boolean;
  onClose: () => void;
  /** Offer the page or bento pick; see `ScopeHome`. */
  canPickView?: boolean;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg">
      <ModalContent>
        <ModalHeader>{t("home.pick.title", { name: scope.name })}</ModalHeader>
        <ModalBody className="pb-6">
          {isOpen && (
            <HomeChoices
              scope={scope}
              onDone={onClose}
              canPickView={canPickView}
            />
          )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
