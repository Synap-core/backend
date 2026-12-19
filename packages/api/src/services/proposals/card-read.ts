/**
 * The frame read `proposals.get` (frame contract 36, `@synap-core/types/
 * proposals/card`): the viewer's own `proposals.get`, projected to the lean
 * `ProposalCardAnswer` a proposal card draws from, through the ONE fold
 * (`proposalCardAnswer`, `@synap-core/types/proposals/card`, shared with a
 * preview's sample world). Nothing here judges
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
  proposalCardAnswer,
  type ProposalCardAnswer,
} from "@synap-core/types/proposals/card";
import type { Context } from "../../types/context.js";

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
