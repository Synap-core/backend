/**
 * One row per observed FACT (0372, pipeline-health W1) — the dedupe the
 * observation door (`recordObservation`, api services/observations) needs
 * and the `events` hypertable cannot carry as a unique index.
 *
 *   claim (before the event is written) → settle (the event's id).
 *
 * The observation door claims and settles IN the transaction that owes the
 * fact (plan c9b5b7ac D5a), so a failed write rolls its claim back and a
 * retry may record it.
 *
 * A claim with no event that is older than the lease belongs to a writer that
 * died between the claim and the write; the next claimer takes it over, so a
 * crash never loses the fact for good.
 */
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import {
  observationKeyCopies,
  observationKeys,
} from "../schema/inbound-deliveries.js";

type Db = PostgresJsDatabase<typeof schema>;
/** A transaction of `Db`: the claim and the settle may run inside one. */
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** How long a claim with no event yet is honoured before it is taken over. */
export const OBSERVATION_KEY_LEASE_SECONDS = 120;

/**
 * How far the pod trusts a claim on a fact, weakest first. Derived in the pod
 * from how the fact arrived, never read from a payload:
 *  - `asserted`: neither a grant nor an acting agent (a human-owned
 *    automation's `record_observation` step);
 *  - `keyed`: a request grant, or an acting agent (every key-door write);
 *  - `system`: the pod's own fact (`dev.deployed`).
 */
export const OBSERVATION_TRUSTS = ["asserted", "keyed", "system"] as const;
export type ObservationTrust = (typeof OBSERVATION_TRUSTS)[number];

/**
 * The trust levels a reader ACTS on, as an allow-list (a level this code does
 * not know acts on nothing: it fails CLOSED). A row with no stamp (recorded
 * before the stamp existed) is `keyed`, as it always was.
 */
const ACTING_TRUSTS = ["keyed", "system"] as const;

/** The class of a trust: does the pod act on it (`acting`), or not (`asserted`)? */
export function observationTrustClass(
  trust: string | null | undefined
): "acting" | "asserted" {
  return trust == null || (ACTING_TRUSTS as readonly string[]).includes(trust)
    ? "acting"
    : "asserted";
}

/** SQL: the event rows (`data` the row's JSON) a reader may act on. */
export function actingTrustWhere(data: SQL | AnyColumn): SQL {
  return sql`coalesce(${data}->>'trust', 'keyed') in (${sql.join(
    ACTING_TRUSTS.map((t) => sql`${t}`),
    sql`, `
  )})`;
}

/**
 * The stamp of a fact posted by a PRODUCER key: one whose whole grant is to
 * post events (the devbox's, the CI's). Such a key can work no session, so
 * what it posts is not something the session's agent said. `keyed` does not
 * tell the two apart: any agent's key that may write may post a `ci.finished`.
 * The pod's own reading of the request's grant, never the payload's.
 */
export const PRODUCER_KEY_STAMP = "producerKey";

const POST_EVENTS_ONLY = /^event\.(?:[a-z0-9_*-]+\.)?create$/;

/** Is this grant only to post events? A key with no grant is not a producer's. */
export function isProducerGrant(
  grant:
    | { scopes: ReadonlyArray<{ permissions: readonly string[] }> }
    | null
    | undefined
): boolean {
  const permissions = grant?.scopes.flatMap((s) => [...s.permissions]) ?? [];
  return (
    permissions.length > 0 && permissions.every((p) => POST_EVENTS_ONLY.test(p))
  );
}

/** Did the pod record this fact itself, or hear it from a producer's key? */
export function isPodRecordedFact(
  data: Readonly<Record<string, unknown>> | null | undefined
): boolean {
  return (
    data?.trust === "system" ||
    (data?.trust === "keyed" && data[PRODUCER_KEY_STAMP] === true)
  );
}

/** SQL: {@link isPodRecordedFact} over the event rows (`data` the row's JSON). */
export function podRecordedWhere(data: SQL | AnyColumn): SQL {
  return sql`(${data}->>'trust' = 'system' or (${data}->>'trust' = 'keyed' and ${data}->>${PRODUCER_KEY_STAMP}::text = 'true'))`;
}

/** A trust's rank; a value the pod does not know ranks below `asserted`. */
export function observationTrustRank(trust: string): number {
  return OBSERVATION_TRUSTS.indexOf(trust as ObservationTrust) + 1;
}

/** Who a claim is made as: the person whose key (or pod) wrote, and its agent. */
export interface ObservationPrincipal {
  userId: string;
  agentUserId?: string | null;
}

