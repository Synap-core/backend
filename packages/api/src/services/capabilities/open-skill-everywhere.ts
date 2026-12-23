/**
 * A PERSON opens a skill to every space, with what it needs to run.
 *
 * A skill's `scope` alone only shows it: a run finds its tools in the acting
 * space or pod-wide, and an update finds a capability's parts in the
 * capability's own space. So the capability moves whole to pod-wide: its
 * container, its tools (their ways to connect with them), its skills and the
 * record of its keys. Nobody else gets a key: whose it is stays (`user_id`,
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
  eq,
  getWorkspaceMembership,
  grantSpaceAccess,
  inArray,
  isNull,
  links,
  liveLinkWhere,
  ne,
  or,
  secrets,
  skills,
  tools,
} from "@synap/database";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = typeof db | Tx;

const cannot = (name: string, why: string) =>
  new TRPCError({
    code: "CONFLICT",
    message: `"${name}" can't be opened to every space: ${why}.`,
  });

interface Opening {
  skillId: string;
  containers: string[];
  tools: string[];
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
    throw new TRPCError({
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
          templateKey: capabilities.templateKey,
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
    throw cannot(
      skill.name,
      "its capability also set up playbooks or automations, which belong to one space"
    );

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

  // The person answers for every space something leaves.
  const homes = new Set(
    [
      skill.workspaceId,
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
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `"${skill.name}" belongs to a space you don't own: only its owner can open it to every space.`,
      });

  const shared = moving.find(
    (t) => !own.has(t.id) && !(t.methodOf && own.has(t.methodOf))
  );
  if (shared)
    throw cannot(
      skill.name,
      `it uses "${shared.name}", which is not part of it and stays in its space`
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
  const taken = tool ?? container ?? sameName;
  if (taken)
    throw cannot(
      skill.name,
      `every space already has another "${taken.name}". Remove or rename one of them first`
    );

  return {
    skillId: skill.id,
    containers: containers.map((c) => c.id),
    tools: moving.map((t) => t.id),
    siblings: siblings.map(({ id, scope, home }) => ({ id, scope, home })),
  };
}

/** Throws what the opening would refuse, before anything else is written. */
export async function assertSkillCanOpen(input: {
  skillId: string;
  userId: string;
}): Promise<void> {
  await planOpening(db, input);
}

/** Opens it, whole or not at all. */
export async function openSkillEverywhere(input: {
  skillId: string;
  userId: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const plan = await planOpening(tx, input);
    const everywhere = { workspaceId: null, updatedAt: new Date() };
    if (plan.containers.length > 0) {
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
  });
}
