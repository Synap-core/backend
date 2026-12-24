/**
 * The seam between the pod's answers and `spaceNav`: each read's WIRE shape
 * in, `SpaceNavShape` out (plan c3968cb8 S2; decision 573c6a88). Pure, so
 * the test drives it from the real fields the doors return.
 *
 * A read that FAILED is passed as `undefined` with `failed: true` and
 * becomes `null` (named in `spaceNav`'s `unavailable`); a read that answered
 * nothing becomes `[]`. Never one for the other.
 */
import type { SpaceNavShape, SpaceNavScope } from "@synap-core/types/space-nav";

/** One read: its data when it answered, `failed` when it did not. */
export interface Read<T> {
  data: T | undefined;
  failed: boolean;
}

function part<T, U>(read: Read<T>, pick: (data: T) => U): U | null {
  if (read.failed || read.data === undefined) return null;
  return pick(read.data);
}

type Chats = { channels: { id: string; title?: string | null }[] };

const chatsOf = (page: Chats) =>
  page.channels.map((c) => ({ id: c.id, title: c.title ?? null }));

export interface WorkspaceReads {
  /** `chat.listChannels({ workspaceId, channelType: "group" })` */
  chats: Read<Chats>;
}

export function workspaceShape(
  scope: SpaceNavScope,
  r: WorkspaceReads
): SpaceNavShape {
  return { scope, chats: part(r.chats, chatsOf) };
}

export interface ProjectReads {
  /** `projects.get` */
  project: Read<{
    project: { name: string };
    usedWorkspaces?: { id: string; name: string | null }[];
  }>;
  /** `tracks.list({ projectId })` */
  goals: Read<{ items: { id: string; name: string }[] }>;
}

export function projectShape(
  scope: SpaceNavScope,
  r: ProjectReads
): SpaceNavShape {
  return {
    scope,
    goals: part(r.goals, (page) =>
      page.items.map((g) => ({ id: g.id, name: g.name }))
    ),
    spaces: part(r.project, (p) =>
      (p.usedWorkspaces ?? [])
        .filter((s) => (s.name ?? "").trim().length > 0)
        .map((s) => ({ id: s.id, name: s.name as string }))
    ),
  };
}
