"use client";

/**
 * What an object that can carry a surface is called, read under the person's
 * own rights: the page of one of its surfaces (`attached-surface-view.tsx`)
 * and a page opened FOR it (`object-versions.tsx`) name it the same way.
 */
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import type { SurfaceAnchor } from "@synap-core/types/surfaces";
import {
  resolveObjectNoun,
  type ProfileIdentityInput,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { openT } from "../../open/copy";
import {
  labelForOpenType,
  type SurfaceAnchorHostType,
} from "../../open/open-params";

/** An object with a page here that a surface can be put on (`SURFACE_ANCHOR_HOST_TYPES`). */
export type HostedAnchor = SurfaceAnchor & { kind: SurfaceAnchorHostType };

type EntityRead = {
  entity?: { title?: string | null; profileSlug?: string | null };
  profile?: {
    slug?: string;
    displayName?: string;
    uiHints?: { icon?: string | null; color?: string | null } | null;
  };
};
type GoalRead = { name?: string | null };
type ProcessRead = { playbook?: { name?: string | null } };
type ProjectRead = { project?: { name?: string | null } };
type SpacesRead = ReadonlyArray<{ id: string; name?: string | null }>;
type DocumentRead = { document?: { title?: string | null } };

export interface AnchorIdentity {
  /** True while the object's own read is in flight. */
  loading: boolean;
  /** Its own title; null when it has none or cannot be read. */
  title: string | null;
  /** The kind its icon is drawn for (an entity's profile). */
  kind: string;
  profile: ProfileIdentityInput | null;
  /** The noun it reads as: a person, a goal. Never "entity". */
  noun: string;
}

/**
 * The object's own name and noun, read through the same procedure its page
 * reads. An entity reads as its profile ("Person", "Task"), never as
 * "Entity"; one with no profile reads as an item.
 */
export function useAnchorIdentity(anchor: HostedAnchor): AnchorIdentity {
  const t = openT();
  const { kind, id } = anchor;
  const entity = trpc.entities.get.useQuery(
    { id, includeProfile: true },
    { enabled: kind === "entity", retry: false }
  );
  const session = trpc.focusSessions.get.useQuery(
    { id },
    { enabled: kind === "session", retry: false }
  );
  const goal = trpc.tracks.get.useQuery(
    { id },
    { enabled: kind === "track", retry: false }
  );
  const process = trpc.playbooks.process.useQuery(
    { playbookId: id },
    { enabled: kind === "playbook", retry: false }
  );
  // A project is hosted since lane G2: its surfaces open its page on them.
  const project = trpc.projects.get.useQuery(
    { id },
    { enabled: kind === "project", retry: false }
  );
  // A document carries its own look (Look picker slice 3): its attached
  // cell opens the document's page on it.
  const document = trpc.documents.get.useQuery(
    { documentId: id },
    { enabled: kind === "document", retry: false }
  );
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: kind === "workspace",
    retry: false,
  });
  const read = {
    workspace: spaces,
    entity,
    session,
    track: goal,
    playbook: process,
    project,
    document,
  }[kind];
  const named: Record<SurfaceAnchorHostType, string | null | undefined> = {
    workspace: (spaces.data as SpacesRead | undefined)?.find((s) => s.id === id)
      ?.name,
    entity: (entity.data as EntityRead | undefined)?.entity?.title,
    session: session.data ? resolveSessionTitle(session.data as never) : null,
    track: (goal.data as GoalRead | undefined)?.name,
    playbook: (process.data as ProcessRead | undefined)?.playbook?.name,
    project: (project.data as ProjectRead | undefined)?.project?.name,
    document: (document.data as DocumentRead | undefined)?.document?.title,
  };
  const title = named[kind]?.trim() || null;
  // Waited for once. A read that failed is asked again when the surface's own
  // page mounts a reader of it: waiting again would take that page away.
  const loading = read.isLoading && !read.errorUpdateCount;
  if (kind !== "entity") {
    return {
      loading,
      title,
      kind,
      profile: null,
      noun: labelForOpenType(kind),
    };
  }
  const data = entity.data as EntityRead | undefined;
  const slug =
    data?.entity?.profileSlug?.trim() || data?.profile?.slug?.trim() || null;
  return {
    loading,
    title,
    kind: slug ?? kind,
    profile:
      slug && data?.profile ? { slug, uiHints: data.profile.uiHints } : null,
    noun:
      data?.profile?.displayName?.trim() ||
      (slug ? resolveObjectNoun(slug) : t("surfaces.item")),
  };
}
