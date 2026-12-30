/**
 * THE ONE RETIRE RULE: a fact landed, so the undecided proposals it already
 * satisfied, or made impossible, are EXPIRED (never decided, its moment
 * passed: not scored), each stamped with why on the one end stamp
 * (`data.ended`, through the status door `transitionProposal`).
 *
 * It replaces three helpers that had drifted apart (wave 73ecd5cb, decision
 * plan 4c68f882 D1): `expireProposalsStaleAfterMove` (a person's move only,
 * pending only, no partly-applied guard), `expirePendingCreatesOfLandedRecord`
 * and `expirePendingHandOffsOfAttachedAgent`. One rule now holds for every
 * fact; each fact keeps only its WHERE and its end reason:
 *
 *   - `status_move`: a thing moved, BY ANY ACTOR (a person, an agent, an
 *     automation, a hold resume, a reaction, a webhook). Called by the one
 *     retire effect (`@synap/api` `retire-moot-effect.ts`, the rules
 *     `builtin:moot-proposals-retire` and `builtin:moot-slot-proposals-retire`),
 *     which sees an entity's move from every writer. A pending agent `entity/transition`
 *     on that thing (same facet) whose `expectedFrom` is no longer the status
 *     is ended `lifecycle_move`. That one test covers both rules of D1:
 *       (a) its effect is already there or passed: it expected the old status,
 *           and the thing has left it;
 *       (b) its from-status no longer holds: the approval replays `moveStatus`
 *           with `expectedFrom` as a STRICT compare-and-set (a missing one is
 *           `null`), so it could only fail "Stale" (`entity-transition.ts`).
 *     A proposal that expects the status just reached stays: it is still
 *     answerable. LEVEL, not edge: the outbox may deliver a move late and out
 *     of order (a retried delivery after a later move), so the move retires
 *     nothing unless the thing (or the facet) is STILL at its `to`, checked
 *     inside the one expiring statement (no read-then-write gap); the later
 *     move's own delivery decides. Each expiry records the move that retired
 *     it as its transition's `cause` (`proposal.transition.completed`). (A `created_at <= recordedAt` bound would
 *     not do: a proposal filed before an A→B→A bounce is answerable again,
 *     and the late A→B delivery would still expire it.) Only entity
 *     transitions today; a goal's, a session's or a
 *     run's move retires nothing yet (next step: a status-only
 *     `focus_session/update` / `track/update` whose `expectedStatus` is no
 *     longer the status).
 *   - `entity_updated`: an entity was written (any writer, through the one
 *     `entities.update` door). The undecided agent `entity/update` proposals on
 *     it whose EVERY proposed field the entity already holds change nothing
 *     when approved: ended `lifecycle_move` ("a later change made it
 *     unnecessary"). Only a patch of `title` and `properties` (and
 *     `deleteProperties`) is judged; any other key (a body, a kind change, a
 *     home) keeps the proposal, and so does an empty patch. Same bounds as
 *     every fact below, including never the proposal whose approval made the
 *     write. Read at the write, and at the sweep (`expireLapsedProposals`) for
 *     a proposal filed after the entity already held its values.
 *   - `record_landed`: a created record exists; the agent's other undecided
 *     creates of the SAME record (`createdRecordIdentity`, the rule the dedup
 *     hash applies), same owner, are ended `record_landed`.
 *   - `slots_moved`: a slot of a session changed status (answered, handed
 *     back, delivered, withdrawn, retired by the session's end). An agent's
 *     request to withdraw a step waiting on the PERSON (`WITHDRAWS_PERSONS_ASK`)
 *     that names no slot still waiting on them asks nothing any more: ended
 *     `lifecycle_move`. Only a request that withdraws and nothing else.
 *   - `run_requests_moved_on`: a thing moved, and a rule's requests to start a
 *     playbook on it concern none of their records any more (judged by
 *     `@synap/api` `start-moved-on.ts`, handed in so that rule has one home):
 *     ended `lifecycle_move`. Only while the thing still holds the move's
 *     status, the request is as it was judged, and no approval of it is
 *     starting its run (that run itself may move the thing).
 *   - `agent_attached`: an agent is on a session; the undecided hand-offs of
 *     that (session, agent) pair are ended `agent_attached`.
 *
 * Common to every fact, each a bound this does NOT widen:
 *   - undecided only (pending, or an approval that failed: plan 8032a127 D2),
 *     re-checked at the write, so a row decided meanwhile keeps its decision;
 *   - never a connected plan that PARTLY applied (`NOT_PARTLY_APPLIED`);
 *   - never what a PERSON revised: a row with a `revision_history` entry its
 *     own agent did not make (read off `actingAgentUserId`) stays for that
 *     person to decide (Renovate's rule: never close what a person edited).
 *     A row with a reviewer note (`proposals.comments`) stays too, but today
 *     that note is written only once an approval succeeded, so an undecided
 *     row never has one. Read off the row itself: no events read;
 *   - never the proposal that made the fact land (`landedByProposalId`, or the
 *     move's own `proposalId`): an approval replay moves the thing while its
 *     proposal is still pending;
 *   - it only RETIRES: it never applies a proposal, so a human-only status is
 *     never reached by this path.
 *
 * Returns the expired ids (the caller clears their notifications). Throws on a
 * failed read or write: an empty answer and a failed one are different facts.
 */
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { ProposalEndReason } from "@synap-core/types/proposals/ended";
import {
  movePathOf,
  planPathApproval,
  type LifecycleOption,
  type TransitionCause,
  type TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import { db } from "../client-pg.js";
import { entities } from "../schema/entities.js";
import { entityFacets } from "../schema/entity-facets.js";
import { proposals, ProposalStatus } from "../schema/proposals.js";
import { createdRecordIdentity } from "./insert-pending-proposal.js";
import {
  endedByNoPersonSet,
  NOT_KEPT_BY_A_PERSON,
  NOT_PARTLY_APPLIED,
  transitionProposal,
  UNDECIDED_PROPOSAL_STATUSES,
} from "./proposal-transition.js";
import { stableStringify } from "./stable-stringify.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | DbTx;

/** What an expiry records of the move that made it moot. */
interface ExpiringMove {
  /** The proposal whose approval made this move, when one did. */
  proposalId?: string | null;
  transitionId?: string | null;
  cause?: TransitionCause | null;
}

/** The expiry's own cause: the move, one step down its chain. */
function expiryCause(t: ExpiringMove): { cause?: TransitionCause } {
  return t.transitionId
    ? {
        cause: {
          transitionId: t.transitionId,
          chainId: t.cause?.chainId ?? t.transitionId,
          depth: (t.cause?.depth ?? 0) + 1,
        },
      }
    : {};
}

/** A move, as its transition carries it (`AnyTransitionPayload`). */
interface EntityMove extends ExpiringMove {
  subjectType: TransitionSubjectType;
  /** The entity, for an entity's move. */
  subjectId: string;
  /** A role's move: the facet whose status moved; null for the kind's. */
  facetId?: string | null;
  to: string;
}

/** A fact that may have satisfied, or made impossible, undecided proposals. */
export type SatisfyingFact =
  | {
      kind: "status_move";
      transition: EntityMove;
      /**
       * The moved thing's lifecycle. Given it, a request whose move still
       * applies FORWARD from the status reached (`planPathApproval`, founder
       * 4 Dec 2026) is not stale: its approval applies from there
       * (`entity/transition`). Without it every request that expected another
       * status is retired.
       */
      lifecycle?: { readonly options: readonly LifecycleOption[] } | null;
    }
  | {
      kind: "run_requests_moved_on";
      /** The requests judged, each with the md5 of its `data` as judged. */
      requests: ReadonlyArray<{ id: string; seen: string }>;
      /** The entity's move that ended them. */
      transition: EntityMove;
    }
  | {
      kind: "entity_updated";
      /** The entity that was written (or is being swept). */
      entityId: string;
      /** The proposal whose approval made the write, when one did. */
      landedByProposalId?: string | null;
    }
  | {
      kind: "record_landed";
      /** The record the create door was handed (`{ id, profileSlug, title, … }`). */
      record: Record<string, unknown>;
      /** The entity the record landed as. */
      entityId: string;
      /** The human whose data it is. */
      ownerUserId: string;
      /** The proposal that landed it, when one did. */
      landedByProposalId?: string | null;
    }
  | {
      kind: "slots_moved";
      sessionId: string;
      /**
       * Every name (label or key) that still names a slot waiting on the
       * person, read NOW from the session: the gate's own rule
       * (`humanSlotsNamed`, @synap/api), handed in so it has one home.
       */
      namesWaitingOnPerson: readonly string[];
      /** The slot's move, recorded as each expiry's `cause`. */
      transition: ExpiringMove;
    }
  | {
      kind: "agent_attached";
      sessionId: string;
      agentId: string;
      /** The hand-off proposal that attached the agent, when one did. */
      landedByProposalId?: string | null;
    };

/**
 * Not touched by a person: not reopened by one after the reconciler closed it
 * (`data.keptByPerson`), no reviewer comment, and no revision but the
 * proposal's own agent's. Every revise door records `by` = the HUMAN the call
 * acts for (the key owner) and, for an agent's revision, the agent beside it
 * as `actingAgentUserId` (`mergeProposalRevision`, proposals-service.ts): so a
 * revision is the agent's own only when `actingAgentUserId` is the
 * proposal's `agent_user_id`; one without it is a person's. Both are columns
 * of the row (bounded by the rows the fact's WHERE already matched).
 */
export const NOT_TOUCHED_BY_A_PERSON: SQL = sql`(CASE WHEN jsonb_typeof(${proposals.comments}) = 'array' THEN jsonb_array_length(${proposals.comments}) = 0 ELSE true END)
  AND ${NOT_KEPT_BY_A_PERSON}
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${proposals.revisionHistory}) = 'array' THEN ${proposals.revisionHistory} ELSE '[]'::jsonb END) AS rev(entry)
     WHERE rev.entry ->> 'actingAgentUserId' IS DISTINCT FROM ${proposals.agentUserId})`;

/** What one fact retires: its rows' WHERE and why they ended. */
interface RetirePlan {
  where: SQL | undefined;
  ended: { reason: ProposalEndReason; landedEntityId?: string };
  /** The proposal that made the fact land: never retired by it. */
  landedBy: string | null;
  /** The move that retired them, recorded on each expiry's transition. */
  cause?: TransitionCause;
}

/** Expire the undecided proposals `fact` satisfied or made impossible; their ids. */
export async function retireProposalsSatisfiedBy(
  fact: SatisfyingFact,
  executor: Executor = db
): Promise<string[]> {
  const plan = await planFor(fact, executor);
  if (!plan) return [];
  const expired = await transitionProposal(executor, {
    to: ProposalStatus.EXPIRED,
    from: UNDECIDED_PROPOSAL_STATUSES,
    ended: plan.ended,
    cause: plan.cause ?? null,
    set: {
      ...endedByNoPersonSet(),
      updatedAt: new Date(),
    },
    where: and(
      plan.where,
      NOT_PARTLY_APPLIED,
      NOT_TOUCHED_BY_A_PERSON,
      ...(plan.landedBy ? [ne(proposals.id, plan.landedBy)] : [])
    ),
  }).returning({ id: proposals.id });
  return expired.map((row) => row.id);
}

async function planFor(
  fact: SatisfyingFact,
  executor: Executor
): Promise<RetirePlan | null> {
  switch (fact.kind) {
    case "status_move": {
      const t = fact.transition;
      // Only an entity's move has a retire rule today (see the header).
      if (t.subjectType !== "entity") return null;
      const spared = fact.lifecycle
        ? await forwardApplicableIds(fact, executor)
        : [];
      return {
        where: and(
          ...(spared.length > 0 ? [notInArray(proposals.id, spared)] : []),
          // A late delivery of a move the thing has since left retires
          // nothing: checked IN the write, so a move committed between a
          // separate read and the write cannot slip past it.
          stillHolds(t),
          eq(proposals.targetType, "entity"),
          eq(proposals.proposalType, "transition"),
          eq(proposals.targetId, t.subjectId),
          isNotNull(proposals.agentUserId),
          sql`COALESCE(${proposals.data}->'data'->>'facetId', ${proposals.data}->>'facetId', '')
               = COALESCE(${t.facetId ?? null}::text, '')`,
          sql`COALESCE(${proposals.data}->'data'->>'expectedFrom', ${proposals.data}->>'expectedFrom')
               IS DISTINCT FROM ${t.to}`
        ),
        ended: { reason: "lifecycle_move" },
        landedBy: t.proposalId ?? null,
        ...expiryCause(t),
      };
    }
    case "run_requests_moved_on": {
      if (fact.requests.length === 0) return null;
      return {
        where: and(
          stillHolds(fact.transition),
          eq(proposals.targetType, "playbook"),
          eq(proposals.proposalType, "run"),
          isNull(proposals.externalDispatchedAt),
          // A person's own rule files with no agent, so a revision of its
          // request names none: any revision there is a person's.
          sql`(${proposals.agentUserId} IS NOT NULL OR jsonb_typeof(${proposals.revisionHistory}) IS DISTINCT FROM 'array' OR ${proposals.revisionHistory} = '[]'::jsonb)`,
          or(
            ...fact.requests.map((r) =>
              and(
                eq(proposals.id, r.id),
                sql`md5(${proposals.data}::text) = ${r.seen}`
              )
            )
          )
        ),
        ended: { reason: "lifecycle_move" },
        landedBy: fact.transition.proposalId ?? null,
        ...expiryCause(fact.transition),
      };
    }
    case "slots_moved": {
      const named = sql`${proposals.data} -> 'data' ->> 'retireOutput'`;
      return {
        where: and(
          eq(proposals.targetType, "focus_session"),
          eq(proposals.proposalType, "update"),
          eq(proposals.targetId, fact.sessionId),
          eq(proposals.governanceReason, "WITHDRAWS_PERSONS_ASK"),
          isNotNull(proposals.agentUserId),
          sql`${named} IS NOT NULL`,
          ...(fact.namesWaitingOnPerson.length > 0
            ? [notInArray(named, [...fact.namesWaitingOnPerson])]
            : []),
          // It withdraws and nothing else: any other field is still a decision.
          sql`((${proposals.data} -> 'data') - 'id' - 'sessionName' - 'retireOutput' - 'retireReason') = '{}'::jsonb`
        ),
        ended: { reason: "lifecycle_move" },
        landedBy: fact.transition.proposalId ?? null,
        ...expiryCause(fact.transition),
      };
    }
    case "entity_updated": {
      const ids = await updatesTheEntityAlreadyHolds(fact.entityId, executor);
      if (ids.length === 0) return null;
      return {
        where: inArray(proposals.id, ids),
        ended: { reason: "lifecycle_move" },
        landedBy: fact.landedByProposalId ?? null,
      };
    }
    case "record_landed": {
      const ids = await sameRecordCreates(fact, executor);
      if (ids.length === 0) return null;
      return {
        where: inArray(proposals.id, ids),
        ended: { reason: "record_landed", landedEntityId: fact.entityId },
        landedBy: fact.landedByProposalId ?? null,
      };
    }
    case "agent_attached":
      return {
        where: and(
          eq(proposals.targetType, "focus_session"),
          eq(proposals.proposalType, "assign_agent"),
          eq(proposals.targetId, fact.sessionId),
          sql`${proposals.data}->'data'->>'addAgentId' = ${fact.agentId}`
        ),
        ended: { reason: "agent_attached" },
        landedBy: fact.landedByProposalId ?? null,
      };
  }
}

/**
 * The moved thing STILL holds the move's `to` (the facet's status for a
 * role's move, the entity's for its kind's; a thing that is gone holds
 * nothing): an EXISTS evaluated in the expiring statement itself.
 */
function stillHolds(t: EntityMove): SQL {
  return t.facetId
    ? sql`EXISTS (SELECT 1 FROM ${entityFacets} WHERE ${and(
        eq(entityFacets.id, t.facetId),
        eq(entityFacets.entityId, t.subjectId),
        isNull(entityFacets.deletedAt),
        eq(entityFacets.status, t.to)
      )})`
    : sql`EXISTS (SELECT 1 FROM ${entities} WHERE ${and(
        eq(entities.id, t.subjectId),
        isNull(entities.deletedAt),
        eq(entities.status, t.to)
      )})`;
}

/**
 * Identity keys of a stored patch: they name the target (the candidates are
 * already read by it), they are not a field the patch changes. `entities.update`
 * files `id`, the automation path `entityId`.
 */
const IDENTITY_PATCH_KEYS = new Set(["id", "entityId"]);
/** The patch keys whose "already held" test is defined; any other key keeps the proposal. */
const JUDGED_PATCH_KEYS = new Set(["title", "properties", "deleteProperties"]);

/**
 * The agent's undecided `entity/update` proposals on `entityId` whose every
 * proposed field the entity holds NOW (stable-stringify equality, per property
 * key). Conservative by construction: a patch with a key it cannot judge, an
 * empty patch, or a property the entity does not hold equal, is not listed.
 * Reads the patch only (`data -> 'data'`) and the entity's three fields.
 */
async function updatesTheEntityAlreadyHolds(
  entityId: string,
  executor: Executor,
  /** Judge this one proposal only (the reconciler's `moot:` condition). */
  onlyProposalId?: string
): Promise<string[]> {
  const candidates = await executor
    .select({
      id: proposals.id,
      patch: sql<unknown>`${proposals.data} -> 'data'`,
    })
    .from(proposals)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        eq(proposals.targetType, "entity"),
        eq(proposals.proposalType, "update"),
        eq(proposals.targetId, entityId),
        isNotNull(proposals.agentUserId),
        ...(onlyProposalId ? [eq(proposals.id, onlyProposalId)] : [])
      )
    );
  // The one indexed read (`idx_proposals_target`) a write with nothing
  // pending pays; the entity is read only when a candidate exists.
  if (candidates.length === 0) return [];
  const [entity] = await executor
    .select({ title: entities.title, properties: entities.properties })
    .from(entities)
    .where(and(eq(entities.id, entityId), isNull(entities.deletedAt)))
    .limit(1);
  if (!entity) return [];
  const held =
    entity.properties &&
    typeof entity.properties === "object" &&
    !Array.isArray(entity.properties)
      ? (entity.properties as Record<string, unknown>)
      : {};
  return candidates
    .filter((c) => {
      const patch = c.patch;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        return false;
      }
      const p = patch as Record<string, unknown>;
      const keys = Object.keys(p).filter((k) => p[k] !== undefined);
      if (
        keys.some(
          (k) => !JUDGED_PATCH_KEYS.has(k) && !IDENTITY_PATCH_KEYS.has(k)
        )
      ) {
        return false;
      }
      let judged = 0;
      if ("title" in p) {
        if (p.title !== entity.title) return false;
        judged++;
      }
      if ("properties" in p) {
        const props = p.properties;
        if (!props || typeof props !== "object" || Array.isArray(props)) {
          return false;
        }
        for (const [k, v] of Object.entries(props)) {
          if (!(k in held) || stableStringify(held[k]) !== stableStringify(v)) {
            return false;
          }
          judged++;
        }
      }
      if ("deleteProperties" in p) {
        const del = p.deleteProperties;
        if (!Array.isArray(del)) return false;
        for (const k of del) {
          if (typeof k !== "string" || k in held) return false;
          judged++;
        }
      }
      return judged > 0;
    })
    .map((c) => c.id);
}