export interface ObservationClaimant {
  trust: ObservationTrust;
  principal: ObservationPrincipal;
}

/** The claim a key holds, as the later copy reads it. */
export interface ObservationKeyHolder {
  trust: string;
  /** NULL: a claim older than 0555, whose principal is unknown. */
  principalUserId: string | null;
  principalAgentUserId: string | null;
  /** When the key was claimed (the recorded event was written then). */
  claimedAt: Date;
}

export type ObservationKeyClaim =
  | { owned: true }
  /**
   * Already recorded (`eventId`), or being recorded right now (`null`). With a
   * `claimant` named: `holder` is who holds it, and `supersedable` says the
   * claimant outranks it (strictly) and the claim is recorded, so the
   * claimant may replace it (`supersedeObservationKey`). The row is LOCKED
   * for the rest of the transaction, so nothing else changes it meanwhile.
   */
  | {
      owned: false;
      eventId: string | null;
      holder?: ObservationKeyHolder;
      supersedable?: boolean;
    };

/** A stored trust's rank as SQL, for a compare-and-set in one statement. */
const rankSql = (col: unknown) =>
  sql`(CASE ${col} WHEN 'asserted' THEN 1 WHEN 'keyed' THEN 2 WHEN 'system' THEN 3 ELSE 0 END)`;

export async function claimObservationKey(
  db: Db | Tx,
  key: string,
  claimant?: ObservationClaimant
): Promise<ObservationKeyClaim> {
  const claim = {
    trust: claimant?.trust ?? "keyed",
    principalUserId: claimant?.principal.userId ?? null,
    principalAgentUserId: claimant?.principal.agentUserId ?? null,
  };
  const [row] = await db
    .insert(observationKeys)
    .values({ key, ...claim })
    .onConflictDoUpdate({
      target: observationKeys.key,
      // A takeover of a dead claim is the taker's claim.
      set: { claimedAt: sql`now()`, ...claim },
      setWhere: and(
        isNull(observationKeys.eventId),
        sql`${observationKeys.claimedAt} < now() - make_interval(secs => ${OBSERVATION_KEY_LEASE_SECONDS})`
      ),
    })
    .returning({ key: observationKeys.key });
  if (row) return { owned: true };
  const [held] = await db
    .select({
      eventId: observationKeys.eventId,
      trust: observationKeys.trust,
      principalUserId: observationKeys.principalUserId,
      principalAgentUserId: observationKeys.principalAgentUserId,
      claimedAt: observationKeys.claimedAt,
    })
    .from(observationKeys)
    .where(eq(observationKeys.key, key))
    .limit(1)
    .for("update");
  const eventId = held?.eventId ?? null;
  if (!claimant || !held) return { owned: false, eventId };
  return {
    owned: false,
    eventId,
    holder: {
      trust: held.trust,
      principalUserId: held.principalUserId,
      principalAgentUserId: held.principalAgentUserId,
      claimedAt: held.claimedAt,
    },
    supersedable:
      eventId !== null &&
      observationTrustRank(claimant.trust) > observationTrustRank(held.trust),
  };
}

/**
 * A stronger copy takes the key: the key now names ITS event and principal.
 * A compare-and-set on the trust, so only a strictly stronger claim on a
 * recorded fact replaces one; `false` = it did not (nothing changed).
 */
export async function supersedeObservationKey(
  db: Db | Tx,
  key: string,
  eventId: string,
  claimant: ObservationClaimant,
  /**
   * The claimant is a PRODUCER's key and the held claim is not
   * ({@link PRODUCER_KEY_STAMP}): it also replaces a claim of equal trust.
   */
  overUnstamped = false
): Promise<boolean> {
  const rows = await db
    .update(observationKeys)
    .set({
      eventId,
      trust: claimant.trust,
      principalUserId: claimant.principal.userId,
      principalAgentUserId: claimant.principal.agentUserId ?? null,
      claimedAt: sql`now()`,
    })
    .where(
      and(
        eq(observationKeys.key, key),
        sql`${observationKeys.eventId} IS NOT NULL`,
        overUnstamped
          ? sql`${rankSql(observationKeys.trust)} <= ${observationTrustRank(claimant.trust)}`
          : sql`${rankSql(observationKeys.trust)} < ${observationTrustRank(claimant.trust)}`
      )
    )
    .returning({ key: observationKeys.key });
  return rows.length > 0;
}

