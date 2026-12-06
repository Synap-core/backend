"use client";

/**
 * The reads behind a scope's sidebar, run together, folded into `spaceNav`
 * (plan c3968cb8 S2). Every read is one the console already uses on its
 * own pages: the space (`workspaces.adminGet`), the kinds it holds
 * (`entities.adminListProfiles`), the processes usable in it
 * (`playbooks.listAllPage`), its views (`views.adminList`, lean), its chats
 * (`chat.listChannels`, group rooms); for a project `projects.get`
 * (with the spaces it uses), its goals (`tracks.list`) and its chats.
 *
 * States: `loading` until every read has answered; `failed` (Retry)
 * or `notFound` (no Retry: the link is stale) when it did not; else
 * `ready`, where a part that failed is named in `nav.unavailable` and
 * the one Retry refetches the failed reads.
 */
import {
  spaceNav,
  type SpaceNav,
  type SpaceNavScope,
} from "@synap-core/types/space-nav";
import { trpc } from "../../../../lib/trpc";
import { useConsoleLocale } from "../../../../lib/i18n/locale-provider";
import { projectShape, workspaceShape, type Read } from "./scope-shape";

export type ScopeNavState =
  | { status: "loading" }
  | { status: "notFound" }
  | { status: "failed"; retry: () => void }
  | { status: "ready"; name: string; nav: SpaceNav; retry: () => void };

const STALE = { retry: false, staleTime: 30_000 } as const;

function read<T>(q: { data: T | undefined; isError: boolean }): Read<T> {
  return { data: q.data, failed: q.isError };
}

function isNotFound(error: unknown): boolean {
  const code = (error as { data?: { code?: string | null } | null } | null)
    ?.data?.code;
  return code === "NOT_FOUND";
}

export function useScopeNav(scope: SpaceNavScope): ScopeNavState {
  const locale = useConsoleLocale();
  const isSpace = scope.kind === "workspace";
  const space = { enabled: isSpace, ...STALE };
  const project = { enabled: !isSpace, ...STALE };

  const ws = trpc.workspaces.adminGet.useQuery({ id: scope.id }, space);
  const held = trpc.entities.adminListProfiles.useQuery(
    { workspaceId: scope.id },
    space
  );
  const playbooks = trpc.playbooks.listAllPage.useQuery(
    { workspaceId: scope.id, limit: 100 },
    space
  );
  const views = trpc.views.adminList.useQuery(
    { workspaceId: scope.id, limit: 50 },
    space
  );
  const proj = trpc.projects.get.useQuery({ id: scope.id }, project);
  const goals = trpc.tracks.list.useQuery(
    { projectId: scope.id, limit: 50 },
    project
  );
  const chats = trpc.chat.listChannels.useQuery(
    isSpace
      ? { workspaceId: scope.id, channelType: "group", limit: 50 }
      : { projectId: scope.id, channelType: "group", limit: 50 },
    STALE
  );

  const all: {
    isLoading: boolean;
    isError: boolean;
    refetch: () => unknown;
  }[] = isSpace ? [ws, held, playbooks, views, chats] : [proj, goals, chats];
  const retry = () => {
    for (const q of all) if (q.isError) void q.refetch();
  };
  const head = isSpace ? ws : proj;
  // The reads run together; the menu draws once all have answered, so a
  // part still on its way is never shown as empty (or as failed).
  if (all.some((q) => q.isLoading)) return { status: "loading" };
  if (head.isError || !head.data) {
    return !head.isError || isNotFound(head.error)
      ? { status: "notFound" }
      : { status: "failed", retry };
  }

  if (isSpace) {
    // `settings` is the stored jsonb, read field by field in `scope-shape`.
    const data = ws.data!; // head === ws, answered above
    const workspace = { name: data.name, settings: data.settings };
    const shape = workspaceShape(scope, {
      workspace: { data: workspace, failed: false },
      held: read(held),
      playbooks: read(playbooks),
      views: read(views),
      chats: read(chats),
    });
    return {
      status: "ready",
      name: workspace.name,
      nav: spaceNav(shape, locale),
      retry,
    };
  }
  const p = proj.data!;
  const shape = projectShape(scope, {
    project: { data: p, failed: false },
    goals: read(goals),
    chats: read(chats),
  });
  return {
    status: "ready",
    name: p.project.name,
    nav: spaceNav(shape, locale),
    retry,
  };
}
