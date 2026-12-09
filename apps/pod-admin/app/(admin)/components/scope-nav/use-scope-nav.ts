"use client";

/**
 * The reads behind a scope's sidebar, run together, folded into `spaceNav`
 * (plan c3968cb8 S2; decision 573c6a88). Every read is one the console
 * already uses on its own pages: the space (`workspaces.adminGet`, its
 * name) and its chats (`chat.listChannels`, group rooms); for a project
 * `projects.get` (with the spaces it uses) and its goals (`tracks.list`).
 * The kinds, processes and views left the sidebar for Data, Engine and
 * Display, and so did their reads.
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
  const chats = trpc.chat.listChannels.useQuery(
    { workspaceId: scope.id, channelType: "group", limit: 50 },
    space
  );
  const proj = trpc.projects.get.useQuery({ id: scope.id }, project);
  const goals = trpc.tracks.list.useQuery(
    { projectId: scope.id, limit: 50 },
    project
  );

  const all: {
    isLoading: boolean;
    isError: boolean;
    refetch: () => unknown;
  }[] = isSpace ? [ws, chats] : [proj, goals];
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
    const data = ws.data!; // head === ws, answered above
    return {
      status: "ready",
      name: data.name,
      nav: spaceNav(workspaceShape(scope, { chats: read(chats) }), locale),
      retry,
    };
  }
  const p = proj.data!;
  const shape = projectShape(scope, {
    project: { data: p, failed: false },
    goals: read(goals),
  });
  return {
    status: "ready",
    name: p.project.name,
    nav: spaceNav(shape, locale),
    retry,
  };
}
