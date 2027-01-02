/**
 * A skill the catalog's version lets more people or agents use. An update never
 * widens that by itself (`skillScopeAfterApply`, `skillAgentTypesToApply`): it
 * is said, one unticked line each, and only a person's own tick writes it.
 *
 *   readSkillReach   what the update of these capabilities leaves narrow. The
 *                    page's boxes, the approval card's lines and the write all
 *                    come from it.
 *   widenSkills      writes the ticked ones. "In every space" opens the skill
 *                    with what it needs to run (`openSkillEverywhere`).
 *   assertWidenable  the same, asked before an update writes anything.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  automations,
  capabilities,
  db,
  drizzleSql,
  eq,
  inArray,
  isNotNull,
  isNull,
  links,
  liveLinkWhere,
  mcpServers,
  ne,
  or,
  skills,
  templateTextPrint,
  tools,
} from "@synap/database";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";

import {
  assertSkillsCanOpen,
  openSkillEverywhere,
  RuleStaysError,
  SkillStaysError,
} from "../capabilities/open-skill-everywhere.js";
import {
  agentTypesWidened,
  skillScopeAfterApply,
  type DefinitionSkillRow,
} from "../capabilities/capability-drift.js";

import { createLogger } from "@synap-core/core";
import { packageUpdateRefusal } from "./refusals.js";
import {
  changeAutomationsGiven,
  readAutomationsGiven,
  whyAutomationLeft,
} from "../capabilities/automations-given.js";

type SkillScope = NonNullable<(typeof skills.$inferSelect)["scope"]>;

export type SkillReach = {
  /** Its tick box: the thing and what it would become. */
  id: string;
  label: string;
} & (
  | {
      skillId: string;
      /** The space the skill lives in; null for one of the pod. */
      home: string | null;
      /** Whose own skill it is; null for one of a space or of the pod. */
      person: string | null;
      set: { scope: SkillScope } | { agentTypes: string[] | null };
    }
  /** An automation of the capability the space lacks (`automations-given`). */
  | {
      automation: { containerId: string; name: string };
    }
);

const logger = createLogger({ module: "skill-reach" });

/**
 * What this reader is asked: not a line they could never tick. That is one
 * about another person's own skill, and one to every space that is refused
 * whatever they do (`SkillStaysError`). One they can clear the way for keeps
 * its box: the refusal says how.
 */
export async function askedOf(
  reach: readonly SkillReach[],
  userId: string | undefined
): Promise<SkillReach[]> {
  const out: SkillReach[] = [];
  for (const r of reach) {
    if ("set" in r && r.person !== null && r.person !== userId) continue;
    if (userId && opensEverywhere(r)) {
      const stays = await assertSkillsCanOpen({
        skillIds: [r.skillId],
        userId,
      }).then(
        () => false,
        (err: unknown) => {
          if (err instanceof SkillStaysError) return true;
          if (err instanceof TRPCError) return false;
          throw err;
        }
      );
      if (stays) continue;
    }
    out.push(r);
  }
  return out;
}

export const skillReachChoice = (r: SkillReach): PackageUpdateItemChoice => ({
  id: r.id,
  label: r.label,
  suggested: false,
  note: opensEverywhere(r)
    ? "Every space on this pod can then use it, with its tools and connection. You can undo this on the skill's page, unless its capability gets new parts or another space builds on it first."
    : "set" in r
      ? "Today fewer can use it: tick it only if you want this"
      : "New, or removed by you: tick it if you want it",
});

/** What one capability's definition would let more people or agents do. Pure. */
export function skillReachOf(
  live: ReadonlyArray<{
    id: string;
    name: string;
    scope: string | null;
    agentTypes: string[] | null;
    workspaceId?: string | null;
    userId?: string | null;
  }>,
  declared: readonly DefinitionSkillRow[]
): SkillReach[] {
  return live.flatMap((skill) => {
    const def = declared.find((d) => d.name === skill.name);
    if (!def) return [];
    const out: SkillReach[] = [];
    const home = skill.workspaceId ?? null;
    const person = skill.scope === "user" ? (skill.userId ?? "") : null;
    if (def.scope && skillScopeAfterApply(def.scope, skill.scope) !== def.scope)
      out.push({
        id: `reach:${skill.id}:scope:${def.scope}`,
        skillId: skill.id,
        home,
        person,
        label:
          def.scope === "pod"
            ? `Skill "${skill.name}" can be used in every space, and its capability's tools with it`
            : `Skill "${skill.name}" can be used by everyone in its space`,
        set: { scope: def.scope as SkillScope },
      });
    if (agentTypesWidened(def.agentTypes, skill.agentTypes)) {
      const types = def.agentTypes ?? [];
      out.push({
        id: `reach:${skill.id}:agents:${[...types].sort().join(",")}`,
        skillId: skill.id,
        home,
        person,
        label: types.length
          ? `Skill "${skill.name}" can be used by more agents: ${types.join(", ")}`
          : `Skill "${skill.name}" can be used by every agent`,
        set: { agentTypes: types.length ? types : null },
      });
    }
    return out;
  });
}

