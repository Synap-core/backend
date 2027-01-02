/**
 * A PERSON opens a skill to every space, with what it needs to run.
 *
 * A skill's `scope` alone only shows it: a run finds its tools in the acting
 * space or pod-wide, and an update finds a capability's parts in the
 * capability's own space. So the capability moves whole to pod-wide: its
 * container, its tools (their ways to connect with them), its tool servers, its
 * skills and the record of its keys. Nobody else gets a key: whose it is stays (`user_id`,
 * `is_pod_wide`), as does every approval and grant.
 *
 * Only the skill asked for is opened. The capability's other skills keep the
 * reach they had: one of the space's stays that space's, by a share with it.
 *
 * Called only by a person's own yes (an update's tick): never by an update
 * itself, never by an agent. Who did it and from where is recorded
 * (`skill-opened-record.ts`), and `undoSkillOpening` puts it all back.
 */
import { TRPCError } from "@trpc/server";
import { isRuleSkill } from "@synap-core/types/skill-rule";
import { isServedAsARule } from "../rules/pod-wide.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import type { AnyColumn } from "drizzle-orm";
import {
  and,
  capabilities,
  db,
  drizzleSql,
  eq,
  getWorkspaceMembership,
  grantSpaceAccess,
  gt,
  inArray,
  isNotNull,
  isNull,
  links,
  liveLinkWhere,
  mcpServers,
  ne,
  notInArray,
  or,
  revokeSpaceAccess,
  secrets,
  skills,
  tools,
  withSpaceGrants,
} from "@synap/database";
import { dispatchOwed } from "@synap/events";

import {
  AUTOMATIONS_GIVEN_KEY,
  givenBackIn,
  keepGivenOnTheMove,
  readAutomationsGiven,
} from "./automations-given.js";
import { lockTools } from "../tools/lock-tools.js";
import { fillEmptyMarks } from "./shared-key-marks.js";
import {
  lastOpening,
  mayUndoOpening,
  recordReach,
  type Moved,
  type OpenedRecord,
} from "./skill-opened-record.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = typeof db | Tx;

/** What the page branches on (`package-updates/refusals.ts`). */
const CANNOT_OPEN = "CANNOT_OPEN";
const whyNot = () =>
  Object.assign(new Error(CANNOT_OPEN), { reasonCode: CANNOT_OPEN });

/** Refused whatever this person does: no box offers it (`askedOf`). */
export class SkillStaysError extends TRPCError {}

/** The one of them about a rule: a rule for every space is a pod admin's. */
export class RuleStaysError extends SkillStaysError {}

const cannot = (name: string, why: string) =>
  new TRPCError({
    code: "CONFLICT",
    message: `"${name}" can't be opened to every space: ${why}.`,
    cause: whyNot(),
  });

interface Opening {
  skill: Moved & { scope: string | null };
  containers: Moved[];
  tools: Moved[];
  /** Tool servers carry no link: the capability's key names them. */
  servers: Moved[];
  homes: string[];
  /** Everything the capability holds, moving or not. */
  parts: string[];
  /** What becomes pod-wide, by what must stay unique there. */
  arriving: Array<{ as: string; id: string; name: string }>;
  /** The capability's other skills: kept to the space each is in. */
  siblings: Array<{ id: string; scope: string | null; home: string | null }>;
}

/** A capability's key: the column, or the record of one installed before it. */
const containerKey = drizzleSql<
  string | null
>`coalesce(${capabilities.templateKey}, ${capabilities.metadata}->>'templateKey')`;

