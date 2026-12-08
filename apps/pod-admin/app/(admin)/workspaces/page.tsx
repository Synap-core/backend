"use client";

/**
 * Spaces — every space (workspace) on this pod as an "app store" grid
 * (founder, 6 Dec 2026, decision 8ec6b558): each card says what the space is
 * (its mark, name, purpose word, two lines, its counts) and what it is linked
 * to (the projects that use it, the spaces it reads from and feeds), each
 * chip a door to that page. Shaping in `_lib/spaces-grid-model.ts`.
 *
 * A card opens `/workspaces/[id]`, which pod-admin serves itself: the space's
 * map, then Overview, Members, API keys, Connections and Governance.
 * Lifecycle verbs that only a pod admin has (create, archive/restore, delete)
 * live in the card's action menu.
 *
 * It cannot show a space's *contents* — the app owns that. The exit is
 * resolved by `openIn()` (`lib/open-in.ts`) and, being a `synap://` link,
 * always renders its download fallback beside it.
 *
 * Data source: `workspaces.adminOverview` (podAdmin only): identity, counts,
 * linked projects and source edges in one read of four queries.
 */

import {
  addToast,
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  Textarea,
  Tooltip,
  useDisclosure,
} from "@heroui/react";
import {
  ArchiveRestore,
  ArrowUpRight,
  MoreHorizontal,
  Plus,
  Settings2,
  Trash2,
} from "lucide-react";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { trpc } from "../../../lib/trpc";
import { spaceTabHref } from "./[id]/_lib/space-tabs";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { PageFallback, PageHeader, PageShell } from "../components/page-header";
import {
  navHref,
  navLabel,
  objectHrefFor,
  type NavAudience,
} from "../../../lib/console-nav";
import { useConsoleRole } from "../components/side-nav-role";
import { useFocusRow } from "../components/use-focus-row";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { FilterChip, FilterRow } from "../components/filter-chip";
import { GALLERY_GRID } from "../components/gallery-card";
import { ColorDot, PlaceCard } from "../components/place-card";
import { ConfirmModal } from "../components/confirm-modal";
import { IdentityMark } from "../../_lib/identity-mark/identity-mark";
import { useT } from "../../../lib/i18n/locale-provider";
import { readableError } from "../../../lib/format";
import { openIn } from "../../../lib/open-in";
import {
  ExitFallback,
  useAppOpenAttempt,
  usePlacedExit,
} from "../../../lib/exit-link";
import { SPACES_GRID_CATALOGS } from "./_lib/copy";
import {
  filterSpaces,
  isArchivedSpace,
  sortSpaces,
  spaceCounts,
  spaceFilterOf,
  spaceFilterValues,
  spaceLinks,
  type SpaceFilter,
  type SpaceOverviewLike,
} from "./_lib/spaces-grid-model";

// ─── Page ───────────────────────────────────────────────────────────

export default function WorkspacesPage() {
  // `useFocusRow` and the filter read useSearchParams, which needs a
  // Suspense boundary in the App Router.
  return (
    <Suspense fallback={<PageFallback />}>
      <WorkspacesInner />
    </Suspense>
  );
}

