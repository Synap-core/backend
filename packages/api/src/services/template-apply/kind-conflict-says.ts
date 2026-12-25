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
      "was changed. To install it: change the type of every contact record to " +
      "Person, then restart the pod. A built-in Contact type that nothing uses " +
      "(no record, deleted ones included, and no view) and that nobody edited " +
      "becomes the role at that start. An edited one stays a type."
    );
  const noun = (kind: string) =>
    kind === "role" ? "a role that a record carries" : "a type of record";
  return (
    `On this pod "${slug}" is ${noun(existingKind)}; this package needs it as ` +
    `${noun(declaredKind)}. Nothing was installed and no record was changed. ` +
    `The one on this pod has to go, or the package has to use another name.`
  );
}
