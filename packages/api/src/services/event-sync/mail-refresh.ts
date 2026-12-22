/**
 * What a matched mail record's refresh writes (pure; the `google`/
 * `email.thread` kind's `refreshExisting` runs it in the landing's
 * transaction). A re-read ("Bring in again from…") repairs a mail record the
 * way it repairs its message (`refreshSyncedMessage`): the text and the sender
 * the provider now says.
 */

/** The mail properties a later read may legitimately change. */
const REFRESHED_MAIL_PROPERTIES = [
  "body",
  "from",
  "fromName",
  "to",
  "cc",
  "sentAt",
  "threadId",
  "direction",
] as const;

/** Same JSON value (a refresh writes only what differs). */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Each refreshed property whose value differs from the stored one. A property
 * the read does not state is never erased (Gmail names no recipients), and a
 * record read again unchanged writes nothing, so it owes no fact.
 */
export function mailRefreshPatch(
  stored: Record<string, unknown>,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of REFRESHED_MAIL_PROPERTIES) {
    if (incoming[key] === undefined) continue;
    if (!sameValue(stored[key], incoming[key])) patch[key] = incoming[key];
  }
  return patch;
}