function WorkspacesInner() {
  const t = useT(SPACES_GRID_CATALOGS);
  const createDisclosure = useDisclosure();
  const filter = spaceFilterOf(useSearchParams().get("show"));

  // A pod admin reads every space; a member reads the same cards floored on
  // them (`workspaces.overview`, Lane M). Only one of the two is asked.
  const isAdmin = useConsoleRole() === "admin";
  const adminQuery = trpc.workspaces.adminOverview.useQuery(undefined, {
    staleTime: 30_000,
    enabled: isAdmin,
  });
  const memberQuery = trpc.workspaces.overview.useQuery(undefined, {
    staleTime: 30_000,
    enabled: !isAdmin,
  });
  const query = isAdmin ? adminQuery : memberQuery;

  // Receives `?focus=<id>` from the search palette; cards carry `data-row-id`.
  useFocusRow({ ready: !query.isLoading });

  // Expired session → login, not a dead "couldn't load" error.
  useEffect(() => {
    if (query.isError) {
      redirectToLoginIfUnauthorized(query.error);
    }
  }, [query.isError, query.error]);
  const isAuthRedirecting = query.error?.data?.code === "UNAUTHORIZED";

  const all = (query.data ?? []) as readonly SpaceOverviewLike[];
  // The answer's own time, so the counts and the list agree (and stay pure).
  const now = query.dataUpdatedAt;
  const counts = useMemo(() => spaceCounts(all, now), [all, now]);
  const shown = useMemo(
    () => sortSpaces(filterSpaces(all, filter, now)),
    [all, filter, now]
  );
  const byId = useMemo(() => new Map(all.map((s) => [s.id, s])), [all]);

  const filterLabel: Record<SpaceFilter, string> = {
    active: t("filter.active"),
    inProject: t("filter.inProject"),
    empty: t("filter.empty"),
    archived: t("filter.archived"),
  };

  return (
    <PageShell width="wide">
      <PageHeader
        title={navLabel("spaces")}
        description={t("page.description")}
        actions={
          <>
            {query.isSuccess && (
              <span className="text-[11.5px] tabular-nums text-foreground/65">
                {t("summary.line", {
                  total: counts.all,
                  active: counts.active,
                })}
              </span>
            )}
            {isAdmin && (
              <Button
                color="primary"
                variant="solid"
                radius="md"
                size="sm"
                startContent={<Plus className="h-3.5 w-3.5" />}
                onPress={createDisclosure.onOpen}
              >
                {t("action.create")}
              </Button>
            )}
          </>
        }
      />

      <FilterRow
        filters={
          query.isSuccess && spaceFilterValues(counts).length > 0 ? (
            <FilterChip
              label={t("filter.label")}
              allLabel={t("filter.all")}
              allCount={counts.all}
              param="show"
              value={filter}
              options={spaceFilterValues(counts).map((f) => ({
                id: f,
                label: filterLabel[f],
                count: counts[f],
              }))}
            />
          ) : undefined
        }
      />

      {query.isLoading || isAuthRedirecting ? (
        <ResourceRowSkeleton count={4} />
      ) : query.isError ? (
        <ResourceRowError
          message={t("state.failed")}
          onRetry={() => void query.refetch()}
        />
      ) : shown.length === 0 ? (
        <ResourceRowEmpty
          message={all.length === 0 ? t("state.none") : t("state.noneHere")}
        />
      ) : (
        <div className={GALLERY_GRID}>
          {shown.map((space) => (
            <SpaceCard
              key={space.id}
              space={space}
              byId={byId}
              role={isAdmin ? "admin" : "member"}
            />
          ))}
        </div>
      )}

      {isAdmin && (
        <CreateWorkspaceModal
          isOpen={createDisclosure.isOpen}
          onClose={createDisclosure.onClose}
        />
      )}
    </PageShell>
  );
}

// ─── Card ───────────────────────────────────────────────────────────

function SpaceCard({
  space,
  byId,
  role,
}: {
  space: SpaceOverviewLike;
  byId: ReadonlyMap<string, SpaceOverviewLike>;
  role: NavAudience;
}) {
  const t = useT(SPACES_GRID_CATALOGS);
  const archived = isArchivedSpace(space);
  const isSystem = space.systemSlug !== null;
  const spaceHref = (id: string) =>
    objectHrefFor(
      role,
      `${navHref("spaces")}/${encodeURIComponent(id)}`,
      "workspace",
      id
    );
  const links = spaceLinks(space, byId).map((l) => ({
    key: `${l.kind}:${l.id}`,
    href:
      l.kind === "project"
        ? objectHrefFor(
            role,
            `/projects/${encodeURIComponent(l.id)}`,
            "project",
            l.id
          )
        : spaceHref(l.id),
    label:
      l.kind === "project"
        ? l.name
        : t(l.kind === "reads" ? "link.reads" : "link.feeds", {
            name: l.name,
          }),
    mark: <ColorDot color={l.color} />,
  }));
  return (
    <PlaceCard
      rowId={space.id}
      href={spaceHref(space.id)}
      mark={
        <IdentityMark
          place={{
            id: space.id,
            name: space.name,
            colorSlot: space.identity.colorSlot ?? null,
            icon: space.identity.icon ?? null,
          }}
        />
      }
      title={space.name}
      pill={space.intentLabel ?? (isSystem ? t("pill.system") : undefined)}
      description={space.description}
      stats={[
        t("stat.entities", { n: space.entityCount }),
        t("stat.kinds", { n: space.kindCount }),
        t("stat.members", { n: space.memberCount }),
      ]}
      links={links}
      linksEmpty={t("links.none")}
      moreLinks={(n) => t("links.more", { n })}
      dimmed={archived}
      actions={
        // Archive and delete are a pod admin's acts; a member's card is a
        // door to the space, nothing more.
        role === "admin" ? (
          <WorkspaceRowActions
            ws={space}
            isSystem={isSystem}
            archived={archived}
          />
        ) : undefined
      }
    />
  );
}

// ─── Actions ────────────────────────────────────────────────────────

