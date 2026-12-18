/**
 * A PROPOSAL CARD: what a block drawn inside a document knows about one
 * request, so the person approves or rejects it in place (founder, 16 Dec
 * 2026: "the same for proposals" as the ask card). PURE and shared: the pod
 * answers the lean read, every host draws from {@link proposalEmbedRead},
 * and the block's actions are derived from that read alone
 * (`blockActions`, `@synap-core/types/actions`).
 *
 * The chain:
 *   1. The frame read `proposals.get` (`id`, frame contract 36) is the
 *      viewer's own `proposals.get` (its visibility floor and its
 *      `viewerCanReview` verdict, the SAME the approve door re-checks),
 *      projected by the pod to a {@link ProposalCardAnswer}: never the
 *      request's payload. A proposal the viewer may not see is NOT_FOUND,
 *      whether it exists or not.
 *   2. {@link proposalEmbedRead} says what the card draws: the request open
 *      to decide, decided already, decided on its own page (it needs the
 *      person's input, `proposalNeedsInput`), hidden, or a failed read.
 *   3. Approve sends the revision the person was shown
 *      ({@link proposalFingerprint}); the host passes it to the approve door
 *      as `expectedRevision`, so a request revised meanwhile is refused
 *      (stale), never approved unseen.
 *
 * No React, no Intl, no I/O.
 */
import { isProposalUndecided } from "./attention.js";
import type { PageOnlyReason } from "./page-only.js";
import type { ProposalActorRole } from "./requester.js";

/**
 * The lean answer of the frame read `proposals.get`: what one card draws.
 * Words are the pod's ONE title reader's (`proposalHeading`), never the raw
 * type token; the status is the stored one (a host labels it through
 * `resolveStatusLabel`).
 */
export interface ProposalCardAnswer {
  id: string;
  /** The stored status (`PROPOSAL_STATUSES`). */
  status: string;
  /** What approving does, as a sentence (`proposalHeading(...).heading`). */
  heading: string;
  /** The header's words beside the object's glyph (`proposalHeading(...).title`). */
  title: string;
  /**
   * Who asked, as the ONE requester reader names them
   * (`proposalRequesterParts`): an agent, an app, a person, an automation,
   * or a stranger through a public form (`askedByRole: "guest"`, the form's
   * name). A display name, never an id or an email; null when none.
   */
  askedBy: string | null;
  /** The role of {@link ProposalCardAnswer.askedBy}, or null. */
  askedByRole: ProposalActorRole | null;
  /** When it was asked (ISO), or null. */
  createdAt: string | null;
  /** How many times it was revised: the revision an approval is bound to. */
  revision: number;
  /**
   * Who decided it (approved, rejected, withdrew it), as the pod names them
   * (`proposalWho`): a display name, never an id or an email. Null while it
   * is undecided, for a standing rule's approval, and when nobody is named.
   */
  decidedBy: string | null;
  /** When it was decided (ISO); null while it is undecided. */
  decidedAt: string | null;
  /** The viewer may decide it (the approve door's own ladder). */
  viewerCanReview: boolean;
  /** Why not, as the pod typed it, or null. */
  viewerCanReviewReason: string | null;
  /**
   * Only the person's answer applies it (`proposalNeedsInput`: a create whose
   * twin is a record waits for their choice): decided on its own page.
   */
  needsInput: boolean;
  /**
   * Why only the request's OWN page may approve it (`proposalPageOnlyReason`:
   * code that runs, something that acts on its own, a twin to choose), or
   * null. A card never offers Approve on one: it opens the page
   * (`PAGE_ONLY_SENTENCE` says why), and the act is refused server-side.
   */
  pageOnly: PageOnlyReason | null;
}

/**
 * The read errors that mean "this request is not yours to see": hidden, not
 * failed. The same three as an ask card's (`ASK_EMBED_HIDDEN_CODES`).
 * `FRAME_READ_UNDECLARED` is deliberately absent: a cell that did not declare
 * its read is a broken cell, said loudly (failed), never a quiet blank. So is
 * UNAUTHORIZED: a signed-out reader is a failed read (re-auth).
 */
export const PROPOSAL_EMBED_HIDDEN_CODES: ReadonlySet<string> = new Set([
  "NOT_FOUND",
  "FORBIDDEN",
  "BAD_REQUEST",
]);