/**
 * Whether a key is a row written BEFORE 0555 (`legacy_key`, set by the
 * migration for every row that existed then, never by a writer), and LOCKS it
 * for the rest of the transaction: the legacy-key lookup. A row a post-0555
 * writer made, an untimed merge post's included, is never one, so it cannot
 * stand in for a timed merge's key. The lock serialises this read against a
 * takeover or a supersede of the same row, so no unlocked read decides a
 * duplicate.
 */
export async function lockLegacyObservationKey(
  db: Db | Tx,
  key: string
): Promise<boolean> {
  const [row] = await db
    .select({ key: observationKeys.key })
    .from(observationKeys)
    .where(
      and(eq(observationKeys.key, key), eq(observationKeys.legacyKey, true))
    )
    .limit(1)
    .for("update");
  return Boolean(row);
}

/**
 * The corroborations a PERSON already left on a key, whichever of their agents
 * posted them, oldest first: a person's fact is recorded once for them (twice
 * when a producer's report followed their agent's, {@link PRODUCER_KEY_STAMP}).
 */
export async function observationCopiesOfUser(
  db: Db | Tx,
  key: string,
  userId: string
): Promise<Array<{ eventId: string | null; createdAt: Date }>> {
  return db
    .select({
      eventId: observationKeyCopies.eventId,
      createdAt: observationKeyCopies.createdAt,
    })
    .from(observationKeyCopies)
    .where(
      and(
        eq(observationKeyCopies.key, key),
        eq(observationKeyCopies.userId, userId)
      )
    )
    .orderBy(observationKeyCopies.createdAt);
}

const copyOfPrincipal = (key: string, principal: ObservationPrincipal) =>
  and(
    eq(observationKeyCopies.key, key),
    eq(observationKeyCopies.userId, principal.userId),
    principal.agentUserId
      ? eq(observationKeyCopies.agentUserId, principal.agentUserId)
      : isNull(observationKeyCopies.agentUserId)
  );

/** The corroboration an exact principal (person and agent) left on a key. */
export async function findObservationCopy(
  db: Db | Tx,
  key: string,
  principal: ObservationPrincipal
): Promise<{ eventId: string | null } | null> {
  const [row] = await db
    .select({ eventId: observationKeyCopies.eventId })
    .from(observationKeyCopies)
    .where(copyOfPrincipal(key, principal))
    .limit(1);
  return row ?? null;
}

/**
 * Keep a copy as corroboration. One per (key, principal): a second copy of the
 * same principal is not stored again (`false`), unless it is to `replace` the
 * event of the first. Callers hold the key's row lock
 * (`claimObservationKey`), which serialises every copy of one key.
 */
export async function recordObservationCopy(
  db: Db | Tx,
  key: string,
  copy: {
    eventId: string | null;
    principal: ObservationPrincipal;
    trust: string;
    replace?: boolean;
  }
): Promise<boolean> {
  if (await findObservationCopy(db, key, copy.principal)) {
    if (!copy.replace) return false;
    await db
      .update(observationKeyCopies)
      .set({ eventId: copy.eventId, trust: copy.trust })
      .where(copyOfPrincipal(key, copy.principal));
    return true;
  }
  await db.insert(observationKeyCopies).values({
    key,
    eventId: copy.eventId,
    userId: copy.principal.userId,
    agentUserId: copy.principal.agentUserId ?? null,
    trust: copy.trust,
  });
  return true;
}

/**
 * Does this PERSON already hold a copy of the fact the pod acts on, as the
 * key's holder or as a kept copy? Theirs only: what waits for them reads only
 * their own facts, so another person's copy settles nothing here.
 */
export async function hasActingObservation(
  db: Db | Tx,
  key: string,
  userId: string
): Promise<boolean> {
  const [held] = await db
    .select({ key: observationKeys.key })
    .from(observationKeys)
    .where(
      and(
        eq(observationKeys.key, key),
        eq(observationKeys.principalUserId, userId),
        isNotNull(observationKeys.eventId),
        inArray(observationKeys.trust, [...ACTING_TRUSTS])
      )
    )
    .limit(1);
  if (held) return true;
  const [copy] = await db
    .select({ key: observationKeyCopies.key })
    .from(observationKeyCopies)
    .where(
      and(
        eq(observationKeyCopies.key, key),
        eq(observationKeyCopies.userId, userId),
        inArray(observationKeyCopies.trust, [...ACTING_TRUSTS])
      )
    )
    .limit(1);
  return Boolean(copy);
}

/** The fact is recorded: later claims get this event back. */
export async function settleObservationKey(
  db: Db | Tx,
  key: string,
  eventId: string
): Promise<void> {
  await db
    .update(observationKeys)
    .set({ eventId })
    .where(eq(observationKeys.key, key));
}
