/**
 * THE KEY A REQUEST WAS REVIEWED WITH (founder, 31 Dec 2026: what was approved
 * is what runs).
 *
 * A request to run a tool or a verb stores, per tool it calls, the way to
 * connect and the vault key the call would use at the time it was filed
 * (`proposal.data.reviewedKeys`). Its approved run may use that key only: when
 * the tool now resolves to another one (it was replaced, or the approver has a
 * key of their own), the call is refused and nothing is sent.
 *
 * It only ever NARROWS a run: the credential is resolved as for any call, and
 * is then compared. The value is a reference (`vault://<id>`), never the key.
 * A sign-in held by the broker has no key here (`key: null`).
 *
 * A request filed before this carries no `reviewedKeys` and runs as it did.
 */

export interface ReviewedKey {
  /** The way to connect (`tools.auth_method`), null for a plain tool. */
  way: string | null;
  /** `vault://<id>`, null when the tool uses no vault key. */
  key: string | null;
}

/** By the id of the tool that is governed (an anchor, never a way's row). */
export type ReviewedKeys = Record<string, ReviewedKey>;

/** The reviewed entry for a call made with this credential. */
export function reviewedKeyOf(
  credentialRef: string,
  way: string | null
): ReviewedKey {
  return {
    way,
    key: /^vault:\/\//i.test(credentialRef) ? credentialRef : null,
  };
}

/** `proposal.data.reviewedKeys`, or null when the request carries none. */
export function readReviewedKeys(data: unknown): ReviewedKeys | null {
  const raw = (data as Record<string, unknown> | null | undefined)
    ?.reviewedKeys;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: ReviewedKeys = {};
  for (const [toolId, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    out[toolId] = {
      way: typeof v.way === "string" ? v.way : null,
      key: typeof v.key === "string" ? v.key : null,
    };
  }
  return out;
}

/** The refusal of a run whose key is no longer the reviewed one. */
export function reviewedKeyChangedMessage(toolName: string): string {
  return `This request was reviewed with another key for "${toolName}" than the one this run would use, so nothing was sent. Ask for it again.`;
}
