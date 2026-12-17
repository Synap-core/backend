/**
 * Proof of presence in pod admin (W3): the ONE way the console approves when
 * the pod asks for the person in person. Pure: no React, no fetch.
 *
 * A sensitive approval (connect an AI, change who may do what, deploy,
 * delete: `SENSITIVE_APPROVALS`, `@synap-core/types/presence`) is refused
 * `PRESENCE_REQUIRED` without a proof once the pod runs in `enforce`, and a
 * request filed AS the person always is. The client then:
 *   1. asks `presence.challenge` for THAT proposal (or pending agent key);
 *   2. signs it with a passkey, user verification required;
 *   3. approves again with `presence: {kind: "passkey", challengeId, credential}`.
 * A refused proof (`PRESENCE_INVALID | _EXPIRED | _USED`) is never resent: a
 * new challenge, a new signature.
 *
 * Every approve door the console calls goes through `approveWithPresence`
 * (one approval) or `approveEachWithPresence` (a batch), wrapped by the doors
 * in this folder (`use-approve.ts`, `pending-key-approval.ts`). The tripwire
 * `__tripwires__/presence-approve-doors.test.ts` fails when a page calls an
 * approve door around them.
 *
 * Contract: pod document "W3 pod-first: proof of presence on the pod",
 * section "As built".
 */

import {
  PRESENCE_EXPIRED,
  PRESENCE_INVALID,
  PRESENCE_REQUIRED,
  PRESENCE_USED,
  presenceGraceable,
  sensitiveApprovalReason,
  type PresenceProof,
  type PresenceRequestKind,
  type PresenceSensitivityChoice,
  type PresenceRefusalCode,
  type SensitiveActionPath,
} from "@synap-core/types/presence";

/**
 * What a challenge names (`presence.challenge`'s input): a proposal; a
 * pending agent key (its `agent/connect`); a request a door decides with no
 * proposal (`PRESENCE_REQUEST_KINDS`: a key or device request, an app
 * connection, an issuer, a catalog key, a skill, tool or MCP server turned
 * on); a sensitive ACTION (`SENSITIVE_ACTIONS`, W3 slice 3: the exact input
 * the call sends, which the pod digests); or the OAuth authorization a
 * consent screen shows.
 */
export type PresenceChallengeSubject =
  | { proposalId: string }
  /** One bulk approve's sensitive items, each at the revision shown. */
  | { approvalSet: Record<string, number> }
  | { pendingKeyId: string }
  | { request: { kind: PresenceRequestKind; id: string } }
  | { action: { path: SensitiveActionPath; input: unknown } }
  | {
      oauthConsent: {
        clientId: string;
        redirectUri: string;
        codeChallenge?: string | null;
        state?: string | null;
      };
    };

/**
 * A subject, and how the dialog names it:
 *  - `label`: what is APPROVED when no proposal names it (a request
 *    subject): the page's own heading for it, through the vocabulary door. A
 *    proposal is named by its own heading.
 *  - `doing`: what the person is DOING when it is a change of their own, not
 *    an approval (a sensitive action, a passkey change, the mode switched
 *    off), as its title: "Confirm “{doing}” with your passkey". Only this browser can
 *    prove it (Relay approves requests, it cannot sign this page's call), so
 *    the dialog offers no Relay.
 */
export type PresenceSubject = PresenceChallengeSubject & {
  label?: string;
  doing?: string;
};

/** The challenge input: the subject without the dialog's words. */
export function challengeInput(
  subject: PresenceSubject
): PresenceChallengeSubject {
  const { label: _label, doing: _doing, ...input } = subject;
  return input as PresenceChallengeSubject;
}

/** Where in a batch this proof is, so the dialog can say "2 of 3". */
export interface PresenceProgress {
  index: number;
  total: number;
}

/**
 * Ask the person for a proof of this subject. `refusal` is why the pod
 * refused the last try (the dialog says why it asks again). Rejects with
 * {@link PresenceDeclined} when the person does not confirm.
 */
/**
 * `upFront`: asked BEFORE the first try, because the request is sensitive
 * (`needsPresence`). The person is asked only when they can prove (a passkey
 * this browser can use); otherwise, or when the challenge cannot be read, it
 * resolves null and the approval goes without a proof: the pod then decides
 * (`report` lets it through; `enforce` refuses it and the reactive ask, with
 * its failed-read and no-passkey states, follows). Never null without it.
 */
export interface ProveOptions {
  upFront?: boolean;
}

export type ProvePresence = (
  subject: PresenceSubject,
  refusal: PresenceRefusalCode,
  progress?: PresenceProgress,
  options?: ProveOptions
) => Promise<PresenceProof | null>;

