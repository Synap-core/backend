/**
 * THE REQUESTS THAT SHARE SOMETHING: with a person, with another space, or with
 * everybody. Once filed they are not revised, by anybody, in anything: what is
 * shared, with whom, and the words that describe it are one thing the person
 * approves. To ask for something else, the request is withdrawn and filed anew.
 *
 * Matched on WHAT THE REQUEST DOES (its target and verb, and for a space's
 * update its operation), never on a list of fields: a sharing door added later
 * under one of these, with fields nobody listed, is covered from the start.
 *
 * Read by the one revise core (`mergeProposalRevision`). A message to somebody
 * (`messaging.external.send`) is not here: its words stay editable and its
 * recipient is pinned there (`PROTECTED_FIELDS_BY_TYPE`).
 */

/** `${targetType}/${proposalType}` of a request that is always a share. */
const SHARING_REQUESTS: ReadonlySet<string> = new Set([
  // A person given a seat, in a space or a project.
  "workspaceMember/add",
  "workspaceMember/updateRole",
  "projectMember/create",
  "projectMember/updateRole",
  // A record opened to a project's members.
  "relation/expose",
  // A kind opened to another space.
  "profile/grant_access",
  // A space's public page.
  "workspace/configure_public_projection",
]);

/** The operations of a space's update that open something to its members. */
const SHARING_OPERATIONS: ReadonlySet<unknown> = new Set(["share", "move_in"]);

const bag = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function isSharingRequest(request: {
  targetType: string | null | undefined;
  proposalType: string | null | undefined;
  data: unknown;
}): boolean {
  const { targetType, proposalType } = request;
  // Every verb and every `op` of the share door: a link, a person, a page, a
  // publication, a site.
  if (targetType === "share") return true;
  if (SHARING_REQUESTS.has(`${targetType}/${proposalType}`)) return true;
  if (targetType !== "workspace" && targetType !== "workspaces") return false;
  // Filed flat or with its change under `data`: either says which.
  const envelope = bag(request.data);
  return (
    SHARING_OPERATIONS.has(envelope.operation) ||
    SHARING_OPERATIONS.has(bag(envelope.data).operation)
  );
}

export const SHARING_REQUEST_PINNED =
  "A request to share something can't be changed after it is filed: what is shared, with whom, and how it is described are what the person approves. Withdraw it and file a new one.";