/** The first of these that a space (null: the whole pod) already has. */
async function takenAt(
  reader: Reader,
  space: string | null,
  of: {
    tools: string[];
    refs: string[];
    keys: string[];
    skills: string[];
    servers: string[];
  }
): Promise<{ name: string } | undefined> {
  const at = (column: AnyColumn) =>
    space === null ? isNull(column) : eq(column, space);
  const [tool] = of.tools.length
    ? await reader
        .select({ name: tools.name })
        .from(tools)
        .where(
          and(
            at(tools.workspaceId),
            of.refs.length
              ? or(
                  inArray(tools.name, of.tools),
                  inArray(tools.credentialRef, of.refs)
                )
              : inArray(tools.name, of.tools)
          )
        )
        .limit(1)
    : [];
  const [container] = of.keys.length
    ? await reader
        .select({ name: capabilities.name })
        .from(capabilities)
        .where(
          and(
            at(capabilities.workspaceId),
            inArray(capabilities.templateKey, of.keys)
          )
        )
        .limit(1)
    : [];
  const [skill] = of.skills.length
    ? await reader
        .select({ name: skills.name })
        .from(skills)
        .where(and(at(skills.workspaceId), inArray(skills.name, of.skills)))
        .limit(1)
    : [];
  const [server] = of.servers.length
    ? await reader
        .select({ name: mcpServers.name })
        .from(mcpServers)
        .where(
          and(at(mcpServers.workspaceId), inArray(mcpServers.slug, of.servers))
        )
        .limit(1)
    : [];
  return tool ?? container ?? server ?? skill;
}