function WorkspaceRowActions({
  ws,
  isSystem,
  archived,
}: {
  ws: { id: string; name: string };
  isSystem: boolean;
  archived: boolean;
}) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const desktopExit = openIn({
    kind: "object",
    objectKind: "workspace",
    id: ws.id,
  });
  // `null` on a phone: the console does not hand spaces to the mobile app —
  // its space screen hides system and agent spaces, which this list holds.
  // The line beneath says so and links this space's own page instead.
  const appPlaced = usePlacedExit(desktopExit);
  const appOpen = useAppOpenAttempt(appPlaced);
  const appHref = appPlaced.href;

  const deleteMutation = trpc.workspaces.adminDelete.useMutation({
    onSuccess: (data) => {
      void utils.workspaces.list.invalidate();
      void utils.workspaces.adminListAll.invalidate();
      void utils.workspaces.adminOverview.invalidate();
      const p = (data as { purged?: Record<string, number> }).purged;
      addToast({
        title: "Space permanently deleted",
        description: p
          ? `${ws.name}: removed ${p.entities} entities, ${p.relations} relations, ${p.proposals} proposals, ${p.documents} documents.`
          : `${ws.name} and its data were removed.`,
        color: "default",
      });
      setConfirmDelete(false);
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Couldn't delete the space",
        description: readableError(err.message),
        color: "danger",
      });
    },
  });

  const archiveMutation = trpc.workspaces.archive.useMutation({
    onSuccess: (_data, variables) => {
      void utils.workspaces.list.invalidate();
      void utils.workspaces.adminListAll.invalidate();
      void utils.workspaces.adminOverview.invalidate();
      addToast({
        title: variables.restore ? "Space restored" : "Space archived",
        description: variables.restore
          ? `${ws.name} is back in the active list.`
          : `${ws.name} is now archived.`,
        color: "default",
      });
      setConfirmArchive(false);
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: archived
          ? "Couldn't restore the space"
          : "Couldn't archive the space",
        description: readableError(err.message),
        color: "danger",
      });
    },
  });

  return (
    <>
      <Popover placement="bottom-end">
        <PopoverTrigger>
          <Button
            isIconOnly
            variant="light"
            size="sm"
            radius="full"
            aria-label={`Actions for ${ws.name}`}
            className="text-foreground/65 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 data-[pressed=true]:opacity-100 [@media(hover:none)]:opacity-100"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="min-w-[220px] max-w-[280px] p-1">
          <div className="flex w-full flex-col">
            {/* The workspace's contents live in the desktop app. `synap://`
                does nothing at all when the app is not installed, so a click
                that opened nothing offers the download right underneath —
                never a click with no way out. */}
            {appHref !== null && (
              <Button
                as="a"
                href={appHref}
                onPress={appOpen.onOpen}
                variant="light"
                size="sm"
                radius="sm"
                className="justify-start text-[12.5px]"
                startContent={
                  <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                }
              >
                Open in app
              </Button>
            )}
            <span className="px-3 pb-1 empty:hidden">
              <ExitFallback exit={desktopExit} />
              {appOpen.offer}
            </span>
            {/* Members, API keys, connections and governance are pod-admin's
                own surfaces — internal navigation, not an exit. */}
            <Button
              variant="light"
              size="sm"
              radius="sm"
              className="justify-start text-[12.5px]"
              startContent={<Settings2 className="h-3.5 w-3.5" />}
              onPress={() => router.push(spaceTabHref(ws.id, "members"))}
            >
              Members, keys &amp; governance
            </Button>
            {archived ? (
              <Button
                variant="light"
                size="sm"
                radius="sm"
                className="w-full justify-start text-[12.5px] text-success"
                startContent={<ArchiveRestore className="h-3.5 w-3.5" />}
                isDisabled={archiveMutation.isPending}
                onPress={() =>
                  archiveMutation.mutate({
                    workspaceId: ws.id,
                    restore: true,
                  })
                }
              >
                Restore
              </Button>
            ) : isSystem ? (
              <Tooltip content="System spaces (e.g. pod-admin) can't be archived.">
                <span className="block">
                  <Button
                    variant="light"
                    size="sm"
                    radius="sm"
                    isDisabled
                    className="w-full justify-start text-[12.5px] text-warning"
                  >
                    Archive
                  </Button>
                </span>
              </Tooltip>
            ) : (
              <Button
                variant="light"
                size="sm"
                radius="sm"
                className="w-full justify-start text-[12.5px] text-warning"
                onPress={() => setConfirmArchive(true)}
              >
                Archive
              </Button>
            )}
            {!isSystem ? (
              <Button
                variant="light"
                size="sm"
                radius="sm"
                className="w-full justify-start text-[12.5px] text-danger"
                startContent={<Trash2 className="h-3.5 w-3.5" />}
                onPress={() => setConfirmDelete(true)}
              >
                Permanently delete
              </Button>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>

      <ConfirmModal
        isOpen={confirmArchive}
        onClose={() => setConfirmArchive(false)}
        onConfirm={() => archiveMutation.mutate({ workspaceId: ws.id })}
        title={`Archive ${ws.name}?`}
        consequence={
          <p>
            Archived spaces stay on the pod but are hidden from the default
            list. Nothing inside is deleted, and you can restore it from Show ›
            Archived.
          </p>
        }
        confirmLabel="Archive space"
        /* Amber, not red: archive hides a space, it does not destroy one.
           Painting it destructive would say the opposite of the copy. */
        confirmColor="warning"
        isPending={archiveMutation.isPending}
      />

      <DeleteWorkspaceConfirm
        workspaceName={ws.name}
        isOpen={confirmDelete}
        isPending={deleteMutation.isPending}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() =>
          deleteMutation.mutate({
            workspaceId: ws.id,
            confirmName: ws.name,
          })
        }
      />
    </>
  );
}

