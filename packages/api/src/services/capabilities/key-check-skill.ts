/**
 * The key check a capability declares (decision 746c54ba): the name of the one
 * read that proves a saved key, `{ keyCheck: { skill } }` on a definition or on
 * an installed capability's metadata. A LEAF module: the applier and the check
 * door both read it, and the door's dispatcher import must not reach the
 * applier.
 */
export function keyCheckSkillOf(holder: unknown): string | null {
  const kc = (holder as { keyCheck?: unknown } | null)?.keyCheck;
  const skill = (kc as { skill?: unknown } | null)?.skill;
  return typeof skill === "string" && skill.trim() ? skill.trim() : null;
}