interface CapabilityRef {
  slug: string;
  /** Its definition, when the caller holds it; else the catalog's is read. */
  definition?: Record<string, unknown>;
  containerIds: readonly string[];
}

export async function catalogCapability(slug: string) {
  // The install doors import the template apply, which imports this module.
  const { lookupCatalogEntry, resolveCatalogDefinition } =
    await import("../capabilities/marketplace-install.js");
  return resolveCatalogDefinition(
    "capability",
    slug,
    await lookupCatalogEntry("capability", slug)
  );
}

/** Throws when the catalog cannot be read: never "nothing" for a failed read. */
export async function readSkillReach(
  refs: readonly CapabilityRef[]
): Promise<SkillReach[]> {
  const out: SkillReach[] = [];
  for (const ref of refs) {
    if (ref.containerIds.length === 0) continue;
    out.push(...(await missingAutomations(ref)));
    // Two reads: a link keeps its ids as text, a skill's is a uuid.
    const edges = await db
      .select({ id: links.fromId })
      .from(links)
      .where(
        and(
          eq(links.fromType, "skill"),
          eq(links.toType, "capability"),
          eq(links.linkType, "member_of"),
          inArray(links.toId, [...ref.containerIds]),
          liveLinkWhere()
        )
      );
    if (edges.length === 0) continue;
    const members = await db
      .select({
        id: skills.id,
        name: skills.name,
        scope: skills.scope,
        agentTypes: skills.agentTypes,
        workspaceId: skills.workspaceId,
        userId: skills.userId,
      })
      .from(skills)
      .where(
        inArray(
          skills.id,
          edges.map((e) => e.id)
        )
      );
    // One everybody can use already has nothing to widen: no catalog read.
    const narrow = members.filter(
      (s) => (s.scope ?? "pod") !== "pod" || !!s.agentTypes?.length
    );
    if (narrow.length === 0) continue;
    const definition = ref.definition ?? (await catalogCapability(ref.slug));
    if (!definition)
      throw new Error(`The catalog has no definition of "${ref.slug}" now`);
    const def = (definition.capability ?? definition) as {
      skills?: DefinitionSkillRow[];
    };
    out.push(...skillReachOf(narrow, def.skills ?? []));
  }
  return out;
}

/** The automations its definition lists, and a person deleted or may have. */
async function missingAutomations(ref: CapabilityRef): Promise<SkillReach[]> {
  const containers = await db
    .select({
      id: capabilities.id,
      workspaceId: capabilities.workspaceId,
      metadata: capabilities.metadata,
    })
    .from(capabilities)
    .where(inArray(capabilities.id, [...ref.containerIds]));
  if (containers.length === 0) return [];
  const definition = ref.definition ?? (await catalogCapability(ref.slug));
  const listed = (
    (definition?.capability ?? definition) as
      { automations?: Array<{ name?: unknown }> } | undefined
  )?.automations?.flatMap((a) => (typeof a.name === "string" ? [a.name] : []));
  if (!listed?.length) return [];
  const named = await db
    .select({ name: automations.name, workspaceId: automations.workspaceId })
    .from(automations)
    .where(
      inArray(
        drizzleSql<string>`lower(${automations.name})`,
        listed.map((n) => n.toLowerCase())
      )
    );
  const out: SkillReach[] = [];
  for (const c of containers) {
    // Where the capability itself lives, and nowhere else.
    const here = new Set(
      named
        .filter((a) => a.workspaceId === c.workspaceId)
        .map((a) => a.name.toLowerCase())
    );
    const given = readAutomationsGiven(c.metadata);
    for (const name of listed) {
      const why = here.has(name.toLowerCase())
        ? null
        : whyAutomationLeft(given, name);
      // One they deleted for sure stays away, with no question.
      if (why === "unsure")
        out.push({
          id: `automation:${c.id}:${templateTextPrint(name)}`,
          label: `Automation "${name}"`,
          automation: { containerId: c.id, name },
        });
    }
  }
  return out;
}

