/**
 * The frame read `proposals.get` (frame contract 36, `@synap-core/types/
 * proposals/card`): the viewer's own `proposals.get`, projected to the lean
 * `ProposalCardAnswer` a proposal card draws from. Nothing here judges
 * access a second way:
 *
 *   - the floor is `proposals.get`'s (`assertProposalVisibleTo`); a request
 *     the viewer may not see answers NOT_FOUND, exactly as one that does not
 *     exist, so an id never tells a stranger it is there;
 *   - `viewerCanReview` is the verdict `get` stamps, the SAME ladder the
 *     approve and reject doors re-check;
 *   - the words are the ONE title reader's (`proposalHeading`), on the row as
 *     `get` enriched it; whether it needs the person's input is the ONE rule
 *     (`proposalNeedsInput`); who decided it is the ONE who-reader's
 *     (`proposalWho`), shown only as a name (never an email, which the
 *     display-name fallback can be) and only once it is decided.
 *
 * The payload, comments and revision bodies never reach the frame: only
 * the revision count, which an approval is bound to.
 *
 * Cost (kept on purpose, review of #2020 S4): each card runs the request's
 * full `get` (display enrichment, review verdict, offers), the one read that
 * already redacts session content the viewer may not read, names the actors
 * (an agent's computer, a guest's form) and stamps the verdict the doors
 * re-check. A lean twin would be a second derivation of each. A document
 * with many cards reads one request per card; a batched read (`ids`, as
 * `entities.get` takes) is the next step if that cost shows.
 */

import { TRPCError } from "@trpc/server";
import {
  cardText as str,
  type ProposalCardAnswer,
} from "@synap-core/types/proposals/card";
import {
  proposalNeedsInput,
  proposalPageOnlyReason,
  proposalRequesterParts,
} from "@synap-core/types/proposals";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { proposalWho } from "@synap-core/types/proposals/ended";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import type { Context } from "../../types/context.js";

function isoOf(v: unknown): string | null {
  if (v instanceof Date)
    return Number.isNaN(v.getTime()) ? null : v.toISOString();
  return str(v);
}

/**
 * A decider's name as the card may show it: a display name only. The pod's
 * display-name fallback (`displayNameForUser`) answers a nameless person's
 * email, which never reaches a frame.
 */
function shownName(name: string | null | undefined): string | null {
  const n = str(name);
  return n && !n.includes("@") ? n : null;
}

/**
 * Who decided it and when, once it is decided: a person's decision or a
 * withdrawal names who (`proposalWho`); a standing rule's approval, an
 * expiry or an undecided request names nobody.
 */
function decision(p: Record<string, unknown>): {
  decidedBy: string | null;
  decidedAt: string | null;
} {
  if (isProposalUndecided(str(p.status)))
    return { decidedBy: null, decidedAt: null };
  const who = proposalWho(p as Parameters<typeof proposalWho>[0]);
  return {
    decidedBy:
      who && (who.kind === "decided" || who.kind === "withdrawn")
        ? shownName(who.name)
        : null,
    decidedAt: isoOf(p.reviewedAt),
  };
}

/**
 * Who asked, through the ONE requester reader (a guest's public-form
 * submission reads as the guest, never as AI work), shown as a name only.
 */
function asker(
  p: Record<string, unknown>,
  viewerUserId: string | null
): { askedBy: string | null; askedByRole: ProposalCardAnswer["askedByRole"] } {
  const { actor } = proposalRequesterParts(
    p as Parameters<typeof proposalRequesterParts>[0],
    { viewerUserId }
  );
  const name = actor ? shownName(actor.name) : null;
  if (str(p.agentActorName))
    return { askedBy: str(p.agentActorName), askedByRole: "agent" };
  return name && actor
    ? { askedBy: name, askedByRole: actor.role }
    : { askedBy: null, askedByRole: null };
}

/**
 * `proposals.get`'s answer → the card's. Pure: tested on the procedure's
 * real answer (the seam), never on a hand-built one alone.
 */
export function proposalCardAnswer(
  row: unknown,
  viewerUserId: string | null = null
): ProposalCardAnswer {
  const p = (row ?? {}) as Record<string, unknown> & {
    request?: { data?: unknown; summary?: string | null } | null;
  };
  // What the ONE page-only rule reads (`page-only.ts`), off the stored row.
  const facts = {
    proposalType: String(p.proposalType ?? ""),
    targetType: String(p.targetType ?? ""),
    data: p.data,
  };
  const heading = proposalHeading(
    p as Parameters<typeof proposalHeading>[0],
    p.request?.data ?? p.data
  );
  return {
    id: String(p.id),
    status: String(p.status),
    heading: heading.heading,
    title: heading.title,
    ...asker(p, viewerUserId),
    createdAt: isoOf(p.createdAt),
    revision: Array.isArray(p.revisionHistory) ? p.revisionHistory.length : 0,
    ...decision(p),
    viewerCanReview: p.viewerCanReview === true,
    viewerCanReviewReason:
      p.viewerCanReview === true ? null : str(p.viewerCanReviewReason),
    needsInput: proposalNeedsInput(facts),
    pageOnly: proposalPageOnlyReason(facts),
  };
}

/**
 * One request for a card, as the viewer in `ctx`. A refusal of the floor
 * (FORBIDDEN) is answered NOT_FOUND: the card is hidden either way, and the
 * frame learns nothing about a request it may not see.
 */
export async function readProposalCard(
  ctx: Context,
  proposalId: string
): Promise<ProposalCardAnswer> {
  const { proposalsRouter } = await import("../../routers/proposals.js");
  try {
    return proposalCardAnswer(
      await proposalsRouter.createCaller(ctx).get({ proposalId }),
      ctx.userId ?? null
    );
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") {
      throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
    }
    throw err;
  }
}
