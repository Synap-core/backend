/**
 * ONE REQUEST FOR MANY UNVERIFIED FACTS: facts of one place the pod cannot
 * check (a repository its owner's connection does not reach) join one pending
 * `observation.accept` request instead of filing one each. No new type: the
 * facts are its `data.items`, reviewed as any item pack's
 * (`@synap-core/types/proposals/item-pack`): `proposals.rejectItem` leaves one
 * out, approving records the others (`executors/observation-accept.ts`).
 *
 * WHAT IS APPROVED IS WHAT WAS SEEN. A fact that joins later is a claim the
 * person has not read, so a join is a REVISION of the request: an approval that
 * names an older one, or none, is refused (`assertRevisedProposalBound`).
 * Joining takes the lock an approval holds, so it never lands inside one.
 *
 * A request that asked about one of them alone (filed before the lists) is
 * replaced by the list it joins, unless a person already touched it.
 *
 * It ends by itself: a fact that is settled leaves the list
 * ({@link dropListedFact}), and the last one ends the request.
 */
import {
  and,
  db,
  desc,
  drizzleSql,
  endedByNoPersonSet,
  eq,
  gte,
  NOT_TOUCHED_BY_A_PERSON,
  or,
  ProposalStatus,
  proposals,
  transitionProposal,
} from "@synap/database";
import { DAY_MS } from "@synap-core/types/time";
import { createLogger } from "@synap-core/core";
import { randomUUID } from "node:crypto";
import {
  createPendingProposal,
  notifyProposalCreated,
  type CreatePendingProposalInput,
} from "../../utils/permission-check.js";
import { takeProposalApplyLock } from "../proposals/item-pack.js";
import {
  ACCEPT_FACT_AUTHOR,
  ACCEPT_FACT_KEY,
  ACCEPT_FACT_PROPOSAL_TYPE,
  ACCEPT_FACT_TARGET_TYPE,
  ACCEPT_TARGET_KEY,
  acceptableFactOf,
  acceptFactAbout,
  acceptFactDedupeKey,
  acceptFactTarget,
  DEDUPE_WINDOW_DAYS,
  lockAcceptFact,
  type AcceptableFact,
  type FileAcceptFactInput,
} from "./accept-unverified-fact.js";

const logger = createLogger({ module: "accept-fact-list" });

/** One request holds at most this many; the rest wait and join as others leave. */
export const LISTED_FACTS_MAX = 50;

/** One fact in the list. */
export interface ListedFact {
  /** What it is about: unique in the list, and the `rejectItem` key. */
  ref: string;
  /** The fact's own dedupe key. */
  key: string;
  /** What the person reads: "owner/name#7 merged". */
  name: string;
  observation: AcceptableFact;
}

