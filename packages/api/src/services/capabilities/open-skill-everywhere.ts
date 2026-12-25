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
 * itself, never by an agent.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  capabilities,
  db,
  drizzleSql,
  eq,
  getWorkspaceMembership,
  grantSpaceAccess,
  inArray,
  isNull,
  links,
  liveLinkWhere,
  mcpServers,
  ne,
  or,
  secrets,
  skills,
  tools,
  withSpaceGrants,
} from "@synap/database";

import { keepGivenOnTheMove } from "./automations-given.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = typeof db | Tx;

/** What the page branches on (`package-updates/refusals.ts`). */
const CANNOT_OPEN = "CANNOT_OPEN";
const whyNot = () =>
  Object.assign(new Error(CANNOT_OPEN), { reasonCode: CANNOT_OPEN });

/** Refused whatever this person does: no box offers it (`askedOf`). */
export class SkillStaysError extends TRPCError {}

const cannot = (name: string, why: string) =>
  new TRPCError({
    code: "CONFLICT",
    message: `"${name}" can't be opened to every space: ${why}.`,
    cause: whyNot(),
  });

interface Opening {
  skillId: string;
  containers: string[];
  tools: string[];
  /** Tool servers carry no link: the capability's key names them. */
  servers: string[];
  homes: string[];
  /** What becomes pod-wide, by what must stay unique there. */
  arriving: Array<{ as: string; id: string; name: string }>;
  /** The capability's other skills: kept to the space each is in. */
  siblings: Array<{ id: string; scope: string | null; home: string | null }>;
}

/** Everything that would move, or the refusal. Writes nothing. */
async function planOpening(
  reader: Reader,
  input: { skillId: string; userId: string }
): Promise<Opening> {
  const [skill] = await reader
    .select({
      id: skills.id,
      name: skills.name,
      workspaceId: skills.workspaceId,
      scope: skills.scope,
      ownerId: skills.userId,
    })
    .from(skills)
    .where(eq(skills.id, input.skillId))
    .limit(1);
  if (!skill)
    throw new TRPCError({ code: "NOT_FOUND", message: "Skill not found" });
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
          // The column, or the record of one installed before it.
          templateKey: drizzleSql<
            string | null
          >`coalesce(${capabilities.templateKey}, ${capabilities.metadata}->>'templateKey')`,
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
  const [tool] = names.length
    ? await reader
        .select({ name: tools.name })
        .from(tools)
        .where(
          and(
            isNull(tools.workspaceId),
            refs.length
              ? or(
                  inArray(tools.name, names),
                  inArray(tools.credentialRef, refs)
                )
              : inArray(tools.name, names)
          )
        )
        .limit(1)
    : [];
  const [container] = keys.length
    ? await reader
        .select({ name: capabilities.name })
        .from(capabilities)
        .where(
          and(
            isNull(capabilities.workspaceId),
            inArray(capabilities.templateKey, keys)
          )
        )
        .limit(1)
    : [];
  const [sameName] = skillNames.length
    ? await reader
        .select({ name: skills.name })
        .from(skills)
        .where(
          and(isNull(skills.workspaceId), inArray(skills.name, skillNames))
        )
        .limit(1)
    : [];
  const [server] = servers.length
    ? await reader
        .select({ name: mcpServers.name })
        .from(mcpServers)
        .where(
          and(
            isNull(mcpServers.workspaceId),
            inArray(
              mcpServers.slug,
              servers.map((s) => s.slug)
            )
          )
        )
        .limit(1)
    : [];
  const taken = tool ?? container ?? server ?? sameName;
  if (taken)
    throw cannot(
      skill.name,
      `every space already has another "${taken.name}". Remove or rename one of them first`
    );

  return {
    skillId: skill.id,
    containers: containers.map((c) => c.id),
    tools: moving.map((t) => t.id),
    servers: servers.map((s) => s.id),
    homes: [...homes],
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
  for (const skillId of new Set(input.skillIds)) {
    const plan = await planOpening(db, { skillId, userId: input.userId });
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

/** Opens it, whole or not at all. */
export async function openSkillEverywhere(input: {
  skillId: string;
  userId: string;
}): Promise<void> {
  const plan = await db.transaction(async (tx) => {
    const plan = await planOpening(tx, input);
    const everywhere = { workspaceId: null, updatedAt: new Date() };
    if (plan.containers.length > 0) {
      await keepGivenOnTheMove(tx, plan.containers);
      await tx
        .update(capabilities)
        .set(everywhere)
        .where(inArray(capabilities.id, plan.containers));
      await tx
        .update(secrets)
        .set(everywhere)
        .where(inArray(secrets.capabilityId, plan.containers));
    }
    if (plan.tools.length > 0)
      await tx
        .update(tools)
        .set(everywhere)
        .where(inArray(tools.id, plan.tools));
    if (plan.servers.length > 0)
      await tx
        .update(mcpServers)
        .set(everywhere)
        .where(inArray(mcpServers.id, plan.servers));
    for (const sibling of plan.siblings) {
      if (sibling.home === null) continue;
      if (sibling.scope === "workspace")
        await grantSpaceAccess(tx, {
          objectType: "skill",
          objectId: sibling.id,
          workspaceId: sibling.home,
          grantedBy: input.userId,
        });
      await tx.update(skills).set(everywhere).where(eq(skills.id, sibling.id));
    }
    await tx
      .update(skills)
      .set({ ...everywhere, scope: "pod" })
      .where(eq(skills.id, plan.skillId));
    return plan;
  });
  if (plan.servers.length > 0) {
    // Dynamic: the channels router pulls a large graph.
    const { invalidateMcpCache } =
      await import("../../routers/channels/helpers.js");
    for (const space of [null, ...plan.homes]) invalidateMcpCache(space);
  }
}
