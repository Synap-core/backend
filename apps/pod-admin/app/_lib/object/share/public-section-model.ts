/**
 * The Share popover's PUBLIC COPY section, as state: pure (no React, no
 * reads), so every state it can draw is a tested input → output.
 *
 * What it reads (`usePublicCopy`, `public-section.tsx`):
 *   - `documents.get` (the page's own read): `canShare`, the share doors' own
 *     gates, and the document's type (only a text document's copy is drawn by
 *     the public page today);
 *   - `shares.publicCopy`: may this person publish, is a copy live and since
 *     when, may they allow public copies in the space, are public pages on.
 *
 * The link: a copy's address holds a secret the pod keeps only hashed, so it
 * is handed out ONCE, when a publish makes it. The section keeps it for this
 * page's life (`heldLink`); after a reload it says so and offers the one way
 * to a new link (stop sharing, publish again). It never pretends to have it.
 */

import { isPublicCopyText } from "@synap-core/types/documents";

export { isPublicCopyText };

/** Why a copy is refused (`shares.publicCopy`'s `refusal`). */
export type PublicCopyRefusal =
  "not_found" | "no_owner" | "pod_wide" | "not_allowed";

/** What `shares.publicCopy` answers (the wire shape this section reads). */
export interface PublicCopyStatusRead {
  availability: "allowed" | "policy_denies" | "refused";
  /** `refused` only: why (absent from a pod older than this field). */
  refusal?: PublicCopyRefusal | null;
  workspaceId: string | null;
  canAllowInSpace: boolean;
  /** `allowed`: may they turn public copies off again? (absent: an older pod). */
  canTurnOffInSpace?: boolean;
  /** `policy_denies`, for who may not allow them: the owner, by name. */
  askWho?: string | null;
  publicPagesOn: boolean | null;
  publication: {
    live: boolean;
    publishedAt: Date | string | null;
    hasToken: boolean;
  } | null;
}

export type PublicCopyDocumentRead =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; canShare: boolean; type: string };

export type PublicCopyStatusState =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; data: PublicCopyStatusRead };

export type PublicCopyAction = "publish" | "stop" | "allow" | "disallow";

/** What failed: an act, or re-reading the copy after one. */
export type PublicCopyFailure =
  PublicCopyAction | "refresh" | "save" | "changed";

export interface PublicSectionInput {
  document: PublicCopyDocumentRead;
  /** A web page, opened as itself (`offersPublicCopy`). */
  webPage?: boolean;
  status: PublicCopyStatusState;
  /** The page link a publish handed out in this page's life, if any. */
  heldLink: string | null;
  /** A publish in this page's life minted a link but the pod has no page address. */
  noAddress: boolean;
  confirmingStop: boolean;
  pending: PublicCopyAction | null;
  failure: PublicCopyFailure | null;
}

export type PublicSectionView =
  | { kind: "checking" }
  | { kind: "unread" }
  | { kind: "notAllowed" }
  | { kind: "notText" }
  | { kind: "refused"; reason: PublicCopyRefusal }
  | { kind: "policyOff"; canAllow: boolean; askWho: string | null }
  /** `canTurnOff`: this person may close public copies in the space again. */
  | { kind: "off"; canTurnOff: boolean }
  | {
      kind: "live";
      publishedAt: Date | null;
      /** The page link, when a publish in this page's life handed it out. */
      link: string | null;
      noAddress: boolean;
      /** Publishing again is allowed (the policy still lets it). */
      canUpdate: boolean;
      /** This person may turn public links off in the space; this one stays. */
      canTurnOff: boolean;
      /** The space's public pages are off: the link shows nothing. */
      pagesOff: boolean;
    }
  /** `mayPublishAgain`: false while the space's rule is closed. */
  | { kind: "confirmStop"; mayPublishAgain: boolean };

/**
 * Is a public copy of this document offered here at all? A text document its
 * reader may share. A web page opened as itself (`webPage`) always is: who may
 * publish it is asked of the pod (`shares.publicCopy`), since `canShare` cannot
 * tell "not you" from "not in this space", and only the second has a next step.
 */
export function offersPublicCopy(document: {
  canShare: boolean;
  type: string;
}): boolean {
  return document.canShare && isPublicCopyText(document.type);
}

function asDate(value: Date | string | null): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The section's ONE state, from what it read and what the person did. */
export function publicSectionView(
  input: PublicSectionInput
): PublicSectionView {
  const { document } = input;
  // A web page asks the pod alone: its copy is seen and stopped whatever its
  // own text reads as.
  if (!input.webPage) {
    if (document.state === "loading") return { kind: "checking" };
    if (document.state === "failed") return { kind: "unread" };
    if (!offersPublicCopy(document)) {
      return { kind: document.canShare ? "notText" : "notAllowed" };
    }
  }
  const { status } = input;
  if (status.state === "idle" || status.state === "loading") {
    return { kind: "checking" };
  }
  if (status.state === "failed") return { kind: "unread" };
  const data = status.data;
  if (data.availability === "refused") {
    return { kind: "refused", reason: data.refusal ?? "not_allowed" };
  }
  const canTurnOff = data.canTurnOffInSpace === true;
  const pub = data.publication;
  if (pub?.live) {
    const allowed = data.availability === "allowed";
    if (input.confirmingStop)
      return { kind: "confirmStop", mayPublishAgain: allowed };
    return {
      kind: "live",
      publishedAt: asDate(pub.publishedAt),
      link: input.heldLink,
      noAddress: input.noAddress,
      canUpdate: allowed,
      canTurnOff,
      pagesOff: data.publicPagesOn === false,
    };
  }
  if (data.availability === "policy_denies") {
    return {
      kind: "policyOff",
      canAllow: data.canAllowInSpace,
      askWho: data.askWho ?? null,
    };
  }
  return { kind: "off", canTurnOff };
}

/** The same cell closed again; copies already published stay readable. */
export function denyPublicDocumentCopies<P extends PolicyWithDocument>(
  policy: P
): { version: 1; kinds: P } {
  const { document } = policy;
  return {
    version: 1,
    kinds: {
      ...policy,
      document: {
        ...document,
        public: { ...document.public, read: "denied" as const },
      },
    },
  };
}

/** The part of the space's policy (`shares.getPolicy`) this edit reads. */
interface PolicyWithDocument {
  document: {
    public: { read: "direct" | "denied"; fields: string[] };
  };
}

/**
 * The space's policy with public copies of a DOCUMENT allowed: the one cell
 * `planPublish` reads for a document (`document.public.read = direct`), and
 * `title` added to that cell's published fields so a copy carries its title.
 * Every other cell is sent back exactly as read (`shares.setPolicy` is a full
 * replace of a complete policy; get → edit → set is its lossless round trip).
 */
export function allowPublicDocumentCopies<P extends PolicyWithDocument>(
  policy: P
): { version: 1; kinds: P } {
  const cell = policy.document.public;
  const document = {
    ...policy.document,
    public: {
      ...cell,
      read: "direct" as const,
      fields: cell.fields.includes("title")
        ? cell.fields
        : ["title", ...cell.fields],
    },
  };
  return { version: 1, kinds: { ...policy, document } };
}
