/**
 * "ACCEPT AN UNVERIFIED FACT": THE ONE PROPOSAL a fact from a source that
 * holds only a shared secret files, instead of anything acting on it
 * (connected sources, wave 1 slice 2; decision bc17d17f).
 *
 * The pod RECORDS such a fact (`trust: "asserted"`) and delivers it, but
 * nothing high-stakes runs on it: no hold, Wait, blocker release or sweep reads
 * it as settled. When some reaction WOULD have acted on it, a person is asked
 * ONCE, here, whether to accept it. The proposal is generic (a fact of any
 * family): the words that name a family's fact are the caller's (the title and
 * reasoning it passes in).
 *
 * ON APPROVAL the same fact is recorded again, through the one writer, as the
 * person and at trust `keyed`. It supersedes the asserted claim on its fact
 * key (slice 1), and every reaction then runs in full on the new, verified
 * copy: nothing here acts, nothing is replayed by hand.
 *
 * ONE PENDING PROPOSAL PER TARGET: a source posting a fact per forged time
 * (each its own key) files one question per person and PR (or wait ref), not
 * one per post (`targetKey`).
 *
 * A fact with no time in its key (a snapshot has no key, a CI run's key carries
 * a sha) is about the hold or Wait it would settle: its type and that ref.
 *
 * NEVER AT ONCE: a verified copy of most facts arrives by itself, so a Wait
 * stands in front of this door (`wait-before-asking.ts`), and it files only for
 * a fact no verified copy settled by then.
 *
 * ONE PROPOSAL PER FACT: keyed on the fact's key (its event id when it has
 * none) and the person, whatever the proposal's status (a declined one is not
 * asked again), filed under a transaction advisory lock on that key, so two
 * deliveries that race file one. When a verified copy settles the fact first,
 * the pending proposal is withdrawn (`retireAcceptFactProposals`): no stale
 * question.
 */

import {
  and,
  db,
  drizzleSql,
  endedByNoPersonSet,
  eq,
  gte,
  ne,
  ProposalStatus,
  proposals,
  transitionProposal,
  type SQL,
} from "@synap/database";
import { DAY_MS } from "@synap-core/types/time";
import { createLogger } from "@synap-core/core";
import { randomUUID } from "node:crypto";
import { discardProposalSourceBlob } from "../../utils/store-entity-source-blob.js";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";
import {
  createPendingProposal,
  notifyProposalCreated,
  type CreatePendingProposalInput,
} from "../../utils/permission-check.js";

const logger = createLogger({ module: "accept-unverified-fact" });

/** The proposal's own type and target: the declared door `observation/observation.accept`. */
export const ACCEPT_FACT_PROPOSAL_TYPE = "observation.accept";
export const ACCEPT_FACT_TARGET_TYPE = "observation";

/** Where the dedupe key rides, at the top of the stored proposal data. */
export const ACCEPT_FACT_KEY = "unverifiedFact";

/** Where the target the fact is about rides (a PR or a wait ref), top of the stored data. */
export const ACCEPT_TARGET_KEY = "unverifiedTarget";

/** The pod's own author marker on a proposal it files for a person. */
export const ACCEPT_FACT_AUTHOR = "system:unverified-fact" as const;

/** How far back a proposal of the same fact is looked for. */
export const DEDUPE_WINDOW_DAYS = 90;

/**
 * Does the pod act on a fact of this trust? An allow-list (`keyed`, `system`,
 * or none stamped: a fact recorded before the stamp existed), so a level it
 * does not know acts on nothing: it fails CLOSED.
 */
export function actsOnTrust(trust: string | null | undefined): boolean {
  return trust == null || trust === "keyed" || trust === "system";
}

/** The fact to record again on approval, as the producer posted it. */
export interface AcceptableFact {
  type: string;
  subjectRef: string;
  subjectType: string;
  /** The producer's data, with the pod's own stamps (`trust`...) left out. */
  data: Record<string, unknown>;
  /** ISO time the fact says it happened, when it said. */
  occurredAt: string | null;
  workspaceId: string | null;
}

export interface FileAcceptFactInput {
  /** The person whose fact it is (the owner floor holds read). */
  userId: string;
  /** The asserted fact's event row: the proposal's target. */
  eventId: string;
  /** The fact's key, when it has one (`observationFactKey`). */
  factKey: string | null;
  fact: AcceptableFact;
  /**
   * The hold or Wait ref the fact would settle (`holdDevFactOf`), when it has
   * one: a fact with no time in its key (a snapshot, a CI run) is about it.
   */
  holdTarget?: string | null;
  /** What the person reads: one sentence, and why it is asked. */
  title: string;
  reasoning: string;
}

