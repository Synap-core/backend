/**
 * A request waiting on a document (`proposals.list`), as its history names
 * it: the time panel's feed and the end of the version line read this one.
 * Pure.
 */

import {
  proposalRequesterParts,
  type ProposalRequesterFacts,
} from "@synap-core/types/proposals";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import type { WaitingProposal } from "../history/history-line";
import type { TimeActor, WaitingFacts } from "./time-panel-model";

/** The waiting request's requester, as the feed names it. */
function waitingActor(p: WaitingProposal): TimeActor {
  const parts = proposalRequesterParts(p as ProposalRequesterFacts);
  const kind = parts.actor?.role === "agent" ? "agent" : "person";
  return { kind, name: parts.actor?.name ?? null, you: false };
}

export function waitingFacts(p: WaitingProposal): WaitingFacts {
  const payload = p.request?.data ?? p.data;
  return {
    id: p.id,
    createdAt: p.createdAt,
    heading: proposalHeading(p, payload).heading,
    actor: waitingActor(p),
    session:
      p.sessionId && p.sessionGoal
        ? { id: p.sessionId, title: p.sessionGoal }
        : null,
  };
}

/** The waiting requests a `proposals.list` answer holds (none while unread). */
export function waitingOf(
  data: { items?: unknown } | null | undefined
): WaitingFacts[] {
  return ((data?.items ?? []) as WaitingProposal[]).map(waitingFacts);
}
