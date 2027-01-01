/**
 * The needs-you kinds that belong to a PERSON, not to one session: their
 * proposal clusters, notifications, access requests, space invites,
 * convertible goals and unfinished captures. One (person, family) is
 * recomputed whole, through THE needs-you read itself with only the parts the
 * family needs (`readNeedsYouForStore`), so it cannot drift from what the
 * badge reads.
 *
 * A failed read throws (the job retries): an empty answer would settle rows.
 */
import {
  and,
  db,
  eq,
  getDb,
  inArray,
  isNull,
  needsYouItems,
} from "@synap/database";
import type { AttentionHalf, SignalsCtx } from "../../../routers/signals.js";
import type { SignalKind } from "../needs-you-union.js";
import { diffReadRows, type ComputedAttentionRow } from "./diff.js";
import { PERSON_FAMILIES, type PersonFamily } from "./kinds.js";
import { applyAttentionDiff, placeSignals } from "./rows.js";

/** The parts of the read each family's rows are made from. */
const READS: Record<PersonFamily, readonly AttentionHalf[]> = {
  proposal: ["proposals"],
  // A draft's ask stands for its session's pointer notification.
  notification: ["notifications", "drafts"],
  access: [
    "issuers",
    "app-requests",
    "key-requests",
    "broken-connections",
    "landed-needs",
  ],
  invite: ["invites"],
  convertible: ["convertible-goals"],
  // A session that owes a slot or awaits review is drawn as that row.
  capture: ["captures", "owed", "review"],
};

export interface PersonRead {
  rows: ComputedAttentionRow[];
  /** Kinds whose read stopped at a ceiling: a row it lacks may still wait. */
  capped: ReadonlySet<SignalKind>;
  /** The badge's own number from this read. */
  badge: number;
}

/**
 * What the needs-you read says this person has waiting NOW, as rows: the
 * person themself at the full floor. `only` = the parts to read; absent = all.
 */
export async function readPersonRows(
  userId: string,
  only?: readonly AttentionHalf[]
): Promise<PersonRead> {
  // Lazy: a service does not put a router in its import graph.
  const { readNeedsYouForStore } = await import("../../../routers/signals.js");
  const ctx = {
    db: await getDb(),
    authenticated: true,
    userId,
    // A person, never an agent (`rosterReadFor`).
    agentUserId: undefined,
    workspaceId: null,
    user: null,
    session: null,
  };
  const read = await readNeedsYouForStore(ctx as unknown as SignalsCtx, only);
  return {
    rows: await placeSignals(userId, read.signals, read.spaces),
    capped: new Set(read.capped),
    badge: read.badge,
  };
}

/** Bring one person's open rows of one family to what the reads say. */
export async function projectPerson(
  userId: string,
  family: PersonFamily,
  factId: string | null
): Promise<void> {
  const kind = PERSON_FAMILIES[family];
  const read = await readPersonRows(userId, READS[family]);
  const open = await db
    .select()
    .from(needsYouItems)
    .where(
      and(
        eq(needsYouItems.userId, userId),
        eq(needsYouItems.kind, kind),
        isNull(needsYouItems.settledAt)
      )
    );
  const rows = read.rows.filter((r) => r.kind === kind);
  await applyAttentionDiff(diffReadRows(open, rows, read.capped), factId);
}

/**
 * The people a fact may move: the one it names, and everyone who holds an open
 * row of the family (a decided proposal or access request leaves every
 * reviewer). Someone NEWLY owed who is neither waits for the 5-minute tick.
 */
export async function peopleOfFact(
  family: PersonFamily,
  userId: string | null | undefined
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: needsYouItems.userId })
    .from(needsYouItems)
    .where(
      and(
        inArray(needsYouItems.kind, [PERSON_FAMILIES[family]]),
        isNull(needsYouItems.settledAt)
      )
    );
  return [
    ...new Set([...(userId ? [userId] : []), ...rows.map((r) => r.userId)]),
  ];
}
