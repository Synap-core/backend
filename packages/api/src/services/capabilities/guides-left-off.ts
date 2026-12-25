/**
 * GUIDES (instruction skills) an install brought and left OFF, and telling the
 * people who may turn them on.
 *
 * They land off on purpose (`create-from-definition.ts`: a text somebody else
 * wrote would be injected into the pod's agents). Nothing here turns one on:
 * that stays `setSkillApproved`, a person's act on the skill's page. This says
 * that they are there:
 *
 *   - `tellGuides` wraps one install, collects the guides the applier leaves
 *     off anywhere inside it (its dependencies too), and returns the sentence
 *     its door answers with;
 *   - each one is stamped with the package it came with, so `listGuidesOff`
 *     can say it as ONE needs-you line per package, to exactly the people the
 *     switch works for (`holdsSkillAuthority`, the switch's own check);
 *   - `leaveGuidesOff` is a person's "leave them off", kept on each guide: a
 *     guide that comes later, or whose text changes, asks again.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { TRPCError } from "@trpc/server";
import { and, db, drizzleSql, eq, inArray, isNull, or } from "@synap/database";
import { skills } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import type { GuidesOff } from "@synap-core/types/package-updates";
import { auditLog } from "../../utils/audit-log.js";
import { openLink } from "../../utils/deep-links.js";
import { holdsSkillAuthority } from "../skills/skill-write-authority.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { skillScopeReach } from "./install-scope.js";

export type { GuidesOff };

const logger = createLogger({ module: "guides-left-off" });

/**
 * `skills.metadata.cameWith`: the package a guide that landed off came with,
 * and whether a person chose to leave it off. Server-written only:
 * `withoutCameWith` takes it off what any caller sends.
 */
export const CAME_WITH_KEY = "cameWith";
export interface CameWith {
  slug: string;
  name: string;
  at: string;
  leftOff?: { at: string; by: string };
}
interface Pack {
  slug: string;
  name: string;
}

export function withoutCameWith<
  T extends Record<string, unknown> | null | undefined,
>(metadata: T): T {
  if (!metadata || !(CAME_WITH_KEY in metadata)) return metadata;
  const { [CAME_WITH_KEY]: _server, ...rest } = metadata;
  return rest as T;
}

const setCameWith = (value: CameWith) =>
  drizzleSql`coalesce(${skills.metadata}, '{}'::jsonb) || ${JSON.stringify({ [CAME_WITH_KEY]: value })}::jsonb`;

// ── During an install ───────────────────────────────────────────────────────

interface Installing {
  /** The package the person or the agent asked for, whatever is nested in it. */
  pack: Pack;
  guideIds: Set<string>;
  outer?: Installing;
}
const installing = new AsyncLocalStorage<Installing>();

/**
 * The applier wrote this instruction skill. Off and new, or off because its
 * text changed (`fresh`): it is stamped, and asks (again).
 */
export async function guideWritten(
  skillId: string,
  opts: { fresh: boolean; from: Pack }
): Promise<void> {
  const now = installing.getStore();
  for (let i = now; i; i = i.outer) i.guideIds.add(skillId);
  if (!opts.fresh) return;
  let root = now;
  while (root?.outer) root = root.outer;
  await db
    .update(skills)
    .set({
      metadata: setCameWith({
        ...(root?.pack ?? opts.from),
        at: new Date().toISOString(),
      }),
    })
    .where(and(eq(skills.id, skillId), isOff));
}

/** The package's own address and name, once the install has read them. */
export function nameInstalling(pack: {
  slug: string;
  name?: string | null;
}): void {
  const now = installing.getStore();
  if (now) now.pack = { slug: pack.slug, name: pack.name ?? now.pack.name };
}

/**
 * An install's result as it may be STORED (a run's event, its receipt, a
 * remembered fact): without the guides, whose names and links are one reader's.
 */
export function withoutGuidesTold(result: unknown): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result))
    return result;
  const { guidesOff: _told, ...rest } = result as Record<string, unknown>;
  // `market.install` answers `{ status, result }`.
  return "result" in rest
    ? { ...rest, result: withoutGuidesTold(rest.result) }
    : rest;
}

