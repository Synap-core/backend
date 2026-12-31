/**
 * A capability update, said as actions (design b6e873ea §6, S2): which of its
 * actions the catalog's version adds, changes or removes, and what on this
 * pod calls one it removes or whose arguments it changes, so the person sees
 * "1 change can break something you use" before they update.
 *
 * A capability is updated as a whole (`packageUpdateComparedBy`), so the plan
 * had no rows; this compares the container's LIVE member skills with the
 * catalog's definition through the ONE comparator the reconcile converges
 * by (`capabilityDefinitionDrift`, `PROJECTED_SKILL_FIELDS`):
 *   added    a catalog action the pod does not have;
 *   changed  an action whose projected fields differ;
 *   removed  a member action the catalog no longer declares (the reconcile
 *            never deletes it: it stays, and stops being maintained).
 * What uses an action: an automation's capability node (`data.verbId`, the
 * backing skill's name) and a playbook's tools or a stage's tools (by name).
 */

import { and, db, eq, inArray } from "@synap/database";
import { links, skills } from "@synap/database/schema";
import { findProcessUsers } from "../capabilities/process-users.js";
import type {
  CapabilityActionBreak,
  CapabilityActionChanges,
} from "@synap-core/types/package-updates";
import {
  canonicalJson,
  capabilityDefinitionDrift,
  PROJECTED_SKILL_FIELDS,
  type DefinitionSkillRow,
  type InstalledSkillRow,
} from "../capabilities/capability-drift.js";

/** The pure diff: the live member actions against the catalog's definition. */
export function capabilityActionDiff(
  installed: InstalledSkillRow[],
  definition: { skills?: DefinitionSkillRow[] }
): {
  added: string[];
  changed: string[];
  removed: string[];
  /** Changed actions whose arguments changed: a caller may break. */
  argumentsChanged: string[];
} {
  const declared = definition.skills ?? [];
  const drift = capabilityDefinitionDrift(installed, { skills: declared });
  const names = new Set(declared.map((s) => s.name));
  // A declared name with a `{{param}}` was interpolated at install: no live
  // name can be matched against it, so nothing is called removed.
  const removed = declared.some((s) => s.name.includes("{{"))
    ? []
    : installed.map((r) => r.name).filter((n) => !names.has(n));
  const byName = new Map(installed.map((r) => [r.name, r]));
  const args = PROJECTED_SKILL_FIELDS.parameters!;
  const argumentsChanged = drift.drifted.filter((name) => {
    const def = declared.find((s) => s.name === name)!;
    const live = byName.get(name)!;
    return (
      canonicalJson(args.expected(def)) !==
      canonicalJson(args.actual(live, def))
    );
  });
  return {
    added: [...drift.missing].sort(),
    changed: [...drift.drifted].sort(),
    removed: removed.sort(),
    argumentsChanged: argumentsChanged.sort(),
  };
}

/** The live member skills of the given capability containers, by the comparator's columns. */
async function memberSkillRows(
  containerIds: string[]
): Promise<InstalledSkillRow[]> {
  if (containerIds.length === 0) return [];
  const memberLinks = await db
    .select({ fromId: links.fromId })
    .from(links)
    .where(
      and(
        eq(links.toType, "capability"),
        inArray(links.toId, containerIds),
        eq(links.linkType, "member_of"),
        eq(links.fromType, "skill")
      )
    );
  const ids = [...new Set(memberLinks.map((l) => l.fromId))];
  if (ids.length === 0) return [];
  // Every column `PROJECTED_SKILL_FIELDS` compares (the reconcile's select).
  const rows: InstalledSkillRow[] = await db
    .select({
      name: skills.name,
      providerSpec: skills.providerSpec,
      parameters: skills.parameters,
      code: skills.code,
      description: skills.description,
      kind: skills.kind,
      scope: skills.scope,
      category: skills.category,
      agentTypes: skills.agentTypes,
      executionMode: skills.executionMode,
      timeoutSeconds: skills.timeoutSeconds,
      intent: skills.intent,
      urlPatterns: skills.urlPatterns,
      urlPatternsSource: skills.urlPatternsSource,
      inputMap: skills.inputMap,
      offer: skills.offer,
      metadata: skills.metadata,
    })
    .from(skills)
    .where(inArray(skills.id, ids));
  return rows;
}

/**
 * What on this pod calls each of `names`: automations (not archived) whose
 * flow has a capability node on it, and playbooks (not archived) that list it
 * in their tools or a stage's tools. One read per table, bounded by `names`.
 */
async function usersOf(
  names: string[]
): Promise<Map<string, CapabilityActionBreak["usedBy"]>> {
  const out = new Map<string, CapabilityActionBreak["usedBy"]>();
  // The ONE derivation of "what uses these verbs", shared with the setup offers.
  for (const u of await findProcessUsers({ verbs: names }))
    for (const v of u.via)
      out.set(v.value, [
        ...(out.get(v.value) ?? []),
        { kind: u.kind, id: u.id, name: u.name },
      ]);
  return out;
}

/**
 * The action-level changes of a capability update on this pod. Throws when a
 * read fails: the caller says "could not compare", never "nothing changes".
 */
export async function capabilityUpdateActions(
  containerIds: string[],
  definition: Record<string, unknown>
): Promise<CapabilityActionChanges> {
  const def = ((definition.capability as Record<string, unknown> | undefined) ??
    definition) as { skills?: DefinitionSkillRow[] };
  const diff = capabilityActionDiff(await memberSkillRows(containerIds), def);
  const atRisk = [
    ...diff.removed.map((action) => ({ action, change: "removed" as const })),
    ...diff.argumentsChanged.map((action) => ({
      action,
      change: "arguments" as const,
    })),
  ];
  const users = await usersOf(atRisk.map((r) => r.action));
  return {
    added: diff.added,
    changed: diff.changed,
    removed: diff.removed,
    breaking: atRisk.flatMap((r) => {
      const usedBy = users.get(r.action) ?? [];
      return usedBy.length > 0 ? [{ ...r, usedBy }] : [];
    }),
  };
}
