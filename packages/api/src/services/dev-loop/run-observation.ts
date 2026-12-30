/**
 * What the pod does with an outside fact it acts on: the fact → the consumer
 * that moves the work it is about. Called by the `follow_outside_fact` effect
 * (`observations/record-observation.ts`), in the rule's own job.
 *
 * Today: `dev.pr_merged` → the PR outcome is completed, `dev.pr_closed` → it
 * is withdrawn (`merge-sweeper.ts`). Every other dev-loop type fires
 * automations only (the trigger hop), so a person or an agent decides in
 * stored config what a CI run or a deploy should move — configuration over
 * code.
 *
 * FACT CHECKS: a finished run or a deploy moves no work, but may MEET a
 * session's `session.facts` check, as a merge may: those checks are read again
 * (`recheckFactsOf`). Only for a fact the pod recorded
 * (`isPodRecordedFact`), and outside the posting key's grant: the pod grades
 * its own record, and that key may do nothing but post.
 *
 * TRUST: the rules engine picks which of the two runs. A fact
 * from a source with only a shared secret (`asserted`) is never swept: it waits
 * for a verified copy, and asks the person when none came
 * (`waitThenAskAboutUnverifiedFact`). Keyed and system facts act.
 *
 * GRANT (founder F1): the sweep runs inside the grant of the key that posted
 * the fact, recorded on its outbox row. The request that recorded the fact is
 * gone by the time the job runs, so without it `checkPermissionOrPropose`
 * would see "no grant" (a legacy key) and a key allowed only `event.create`
 * could complete any outcome it names a PR of.
 *
 * THE POD'S OWN ACT (plan d679e92c C11(a)): inside the sweep, the slot that IS
 * the merged PR, on the session the PR body's `Pod session:` line names, is
 * closed by the pod through the done door (`satisfyPullRequestByMerge`), which
 * reads no grant: the fact is checked against the slot's own `ref`. The key
 * keeps `event.create` only, and still cannot complete anything else: every
 * other session or slot goes through the governed door and its grant.
 *
 * A `failed` outcome (a transient error) THROWS once every session was tried,
 * so pg-boss retries the job: the sweep is idempotent (a settled slot is
 * skipped), and no producer replays a fact it already delivered.
 *
 * VISIBLE: every verdict that says something (delivered, withdrawn, waiting
 * on review, DENIED by the grant) is posted to the session's room as the pod,
 * outside the grant, before a failure throws (`sweep-notice.ts`). A key that
 * holds only `event.create` is denied by design (F1); the room line names the
 * grant it lacks (`session.update`) and the by-hand fallback.
 */

import { runForPerson } from "../../access/person-grant.js";
import {
  DEV_LOOP_EVENT_TYPES,
  pullRequestEventSchema,
} from "@synap-core/types";
import { isPodRecordedFact, type KeyGrant } from "@synap/database";
import {
  sweepClosedPullRequest,
  sweepMergedPullRequest,
  type MergeSweepOutcome,
} from "./merge-sweeper.js";
import type { UncheckedWhy } from "../../connectors/github-change.js";
import { waitToAsk } from "../observations/wait-before-asking.js";
import {
  judgeAssertedFact,
  proposeAssertedFact,
  type ProposeAssertedInput,
} from "./propose-asserted-pr.js";
import { postSweepNotices } from "./sweep-notice.js";
import { recheckFactsOf } from "./recheck-criteria.js";

/** A recorded outside fact, as what follows it reads it. */
export interface FollowedFact {
  /** Its type (`dev.pr_merged`). */
  eventType: string;
  /** Its data, the pod's own stamps included. */
  data: Record<string, unknown>;
  /** The person whose key posted it: every session door's owner floor. */
  userId: string;
  /** The agent that posted it, when one did: the governed actor. */
  producerAgentUserId: string | null;
  /** Its event row. */
  eventId: string;
  /** The grant that bounded the posting key; null for a key with none. */
  grant: { scopes: unknown[]; clientId: string | null } | null;
  /** The fact's key, when it has one: the question's idempotency key. */
  factKey?: string | null;
  /** What recording the same fact again as a verified one needs. */
  subjectType?: string | null;
  workspaceId?: string | null;
  occurredAt?: string | null;
}

export type DevLoopRunResult =
  | { status: "swept"; outcomes: MergeSweepOutcome[] }
  /** A run or a deploy: the sessions whose fact checks were read again. */
  | { status: "rechecked"; sessionIds: string[] }
  | { status: "ignored"; eventType: string }
  /** The payload no longer parses (the door validated it; a replay may not). */
  | { status: "invalid"; error: string };

const SWEEPS = {
  [DEV_LOOP_EVENT_TYPES.prMerged]: {
    sweep: sweepMergedPullRequest,
    kind: "merged",
  },
  [DEV_LOOP_EVENT_TYPES.prClosed]: {
    sweep: sweepClosedPullRequest,
    kind: "closed",
  },
} as const;

