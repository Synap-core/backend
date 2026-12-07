/**
 * What a sync peer may write on this pod (finding 1da8d312, review 6f1cd65c S3).
 *
 * A peer that pushes to us (`/api/sync/receive*`) is authenticated, but being
 * a peer is not a grant over the whole pod. Two rules, ONE derivation shared by
 * the file door (`/receive-file`, `/receive-file-version`) and the event
 * materializer (a `document.*` event carries the same storage pointer):
 *
 *   1. STORAGE: a peer writes only under its own namespace. The object key is
 *      derived HERE, `sync/<peerId>/<the peer's own key>`, never taken as sent:
 *      a peer that sends `users/<someone>/…` cannot overwrite that object, and a
 *      replicated document row cannot be pointed at an object the peer did not
 *      write.
 *   2. SPACES: a peer whose `sync_peers.workspace_ids` is set writes only into
 *      those spaces (and never into personal, space-less documents). No scope
 *      (null or empty) is a whole-pod peer, the same reading `/pull` makes.
 */

/** Characters a peer's own key may hold (unchanged from the old door). */
const KEY_CHARS = /^[a-zA-Z0-9_\-/.]+$/;
/** A peer id is a `sync_peers.id` (uuid): it names a directory, nothing else. */
const PEER_ID = /^[0-9a-fA-F-]{36}$/;

/** The prefix every object a peer writes lives under. */
export function replicaStoragePrefix(peerId: string): string {
  if (!PEER_ID.test(peerId)) {
    throw new Error("sync peer id is not a uuid");
  }
  return `sync/${peerId.toLowerCase()}/`;
}

/**
 * The key a peer's object is stored under on THIS pod, or null when the key
 * the peer sent cannot be stored (empty, absolute, `..`, odd characters).
 */
export function replicaStorageKey(
  peerId: string,
  remoteKey: string
): string | null {
  if (!remoteKey || remoteKey.length > 1024) return null;
  if (!KEY_CHARS.test(remoteKey)) return null;
  if (remoteKey.includes("..")) return null;
  if (remoteKey.split("/").some((seg) => seg === "." || seg === ""))
    return null;
  return `${replicaStoragePrefix(peerId)}${remoteKey}`;
}

/** True when the peer's scope lets it write into this space (null = personal). */
export function peerMayWriteWorkspace(
  peerWorkspaceIds: readonly string[] | null,
  workspaceId: string | null
): boolean {
  if (!peerWorkspaceIds || peerWorkspaceIds.length === 0) return true;
  return workspaceId !== null && peerWorkspaceIds.includes(workspaceId);
}

export type ReceivedFilePlan =
  | { ok: true; storageKey: string }
  | { ok: false; status: 400 | 403; error: string };

/**
 * Decide a `/receive-file` write before anything is stored. `existing` is the
 * local `documents` row with the same id, if any: its space is the one being
 * written to, whatever the body claims, and the body's claim must be in scope
 * too (it becomes the row's space on insert).
 */
export function planReceivedFile(args: {
  peer: { peerId: string; workspaceIds: readonly string[] | null };
  remoteKey: string;
  claimedWorkspaceId: string | null;
  existing: { workspaceId: string | null } | null;
}): ReceivedFilePlan {
  const storageKey = replicaStorageKey(args.peer.peerId, args.remoteKey);
  if (!storageKey) {
    return { ok: false, status: 400, error: "Invalid storageKey" };
  }
  if (!peerMayWriteWorkspace(args.peer.workspaceIds, args.claimedWorkspaceId)) {
    return {
      ok: false,
      status: 403,
      error: "This peer may not write into that space",
    };
  }
  if (
    args.existing &&
    !peerMayWriteWorkspace(args.peer.workspaceIds, args.existing.workspaceId)
  ) {
    return {
      ok: false,
      status: 403,
      error: "This peer may not write to that document",
    };
  }
  return { ok: true, storageKey };
}