/** The facts a stored request lists; null when it asks about one fact only. */
export function listedFactsOf(stored: unknown): ListedFact[] | null {
  const items = (stored as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  return items.flatMap((raw) => {
    const i = raw as Partial<ListedFact> | null;
    const observation = acceptableFactOf(i);
    return i && observation && typeof i.ref === "string" && i.ref
      ? [
          {
            ref: i.ref,
            key: typeof i.key === "string" ? i.key : i.ref,
            name: typeof i.name === "string" ? i.name : i.ref,
            observation,
          },
        ]
      : [];
  });
}

/**
 * A list as its row holds it NOW, for its approval to compare with what the
 * person was shown: read inside the approval's lock, once it may decide it.
 */
export async function readFactListNow(proposalId: string): Promise<{
  status: string;
  data: unknown;
  facts: ListedFact[];
  /** Grows by one with every fact that joins. */
  revisions: number;
} | null> {
  const [row] = await db
    .select({
      status: proposals.status,
      data: proposals.data,
      revisionHistory: proposals.revisionHistory,
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  return row
    ? {
        status: row.status,
        data: row.data,
        facts: listedFactsOf(row.data) ?? [],
        revisions: row.revisionHistory?.length ?? 0,
      }
    : null;
}

const reasoningOf = (intro: string, items: readonly ListedFact[]): string =>
  `${intro}\n\n${items.map((i) => `- ${i.name}`).join("\n")}`;

/** The requests of this person that ask about a fact, or about the same thing. */
const asksAbout = (userId: string, key: string, about: string) =>
  and(
    eq(proposals.targetType, ACCEPT_FACT_TARGET_TYPE),
    eq(proposals.subjectUserId, userId),
    gte(
      proposals.createdAt,
      new Date(Date.now() - DEDUPE_WINDOW_DAYS * DAY_MS)
    ),
    or(
      drizzleSql`${proposals.data}->>${ACCEPT_FACT_KEY} = ${key}`,
      drizzleSql`${proposals.data}->>${ACCEPT_TARGET_KEY} = ${about}`,
      drizzleSql`${proposals.data}->'items' @> ${JSON.stringify([{ key }])}::jsonb`,
      drizzleSql`${proposals.data}->'items' @> ${JSON.stringify([{ ref: about }])}::jsonb`
    )
  );

/**
 * Where the person stands on a fact: `open` (a request about the same thing
 * waits for them), `answered` (they decided this very fact), or null.
 */
export async function acceptFactStanding(input: {
  userId: string;
  eventId: string;
  factKey: string | null;
  type: string;
}): Promise<{ state: "open" | "answered"; proposalId: string } | null> {
  const key = acceptFactDedupeKey(input.factKey, input.eventId);
  const { about } = acceptFactAbout(input);
  const rows = await db
    .select({
      id: proposals.id,
      status: proposals.status,
      data: proposals.data,
    })
    .from(proposals)
    .where(asksAbout(input.userId, key, about))
    .orderBy(desc(proposals.createdAt));
  const open = rows.find((r) => r.status === ProposalStatus.PENDING);
  if (open) return { state: "open", proposalId: open.id };
  // Another claim about the same thing asks again; the same one does not.
  // A withdrawn request was never answered.
  const answered = rows.find(
    (r) =>
      r.status !== ProposalStatus.WITHDRAWN &&
      ((r.data as Record<string, unknown> | null)?.[ACCEPT_FACT_KEY] === key ||
        listedFactsOf(r.data)?.some((i) => i.key === key))
  );
  return answered ? { state: "answered", proposalId: answered.id } : null;
}

export interface ListAcceptFactInput extends Omit<
  FileAcceptFactInput,
  "reasoning"
> {
  /** The one place these facts share: one pending request per person and place. */
  place: string;
  /** The fact as the list names it. */
  name: string;
  /** What the person reads above the list. */
  intro: string;
}

/**
 * Put a fact on its place's one pending request, filing it when none is open.
 * A request about this one fact is replaced by the list.
 */
export async function listAcceptFact(
  input: ListAcceptFactInput
): Promise<{ proposalId: string; created: boolean }> {
  const { userId, fact, intro, title } = input;
  const key = acceptFactDedupeKey(input.factKey, input.eventId);
  const { about } = acceptFactAbout({
    factKey: input.factKey,
    eventId: input.eventId,
    type: fact.type,
  });
  const placeKey = `list|${input.place}`;
  const item: ListedFact = {
    ref: about,
    key,
    name: input.name,
    observation: fact,
  };

  const outcome = await db.transaction(async (tx) => {
    await lockAcceptFact(tx, userId, placeKey);
    const alone = and(
      asksAbout(userId, key, about),
      eq(proposals.status, ProposalStatus.PENDING),
      drizzleSql`jsonb_typeof(${proposals.data}->'items') IS DISTINCT FROM 'array'`
    );
    const [touched] = await tx
      .select({ id: proposals.id })
      .from(proposals)
      .where(and(alone, drizzleSql`NOT (${NOT_TOUCHED_BY_A_PERSON})`))
      .limit(1);
    if (touched) return { proposalId: touched.id };
    /** The list holds it now: the request about it alone ends, naming the list. */
    const replaceAlone = async (listId: string) => {
      await transitionProposal(tx, {
        to: ProposalStatus.WITHDRAWN,
        from: [ProposalStatus.PENDING],
        ended: { reason: "superseded", supersededBy: listId },
        set: { ...endedByNoPersonSet(), updatedAt: new Date() },
        where: alone,
      });
    };
    const [open] = await tx
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, ACCEPT_FACT_TARGET_TYPE),
          eq(proposals.subjectUserId, userId),
          eq(proposals.status, ProposalStatus.PENDING),
          drizzleSql`${proposals.data}->>${ACCEPT_TARGET_KEY} = ${placeKey}`
        )
      )
      .limit(1);
    if (open) {
      // The approval's own lock, then the row as it is now.
      await takeProposalApplyLock(tx, open.id);
      const [row] = await tx
        .select({ status: proposals.status, data: proposals.data })
        .from(proposals)
        .where(eq(proposals.id, open.id))
        .for("update");
      if (row?.status === ProposalStatus.PENDING) {
        const listed = listedFactsOf(row.data) ?? [];
        const joins =
          !listed.some((i) => i.ref === about) &&
          listed.length < LISTED_FACTS_MAX;
        const items = joins ? [...listed, item] : listed;
        const patch = { summary: title, intro, items };
        const before = row.data as Record<string, unknown>;
        if (joins || before.summary !== title || before.intro !== intro) {
          await tx
            .update(proposals)
            .set({
              data: drizzleSql`${proposals.data} || ${JSON.stringify({
                ...patch,
                reasoning: reasoningOf(intro, items),
              })}::jsonb`,
              ...(joins
                ? {
                    revisionHistory: drizzleSql`coalesce(${proposals.revisionHistory}, '[]'::jsonb) || ${JSON.stringify(
                      [
                        {
                          at: new Date().toISOString(),
                          by: null,
                          before: { listed: listed.length },
                          patch: { listed: items.length, joined: item.name },
                        },
                      ]
                    )}::jsonb`,
                  }
                : {}),
              updatedAt: new Date(),
            })
            .where(eq(proposals.id, open.id));
        }
        if (items.some((i) => i.ref === about)) await replaceAlone(open.id);
        return { proposalId: open.id };
      }
    }
    const filing: CreatePendingProposalInput = {
      userId,
      workspaceId: fact.workspaceId,
      targetType: ACCEPT_FACT_TARGET_TYPE,
      targetId: input.eventId,
      proposalType: ACCEPT_FACT_PROPOSAL_TYPE,
      data: {
        requestId: randomUUID(),
        source: "system",
        sourceId: userId,
        workspaceId: fact.workspaceId,
        targetType: ACCEPT_FACT_TARGET_TYPE,
        targetId: input.eventId,
        changeType: "accept",
        summary: title,
        reasoning: reasoningOf(intro, [item]),
        intro,
        [ACCEPT_TARGET_KEY]: placeKey,
        items: [item],
      },
      createdBy: ACCEPT_FACT_AUTHOR,
      notificationDescription: title,
    };
    const proposal = await createPendingProposal(filing, tx);
    await replaceAlone(proposal.id);
    return { proposalId: proposal.id, filed: { proposal, filing } };
  });
  if ("filed" in outcome && outcome.filed) {
    await notifyProposalCreated(
      outcome.filed.proposal,
      outcome.filed.filing
    ).catch((err) =>
      logger.warn({ err }, "accept list: the notification failed (non-fatal)")
    );
    return { proposalId: outcome.proposalId, created: true };
  }
  return { proposalId: outcome.proposalId, created: false };
}

