/**
 * What a pod invite gives, said BEFORE it is sent. The names are the pod's own
 * answer (`workspaces.podInviteSpaces`), the list the accept seats people from.
 */
export function podInviteSentence(spaceNames: readonly string[]): string {
  return spaceNames.length > 0
    ? `They get into the spaces open to the pod: ${spaceNames.join(", ")}. Closed spaces stay closed; invite them there one by one.`
    : "They join the pod, but get into no space yet: none is open to the pod. Invite them to each space one by one.";
}