/** Everything that would move, or the refusal. Writes nothing. */
async function planOpening(
  reader: Reader,
  input: { skillId: string; userId: string },
  /**
   * Asked by the caller BEFORE any transaction (it reads through its own
   * connection) and whether the row is locked: only a write that holds a
   * transaction locks; a preview only reads.
   */
  asked: { podAdmin: boolean; lock: boolean }
): Promise<Opening> {
  const query = reader
    .select({
      id: skills.id,
      name: skills.name,
      workspaceId: skills.workspaceId,
      scope: skills.scope,
      category: skills.category,
      slug: skills.slug,
      metadata: skills.metadata,
      alwaysOn: skills.alwaysOn,
      ownerId: skills.userId,
    })
    .from(skills)
    .where(eq(skills.id, input.skillId))
    .limit(1);
  const [skill] = await (asked.lock ? query.for("update") : query);
  if (!skill)
    throw new TRPCError({ code: "NOT_FOUND", message: "Skill not found" });
  // A rule for the whole pod is read by every agent of the pod: opening a
  // skill that is a rule to every space is a pod admin's.
  if (isServedAsARule(skill) && !asked.podAdmin)
    throw new RuleStaysError({
      cause: whyNot(),
      code: "FORBIDDEN",
      message: isRuleSkill(skill)
        ? `"${skill.name}" is a rule: only a pod admin can make a rule for the whole pod.`
        : `"${skill.name}" is read in every turn: only a pod admin can make that for the whole pod.`,
    });
  if (skill.scope === "user" && skill.ownerId !== input.userId)
    throw new SkillStaysError({
      cause: whyNot(),
      code: "FORBIDDEN",
      message: `"${skill.name}" is another person's own skill: only they can open it to every space.`,
    });

  // A link keeps its ids as text, the rows' are uuids: read one, then the other.
  const memberOf = await reader
    .select({ id: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "skill"),
        eq(links.fromId, skill.id),
        eq(links.toType, "capability"),
        eq(links.linkType, "member_of"),
        liveLinkWhere()
      )
    );
  const containers = memberOf.length
    ? await reader
        .select({
          id: capabilities.id,
          name: capabilities.name,
          workspaceId: capabilities.workspaceId,
          templateKey: containerKey,
        })
        .from(capabilities)
        .where(
          inArray(
            capabilities.id,
            memberOf.map((m) => m.id)
          )
        )
    : [];
  const parts = containers.length
    ? await reader
        .select({ type: links.fromType, id: links.fromId })
        .from(links)
        .where(
          and(
            eq(links.toType, "capability"),
            inArray(
              links.toId,
              containers.map((c) => c.id)
            ),
            eq(links.linkType, "member_of"),
            liveLinkWhere()
          )
        )
    : [];
  const partIds = (type: string) =>
    parts.filter((p) => p.type === type).map((p) => p.id);
  const inASpace = containers.filter((c) => c.workspaceId !== null);

  // A playbook lives in a space, and its capability's update sets it up there.
  if (
    inASpace.length > 0 &&
    parts.some((p) => p.type === "playbook" || p.type === "automation")
  )
    throw new SkillStaysError({
      cause: whyNot(),
      code: "CONFLICT",
      message: `"${skill.name}" can't be opened to every space: its capability also set up playbooks or automations, which belong to one space.`,
    });

  const required = (
    await reader
      .select({ id: links.toId })
      .from(links)
      .where(
        and(
          eq(links.fromType, "skill"),
          eq(links.fromId, skill.id),
          eq(links.toType, "tool"),
          eq(links.linkType, "requires"),
          liveLinkWhere()
        )
      )
  ).map((r) => r.id);
  const own = new Set(partIds("tool"));
  const toolIds = [...new Set([...own, ...required])];
  const toolRows = toolIds.length
    ? await reader
        .select({
          id: tools.id,
          name: tools.name,
          workspaceId: tools.workspaceId,
          credentialRef: tools.credentialRef,
          methodOf: tools.methodOf,
        })
        .from(tools)
        // A way to connect has no link of its own: its tool is its home.
        .where(or(inArray(tools.id, toolIds), inArray(tools.methodOf, toolIds)))
    : [];
  const moving = toolRows.filter((t) => t.workspaceId !== null);
  const servers = inASpace.some((c) => c.templateKey)
    ? await reader
        .select({
          id: mcpServers.id,
          slug: mcpServers.slug,
          name: mcpServers.name,
          home: mcpServers.workspaceId,
        })
        .from(mcpServers)
        .where(
          or(
            ...inASpace.flatMap((c) =>
              c.templateKey && c.workspaceId
                ? and(
                    eq(mcpServers.workspaceId, c.workspaceId),
                    drizzleSql`${mcpServers.metadata}->>'sourceCapability' = ${c.templateKey}`
                  )
                : []
            )
          )
        )
    : [];
  const siblings = partIds("skill").length
    ? await reader
        .select({
          id: skills.id,
          name: skills.name,
          scope: skills.scope,
          home: skills.workspaceId,
        })
        .from(skills)
        .where(
          and(inArray(skills.id, partIds("skill")), ne(skills.id, skill.id))
        )
    : [];

  // The person answers for every space something leaves, and for each the
  // skill is shared with: one whose capability was opened before it has no
  // space of its own any more.
  const [shared] = await withSpaceGrants(reader, "skill", [skill]);
  const homes = new Set(
    [
      skill.workspaceId,
      ...shared!.sharedWith,
      ...inASpace.map((c) => c.workspaceId),
      ...moving.map((t) => t.workspaceId),
      ...siblings.map((s) => s.home),
    ].filter((id): id is string => id !== null)
  );
  for (const home of homes)
    if (
      (await getWorkspaceMembership(reader, home, input.userId))?.role !==
      "owner"
    )
      throw new SkillStaysError({
        cause: whyNot(),
        code: "FORBIDDEN",
        message: `"${skill.name}" belongs to or is shared with a space you don't own: only the owner of all its spaces can open it to every space.`,
      });

  const borrowed = moving.find(
    (t) => !own.has(t.id) && !(t.methodOf && own.has(t.methodOf))
  );
  if (borrowed)
    throw cannot(
      skill.name,
      `it uses "${borrowed.name}", which is not part of it and stays in its space`
    );

  // What is pod-wide already under the same name or key would be shadowed.
  const names = moving.map((t) => t.name);
  const refs = moving.flatMap((t) => t.credentialRef ?? []);
  const keys = inASpace.flatMap((c) => c.templateKey ?? []);
  const skillNames = [
    ...(skill.workspaceId ? [skill.name] : []),
    ...siblings.flatMap((s) => (s.home ? [s.name] : [])),
  ];
  const taken = await takenAt(reader, null, {
    tools: names,
    refs,
    keys,
    skills: skillNames,
    servers: servers.map((s) => s.slug),
  });
  if (taken)
    throw cannot(
      skill.name,
      `every space already has another "${taken.name}". Remove or rename one of them first`
    );

  return {
    skill: { id: skill.id, home: skill.workspaceId, scope: skill.scope },
    containers: containers.map((c) => ({ id: c.id, home: c.workspaceId })),
    tools: moving.map((t) => ({ id: t.id, home: t.workspaceId })),
    servers: servers.map((s) => ({ id: s.id, home: s.home })),
    homes: [...homes],
    parts: parts.map((p) => p.id),
    arriving: [
      ...moving.flatMap((t) => [
        { as: `tool:${t.name}`, id: t.id, name: t.name },
        ...(t.credentialRef
          ? [{ as: `key:${t.credentialRef}`, id: t.id, name: t.name }]
          : []),
      ]),
      ...inASpace.flatMap((c) =>
        c.templateKey
          ? [{ as: `capability:${c.templateKey}`, id: c.id, name: c.name }]
          : []
      ),
      ...servers.map((s) => ({
        as: `server:${s.slug}`,
        id: s.id,
        name: s.name,
      })),
      ...(skill.workspaceId
        ? [{ as: `skill:${skill.name}`, id: skill.id, name: skill.name }]
        : []),
      ...siblings.flatMap((s) =>
        s.home ? [{ as: `skill:${s.name}`, id: s.id, name: s.name }] : []
      ),
    ],
    siblings: siblings.map(({ id, scope, home }) => ({ id, scope, home })),
  };
}

