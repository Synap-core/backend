/**
 * What a caller finds by reading instead of searching: the kinds and roles that
 * hold records they may read, by space, with their numbers. Said in the first
 * line of a reply when part of the search did not run (`partialSearchNotice`).
 *
 * Never a guess: a kind taken from a single word of the question can be the
 * wrong one, and its empty list then confirms that nothing is there.
 *
 * It can only name too little (the counts leave out some records others share),
 * so the sentence says the list may be incomplete, and "nothing counted" and
 * "could not be counted" are the same answer: undefined, the general sentence.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  facetVisibilityConditions,
  focusSessions,
  getDb,
  getRequestGrant,
  inArray,
  isNull,
  listableEntityWhere,
  profiles,
  projects,
} from "@synap/database";

import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { grantFingerprint } from "../../access/grant-fingerprint.js";
import { folded } from "../../utils/glue-words.js";
import { shortMemo } from "../surfaces/short-memo.js";

const logger = createLogger({ module: "what-is-there" });

/** Something of the pod is already down when this runs: it may not hang too. */
const TIME_LIMIT_MS = 1_500;
/** Kinds named at most, and of the first space while others have some to name. */
const MAX_KINDS = 12;
const MAX_FIRST = 6;

export interface WhatIsThereInput {
  userId: string;
  query: string;
  /** The space asked for: named first. */
  workspaceId?: string | null;
  /** The project asked for, else the open session's: its spaces come next. */
  projectId?: string | null;
  sessionId?: string | null;
}

/** One kind or role in one place. */
export interface HeldKind {
  slug: string;
  count: number;
  /** Its name stands in the question. */
  asked: boolean;
  /** The space has it for itself, not the pod. */
  own: boolean;
}
export interface HeldPlace {
  /** Absent: records in no space, or in one that is not named to this caller. */
  space?: { id: string; name: string };
  kinds: HeldKind[];
}

const words = (text: string): string[] =>
  folded(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);

/** Is a kind's name in the question? "clients" names `client`. */
export function namedIn(query: string, names: string[]): boolean {
  const asked = words(query);
  return names.some((name) => {
    const parts = words(name);
    return (
      parts.length > 0 &&
      parts.every((p) => asked.some((w) => w === p || w === `${p}s`))
    );
  });
}

/**
 * Which kinds are said, at most `MAX_KINDS`: those the question names, then the
 * places in their order, each its own kinds first. The first place leaves room,
 * so two offers in another space are not lost behind a full one. PURE.
 */
export function chooseKinds(places: HeldPlace[]): {
  places: HeldPlace[];
  more: number;
} {
  const ranked = places.map((p) =>
    [...p.kinds].sort(
      (a, b) =>
        Number(b.asked) - Number(a.asked) ||
        Number(b.own) - Number(a.own) ||
        b.count - a.count ||
        a.slug.localeCompare(b.slug)
    )
  );
  const taken = ranked.map((kinds) => kinds.filter((k) => k.asked).length);
  let left = MAX_KINDS;
  taken.forEach((n, i) => {
    taken[i] = Math.min(n, left);
    left -= taken[i]!;
  });
  const take = (i: number, upTo: number) => {
    while (left > 0 && taken[i]! < Math.min(upTo, ranked[i]!.length)) {
      taken[i]! += 1;
      left -= 1;
    }
  };
  if (ranked.length > 0) take(0, MAX_FIRST);
  for (let before = -1; left > 0 && before !== left;) {
    before = left;
    for (let i = 1; i < ranked.length; i++) take(i, taken[i]! + 1);
  }
  if (ranked.length > 0) take(0, Infinity);
  const all = ranked.reduce((n, kinds) => n + kinds.length, 0);
  return {
    places: places.flatMap((p, i) =>
      taken[i]! > 0 ? [{ ...p, kinds: ranked[i]!.slice(0, taken[i]) }] : []
    ),
    more: all - (MAX_KINDS - left),
  };
}