/** The same, for the capabilities a space's template sets up. */
export async function readTemplateSkillReach(
  workspaceId: string,
  declared: readonly unknown[] | undefined
): Promise<SkillReach[]> {
  const items = (declared ?? []).flatMap((c) => {
    const cap = (c ?? {}) as {
      templateKey?: unknown;
      definition?: Record<string, unknown>;
    };
    const slug = cap.templateKey ?? cap.definition?.key;
    return typeof slug === "string" && slug
      ? [{ slug, definition: cap.definition }]
      : [];
  });
  if (items.length === 0) return [];
  const rows = await db
    .select({ id: capabilities.id, key: capabilities.templateKey })
    .from(capabilities)
    .where(
      and(
        inArray(
          capabilities.templateKey,
          items.map((i) => i.slug)
        ),
        or(
          isNull(capabilities.workspaceId),
          eq(capabilities.workspaceId, workspaceId)
        )
      )
    );
  return readSkillReach(
    items.map((i) => ({
      ...i,
      containerIds: rows.filter((r) => r.key === i.slug).map((r) => r.id),
    }))
  );
}

/**
 * What the person answered about the missing automations, before the
 * capability is applied: a ticked one counts as new, another as deleted.
 */
export async function answerMissingAutomations(
  reach: readonly SkillReach[],
  ticked: ReadonlySet<string>
): Promise<void> {
  for (const r of reach) {
    if (!("automation" in r)) continue;
    const { containerId, name } = r.automation;
    await changeAutomationsGiven(containerId, (before) => {
      const { [name]: _was, ...rest } = before ?? {};
      return ticked.has(r.id) ? rest : { ...rest, [name]: "given" };
    });
  }
}

/** One that opens a skill to every space, with what it needs. */
export const opensEverywhere = (
  r: SkillReach
): r is Extract<SkillReach, { skillId: string }> & {
  set: { scope: SkillScope };
} => "set" in r && "scope" in r.set && r.set.scope === "pod";