/**
 * Does approving this request need a proof of presence? The pod's own test
 * (`services/presence/gate.ts` `presenceReasonFor`): a sensitive approval
 * (`sensitiveApprovalReason`, the ONE list) or a request filed AS the person.
 * Clients prove such a request UP FRONT, so `report` mode already runs the
 * proof path that `enforce` will require (review bf96d410, lane A).
 */
export function needsPresence(
  proposal: {
    targetType?: string | null;
    proposalType?: string | null;
    data?: unknown;
  },
  /**
   * W5: what this pod asks a passkey for (`presence.sensitivity`). A row a
   * pod admin switched off is not proved up front; null (not read yet, or a
   * failed read) = the lists as written, so the client asks rather than
   * skips. The pod decides either way: a refusal still asks.
   */
  choice?: PresenceSensitivityChoice | null
): boolean {
  const data = proposal.data as { asPerson?: unknown } | null | undefined;
  if (data?.asPerson === true) return true;
  if (!proposal.targetType || !proposal.proposalType) return false;
  return (
    sensitiveApprovalReason(
      {
        targetType: proposal.targetType,
        proposalType: proposal.proposalType,
      },
      choice
    ) !== null
  );
}

/**
 * Is this subject proved UP FRONT (W5)? Every subject is, except a sensitive
 * action a pod admin switched off (`presence.sensitivity`): that call goes
 * without a proof, and a refusal from the pod (a choice changed since it was
 * read) still asks. A request kind is decided by its door: always asked.
 */
export function asksUpFront(
  subject: PresenceChallengeSubject,
  choice?: PresenceSensitivityChoice | null
): boolean {
  if ("action" in subject && choice) {
    return !choice.actionsOff.includes(subject.action.path);
  }
  return true;
}

/**
 * Does this session's grace window (`presence.sensitivity`'s
 * `graceSecondsLeft`) cover this subject? Only a request kind the pod lists
 * as graceable (`presenceGraceable`), while seconds are left. The pod decides
 * either way: a covered act is sent with no proof, and a refusal still asks.
 */
export function graceCovers(
  subject: PresenceChallengeSubject,
  secondsLeft: number | null | undefined
): boolean {
  if (!secondsLeft || secondsLeft <= 0) return false;
  return (
    "request" in subject &&
    presenceGraceable({ kind: "request", key: subject.request.kind })
  );
}

const PRESENCE_CODES: ReadonlySet<string> = new Set([
  PRESENCE_REQUIRED,
  PRESENCE_INVALID,
  PRESENCE_EXPIRED,
  PRESENCE_USED,
]);

/** A machine code → a presence refusal, or null. */
export function asPresenceCode(code: unknown): PresenceRefusalCode | null {
  return typeof code === "string" && PRESENCE_CODES.has(code)
    ? (code as PresenceRefusalCode)
    : null;
}

/**
 * A REST door's presence refusal (`{error, code}` with 403), thrown so the
 * same retry reads it as a tRPC one.
 */
export class PresenceRefusedError extends Error {
  readonly presenceCode: PresenceRefusalCode;
  constructor(code: PresenceRefusalCode, message: string) {
    super(message);
    this.name = "PresenceRefusedError";
    this.presenceCode = code;
  }
}

/**
 * Why the pod refused an approval for its proof, or null when it refused for
 * something else (or did not refuse). tRPC carries it as `data.reasonCode`
 * (`init-trpc.ts`), a REST door as a {@link PresenceRefusedError}.
 */
export function presenceRefusal(err: unknown): PresenceRefusalCode | null {
  if (err instanceof PresenceRefusedError) return err.presenceCode;
  const data = (err as { data?: { reasonCode?: unknown } | null } | null)?.data;
  return asPresenceCode(data?.reasonCode);
}

/** The person closed the dialog without confirming: nothing was approved. */
export class PresenceDeclined extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PresenceDeclined";
  }
}

/**
 * How many proofs one approval may ask for. A proof the pod refuses
 * (expired, used, not verified) is asked for again, but never forever.
 */
export const MAX_PROOFS = 3;

/**
 * ONE approval, with its proof when the pod asks for it. `attempt` sends the
 * approval (with `presence` when given); a presence refusal asks the person
 * (`prove`) and tries again with a new proof. Any other failure, and the
 * refusal after {@link MAX_PROOFS} proofs, is thrown as the door threw it.
 */
export async function approveWithPresence<T>(args: {
  subject: PresenceSubject;
  prove: ProvePresence;
  attempt: (presence?: PresenceProof) => Promise<T>;
  progress?: PresenceProgress;
  /** The request is sensitive: ask before the first try (`needsPresence`). */
  upFront?: boolean;
}): Promise<T> {
  let presence: PresenceProof | undefined;
  if (args.upFront) {
    presence =
      (await args.prove(args.subject, PRESENCE_REQUIRED, args.progress, {
        upFront: true,
      })) ?? undefined;
  }
  for (let proofs = 0; ; proofs++) {
    try {
      return await args.attempt(presence);
    } catch (err) {
      const code = presenceRefusal(err);
      if (!code || proofs >= MAX_PROOFS) throw err;
      const proof = await args.prove(args.subject, code, args.progress);
      if (!proof) throw err;
      presence = proof;
    }
  }
}