/**
 * What a fact is ABOUT: its key without the time it says it happened
 * (`dev.pr_merged:org/repo#7@<time>` is about `dev.pr_merged:org/repo#7`).
 * A person has at most ONE pending accept proposal per target, so a source
 * posting a fact per forged time files one question, not one per post. Null
 * when the key carries no time (it already names the fact exactly).
 */
export function acceptFactTarget(factKey: string | null): string | null {
  if (!factKey) return null;
  const target = factKey.replace(/@\d{4}-\d\d-\d\dT[\d:.]+Z$/, "");
  return target === factKey ? null : target;
}

/** The dedupe key of a fact: its key, else the one event. */
export const acceptFactDedupeKey = (
  factKey: string | null,
  eventId: string
): string => factKey ?? `event:${eventId}`;

/** What a person is asked about once: the fact's target, its hold, or the fact. */
export const acceptFactAbout = (input: {
  factKey: string | null;
  eventId: string;
  type: string;
  holdTarget?: string | null;
}): { targetKey: string | null; about: string } => {
  const targetKey =
    acceptFactTarget(input.factKey) ??
    (input.holdTarget ? `${input.type}|${input.holdTarget}` : null);
  return {
    targetKey,
    about: targetKey ?? acceptFactDedupeKey(input.factKey, input.eventId),
  };
};

/**
 * One at a time per person and thing asked about, for the rest of `tx`: the
 * second waits here, then finds the first one's row. (`hashtext` is the house
 * form: 32-bit, and a collision only makes two unrelated facts take turns.)
 */
export async function lockAcceptFact(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: string,
  about: string
): Promise<void> {
  await tx.execute(
    drizzleSql`SELECT pg_advisory_xact_lock(hashtext(${`accept-fact|${userId}|${about}`}))`
  );
}

/** The stamps the pod writes on a recorded fact: never part of what is re-recorded. */
const POD_STAMPS = [
  "trust",
  "ingestedAt",
  "subjectRef",
  "workspaceId",
] as const;

/** A recorded fact's data as the producer posted it (the pod's stamps removed). */
export function producerDataOf(
  data: Record<string, unknown>
): Record<string, unknown> {
  const out = { ...data };
  for (const k of POD_STAMPS) delete out[k];
  return out;
}

/**
 * Files the ONE accept proposal of a fact; returns the proposal (the existing
 * one when the fact was already asked about) and whether this call made it.
 */
export async function proposeAcceptFact(
  input: FileAcceptFactInput
): Promise<{ proposalId: string; created: boolean }> {
  const dedupeKey = acceptFactDedupeKey(input.factKey, input.eventId);
  const { targetKey, about } = acceptFactAbout({
    factKey: input.factKey,
    eventId: input.eventId,
    type: input.fact.type,
    holdTarget: input.holdTarget,
  });
  const filing: CreatePendingProposalInput = {
    userId: input.userId,
    workspaceId: input.fact.workspaceId,
    targetType: ACCEPT_FACT_TARGET_TYPE,
    targetId: input.eventId,
    proposalType: ACCEPT_FACT_PROPOSAL_TYPE,
    data: {
      // The request-shaped envelope every proposal reader takes.
      requestId: randomUUID(),
      source: "system",
      sourceId: input.userId,
      workspaceId: input.fact.workspaceId,
      targetType: ACCEPT_FACT_TARGET_TYPE,
      targetId: input.eventId,
      changeType: "accept",
      reasoning: input.reasoning,
      summary: input.title,
      [ACCEPT_FACT_KEY]: dedupeKey,
      ...(targetKey ? { [ACCEPT_TARGET_KEY]: targetKey } : {}),
      observation: input.fact,
    },
    createdBy: ACCEPT_FACT_AUTHOR,
    notificationDescription: input.title,
  };
  const outcome = await db.transaction(async (tx) => {
    await lockAcceptFact(tx, input.userId, about);
    const [existing] = await tx
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, ACCEPT_FACT_TARGET_TYPE),
          eq(proposals.subjectUserId, input.userId),
          drizzleSql`${proposals.data}->>${ACCEPT_FACT_KEY} = ${dedupeKey}`,
          gte(
            proposals.createdAt,
            new Date(Date.now() - DEDUPE_WINDOW_DAYS * DAY_MS)
          )
        )
      )
      .limit(1);
    if (existing) return { proposalId: existing.id, created: false as const };
    if (targetKey) {
      // Another claim about the SAME target still waiting for the person: that
      // one question stands (a forged time makes a new fact key, never a new
      // question). Pending only: once it is answered, a new claim asks again.
      const [open] = await tx
        .select({ id: proposals.id })
        .from(proposals)
        .where(
          and(
            eq(proposals.targetType, ACCEPT_FACT_TARGET_TYPE),
            eq(proposals.subjectUserId, input.userId),
            eq(proposals.status, ProposalStatus.PENDING),
            drizzleSql`${proposals.data}->>${ACCEPT_TARGET_KEY} = ${targetKey}`
          )
        )
        .limit(1);
      if (open) return { proposalId: open.id, created: false as const };
    }
    const proposal = await createPendingProposal(filing, tx);
    return { proposalId: proposal.id, proposal, created: true as const };
  });
  if (outcome.created) {
    // After the commit, as `createPendingProposal` asks of a caller that
    // files inside a transaction. Never costs the filing.
    await notifyProposalCreated(outcome.proposal, filing).catch((err) =>
      logger.warn({ err }, "accept fact: the notification failed (non-fatal)")
    );
  }
  return { proposalId: outcome.proposalId, created: outcome.created };
}