/**
 * Throws what opening all of these would refuse, before anything is written:
 * each on its own, and two that would take the same place in every space (one
 * capability installed in two spaces).
 */
export async function assertSkillsCanOpen(input: {
  skillIds: readonly string[];
  userId: string;
}): Promise<void> {
  const places = new Map<string, string>();
  const podAdmin = await isPodAdmin(input.userId);
  for (const skillId of new Set(input.skillIds)) {
    const plan = await planOpening(
      db,
      { skillId, userId: input.userId },
      { podAdmin, lock: false }
    );
    for (const { as, id, name } of plan.arriving) {
      const other = places.get(as);
      if (other && other !== id)
        throw cannot(
          name,
          "it is installed in more than one space. Tick only one of them"
        );
      places.set(as, id);
    }
  }
}

/** Opens it, whole or not at all, and records who did and from where. */
export async function openSkillEverywhere(input: {
  skillId: string;
  userId: string;
}): Promise<void> {
  // Asked before the transaction: it needs a connection of its own.
  const podAdmin = await isPodAdmin(input.userId);
  const done = await db.transaction(async (tx) => {
    const plan = await planOpening(tx, input, { podAdmin, lock: true });
    const everywhere = { workspaceId: null, updatedAt: new Date() };
    const ids = (moved: Moved[]) => moved.map((m) => m.id);
    let keys: Moved[] = [];
    if (plan.containers.length > 0) {
      await keepGivenOnTheMove(tx, ids(plan.containers));
      await tx
        .update(capabilities)
        .set(everywhere)
        .where(inArray(capabilities.id, ids(plan.containers)));
      keys = await tx
        .select({ id: secrets.id, home: secrets.workspaceId })
        .from(secrets)
        .where(
          and(
            inArray(secrets.capabilityId, ids(plan.containers)),
            isNotNull(secrets.workspaceId)
          )
        );
      if (keys.length > 0)
        await tx
          .update(secrets)
          .set(everywhere)
          .where(inArray(secrets.id, ids(keys)));
    }
    await lockTools(tx, ids(plan.tools));
    // Who stands behind where they send a shared key is read from their space.
    await fillEmptyMarks(tx, {
      tools: ids(plan.tools),
      servers: ids(plan.servers),
    });
    if (plan.tools.length > 0)
      await tx
        .update(tools)
        .set(everywhere)
        .where(inArray(tools.id, ids(plan.tools)));
    if (plan.servers.length > 0)
      await tx
        .update(mcpServers)
        .set(everywhere)
        .where(inArray(mcpServers.id, ids(plan.servers)));
    const [had] = await withSpaceGrants(tx, "skill", [plan.skill]);
    const siblings: OpenedRecord["siblings"] = [];
    for (const sibling of plan.siblings) {
      if (sibling.home === null) continue;
      const [before] = await withSpaceGrants(tx, "skill", [sibling]);
      const shared =
        sibling.scope === "workspace" &&
        !before!.sharedWith.includes(sibling.home);
      if (shared)
        await grantSpaceAccess(tx, {
          objectType: "skill",
          objectId: sibling.id,
          workspaceId: sibling.home,
          grantedBy: input.userId,
        });
      await tx.update(skills).set(everywhere).where(eq(skills.id, sibling.id));
      siblings.push({ ...sibling, home: sibling.home, shared });
    }
    await tx
      .update(skills)
      .set({ ...everywhere, scope: "pod" })
      .where(eq(skills.id, plan.skill.id));
    const owed = await recordReach(tx, {
      userId: input.userId,
      record: {
        did: "opened",
        skill: plan.skill,
        spaces: [...new Set([plan.skill.home ?? [], had!.sharedWith].flat())],
        containers: plan.containers,
        tools: plan.tools,
        servers: plan.servers,
        keys,
        parts: plan.parts,
        siblings,
      },
    });
    return { plan, owed };
  });
  await dispatchOwed([done.owed]);
  if (done.plan.servers.length > 0)
    await forgetServersOf([null, ...done.plan.homes]);
}