/**
 * Does the entity this agent `entity/update` proposal targets already hold
 * every value it proposes (`updatesTheEntityAlreadyHolds`, the one rule the
 * event-driven retire reads, here for the reconciler's `moot:` condition)?
 */
export async function entityUpdateAlreadyHeld(
  proposal: { id: string; targetId: string },
  executor: Executor = db
): Promise<boolean> {
  const ids = await updatesTheEntityAlreadyHolds(
    proposal.targetId,
    executor,
    proposal.id
  );
  return ids.includes(proposal.id);
}

/**
 * The agent's undecided creates of the SAME record, same owner: narrowed by
 * kind + exact title in SQL, then compared whole (`createdRecordIdentity`).
 * Never the copy carrying the landing record's minted id: on an approval
 * replay that proposal is still pending while `entities.create` runs (matched
 * on the MINTED id, which is not always the landed id: a strong identity
 * merge lands on an existing entity). Reads only the record (`data -> 'data'`).
 */
async function sameRecordCreates(
  fact: Extract<SatisfyingFact, { kind: "record_landed" }>,
  executor: Executor
): Promise<string[]> {
  const { profileSlug, title, id: mintedId } = fact.record;
  if (typeof profileSlug !== "string" || typeof title !== "string") return [];
  const identity = stableStringify(createdRecordIdentity(fact.record));
  const candidates = await executor
    .select({
      id: proposals.id,
      record: sql<unknown>`${proposals.data} -> 'data'`,
    })
    .from(proposals)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        eq(proposals.targetType, "entity"),
        eq(proposals.proposalType, "create"),
        isNotNull(proposals.agentUserId),
        eq(proposals.subjectUserId, fact.ownerUserId),
        sql`${proposals.data}->'data'->>'profileSlug' = ${profileSlug}`,
        sql`${proposals.data}->'data'->>'title' = ${title}`,
        ...(typeof mintedId === "string"
          ? [sql`${proposals.data}->'data'->>'id' IS DISTINCT FROM ${mintedId}`]
          : [])
      )
    );
  return candidates
    .filter(
      (row) =>
        row.record !== null &&
        typeof row.record === "object" &&
        !Array.isArray(row.record) &&
        stableStringify(
          createdRecordIdentity(row.record as Record<string, unknown>)
        ) === identity
    )
    .map((row) => row.id);
}

