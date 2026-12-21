/**
 * AN UNVERIFIED PULL REQUEST FACT FILES A PROPOSAL, IT DOES NOT ACT
 * (connected sources, wave 1 slice 2; decision bc17d17f).
 *
 * A `dev.pr_merged` / `dev.pr_closed` fact whose trust is `asserted` came
 * from a source that holds only a shared secret: no key's grant, no acting
 * agent. The pod records it and delivers it, but the sweep that would
 * complete or withdraw the outcome it names (merge-sweeper steps 0 and 1)
 * does not run. For each open outcome the PR names, ONE proposal is filed for
 * the person instead: the same `focus_session/update` the governed door files
 * (`completeOutput` / `retireOutput`), so the existing executor applies it on
 * approval, as the person, with no further gate. A keyed copy of the same fact
 * arriving later (the Action, the gap filler) acts as before; the proposal
 * then finds the slot settled and applies nothing (an approval of a settled
 * slot is a no-op: `already_settled`).
 *
 * IDEMPOTENT: one proposal per (fact, session, slot), keyed on the fact's key
 * (its event id when it has none), whatever its status: a re-delivered fact,
 * a retried job and a corroborating copy file nothing new, and a declined
 * proposal is not asked again.
 */

import { randomUUID } from "node:crypto";
import { createLogger } from "@synap-core/core";
import type { PullRequestEvent } from "@synap-core/types";
import { DAY_MS } from "@synap-core/types/time";
import {
  and,
  db,
  drizzleSql,
  eq,
  focusSessions,
  gte,
  proposals,
} from "@synap/database";
import { createPendingProposal } from "../../utils/permission-check.js";
import {
  resolveOpenSlots,
  type MergeSweepOutcome,
  type SweepInput,
} from "./merge-sweeper.js";

const logger = createLogger({ module: "dev-loop/propose-asserted-pr" });

/** The pod's own author marker on a proposal it files for a person. */
const UNVERIFIED_FACT_AUTHOR = "system:unverified-fact" as const;

/** Where the dedupe key rides, at the top of the stored proposal data. */
export const UNVERIFIED_FACT_KEY = "unverifiedFact";

/** How far back a proposal of the same fact is looked for. */
const DEDUPE_WINDOW_DAYS = 90;

export interface ProposeAssertedInput extends SweepInput {
  kind: "merged" | "closed";
  /** The recorded observation's event row. */
  eventId: string;
  /** The fact's key, when it has one (`observationFactKey`). */
  factKey?: string | null;
}

/** The sentence a proposal carries: it names the unverified source. */
function sentence(
  kind: "merged" | "closed",
  event: PullRequestEvent,
  slotKey: string
): { summary: string; reasoning: string } {
  const pr = `${event.repo}#${event.number}`;
  return kind === "merged"
    ? {
        summary: `Unverified source says ${pr} merged: mark "${slotKey}" done?`,
        reasoning: `A source that holds only a shared secret reported that ${pr} merged. The pod recorded it but did not act on it. Approve if it is true.`,
      }
    : {
        summary: `Unverified source says ${pr} closed unmerged: withdraw "${slotKey}"?`,
        reasoning: `A source that holds only a shared secret reported that ${pr} closed without merging. The pod recorded it but did not act on it. Approve if it is true.`,
      };
}

async function alreadyProposed(
  sessionId: string,
  dedupeKey: string
): Promise<string | null> {
  const [row] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "focus_session"),
        eq(proposals.targetId, sessionId),
        drizzleSql`${proposals.data}->>${UNVERIFIED_FACT_KEY} = ${dedupeKey}`,
        gte(
          proposals.createdAt,
          new Date(Date.now() - DEDUPE_WINDOW_DAYS * DAY_MS)
        )
      )
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * Files the proposals for one unverified PR fact; returns what the sweep
 * would have reported (`proposed`, or the outcome that needs no proposal).
 */
export async function proposeAssertedPullRequest(
  input: ProposeAssertedInput
): Promise<MergeSweepOutcome[]> {
  const { userId, event, kind } = input;
  const { open, answered } = await resolveOpenSlots(input);
  const outcomes: MergeSweepOutcome[] = [...answered];
  const factId = input.factKey ?? input.eventId;
  for (const { base, slotKey } of open) {
    // As the sweep: a merge into a feature branch is not on the default yet.
    if (kind === "merged" && event.intoDefault !== true) {
      outcomes.push({
        ...base,
        result: "not_default_base",
        reason: event.base
          ? `Merged into ${event.base}, not the default branch.`
          : "The producer did not say the merge was into the default branch.",
      });
      continue;
    }
    try {
      const dedupeKey = `${factId}#${slotKey}`;
      const existing = await alreadyProposed(base.sessionId, dedupeKey);
      if (existing) {
        outcomes.push({ ...base, result: "proposed", proposalId: existing });
        continue;
      }
      const [session] = await db
        .select({ workspaceId: focusSessions.workspaceId })
        .from(focusSessions)
        .where(eq(focusSessions.id, base.sessionId))
        .limit(1);
      const workspaceId = session?.workspaceId ?? null;
      const { summary, reasoning } = sentence(kind, event, slotKey);
      const patch =
        kind === "merged"
          ? { completeOutput: slotKey }
          : { retireOutput: slotKey };
      const correlationId = randomUUID();
      const proposal = await createPendingProposal({
        userId,
        workspaceId,
        targetType: "focus_session",
        targetId: base.sessionId,
        proposalType: "update",
        data: {
          // The request-shaped envelope every `focus_session/update`
          // approval reads (`data.data` is the patch it replays).
          requestId: randomUUID(),
          source: "system",
          sourceId: userId,
          workspaceId,
          targetType: "focus_session",
          targetId: base.sessionId,
          changeType: "update",
          data: { id: base.sessionId, ...patch },
          reasoning,
          summary,
          correlationId,
          [UNVERIFIED_FACT_KEY]: dedupeKey,
        },
        createdBy: UNVERIFIED_FACT_AUTHOR,
        correlationId,
        sessionId: base.sessionId,
        sessionSource: "explicit",
        notificationDescription: summary,
      });
      outcomes.push({ ...base, result: "proposed", proposalId: proposal.id });
    } catch (err) {
      logger.error(
        { err, sessionId: base.sessionId, slotKey },
        "unverified PR fact: filing the proposal failed"
      );
      outcomes.push({
        ...base,
        result: "failed",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return outcomes;
}