/**
 * A listed fact is settled (a verified copy, GitHub's word, nothing waits on it
 * any more): it leaves its request, and a request with none left ends.
 * `exceptProposalId`: the one being approved right now, which holds its own
 * lock. Never throws: it must not cost the fact.
 */
export async function dropListedFact(input: {
  userId: string;
  factKey: string;
  /** `record_landed`: the fact is verified; `request_changed`: it is not asked any more. */
  why: "record_landed" | "request_changed";
  exceptProposalId?: string;
}): Promise<void> {
  const { userId, factKey } = input;
  const about = acceptFactTarget(factKey) ?? factKey;
  try {
    const rows = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          asksAbout(userId, factKey, about),
          eq(proposals.status, ProposalStatus.PENDING),
          drizzleSql`jsonb_typeof(${proposals.data}->'items') = 'array'`
        )
      );
    for (const { id } of rows) {
      if (id === input.exceptProposalId) continue;
      await db.transaction(async (tx) => {
        await takeProposalApplyLock(tx, id);
        const [row] = await tx
          .select({ status: proposals.status, data: proposals.data })
          .from(proposals)
          .where(eq(proposals.id, id))
          .for("update");
        if (row?.status !== ProposalStatus.PENDING) return;
        const left = (listedFactsOf(row.data) ?? []).filter(
          (i) => i.key !== factKey && i.ref !== about
        );
        if (left.length === 0) {
          await transitionProposal(tx, {
            to: ProposalStatus.WITHDRAWN,
            from: [ProposalStatus.PENDING],
            ended: { reason: input.why },
            set: { ...endedByNoPersonSet(), updatedAt: new Date() },
            where: eq(proposals.id, id),
          });
          return;
        }
        const intro = String((row.data as { intro?: unknown }).intro ?? "");
        await tx
          .update(proposals)
          .set({
            data: drizzleSql`${proposals.data} || ${JSON.stringify({
              items: left,
              reasoning: reasoningOf(intro, left),
            })}::jsonb`,
            updatedAt: new Date(),
          })
          .where(eq(proposals.id, id));
      });
    }
  } catch (err) {
    logger.warn(
      { err, factKey },
      "accept list: a settled fact was not taken off its request (non-fatal)"
    );
  }
}