/**
 * The pending requests this move spares: their move still applies from the
 * status reached, going FORWARD along the declared path. Reads only the keys
 * `planPathApproval` needs (read-patterns `proposal-data-whole`): the
 * envelope's `data`, else the flat payload.
 */
async function forwardApplicableIds(
  fact: Extract<SatisfyingFact, { kind: "status_move" }>,
  executor: Executor
): Promise<string[]> {
  const t = fact.transition;
  const lifecycle = fact.lifecycle;
  if (!lifecycle) return [];
  const candidates = await executor
    .select({
      id: proposals.id,
      data: sql<unknown>`(select jsonb_build_object('data', jsonb_build_object(
        'to', m -> 'to', 'expectedFrom', m -> 'expectedFrom', 'path', m -> 'path'))
        from (select case when jsonb_typeof(${proposals.data} -> 'data') = 'object'
          then ${proposals.data} -> 'data' else ${proposals.data} end as m) as move)`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "entity"),
        eq(proposals.proposalType, "transition"),
        eq(proposals.targetId, t.subjectId),
        isNotNull(proposals.agentUserId),
        sql`COALESCE(${proposals.data}->'data'->>'facetId', ${proposals.data}->>'facetId', '')
             = COALESCE(${t.facetId ?? null}::text, '')`,
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES])
      )
    );
  return candidates
    .filter((c) => {
      const move = (c.data as { data?: Record<string, unknown> } | null)?.data;
      if (!move || typeof move.to !== "string") return false;
      return planPathApproval(lifecycle, {
        filedFrom:
          typeof move.expectedFrom === "string" ? move.expectedFrom : null,
        current: t.to,
        path: movePathOf({ to: move.to, path: move.path }),
      }).ok;
    })
    .map((c) => c.id);
}