/**
 * Workspace delete — `ConfirmModal` plus the one thing it deliberately does
 * not own: the type-the-name gate.
 *
 * The chrome, the pending behaviour and the tone all come from the shared
 * modal; this wrapper holds only the typed value and the match rule, and
 * clears it on close so a dismissed attempt never leaves the gate pre-cleared
 * for the next one.
 */
function DeleteWorkspaceConfirm({
  workspaceName,
  isOpen,
  isPending,
  onClose,
  onConfirm,
}: {
  workspaceName: string;
  isOpen: boolean;
  isPending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState("");
  const matches = typed.trim() === workspaceName;

  return (
    <ConfirmModal
      isOpen={isOpen}
      onClose={() => {
        setTyped("");
        onClose();
      }}
      onConfirm={onConfirm}
      title={`Permanently delete ${workspaceName}?`}
      consequence={
        <>
          <p>
            This <strong>cannot be undone</strong>. It removes the space and all
            of its space-scoped data — entities, relations, proposals, and
            documents (including stored files and search index). Pod-wide data
            shared with other spaces is not affected.
          </p>
          <p className="mt-2">
            Type{" "}
            <span className="font-medium text-foreground">{workspaceName}</span>{" "}
            to confirm.
          </p>
        </>
      }
      confirmLabel="Delete permanently"
      isConfirmDisabled={!matches}
      isPending={isPending}
    >
      <Input
        size="sm"
        radius="md"
        value={typed}
        onValueChange={setTyped}
        placeholder={workspaceName}
        aria-label="Type the space name to confirm deletion"
        isDisabled={isPending}
      />
    </ConfirmModal>
  );
}

// ─── Create modal ───────────────────────────────────────────────────

function CreateWorkspaceModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);

  const utils = trpc.useUtils();
  const createMutation = trpc.workspaces.create.useMutation({
    onSuccess: () => {
      void utils.workspaces.adminListAll.invalidate();
      void utils.workspaces.adminOverview.invalidate();
      handleClose();
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      setError(
        readableError(e.message) ??
          "Couldn't create the space. Check the name and try again."
      );
    },
  });

  function handleClose() {
    setName("");
    setDescription("");
    setError(null);
    onClose();
  }

  function handleSubmit() {
    setError(null);
    if (!name.trim()) return;
    createMutation.mutate({
      name: name.trim(),
      description: description.trim() || undefined,
    });
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      placement="center"
      size="md"
      isDismissable={!createMutation.isPending}
    >
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1 border-b border-foreground/[0.06] px-6 py-4">
          <h2 className="text-[15px] font-medium text-foreground">
            Create space
          </h2>
          <p className="text-[12px] text-foreground/65">
            You'll be added as the owner. Profiles and members are set up in the
            app.
          </p>
        </ModalHeader>
        <ModalBody className="gap-4 px-6 py-4">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="ws-name"
              className="text-[12px] font-medium text-foreground/70"
            >
              Name
            </label>
            <Input
              id="ws-name"
              placeholder="My Team"
              value={name}
              onValueChange={setName}
              radius="md"
              variant="flat"
              isDisabled={createMutation.isPending}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="ws-desc"
              className="text-[12px] font-medium text-foreground/70"
            >
              Description (optional)
            </label>
            <Textarea
              id="ws-desc"
              placeholder="What's this space for?"
              value={description}
              onValueChange={setDescription}
              radius="md"
              variant="flat"
              minRows={3}
              isDisabled={createMutation.isPending}
            />
          </div>
          {error ? (
            <div className="rounded-md bg-status-down/10 px-3 py-2 text-[12px] text-status-down ring-1 ring-inset ring-status-down/20">
              {error}
            </div>
          ) : null}
        </ModalBody>
        <ModalFooter className="border-t border-foreground/[0.06] px-6 py-3">
          <Button
            variant="flat"
            radius="md"
            size="sm"
            onPress={handleClose}
            isDisabled={createMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            color="primary"
            variant="solid"
            radius="md"
            size="sm"
            onPress={handleSubmit}
            isDisabled={!name.trim() || createMutation.isPending}
            startContent={
              createMutation.isPending ? <Spinner size="sm" /> : null
            }
          >
            {createMutation.isPending ? "Creating…" : "Create"}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