const notBack = (why: string) =>
  new TRPCError({
    code: "CONFLICT",
    message: `This can't be undone: ${why}. Nothing changed.`,
  });

/**
 * Puts back what the skill's last opening moved, each thing in the space it
 * came from, whole or not at all, with the tool servers and keys its capability
 * got meanwhile. What was removed since stays removed. It is
 * refused when something it would leave behind or take away has come since: the
 * sentence says what. The door has checked that a person asks.
 */
export async function undoSkillOpening(input: {
  skillId: string;
  userId: string;
}): Promise<void> {
  const done = await db.transaction(async (tx) => {
    const [skill] = await tx
      .select({ scope: skills.scope, ownerId: skills.userId })
      .from(skills)
      .where(eq(skills.id, input.skillId))
      .for("update")
      .limit(1);
    if (!skill)
      throw new TRPCError({ code: "NOT_FOUND", message: "Skill not found" });
    const opened = await lastOpening(tx, input.skillId);
    if (!opened || skill.scope !== "pod")
      throw notBack("no opening of this skill to every space is on record");
    if (
      !(await mayUndoOpening(tx, opened, {
        userId: input.userId,
        skillOwnerId: skill.ownerId,
      }))
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only a person who could open this skill can undo it.",
      });
    const { record } = opened;
    await assertNothingCameSince(tx, record);
    const later = await cameLater(tx, opened);
    await assertPlacesFree(tx, record, later.servers);

    const now = { updatedAt: new Date() };
    for (const { id, home } of record.containers) {
      if (!home) continue;
      const [row] = await tx
        .select({ metadata: capabilities.metadata })
        .from(capabilities)
        .where(eq(capabilities.id, id))
        .for("update")
        .limit(1);
      if (!row) continue;
      const given = readAutomationsGiven(row.metadata);
      await tx
        .update(capabilities)
        .set({
          ...now,
          workspaceId: home,
          ...(given
            ? {
                metadata: drizzleSql`jsonb_set(${capabilities.metadata}, ${`{${AUTOMATIONS_GIVEN_KEY}}`}::text[], ${JSON.stringify(givenBackIn(home, given))}::jsonb, true)`,
              }
            : {}),
        })
        .where(eq(capabilities.id, id));
    }
    for (const { id, home } of [...record.keys, ...later.keys])
      await tx
        .update(secrets)
        .set({ ...now, workspaceId: home })
        .where(eq(secrets.id, id));
    await lockTools(
      tx,
      record.tools.map((t) => t.id)
    );
    // A way to connect added since goes with its tool.
    for (const { id, home } of record.tools)
      await tx
        .update(tools)
        .set({ ...now, workspaceId: home })
        .where(or(eq(tools.id, id), eq(tools.methodOf, id)));
    for (const { id, home } of [...record.servers, ...later.servers])
      await tx
        .update(mcpServers)
        .set({ ...now, workspaceId: home })
        .where(eq(mcpServers.id, id));
    for (const { id, home, shared } of record.siblings) {
      await tx
        .update(skills)
        .set({ ...now, workspaceId: home })
        .where(eq(skills.id, id));
      if (shared)
        await revokeSpaceAccess(tx, {
          objectType: "skill",
          objectId: id,
          workspaceId: home,
        });
    }
    await tx
      .update(skills)
      .set({
        ...now,
        workspaceId: record.skill.home,
        scope: record.skill.scope as (typeof skills.$inferSelect)["scope"],
      })
      .where(eq(skills.id, input.skillId));
    const owed = await recordReach(tx, {
      userId: input.userId,
      record: { ...record, did: "undone" },
    });
    return { servers: [...record.servers, ...later.servers], owed };
  });
  await dispatchOwed([done.owed]);
  if (done.servers.length > 0)
    await forgetServersOf([null, ...done.servers.map((s) => s.home)]);
}