/**
 * A batch's sensitive items, proved UP FRONT one by one before the batch is
 * sent ("1 of 3"). Declining one stops the whole batch before anything is
 * sent (`PresenceDeclined` is thrown). An item the person cannot prove here
 * is sent without a proof, and the pod decides.
 */
export async function proveEachUpFront(args: {
  ids: readonly string[];
  subjectOf: (id: string) => PresenceSubject;
  prove: ProvePresence;
}): Promise<Record<string, PresenceProof>> {
  const proofs: Record<string, PresenceProof> = {};
  for (const [n, id] of args.ids.entries()) {
    const proof = await args.prove(
      args.subjectOf(id),
      PRESENCE_REQUIRED,
      { index: n + 1, total: args.ids.length },
      { upFront: true }
    );
    if (proof) proofs[id] = proof;
  }
  return proofs;
}

/**
 * ONE proof for a set of approvals (one bulk approve, founder 15 Dec 2026,
 * decision d3bf0b7b: "really all in one click"): the person confirms once,
 * and the challenge names every item `ids` holds a revision for, each at
 * that revision (`presence.challenge {approvalSet}`). The pod accepts it for
 * those items, at those revisions, in the request it rides; an item with no
 * revision read cannot be bound and is left to its own proof. Null when no
 * item can be bound, or (up front) when the person cannot prove here.
 */
export async function proveApprovalSet(args: {
  ids: readonly string[];
  revisions: Readonly<Record<string, number>>;
  prove: ProvePresence;
  /** What the dialog names: "3 requests". */
  label: (n: number) => string;
  refusal: PresenceRefusalCode;
  upFront?: boolean;
}): Promise<{ proof: PresenceProof; set: Record<string, number> } | null> {
  const set: Record<string, number> = {};
  for (const id of args.ids) {
    const revision = args.revisions[id];
    if (revision !== undefined) set[id] = revision;
  }
  const n = Object.keys(set).length;
  if (n === 0) return null;
  const proof = await args.prove(
    { approvalSet: set, label: args.label(n) },
    args.refusal,
    undefined,
    args.upFront ? { upFront: true } : undefined
  );
  return proof ? { proof, set } : null;
}

/**
 * A BATCH, item by item where the pod asks for a proof. The batch door
 * answers per item; each item refused for its proof is proved and sent again
 * ALONE, right after its proof (a proof lives 2 minutes, one challenge per
 * item). When the person declines one, nothing more is asked: the remaining
 * refused items stay refused, as the pod answered them.
 *
 * Returns the batch's results with each retried item's new result in place.
 */
export async function approveEachWithPresence<R>(args: {
  results: readonly R[];
  /** The item's id and presence refusal, or null when it needs no proof. */
  refusalOf: (result: R) => { id: string; code: PresenceRefusalCode } | null;
  subjectOf: (id: string) => PresenceSubject;
  prove: ProvePresence;
  /** Send this one item again with its proof; its new result. */
  retryOne: (id: string, presence: PresenceProof) => Promise<R>;
}): Promise<R[]> {
  const out = [...args.results];
  const refused = out
    .map((r, i) => ({ i, refusal: args.refusalOf(r) }))
    .filter((x) => x.refusal !== null);
  for (const [n, { i }] of refused.entries()) {
    const progress = { index: n + 1, total: refused.length };
    for (let proofs = 0; proofs < MAX_PROOFS; proofs++) {
      const refusal = args.refusalOf(out[i]!);
      if (!refusal) break;
      let presence: PresenceProof | null;
      try {
        presence = await args.prove(
          args.subjectOf(refusal.id),
          refusal.code,
          progress
        );
      } catch (err) {
        if (err instanceof PresenceDeclined) return out;
        throw err;
      }
      if (!presence) return out;
      out[i] = await args.retryOne(refusal.id, presence);
    }
  }
  return out;
}

/**
 * The typed code as a proof: six digits are a 2FA app's code, anything else
 * a recovery code (16 Crockford symbols, typed with or without dashes).
 */
export function typedProof(
  challengeId: string,
  typed: string
): PresenceProof | null {
  const code = typed.replace(/\s+/g, "");
  if (!code) return null;
  return /^\d{6}$/.test(code)
    ? { kind: "totp", challengeId, code }
    : { kind: "recovery_code", challengeId, code: code.slice(0, 64) };
}
