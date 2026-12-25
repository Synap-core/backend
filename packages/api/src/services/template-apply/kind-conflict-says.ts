/**
 * What an install refused over a kind/role conflict tells the person: what is
 * in the way, that nothing was touched, and what they can do.
 */
export function kindConflictSays(conflict: {
  slug: string;
  existingKind: string;
  declaredKind: string;
}): string {
  const { slug, existingKind, declaredKind } = conflict;
  if (slug === "contact" && existingKind === "kind" && declaredKind === "role")
    return (
      'On this pod "contact" is a type with its own records; this package needs ' +
      "it as a role that a person carries. Nothing was installed and no record " +
      "was changed. To install it: 1. Change the type of every contact record " +
      "to Person. A deleted contact counts too: restore it and change it, or " +
      "delete it for good. 2. Restart the pod: a built-in Contact type that " +
      "nobody edited and nothing uses (no record, view, automation, playbook " +
      "or rule) becomes the role. 3. Install again, then give those people the " +
      "contact role: they do not get it by themselves. A Contact type that was " +
      "edited, or that something still uses, stays a type."
    );
  const noun = (kind: string) =>
    kind === "role" ? "a role that a record carries" : "a type of record";
  return (
    `On this pod "${slug}" is ${noun(existingKind)}; this package needs it as ` +
    `${noun(declaredKind)}. Nothing was installed and no record was changed. ` +
    `The one on this pod has to go, or the package has to use another name.`
  );
}
