/**
 * Share's PUBLIC LINK, as state: pure (no React, no
 * reads), so every state it can draw is a tested input → output.
 *
 * What it reads (`usePublicCopy`, `use-public-copy.ts`):
 *   - `documents.get` (the page's own read): `canShare`, the share doors' own
 *     gates, and the document's type (only a text document's copy is drawn by
 *     the public page today);
 *   - `shares.publicCopy`: may this person publish, is a copy live and since
 *     when, may they allow public copies in the space, are public pages on.
 *
 * The link: the pod keeps it encrypted and gives it back to who may stop it
 * (`shares.publicLink`). One it did not keep (made before links were, or on a
 * pod that cannot encrypt) is there only in the page's life that made it
 * (`heldLink`); after that the section says so, and the one way to a new one
 * (stop sharing, publish again). It never pretends to have it.
 */

import { isPublicCopyText } from "@synap-core/types/documents";

export { isPublicCopyText };

/** Why a copy is refused (`shares.publicCopy`'s `refusal`). */
export type PublicCopyRefusal =
  | "not_found"
  | "no_owner"
  | "pod_wide"
  | "session_report"
  | "capture"
  | "library_item"
  | "item_in_trash"
  | "part_of_another"
  | "not_allowed";

/**
 * What the link shows, against what an update would show: `release` = the
 * document's release, whatever was written since; `held` = the text moved on,
 * but this person may not change it; `unread` = could not be compared.
 */
export type PublishedText = "same" | "changed" | "release" | "held" | "unread";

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
    /** It shows an older version than an update would (absent: an older pod). */
    behind?: boolean;
    /** A text: how what it shows stands against an update (absent: an older pod). */
    text?: PublishedText | null;
  } | null;
}

/** The live link, as `shares.publicLink` answered. */
export type PublicLinkRead =
  | { state: "loading" }
  | { state: "failed" }
  /** A Synap app, whose person did not sign in lately: a browser shows it. */
  | { state: "elsewhere" }
  /** `link: null`: the pod did not keep it, or has no address for it. */
  | { state: "read"; link: string | null; noAddress: boolean };

export type PublicCopyDocumentRead =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "read";
      canShare: boolean;
      /** May this person change it? Then the pod is asked why not, if not. */
      canEdit: boolean;
      type: string;
    };

export type PublicCopyStatusState =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; data: PublicCopyStatusRead };

export type PublicCopyAction = "publish" | "stop" | "allow" | "disallow";

/** What failed: an act, or re-reading the copy after one. */
export type PublicCopyFailure =
  | PublicCopyAction
  | "refresh"
  | "save"
  /** The text would not rest: it was still being written. */
  | "moving"
  | "changed"
  /** No answer, or a fault: it may have been done all the same. */
  | "unsure"
  /** The same of turning links on, before anything was published. */
  | "unsureOn";

/** The codes of an answer that refused: nothing was done. */
const REFUSED: readonly string[] = [
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PRECONDITION_FAILED",
  "TOO_MANY_REQUESTS",
];

/** The pod gives this only after a recent sign-in, which a browser has. */
export function asksSignIn(error: unknown): boolean {
  const data = (error as { data?: { reasonCode?: unknown } | null } | null)
    ?.data;
  return data?.reasonCode === "STEP_UP_REQUIRED";
}

/** The pod could not save the text to publish: it was still being changed. */
export function textStillMoving(error: unknown): boolean {
  const data = (error as { data?: { reasonCode?: unknown } | null } | null)
    ?.data;
  return data?.reasonCode === "TEXT_STILL_CHANGING";
}

/** Did the pod answer that it did nothing? Without that answer, it may have. */
export function podRefused(error: unknown): boolean {
  const code = (error as { data?: { code?: string } | null } | null)?.data
    ?.code;
  return code !== undefined && REFUSED.includes(code);
}

export interface PublicSectionInput {
  document: PublicCopyDocumentRead;
  /** A web page, opened as itself (`offersPublicCopy`). */
  webPage?: boolean;
  status: PublicCopyStatusState;
  linkRead: PublicLinkRead;
  /** The page link a publish handed out in this page's life, if any. */
  heldLink: string | null;
  /** A publish in this page's life minted a link but the pod has no page address. */
  noAddress: boolean;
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
      /** The page link: the pod's, or the one just handed out. */
      link: string | null;
      /** Is it still being asked for, or could it not be read? */
      linkState: PublicLinkRead["state"];
      /** The pod did not keep it: copy it now, it is here only this once. */
      once: boolean;
      noAddress: boolean;
      /** It shows an older version than an update would publish. */
      behind: boolean;
      /** Null: a web page, or an older pod, which does not compare. */
      text: PublishedText | null;
      /** Publishing again is allowed (the policy still lets it). */
      canUpdate: boolean;
      /** This person may turn public links off in the space; this one stays. */
      canTurnOff: boolean;
      /** They are off, and this person may turn them on. */
      canAllow: boolean;
      /** They are off, and this is who can turn them on. */
      askWho: string | null;
      /** It can't be published again, for this reason; the link can be stopped. */
      refusal: PublicCopyRefusal | null;
      /** The space's public pages are off: the link shows nothing. */
      pagesOff: boolean;
    };

/**
 * Is the pod asked about a public copy of this document (`shares.publicCopy`)?
 * For a text its reader may share or change: `canShare` cannot tell "not you"
 * from "not in this space" or "not this document", and each has its own words.
 * A web page opened as itself (`webPage`) always is.
 */
export function offersPublicCopy(document: {
  canShare: boolean;
  canEdit: boolean;
  type: string;
}): boolean {
  return (
    (document.canShare || document.canEdit) && isPublicCopyText(document.type)
  );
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
      // What nobody can publish first: it is true whoever asks.
      return {
        kind: isPublicCopyText(document.type) ? "notAllowed" : "notText",
      };
    }
  }
  const { status } = input;
  if (status.state === "idle" || status.state === "loading") {
    return { kind: "checking" };
  }
  if (status.state === "failed") return { kind: "unread" };
  const data = status.data;
  const pub = data.publication;
  const refusal =
    data.availability === "refused" ? (data.refusal ?? "not_allowed") : null;
  // A link still out is shown all the same: whoever reads it here may stop it.
  if (refusal && !pub?.live) return { kind: "refused", reason: refusal };
  const canTurnOff = data.canTurnOffInSpace === true;
  if (pub?.live) {
    const allowed = data.availability === "allowed";
    const { linkRead } = input;
    const kept = linkRead.state === "read" ? linkRead.link : null;
    const link = kept ?? input.heldLink;
    return {
      kind: "live",
      publishedAt: asDate(pub.publishedAt),
      link,
      linkState: link ? "read" : linkRead.state,
      once: link !== null && linkRead.state === "read" && kept === null,
      noAddress:
        input.noAddress || (linkRead.state === "read" && linkRead.noAddress),
      behind: pub.behind === true,
      text: pub.text ?? null,
      canUpdate: allowed,
      canTurnOff,
      canAllow: data.canAllowInSpace,
      askWho: data.askWho ?? null,
      refusal,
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