const isOff = and(
  eq(skills.kind, "instruction"),
  // One made inactive is not in use: there is nothing to turn on.
  eq(skills.status, "active"),
  or(isNull(skills.approved), eq(skills.approved, false))
)!;

/** Run one install; what it left off comes back beside its result. */
export async function tellGuides<T>(
  input: { pack: Pack; userId: string },
  run: () => Promise<T>
): Promise<{ result: T; guidesOff: GuidesOff | null }> {
  const outer = installing.getStore();
  // The same package one door further in: that one read its name.
  if (outer?.pack.slug === input.pack.slug) outer.pack.name = input.pack.name;
  const mine: Installing = {
    pack: { ...input.pack },
    guideIds: new Set(),
    outer,
  };
  const result = await installing.run(mine, run);
  if (mine.guideIds.size === 0) return { result, guidesOff: null };
  try {
    const rows = await db
      .select(guideFields(input.userId))
      .from(skills)
      .where(and(inArray(skills.id, [...mine.guideIds]), isOff, notLeftOff))
      .orderBy(skills.name);
    return { result, guidesOff: await guidesOffFor(input.userId, rows) };
  } catch (err) {
    // The install is done: this must not turn it into a failed one.
    logger.error(
      { err, pack: mine.pack.slug },
      "installed, but the guides it left off could not be read"
    );
    return { result, guidesOff: GUIDES_UNREAD };
  }
}

const UNREAD =
  "Whether guides came with this and are off could not be read. Needs you lists them.";
const GUIDES_UNREAD: GuidesOff = {
  count: null,
  message: UNREAD,
  guides: [],
  forOthers: UNREAD,
};

// ── Who is told ─────────────────────────────────────────────────────────────

/** What this person may open: a guide they may not is never named to them. */
const mayOpen = (userId: string) =>
  visibleSkillsWhere(userId, undefined, {
    allSpaces: true,
    includeExpired: true,
  });
const guideFields = (userId: string) => ({
  id: skills.id,
  name: skills.name,
  description: skills.description,
  workspaceId: skills.workspaceId,
  scope: skills.scope,
  metadata: skills.metadata,
  mayOpen: drizzleSql<boolean>`(${mayOpen(userId)})`,
});
interface GuideRow {
  id: string;
  name: string;
  description: string | null;
  workspaceId: string | null;
  scope: string | null;
  metadata: unknown;
  mayOpen: boolean;
}
const notLeftOff = drizzleSql`${skills.metadata} #> '{cameWith,leftOff}' is null`;

/**
 * Is this row one the switch works for, for this person, on a page they can
 * open? The switch's own check, asked once a reach.
 */
function mayTurnOn(userId: string): (row: GuideRow) => Promise<boolean> {
  const asked = new Map<string, Promise<boolean>>();
  return async (row) => {
    if (!row.mayOpen) return false;
    const key = `${skillScopeReach(row.scope)}:${row.workspaceId}`;
    let answer = asked.get(key);
    if (!answer) asked.set(key, (answer = holdsSkillAuthority(userId, row)));
    return answer;
  };
}

async function guidesOffFor(
  userId: string,
  rows: GuideRow[]
): Promise<GuidesOff | null> {
  if (rows.length === 0) return null;
  const may = mayTurnOn(userId);
  const theirs: GuideRow[] = [];
  const others: GuideRow[] = [];
  for (const row of rows) ((await may(row)) ? theirs : others).push(row);
  const guides = theirs.map(({ id, name }) => ({
    id,
    name,
    url: openLink(id, { kind: "skill" }),
  }));
  const who = others.map((r) =>
    r.workspaceId && skillScopeReach(r.scope) === "space"
      ? ("space" as const)
      : ("pod" as const)
  );
  return {
    count: rows.length,
    guides,
    forOthers: guidesOffSentence([], who) || null,
    message: guidesOffSentence(guides, who),
  };
}

/**
 * The one sentence. `others` are guides this reader may not turn on, by who
 * may: a pod admin, or the owner of the space it stays in. They are counted,
 * never named.
 */