/** The facts whose truth GitHub can be asked: a change merged, or closed. */
export const CHECKED_FACT_TYPES: string[] = Object.keys(SWEEPS);

const sweepOf = (type: string) =>
  Object.hasOwn(SWEEPS, type) ? SWEEPS[type as keyof typeof SWEEPS] : null;

/** Act on a fact the pod trusts. The engine never hands an unverified one here. */
export async function runDevLoopObservation(
  fact: FollowedFact
): Promise<DevLoopRunResult> {
  const entry = sweepOf(fact.eventType);
  const podRecorded = isPodRecordedFact(fact.data);
  if (podRecorded) {
    const sessionIds = await recheckFactsOf(fact);
    if (sessionIds) return { status: "rechecked", sessionIds };
  }
  if (!entry) return { status: "ignored", eventType: fact.eventType };
  const parsed = pullRequestEventSchema.safeParse(fact.data);
  if (!parsed.success) {
    return {
      status: "invalid",
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }
  const event = parsed.data;
  const outcomes = await runForPerson(
    fact.userId,
    fact.grant as unknown as KeyGrant | null,
    () =>
      entry.sweep({
        userId: fact.userId,
        producerAgentUserId: fact.producerAgentUserId,
        event,
      })
  );
  // Outside the grant: the pod reports what it did; the key writes nothing.
  await postSweepNotices({
    kind: entry.kind,
    event,
    eventId: fact.eventId,
    outcomes,
  });
  const failed = outcomes.filter((o) => o.result === "failed");
  if (failed.length > 0) {
    throw new Error(
      `dev-loop sweep of ${fact.eventType} (event ${fact.eventId}) failed for ${failed
        .map((o) => `${o.sessionId}/${o.slotKey}: ${o.reason ?? "unknown"}`)
        .join("; ")}`
    );
  }
  if (podRecorded) {
    await recheckFactsOf(fact, [...new Set(outcomes.map((o) => o.sessionId))]);
  }
  return { status: "swept", outcomes };
}

/** An unverified fact as the judge reads it; null when its payload no longer parses. */
export function assertedInputOf(
  fact: FollowedFact
): ProposeAssertedInput | null {
  const entry = sweepOf(fact.eventType);
  const parsed = entry ? pullRequestEventSchema.safeParse(fact.data) : null;
  if (parsed && !parsed.success) return null;
  return {
    kind: entry?.kind ?? null,
    userId: fact.userId,
    producerAgentUserId: fact.producerAgentUserId,
    event: parsed?.data ?? null,
    fact: {
      type: fact.eventType,
      data: fact.data,
      eventId: fact.eventId,
      factKey: fact.factKey ?? null,
      subjectType: fact.subjectType ?? null,
      workspaceId: fact.workspaceId ?? null,
      occurredAt: fact.occurredAt ?? null,
    },
  };
}

/** Tell the rooms an unverified fact reached what came of it. */
async function postUnverifiedNotices(
  { kind, event, fact }: ProposeAssertedInput,
  outcomes: readonly MergeSweepOutcome[]
): Promise<void> {
  if (!kind || !event) return;
  await postSweepNotices({
    kind,
    event,
    eventId: fact.eventId,
    outcomes,
    unverified: true,
  });
}

/**
 * A fact from a source the pod does not trust just arrived. When something WOULD
 * have acted on it, a Wait gives a verified copy its time before anyone is asked
 * or told; else its rooms hear what it says, as nothing will be asked.
 */
export async function waitThenAskAboutUnverifiedFact(
  fact: FollowedFact,
  now: Date = new Date()
): Promise<{ waitId: string | null }> {
  const input = assertedInputOf(fact);
  if (!input) return { waitId: null };
  const { wouldAct, holdTarget, outcomes } = await judgeAssertedFact(input);
  if (!wouldAct) {
    await postUnverifiedNotices(input, outcomes);
    return { waitId: null };
  }
  return { waitId: await waitToAsk(fact, holdTarget, now) };
}

/**
 * No verified copy came: ONE proposal for the person when something STILL would
 * act on the fact, and nothing moves (`propose-asserted-pr.ts`).
 */
export async function askAboutUnverifiedFact(
  fact: FollowedFact,
  /** GitHub could not be asked: it joins its repository's one request. */
  unchecked?: UncheckedWhy
): Promise<{
  outcomes: MergeSweepOutcome[];
  proposal: { id: string; created: boolean } | null;
}> {
  const input = assertedInputOf(fact);
  if (!input) return { outcomes: [], proposal: null };
  const asked = await proposeAssertedFact(input, unchecked);
  await postUnverifiedNotices(input, asked.outcomes);
  return asked;
}
