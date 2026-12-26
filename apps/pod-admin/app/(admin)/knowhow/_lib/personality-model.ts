/**
 * What the personality form sends (`personalities.upsert`), pure. The pod's
 * upsert REPLACES the row, so an edit sends back every field the form does not
 * show exactly as it was read, and keeps the refs it cannot name.
 */

import { agentRoleSlug } from "@synap-core/types/agents";
import {
  skillNamedBy,
  type KnowhowSkillSource,
  type PersonalityLike,
} from "../../../_lib/knowhow/knowhow-model";

/** A personality as `personalities.get` answers it (structural). */
export interface EditablePersonality extends PersonalityLike {
  icon: string | null;
}

/**
 * A new personality's ref, from its name. Never a ref already in use: the
 * pod's upsert would write over that one.
 */
export function newPersonalitySlug(
  name: string,
  taken: readonly string[]
): string {
  const base = agentRoleSlug(name) || "personality";
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n += 1) {
    const next = `${base.slice(0, 58)}-${n}`;
    if (!taken.includes(next)) return next;
  }
}

/** The ids of the rows a personality's refs name. */
export function pickedIds(
  refs: readonly string[],
  skills: readonly KnowhowSkillSource[]
): string[] {
  return refs.flatMap((ref) => skillNamedBy(ref, skills)?.id ?? []);
}

/**
 * The refs to store: the ones already there that are still picked (as they
 * were written) or that no readable row answers, then the newly picked rows
 * by slug, else id.
 */
export function refsToSend(
  before: readonly string[],
  picked: readonly string[],
  skills: readonly KnowhowSkillSource[]
): string[] {
  const kept = before.filter((ref) => {
    const row = skillNamedBy(ref, skills);
    return !row || picked.includes(row.id);
  });
  const named = new Set(pickedIds(kept, skills));
  const added = picked.flatMap((id) => {
    if (named.has(id)) return [];
    const row = skills.find((s) => s.id === id);
    return row ? [row.slug?.trim() || row.id] : [];
  });
  return [...kept, ...added];
}

/**
 * The upsert that adds one skill or rule to a personality: the row as it was
 * read (the pod's upsert replaces it), its refs with that one appended.
 */
export function personalityWithSkill(
  personality: EditablePersonality,
  skill: KnowhowSkillSource
) {
  return {
    slug: personality.slug,
    name: personality.name,
    description: personality.description,
    instructions: personality.instructions,
    skills: refsToSend(personality.skills, [skill.id], [skill]),
    scope: personality.scope,
    icon: personality.icon,
    contextRefs: personality.contextRefs.map((ref) => ({ ...ref })),
    toolEmphasis: [...personality.toolEmphasis],
    modelTier: personality.modelTier,
  };
}