export function guidesOffSentence(
  guides: ReadonlyArray<{ name: string; url: string }>,
  others: ReadonlyArray<"pod" | "space">
): string {
  const came = (n: number) =>
    n === 1
      ? "1 guide came with this and is off"
      : `${n} guides came with this and are off`;
  const parts: string[] = [];
  if (guides.length > 0)
    parts.push(
      `${came(guides.length)}: ${guides.length === 1 ? "read it and turn it on" : "read them and turn them on"}. ${guides.map((g) => `"${g.name}": ${g.url}`).join(" · ")}`
    );
  for (const [who, words] of [
    ["pod", "a pod admin"],
    ["space", "the space's owner"],
  ] as const) {
    const n = others.filter((o) => o === who).length;
    if (n > 0)
      parts.push(
        `${came(n)}: ${words} can turn ${n === 1 ? "it" : "them"} on.`
      );
  }
  return parts.join(" ");
}

// ── Until somebody decides ──────────────────────────────────────────────────

export interface PackGuidesOff extends Pack {
  /** When the newest of them came. */
  at: Date;
  guides: Array<{ id: string; name: string; description: string | null }>;
}

/** The guides that wait for this person's switch, by the package they came with. */
export async function listGuidesOff(input: {
  userId: string;
  slug?: string;
}): Promise<PackGuidesOff[]> {
  const rows = await db
    .select(guideFields(input.userId))
    .from(skills)
    .where(
      and(
        isOff,
        notLeftOff,
        input.slug === undefined
          ? drizzleSql`${skills.metadata} ? ${CAME_WITH_KEY}`
          : drizzleSql`${skills.metadata} #>> '{cameWith,slug}' = ${input.slug}`
      )
    )
    .orderBy(skills.name);
  const may = mayTurnOn(input.userId);
  const packs = new Map<string, PackGuidesOff>();
  for (const row of rows) {
    if (!(await may(row))) continue;
    const from = (row.metadata as { cameWith: CameWith }).cameWith;
    const at = new Date(from.at);
    const pack = packs.get(from.slug) ?? {
      slug: from.slug,
      name: from.name,
      at,
      guides: [],
    };
    if (at > pack.at) pack.at = at;
    pack.guides.push({
      id: row.id,
      name: row.name,
      description: row.description,
    });
    packs.set(from.slug, pack);
  }
  return [...packs.values()].sort((a, b) => b.at.getTime() - a.at.getTime());
}

/**
 * "Leave them off": these guides stop asking. A person's act, as turning one
 * on is, and by the same check: an agent can neither do it nor turn one on.
 */
export async function leaveGuidesOff(input: {
  userId: string;
  ids: string[];
  agentUserId?: string | null;
}): Promise<{ left: string[] }> {
  // Lazy: that module reaches the connectors, which import the install doors.
  const { refuseAgentApprover } = await import("./set-skill-approved.js");
  refuseAgentApprover(input.agentUserId);
  const rows = await db
    .select(guideFields(input.userId))
    .from(skills)
    .where(
      and(
        inArray(skills.id, input.ids),
        isOff,
        drizzleSql`${skills.metadata} ? ${CAME_WITH_KEY}`
      )
    );
  const may = mayTurnOn(input.userId);
  const left: string[] = [];
  for (const row of rows) {
    if (!(await may(row))) continue;
    await db
      .update(skills)
      .set({ metadata: leftOffBy(input.userId) })
      .where(and(eq(skills.id, row.id), isOff));
    auditLog({
      subjectType: "skill",
      action: "update",
      phase: "completed",
      subjectId: row.id,
      userId: input.userId,
      workspaceId: row.workspaceId || undefined,
      data: { leftOff: true },
    });
    left.push(row.id);
  }
  if (left.length === 0)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a person who may turn these guides on can leave them off: a pod admin, or the space's owner for a guide that stays in its space.",
    });
  return { left };
}

/** The mark itself; `setSkillApproved` writes it too when a person turns one off. */
export const leftOffBy = (userId: string) =>
  drizzleSql`case when ${skills.metadata} ? ${CAME_WITH_KEY} then jsonb_set(${skills.metadata}, '{cameWith,leftOff}', ${JSON.stringify({ at: new Date().toISOString(), by: userId })}::jsonb) else ${skills.metadata} end`;
