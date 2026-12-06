/**
 * The seam between the pod's answers and `spaceNav`: each read's WIRE shape
 * in, `SpaceNavShape` out (plan c3968cb8 S2). Pure, so the test drives it
 * from the real fields the doors return.
 *
 * A read that FAILED is passed as `undefined` with `failed: true` and
 * becomes `null` (named in `spaceNav`'s `unavailable`); a read that answered
 * nothing becomes `[]`. Never one for the other.
 */
import type {
  SpaceNavShape,
  SpaceNavScope,
  SpaceNavSidebarItem,
} from "@synap-core/types/space-nav";

/** One read: its data when it answered, `failed` when it did not. */
export interface Read<T> {
  data: T | undefined;
  failed: boolean;
}

/** The stored `settings` jsonb: read field by field, never trusted whole. */
type Settings = unknown;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v : undefined;

const strs = (v: unknown): string[] | undefined =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string")
    : undefined;

function part<T, U>(read: Read<T>, pick: (data: T) => U): U | null {
  if (read.failed || read.data === undefined) return null;
  return pick(read.data);
}

/** `settings.layout.sidebarItems`, the fields `spaceNav` reads. */
export function sidebarItemsOf(settings: Settings): SpaceNavSidebarItem[] {
  const layout = isRecord(settings) ? settings.layout : undefined;
  const items = isRecord(layout) ? layout.sidebarItems : undefined;
  if (!Array.isArray(items)) return [];
  return items.filter(isRecord).flatMap((item): SpaceNavSidebarItem[] => {
    const kind = str(item.kind);
    if (!kind) return [];
    return [
      {
        kind,
        ...(str(item.profileSlug)
          ? { profileSlug: str(item.profileSlug) }
          : {}),
        ...(str(item.viewId) ? { viewId: str(item.viewId) } : {}),
        ...(str(item.viewName) ? { viewName: str(item.viewName) } : {}),
        ...(str(item.documentId) ? { documentId: str(item.documentId) } : {}),
        ...(str(item.label) ? { label: str(item.label) } : {}),
      },
    ];
  });
}

/** `settings.intent`: what the space produces; null when none is declared. */
export function intentOf(settings: Settings): SpaceNavShape["intent"] {
  const intent = isRecord(settings) ? settings.intent : undefined;
  if (!isRecord(intent)) return undefined;
  return {
    produces: strs(intent.produces) ?? [],
    ...(str(intent.primary) ? { primary: str(intent.primary) } : {}),
    ...(strs(intent.helpers) ? { helpers: strs(intent.helpers) } : {}),
  };
}

/** The kind a playbook works: its `subjectProfile.profileSlug`. */
export function subjectKindOf(subjectProfile: unknown): string | null {
  return isRecord(subjectProfile)
    ? (str(subjectProfile.profileSlug) ?? null)
    : null;
}

export interface WorkspaceReads {
  /** `workspaces.adminGet` */
  workspace: Read<{ name: string; settings: Settings }>;
  /** `entities.adminListProfiles({ workspaceId })` */
  held: Read<{ profileSlug: string; count: number }[]>;
  /** `playbooks.listAllPage({ workspaceId })` */
  playbooks: Read<{
    playbooks: {
      id: string;
      name: string;
      status: string;
      subjectProfile?: unknown;
    }[];
  }>;
  /** `views.list({ workspaceId })` */
  views: Read<{ items: { id: string; name: string }[] }>;
  /** `chat.listChannels({ workspaceId, channelType: "group" })` */
  chats: Read<{ channels: { id: string; title?: string | null }[] }>;
}

export function workspaceShape(
  scope: SpaceNavScope,
  r: WorkspaceReads
): SpaceNavShape {
  const settings = r.workspace.data?.settings;
  const settingsRead = !r.workspace.failed && r.workspace.data !== undefined;
  return {
    scope,
    sidebarItems: settingsRead ? sidebarItemsOf(settings) : null,
    intent: settingsRead ? intentOf(settings) : null,
    heldKinds: part(r.held, (rows) => rows),
    processes: part(r.playbooks, (page) =>
      page.playbooks
        .filter((p) => p.status !== "archived")
        .map((p) => ({
          id: p.id,
          name: p.name,
          subjectKind: subjectKindOf(p.subjectProfile),
        }))
    ),
    views: part(r.views, (page) =>
      page.items.map((v) => ({ id: v.id, name: v.name }))
    ),
    chats: part(r.chats, (page) =>
      page.channels.map((c) => ({ id: c.id, title: c.title ?? null }))
    ),
  };
}

export interface ProjectReads {
  /** `projects.get` */
  project: Read<{
    project: { name: string };
    usedWorkspaces?: { id: string; name: string | null }[];
  }>;
  /** `tracks.list({ projectId })` */
  goals: Read<{ items: { id: string; name: string }[] }>;
  /** `chat.listChannels({ projectId, channelType: "group" })` */
  chats: Read<{ channels: { id: string; title?: string | null }[] }>;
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
    chats: part(r.chats, (page) =>
      page.channels.map((c) => ({ id: c.id, title: c.title ?? null }))
    ),
  };
}