/**
 * The tool servers and keys its capability got after the opening: they go to
 * its space with it. One that was the whole pod's before stays so.
 */
async function cameLater(
  tx: Tx,
  { record, at }: { record: OpenedRecord; at: Date }
): Promise<{ servers: Moved[]; keys: Moved[] }> {
  const servers: Moved[] = [];
  const keys: Moved[] = [];
  for (const { id, home } of record.containers) {
    if (home === null) continue;
    const [container] = await tx
      .select({ key: containerKey })
      .from(capabilities)
      .where(eq(capabilities.id, id))
      .limit(1);
    if (container?.key)
      servers.push(
        ...(
          await tx
            .select({ id: mcpServers.id })
            .from(mcpServers)
            .where(
              and(
                isNull(mcpServers.workspaceId),
                drizzleSql`${mcpServers.metadata}->>'sourceCapability' = ${container.key}`,
                gt(mcpServers.createdAt, at)
              )
            )
        )
          .filter((s) => !record.servers.some((was) => was.id === s.id))
          .map((s) => ({ id: s.id, home }))
      );
    keys.push(
      ...(
        await tx
          .select({ id: secrets.id })
          .from(secrets)
          .where(
            and(
              isNull(secrets.workspaceId),
              eq(secrets.capabilityId, id),
              gt(secrets.createdAt, at)
            )
          )
      ).map((k) => ({ id: k.id, home }))
    );
  }
  return { servers, keys };
}

/** Its place in a space was taken meanwhile: both stay, and it is said. */
async function assertPlacesFree(
  tx: Tx,
  record: OpenedRecord,
  laterServers: Moved[]
): Promise<void> {
  const moved = [
    record.skill,
    ...record.siblings,
    ...record.containers,
    ...record.tools,
    ...record.servers,
    ...laterServers,
  ];
  for (const home of new Set(moved.flatMap((m) => m.home ?? []))) {
    const going = (things: Moved[]) =>
      things.filter((m) => m.home === home).map((m) => m.id);
    const read = async <T>(
      ids: string[],
      rows: (ids: string[]) => Promise<T[]>
    ) => (ids.length ? rows(ids) : []);
    const goingTools = await read(going(record.tools), (ids) =>
      tx
        .select({ name: tools.name, ref: tools.credentialRef })
        .from(tools)
        .where(inArray(tools.id, ids))
    );
    const goingKeys = await read(going(record.containers), (ids) =>
      tx
        .select({ key: containerKey })
        .from(capabilities)
        .where(inArray(capabilities.id, ids))
    );
    const goingSkills = await read(
      going([record.skill, ...record.siblings]),
      (ids) =>
        tx
          .select({ name: skills.name })
          .from(skills)
          .where(inArray(skills.id, ids))
    );
    const goingServers = await read(
      going([...record.servers, ...laterServers]),
      (ids) =>
        tx
          .select({ slug: mcpServers.slug })
          .from(mcpServers)
          .where(inArray(mcpServers.id, ids))
    );
    const taken = await takenAt(tx, home, {
      tools: goingTools.map((t) => t.name),
      refs: goingTools.flatMap((t) => t.ref ?? []),
      keys: goingKeys.flatMap((c) => c.key ?? []),
      skills: goingSkills.map((s) => s.name),
      servers: goingServers.map((s) => s.slug),
    });
    if (taken)
      throw notBack(
        `the space it came from has another "${taken.name}" now. Remove or rename one of them first`
      );
  }
}

