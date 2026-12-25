/**
 * What an install refused over a kind/role conflict tells the person: what is
 * in the way, and that nothing was touched. It promises no way out: today
 * nothing on the pod turns a type into a role.
 */
export function kindConflictSays(conflict: {
  slug: string;
  existingKind: string;
  declaredKind: string;
  /** Set when the one on this pod was removed on purpose. */
  retired?: unknown;
}): string {
  const { slug, existingKind, declaredKind } = conflict;
  // The same nature on both sides is no conflict of nature: it was removed too.
  if (conflict.retired || existingKind === declaredKind)
    return `"${slug}" was removed on this pod, and this package needs it. Nothing was installed.`;
  const noun = (kind: string) =>
    kind === "role" ? "a role that a record carries" : "a type of its own";
  return (
    `On this pod "${slug}" is ${noun(existingKind)}; this package needs it as ` +
    `${noun(declaredKind)}. Nothing was installed and no record was changed. ` +
    `This pod cannot change one into the other yet, so the package cannot be ` +
    `installed here for now.`
  );
}