/** A name a person typed, inside a sentence for an agent: one short line. */
const plainName = (name: string) =>
  name
    .replace(/[\s"]+/g, " ")
    .trim()
    .slice(0, 60);

/** The sentence, or undefined when there is nothing to name. PURE. */
export function whatIsThereSentence(
  held: HeldPlace[],
  door: "mcp" | "hub"
): string | undefined {
  const { places, more } = chooseKinds(held.filter((p) => p.kinds.length > 0));
  if (places.length === 0) return undefined;
  const said = places.map((p) => {
    const kinds = p.kinds.map((k) => `${k.slug} (${k.count})`).join(", ");
    return p.space
      ? `in "${plainName(p.space.name)}" (workspaceId ${p.space.id}): ${kinds}`
      : `without a workspaceId: ${kinds}`;
  });
  const read =
    door === "mcp"
      ? "synap_get_entities({ profileSlug, workspaceId })"
      : "GET /api/hub/entities?profileSlug=…&workspaceId=…";
  return `There is to read ${said.join("; ")}${more > 0 ? `; and ${more} more` : ""}. This list may be incomplete. Read them with ${read}.`;
}

/** The project's spaces in its order; only an order, so a failure is none. */
async function projectSpaces(input: WhatIsThereInput): Promise<string[]> {
  try {
    let projectId = input.projectId ?? null;
    if (!projectId && input.sessionId) {
      const [session] = await db
        .select({ projectId: focusSessions.projectId })
        .from(focusSessions)
        .where(eq(focusSessions.id, input.sessionId))
        .limit(1);
      projectId = session?.projectId ?? null;
    }
    if (!projectId) return [];
    const [project] = await db
      .select({ id: projects.id, workspaceId: projects.workspaceId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) return [];
    const { listProjectSpaceIds } =
      await import("../../utils/project-workspace.js");
    return await listProjectSpaceIds(await getDb(), project, input.userId);
  } catch (err) {
    logger.debug({ err }, "what is there: the project's spaces were not read");
    return [];
  }
}

/** Live roles on records the caller reads, by the space the role is in. */
async function rolesHeld(userId: string) {
  const { resolveFacetVisibilityScope } =
    await import("../../utils/workspace-membership.js");
  return db
    .select({
      workspaceId: entityFacets.workspaceId,
      profileId: entityFacets.profileId,
      count: drizzleSql<number>`cast(count(distinct ${entityFacets.entityId}) as integer)`,
    })
    .from(entityFacets)
    .innerJoin(entities, eq(entities.id, entityFacets.entityId))
    .where(
      and(
        isNull(entityFacets.deletedAt),
        ...facetVisibilityConditions(await resolveFacetVisibilityScope(userId)),
        isNull(entities.deletedAt),
        listableEntityWhere(),
        entityReadVisibleWhere(userId)
      )
    )
    .groupBy(entityFacets.workspaceId, entityFacets.profileId);
}

/** The spaces that may be named, and every kind and role held, counted once. */
async function countHeld(userId: string) {
  // Loaded lazily: the space list pulls the hub router graph (as in `ask`).
  const [{ listSpaceCandidates }, { loadEntityUsage }] = await Promise.all([
    import("../discover/space-catalog.js"),
    import("../discover/usage-aggregate.js"),
  ]);
  // The person's spaces within the key's grant: only these are counted by
  // space, and only these are ever named.
  const spaces = await listSpaceCandidates(userId);
  void spaces;
  const { workspaces } = await import("@synap/database");
  const nameOf = new Map(
    (await db.select().from(workspaces)).map((s) => [s.id, s.name])
  );
  const [kinds, roles] = await Promise.all([
    loadEntityUsage({
      userId,
      workspaceIds: [...nameOf.keys()],
      includePodScoped: true,
    }),
    rolesHeld(userId),
  ]);
  const rows = [...kinds, ...roles].filter((r) => r.profileId && r.count > 0);
  // What the list was made of: a caller only reads that it may be incomplete.
  const elsewhere = rows.filter(
    (r) => r.workspaceId && !nameOf.has(r.workspaceId)
  ).length;
  logger[elsewhere > 0 || nameOf.size === 0 ? "warn" : "info"](
    {
      userId,
      spaces: nameOf.size,
      kinds: kinds.length,
      roles: roles.length,
      elsewhere,
    },
    "what is there: counted"
  );
  const ids = [...new Set(rows.map((r) => r.profileId!))];
  const found =
    ids.length === 0
      ? []
      : await db
          .select({
            id: profiles.id,
            slug: profiles.slug,
            name: profiles.displayName,
            workspaceId: profiles.workspaceId,
          })
          .from(profiles)
          .where(inArray(profiles.id, ids));
  return { nameOf, rows, profileOf: new Map(found.map((p) => [p.id, p])) };
}

/**
 * A pod without search by meaning is degraded on every question: the count is
 * kept a minute per person and key, and one still running is waited for, never
 * started a second time. So for up to a minute after somebody leaves a space,
 * its name and numbers can still be said to them; every read asks anew.
 */
const counted = shortMemo<Awaited<ReturnType<typeof countHeld>>>(60_000, 500);
const countOnce = (userId: string) => {
  const grant = getRequestGrant();
  return counted.get(`${userId}|${grant ? grantFingerprint(grant) : "-"}`, () =>
    countHeld(userId)
  );
};

/** Test-only. */
export const forgetWhatIsThere = (): void => counted.clear();

/** Every kind and role with a readable record, by place, in their order. */
export async function readWhatIsThere(
  input: WhatIsThereInput
): Promise<HeldPlace[]> {
  const [{ nameOf, rows, profileOf }, ofProject] = await Promise.all([
    countOnce(input.userId),
    projectSpaces(input),
  ]);
  const held = new Map<string, Map<string, HeldKind>>();
  for (const row of rows) {
    const profile = profileOf.get(row.profileId!);
    if (!profile) continue;
    const at =
      row.workspaceId && nameOf.has(row.workspaceId) ? row.workspaceId : "";
    const here = held.get(at) ?? new Map<string, HeldKind>();
    const was = here.get(profile.slug);
    here.set(profile.slug, {
      slug: profile.slug,
      count: (was?.count ?? 0) + row.count,
      asked: namedIn(input.query, [profile.slug, profile.name ?? ""]),
      own: was?.own || (!!at && profile.workspaceId === at),
    });
    held.set(at, here);
  }
  const total = (at: string) =>
    [...(held.get(at)?.values() ?? [])].reduce((n, k) => n + k.count, 0);
  const order = [
    ...new Set([
      ...(input.workspaceId ? [input.workspaceId] : []),
      ...ofProject,
      "",
      ...[...held.keys()].sort((a, b) => total(b) - total(a)),
    ]),
  ].filter((at) => held.has(at));
  return order.map((at) => ({
    ...(at ? { space: { id: at, name: nameOf.get(at)! } } : {}),
    kinds: [...held.get(at)!.values()],
  }));
}

/**
 * The sentence for this caller and question, in time, or undefined: nothing
 * counted, a failed read and a late one all leave the general sentence.
 */
export async function whatIsThere(
  input: WhatIsThereInput,
  door: "mcp" | "hub"
): Promise<string | undefined> {
  try {
    // Loaded lazily: the registry pulls every health metric.
    const { withTimeout } = await import("../health/metrics/registry.js");
    return whatIsThereSentence(
      await withTimeout(readWhatIsThere(input), TIME_LIMIT_MS),
      door
    );
  } catch (err) {
    logger.warn({ err }, "what is there: the kinds could not be counted");
    return undefined;
  }
}