/** Refuses an undo that would not leave things as they were. */
async function assertNothingCameSince(
  tx: Tx,
  record: OpenedRecord
): Promise<void> {
  const ids = (moved: Array<{ id: string }>) => moved.map((m) => m.id);
  // Everything it moved is still pod-wide, and was opened no further.
  const others = record.siblings.length
    ? await tx
        .select({
          id: skills.id,
          name: skills.name,
          scope: skills.scope,
          home: skills.workspaceId,
        })
        .from(skills)
        .where(inArray(skills.id, ids(record.siblings)))
        .for("update")
    : [];
  for (const now of others) {
    const was = record.siblings.find((s) => s.id === now.id)!;
    if (now.scope !== was.scope)
      throw notBack(
        `who can use "${now.name}", of the same capability, changed since. Undo that first`
      );
  }
  const elsewhere = [
    ...others,
    ...(record.containers.length
      ? await tx
          .select({ name: capabilities.name, home: capabilities.workspaceId })
          .from(capabilities)
          .where(inArray(capabilities.id, ids(record.containers)))
      : []),
    ...(record.tools.length
      ? await tx
          .select({ name: tools.name, home: tools.workspaceId })
          .from(tools)
          .where(inArray(tools.id, ids(record.tools)))
      : []),
    ...(record.servers.length
      ? await tx
          .select({ name: mcpServers.name, home: mcpServers.workspaceId })
          .from(mcpServers)
          .where(inArray(mcpServers.id, ids(record.servers)))
      : []),
  ].find((row) => row.home !== null);
  if (elsewhere) throw notBack(`"${elsewhere.name}" was moved since`);

  const left = record.containers.filter((c) => c.home !== null);
  if (left.length > 0) {
    const [added] = await tx
      .select({ id: links.fromId })
      .from(links)
      .where(
        and(
          eq(links.toType, "capability"),
          inArray(links.toId, ids(left)),
          eq(links.linkType, "member_of"),
          liveLinkWhere(),
          notInArray(links.fromId, [record.skill.id, ...record.parts])
        )
      )
      .limit(1);
    if (added)
      throw notBack(
        "its capability got new parts since, which would stay behind"
      );
  }
  if (record.tools.length === 0) return;
  const users = await tx
    .select({ skillId: links.fromId, toolId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "skill"),
        eq(links.toType, "tool"),
        inArray(links.toId, ids(record.tools)),
        eq(links.linkType, "requires"),
        liveLinkWhere(),
        notInArray(links.fromId, [record.skill.id, ...record.parts])
      )
    );
  if (users.length === 0) return;
  const rows = await tx
    .select({ id: skills.id, name: skills.name, home: skills.workspaceId })
    .from(skills)
    .where(inArray(skills.id, [...new Set(users.map((u) => u.skillId))]));
  // One in the tool's own space keeps it.
  const cut = users.some((u) => {
    const home = record.tools.find((t) => t.id === u.toolId)!.home;
    const row = rows.find((r) => r.id === u.skillId);
    return row && row.home !== home;
  });
  if (cut) throw notBack("a skill of another space uses its tools now");
}

/** The tool servers these spaces read are read again. */
async function forgetServersOf(
  spaces: ReadonlyArray<string | null>
): Promise<void> {
  // Dynamic: the channels router pulls a large graph.
  const { invalidateMcpCache } =
    await import("../../routers/channels/helpers.js");
  for (const space of spaces) invalidateMcpCache(space);
}
