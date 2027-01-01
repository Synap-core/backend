/**
 * A request row as the filing door leaves it, for a test that builds one by
 * hand: it names the person it is for (`subjectUserId`) and who filed it
 * (`createdBy`: their agent when `agentUserId` is given, else the person).
 * Every request on a pod names somebody (an old one, with neither column, names
 * its filer in `data.sourceId`), and the readers of a request go by that
 * person; a hand-built row that names nobody is read as nobody's.
 */
export function filedRequest<T extends Record<string, unknown>>(
  person: string,
  fields: T
): T & { createdBy: string; subjectUserId: string } {
  const agent =
    typeof fields.agentUserId === "string" ? fields.agentUserId : null;
  return {
    createdBy: agent ?? person,
    subjectUserId: person,
    ...fields,
  };
}