/** The first of these names or keys that the whole pod already uses. */
async function takenInEverySpace(of: {
  tools: string[];
  refs: string[];
  skills: string[];
  servers: string[];
}): Promise<string | undefined> {
  const [tool] = of.tools.length
    ? await db
        .select({ name: tools.name })
        .from(tools)
        .where(
          and(
            isNull(tools.workspaceId),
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
  const [skill] = of.skills.length
    ? await db
        .select({ name: skills.name })
        .from(skills)
        .where(and(isNull(skills.workspaceId), inArray(skills.name, of.skills)))
        .limit(1)
    : [];
  const [server] = of.servers.length
    ? await db
        .select({ name: mcpServers.name })
        .from(mcpServers)
        .where(
          and(
            isNull(mcpServers.workspaceId),
            inArray(mcpServers.slug, of.servers)
          )
        )
        .limit(1)
    : [];
  return (tool ?? skill ?? server)?.name;
}

/**
 * What belongs to one space keeps its capability there. So a skill of it is
 * not opened by an update that also makes a playbook or an automation, nor by
 * one that brings a part every space already has another of: said before the
 * first write, or the update would be kept and the tick lost.
 */
export async function assertNothingMadeBeside(
  ref: CapabilityRef,
  reach: readonly SkillReach[],
  ticked: ReadonlySet<string>
): Promise<void> {
  if (!reach.some((r) => ticked.has(r.id) && opensEverywhere(r))) return;
  const containers = await db
    .select({ id: capabilities.id, metadata: capabilities.metadata })
    .from(capabilities)
    .where(
      and(
        inArray(capabilities.id, [...ref.containerIds]),
        isNotNull(capabilities.workspaceId)
      )
    );
  if (containers.length === 0) return;
  const definition = ref.definition ?? (await catalogCapability(ref.slug));
  const def = (definition?.capability ?? definition ?? {}) as {
    automations?: Array<{ name: string }>;
    playbooks?: unknown[];
    tools?: Array<{
      name: string;
      credentialRef?: string;
      methods?: Array<{ credentialRef?: string }>;
    }>;
    skills?: Array<{ name: string }>;
    mcpServers?: Array<{ slug: string }>;
  };
  // What it brings is made in the space, and must then fit in every space.
  const taken = await takenInEverySpace({
    tools: (def.tools ?? []).map((t) => t.name),
    refs: (def.tools ?? []).flatMap((t) =>
      [
        t.credentialRef,
        ...(t.methods ?? []).map((m) => m.credentialRef),
      ].flatMap((ref) => ref ?? [])
    ),
    skills: (def.skills ?? []).map((s) => s.name),
    servers: (def.mcpServers ?? []).map((m) => m.slug),
  });
  if (taken)
    throw packageUpdateRefusal(
      "CONFLICT",
      "CANNOT_OPEN",
      `This update brings "${taken}", and every space already has another of that name, so its skill can't be opened to every space. Untick it, or rename the other one first. Nothing was written.`
    );
  // Stays away: one they deleted, or may have and did not tick now. Any other
  // is made, or is here and joins the capability.
  const left = new Set(
    reach.flatMap((r) =>
      "automation" in r && !ticked.has(r.id)
        ? [`${r.automation.containerId}:${r.automation.name}`]
        : []
    )
  );
  const makes =
    !!def.playbooks?.length ||
    containers.some(({ id, metadata }) =>
      (def.automations ?? []).some(
        ({ name }) =>
          whyAutomationLeft(readAutomationsGiven(metadata), name) !== "given" &&
          !left.has(`${id}:${name}`)
      )
    );
  if (makes)
    throw packageUpdateRefusal(
      "CONFLICT",
      "CANNOT_OPEN",
      "This update also sets up playbooks or automations, which belong to one space, so its skill can't be opened to every space. Untick it and accept again. Nothing was written."
    );
}

/**
 * THE check before any skill is opened further, whichever way, and before
 * anything is written: a person's own skill only by that person, and one to
 * every space only as `assertSkillsCanOpen` allows. Throws, naming why.
 */
export async function assertWidenable(
  userId: string,
  reach: readonly SkillReach[],
  ticked: ReadonlySet<string>
): Promise<void> {
  const opened = reach.flatMap((r) =>
    "set" in r && ticked.has(r.id) ? [r.skillId] : []
  );
  if (opened.length === 0) return;
  const [theirs] = await db
    .select({ name: skills.name })
    .from(skills)
    .where(
      and(
        inArray(skills.id, opened),
        eq(skills.scope, "user"),
        or(isNull(skills.userId), ne(skills.userId, userId))
      )
    )
    .limit(1);
  if (theirs)
    throw packageUpdateRefusal(
      "FORBIDDEN",
      "CANNOT_OPEN",
      `"${theirs.name}" is another person's own skill: only they can open it further. Nothing was written.`
    );
  await assertSkillsCanOpen({
    skillIds: reach.flatMap((r) =>
      ticked.has(r.id) && opensEverywhere(r) ? [r.skillId] : []
    ),
    userId,
  });
}

/** `userId`: the person who ticked them. */
export async function widenSkills(
  userId: string,
  reach: readonly SkillReach[],
  ticked: ReadonlySet<string>
): Promise<void> {
  for (const r of reach)
    if (!("set" in r) || !ticked.has(r.id)) continue;
    else if (opensEverywhere(r))
      // A rule (asked again now that the update has written) is a pod admin's
      // to open: it is left as it is and named. Any other refusal is thrown.
      await openSkillEverywhere({ skillId: r.skillId, userId }).catch(
        (err: unknown) => {
          if (!(err instanceof RuleStaysError)) throw err;
          logger.warn(
            { skillId: r.skillId },
            "A rule was not opened to every space: only a pod admin can"
          );
        }
      );
    else
      await db
        .update(skills)
        .set({ ...r.set, updatedAt: new Date() })
        // As it was checked: a person's own skill is theirs to open.
        .where(
          and(
            eq(skills.id, r.skillId),
            or(
              isNull(skills.scope),
              ne(skills.scope, "user"),
              eq(skills.userId, userId)
            )
          )
        );
}