export type EmbedProposalRead =
  | { state: "loading" }
  | { state: "failed"; retry?: () => void; retrying: boolean }
  | { state: "hidden" }
  /** Decided already (approved, rejected, withdrawn, expired…): the status says how. */
  | { state: "decided"; answer: ProposalCardAnswer }
  /**
   * Open, but decided on its own page: only the page shows it whole
   * (`pageOnly`), or only the person's input applies it (`needsInput`).
   * The card opens the page; it offers no action.
   */
  | {
      state: "elsewhere";
      answer: ProposalCardAnswer;
      reason: PageOnlyReason;
    }
  | {
      state: "open";
      answer: ProposalCardAnswer;
      /** The viewer may decide it here (the pod's verdict). */
      canReview: boolean;
      /** When this read landed: a receipt older than it gives way. */
      readAt: number;
    };

/** Non-blank text, or null: how the card's answer reads a text field. */
export function cardText(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}
const str = cardText;

const PAGE_ONLY_REASONS = [
  "identity_choice",
  "executable_skill",
  "acts_on_its_own",
  "stepped_review",
] as const satisfies readonly PageOnlyReason[];
const ACTOR_ROLES: readonly ProposalActorRole[] = [
  "agent",
  "app",
  "guest",
  "person",
  "automation",
];
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null =>
  (list as readonly unknown[]).includes(v) ? (v as T) : null;

/** A lean answer, checked: null when it is not one (a broken read). */
export function readProposalCardAnswer(
  data: unknown
): ProposalCardAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const a = data as Record<string, unknown>;
  const id = str(a.id);
  const status = str(a.status);
  if (!id || !status) return null;
  if (
    typeof a.revision !== "number" ||
    !Number.isInteger(a.revision) ||
    a.revision < 0
  )
    return null;
  return {
    id,
    status,
    heading: str(a.heading) ?? "",
    title: str(a.title) ?? "",
    askedBy: str(a.askedBy),
    askedByRole: oneOf(a.askedByRole, ACTOR_ROLES),
    createdAt: str(a.createdAt),
    revision: a.revision,
    decidedBy: str(a.decidedBy),
    decidedAt: str(a.decidedAt),
    viewerCanReview: a.viewerCanReview === true,
    viewerCanReviewReason: str(a.viewerCanReviewReason),
    needsInput: a.needsInput === true,
    pageOnly: oneOf(a.pageOnly, PAGE_ONLY_REASONS),
  };
}

/**
 * What a proposal card draws, from its read. A failed read is `failed` with
 * its retry (never an empty card); an answer with no readable shape is a
 * broken read, never "no request".
 */
export function proposalEmbedRead(query: {
  isLoading: boolean;
  isFetching?: boolean;
  error: { data?: { code?: string | null } | null } | null | undefined;
  data: unknown;
  dataUpdatedAt?: number;
  retry?: () => void;
}): EmbedProposalRead {
  const failed = (): EmbedProposalRead => ({
    state: "failed",
    ...(query.retry ? { retry: query.retry } : {}),
    retrying: query.isFetching === true,
  });
  if (query.error) {
    const code = query.error.data?.code;
    return code && PROPOSAL_EMBED_HIDDEN_CODES.has(code)
      ? { state: "hidden" }
      : failed();
  }
  if (query.isLoading) return { state: "loading" };
  const answer = readProposalCardAnswer(query.data);
  if (!answer) return failed();
  if (!isProposalUndecided(answer.status)) return { state: "decided", answer };
  // A twin to choose is page-only too (`identity_choice`); `needsInput`
  // alone (an older pod's answer) names it.
  const pageOnly =
    answer.pageOnly ?? (answer.needsInput ? "identity_choice" : null);
  if (pageOnly) return { state: "elsewhere", answer, reason: pageOnly };
  return {
    state: "open",
    answer,
    canReview: answer.viewerCanReview,
    readAt: query.dataUpdatedAt ?? 0,
  };
}

/**
 * What the person was shown, as the `act` fingerprint: the revision of the
 * request. The host reads it back with {@link proposalRevisionOf} and hands
 * it to the approve door as `expectedRevision`.
 */
export function proposalFingerprint(answer: { revision: number }): string {
  return String(answer.revision);
}

/** The revision a fingerprint names, or null when it names none. */
export function proposalRevisionOf(fingerprint: unknown): number | null {
  if (typeof fingerprint !== "string" || !/^\d{1,9}$/.test(fingerprint))
    return null;
  return Number(fingerprint);
}