/** The fact a stored accept proposal asks about, or null when the row has none. */
export function acceptableFactOf(stored: unknown): AcceptableFact | null {
  const top =
    stored && typeof stored === "object"
      ? (stored as Record<string, unknown>)
      : null;
  const o = top?.observation;
  if (!o || typeof o !== "object") return null;
  const f = o as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const type = str(f.type);
  const subjectRef = str(f.subjectRef);
  const subjectType = str(f.subjectType);
  if (!type || !subjectRef || !subjectType) return null;
  const data =
    f.data && typeof f.data === "object" && !Array.isArray(f.data)
      ? (f.data as Record<string, unknown>)
      : {};
  return {
    type,
    subjectRef,
    subjectType,
    data,
    occurredAt: str(f.occurredAt),
    workspaceId: str(f.workspaceId),
  };
}

/** Why the pod ends a request of this type by itself. */
type AcceptEnd =
  | { reason: "record_landed" | "request_changed" }
  | { reason: "superseded"; supersededBy: string };

/**
 * THE ONE WAY the pod ends pending accept requests by itself (`withdrawn`,
 * naming no person): what a request staged is reclaimed with it, and its bell
 * rows leave. On its own statement, never in a caller's transaction: the bytes
 * go only once the end is committed. Returns the ids it ended.
 */
export async function withdrawAcceptRequests(input: {
  userId: string;
  /** Which of this person's pending accept requests. */
  where: SQL | undefined;
  ended: AcceptEnd;
}): Promise<string[]> {
  const ended = await transitionProposal(db, {
    to: ProposalStatus.WITHDRAWN,
    from: [ProposalStatus.PENDING],
    ended: input.ended,
    set: { ...endedByNoPersonSet(), updatedAt: new Date() },
    where: and(
      eq(proposals.targetType, ACCEPT_FACT_TARGET_TYPE),
      eq(proposals.subjectUserId, input.userId),
      input.where
    ),
  }).returning({ id: proposals.id, data: proposals.data });
  for (const row of ended) {
    await discardProposalSourceBlob({
      database: db,
      userId: input.userId,
      proposalData: row.data,
    });
  }
  const ids = ended.map((r) => r.id);
  markProposalNotificationsActioned(ids);
  return ids;
}

/**
 * A fact is settled: the pending requests about it alone (this person's, this
 * key or what it is about) end, by default because the record they asked for
 * now exists. `exceptProposalId`: the one being approved right now.
 * Returns the ids it ended. Never throws: it must not cost the fact.
 */
export async function retireAcceptFactProposals(input: {
  userId: string;
  factKey: string;
  exceptProposalId?: string;
  /** Default `record_landed`; `request_changed`: it is not asked any more. */
  why?: "record_landed" | "request_changed";
}): Promise<string[]> {
  try {
    return await withdrawAcceptRequests({
      userId: input.userId,
      ended: { reason: input.why ?? "record_landed" },
      where: and(
        // Or the same thing with another time, which an unverified claim may
        // have made up: the verified copy answers it too.
        drizzleSql`(${proposals.data}->>${ACCEPT_FACT_KEY} = ${input.factKey} or ${proposals.data}->>${ACCEPT_TARGET_KEY} = ${acceptFactTarget(input.factKey)}::text)`,
        input.exceptProposalId
          ? ne(proposals.id, input.exceptProposalId)
          : undefined
      ),
    });
  } catch (err) {
    logger.warn(
      { err, factKey: input.factKey },
      "accept fact: ending the pending proposals of a settled fact failed (non-fatal)"
    );
    return [];
  }
}
