/**
 * Links Service — pure functions over the `links` table.
 *
 * `links` is the config/runtime graph (the deliberate mirror of the entity
 * `relations` table). ONE query — getLinksFor — powers every detail page's
 * "related" panel and the capability graph.
 *
 * THE WRITE DOOR of `links` (plan "Links keep their history" W2 L2; decision
 * 0180ee35: a link is never deleted to express a change of state). Every
 * write runs on a transaction and OWES its fact there (`oweEvent`), so the
 * row and its event commit together or not at all:
 *
 *   - {@link insertLinks}  → `link.create.completed` per row inserted;
 *   - {@link releaseLinks} → `link.release.completed` (or `link.void.completed`
 *     for a link made by mistake): a compare-and-set on `state = 'active'`,
 *     the row stays with who, when and why;
 *   - {@link deleteLinks}  → `link.delete.completed`, only with a reason from
 *     {@link LINK_DELETE_REASONS}.
 *
 * Each returns `afterCommit`: the log row under the owed id and the owed
 * dispatch, which reaches every reactor;
 * a release's also delivers the link transitions it owes, right after its
 * own fact (the sweeper only retries what that delivery leaves owed).
 * {@link commitLinkWrite} opens the transaction and runs it for a caller that
 * has none. Callers own the gate (governance, endpoint floors); this door
 * owns the store write and its event. The tripwire `links-one-write-door`
 * pins that nothing else writes the table, with today's other writers as an
 * exact allowance that only goes down.
 *
 * The older entry points (`createLink`, `createLinks`, `deleteLink`) write
 * without an actor and owe no event. They stay until their link type
 * converts (L5–L8); the same tripwire counts their callers.
 *
 * Part of the Playbooks & Capability Substrate
 * (team/platform/playbooks-capability-substrate.mdx).
 */

import {
  db,
  getDb,
  eq,
  and,
  or,
  inArray,
  links,
  liveLinkWhere,
  LINK_UNIQUE_EDGE_CONFLICT,
  playbookAutomations,
  insertTransitionOutbox,
  transitionBaseOf,
  workUnitActorOf,
} from "@synap/database";
import type { Link } from "@synap/database/schema";
import type { LinkInput, LinkEndpointType } from "@synap/playbooks";
import {
  dispatchLifecycleTransition,
  dispatchOwed,
  oweEvent,
  type OwedEvent,
} from "@synap/events";
import { isLikelyUUID } from "@synap-core/types/proposals";
import type {
  LinkTransitionPayload,
  TransitionCause,
} from "@synap-core/types/lifecycle";
import {
  LINK_STATUS_DECLARATION,
  isTransitioningLinkType,
} from "@synap-core/types/units";
import type { SQL } from "drizzle-orm";
import { resolveFanOutOrigin } from "../../utils/fan-out-origin.js";
import { workspaceLensWhere } from "../../utils/user-visible-where.js";

// ── THE WRITE DOOR ──────────────────────────────────────────────────────────

/** The event subject of a `links` row (`@synap-core/types/events` SUBJECT_TYPES). */
const LINK_EVENT_SUBJECT = "link" as const;

/**
 * Why a link may be DELETED (plan §11.2): it was never meant to exist, or the
 * thing that made it is being taken back whole. Any other end of a link is a
 * release ({@link releaseLinks}), which keeps the row.
 *
 * `expresses_change` is the anti-pattern, named so it can be counted: a delete
 * that still says "this stopped holding" (a dropped blocker, a pillar the
 * project stopped using, a detached surface). Each disappears when its link
 * type converts to a release (L5 `blocked_by`/`replaces`, L7 the others); the
 * tripwire's allowance counts its uses per file and only goes down.
 */
export const LINK_DELETE_REASONS = [
  "mistake",
  "undo",
  "revert",
  "merge",
  "uninstall",
  "purge",
  "expresses_change",
] as const;
export type LinkDeleteReason = (typeof LINK_DELETE_REASONS)[number];

/** Who a link write is attributed to: the events row and the fan-out. */
export interface LinkActor {
  /** The person the write is for (the events row's user, the read floor). */
  userId: string;
  agentUserId?: string | null;
  /** The proposal that authorized it (auto-approved receipt or approval). */
  proposalId?: string | null;
  sessionId?: string | null;
}

/** What a door write runs on: the pod db or a caller's open transaction. */
export type LinkExecutor = Pick<
  typeof db,
  "insert" | "update" | "delete" | "select"
>;

/**
 * An OPEN transaction, never the bare pod db: a release owes its fact and its
 * transition (links plan L3) with the row, so it must commit or roll back with
 * them. `rollback` is what a transaction has and the db does not. Open one
 * with {@link commitLinkWrite}, or pass the caller's own.
 */
export type LinkTransaction = LinkExecutor &
  Pick<Parameters<Parameters<typeof db.transaction>[0]>[0], "rollback">;

/** The five columns that name one edge. */
export interface LinkEdgeKey {
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  linkType: string;
}

/** Which rows a release or a delete acts on. */
export type LinkSelector =
  { ids: readonly string[] } | { edge: LinkEdgeKey } | { where: SQL };

/** What a door write did, and what must run once its transaction commits. */
export interface LinkWrite {
  rows: Link[];
  owed: OwedEvent[];
  afterCommit: () => Promise<void>;
}

const NOTHING: LinkWrite = {
  rows: [],
  owed: [],
  afterCommit: async () => {},
};

function edgeWhere(edge: LinkEdgeKey): SQL {
  return and(
    eq(links.fromType, edge.fromType as never),
    eq(links.fromId, edge.fromId),
    eq(links.toType, edge.toType as never),
    eq(links.toId, edge.toId),
    eq(links.linkType, edge.linkType as never)
  ) as SQL;
}

function selectorWhere(selector: LinkSelector): SQL | null {
  if ("ids" in selector) {
    return selector.ids.length > 0
      ? inArray(links.id, [...selector.ids])
      : null;
  }
  if ("edge" in selector) return edgeWhere(selector.edge);
  return selector.where;
}

/** The fact's data: the edge, plus what the action adds. */
function linkEventData(
  row: Link,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    linkType: row.linkType,
    fromType: row.fromType,
    fromId: row.fromId,
    toType: row.toType,
    toId: row.toId,
    ...extra,
  };
}

/**
 * Owe one fact per row, in `tx`. After commit: the log row under the owed id
 * and time (with the proposal, agent and session columns), then the owed
 * dispatch, which adopts the log row and reaches every reactor. A crash after
 * commit leaves the owed rows to the sweeper.
 */
async function oweLinkFacts(
  tx: LinkExecutor,
  action: "create" | "release" | "void" | "delete",
  rows: Link[],
  actor: LinkActor,
  extra: (row: Link) => Record<string, unknown> = () => ({})
): Promise<LinkWrite> {
  if (rows.length === 0) return NOTHING;
  const owe = tx as unknown as Parameters<typeof oweEvent>[0];
  const source = actor.agentUserId
    ? ("intelligence" as const)
    : ("api" as const);
  const written: Array<{ row: Link; data: Record<string, unknown> }> = [];
  const owed: OwedEvent[] = [];
  const hidden = await hiddenProjectEnds(tx, actor.userId, rows);
  // The links an approved connection-sync import makes are a bulk mirror's:
  // webhooks, notices and rules skip them. Read on this transaction.
  const origin = await resolveFanOutOrigin(
    { proposalId: actor.proposalId, subjectType: LINK_EVENT_SUBJECT },
    tx as unknown as typeof db
  );
  for (const row of rows) {
    const data = linkEventData(row, extra(row));
    // The fact reaches its author's events, webhooks and automations.
    if (hidden.has(row.fromId)) delete data.fromId;
    if (hidden.has(row.toId)) delete data.toId;
    written.push({ row, data });
    // The verb is spelled as literals, so the catalog tripwire
    // (`emitted-types-catalogued`) reads every type this door owes.
    owed.push(
      await oweEvent(owe, {
        subjectType: LINK_EVENT_SUBJECT,
        action:
          action === "create"
            ? "create"
            : action === "release"
              ? "release"
              : action === "void"
                ? "void"
                : "delete",
        subjectId: row.id,
        userId: actor.userId,
        workspaceId: row.workspaceId,
        agentUserId: actor.agentUserId ?? null,
        sessionId: actor.sessionId ?? null,
        source,
        ...(origin ? { origin } : {}),
        data,
        delivery: "full",
      })
    );
  }
  const afterCommit = async () => {
    // Loaded here, not at the top: the log helper pulls in `@synap/jobs` (every
    // worker module), and this door is imported by ~40 modules whose tests
    // mock `@synap/database` whole. Only a committed write pays for it.
    const { auditLog } = await import("../../utils/audit-log.js");
    for (let i = 0; i < written.length; i++) {
      const { row, data } = written[i]!;
      const o = owed[i]!;
      if (o.duplicate) continue;
      await auditLog({
        subjectType: LINK_EVENT_SUBJECT,
        // Literals again, for the same tripwire: it reads the log's type too.
        action:
          action === "create"
            ? "create"
            : action === "release"
              ? "release"
              : action === "void"
                ? "void"
                : "delete",
        phase: "completed",
        subjectId: row.id,
        userId: actor.userId,
        workspaceId: row.workspaceId,
        agentUserId: actor.agentUserId ?? null,
        proposalId: actor.proposalId ?? null,
        sessionId: actor.sessionId ?? null,
        source,
        data,
        id: o.id,
        timestamp: o.at,
      });
    }
    await dispatchOwed(owed);
  };
  return { rows, owed, afterCommit };
}

/** Several door writes as one: their rows and owed facts, one after-commit. */
export function mergeLinkWrites(...writes: LinkWrite[]): LinkWrite {
  const live = writes.filter((w) => w !== NOTHING && w.rows.length > 0);
  if (live.length === 0) return NOTHING;
  return {
    rows: live.flatMap((w) => w.rows),
    owed: live.flatMap((w) => w.owed),
    afterCommit: async () => {
      for (const w of live) await w.afterCommit();
    },
  };
}

/** A link to insert: the edge, and who created it (default: the actor). */
export type LinkInsert = LinkInput & { createdBy?: string | null };

/**
 * Insert links, idempotent on the ACTIVE edge (`LINK_UNIQUE_EDGE_CONFLICT`):
 * an edge already active is skipped. Owes `link.create.completed` per row
 * actually inserted.
 *
 * A RELEASED pair is linked again as a new row: `idx_links_unique_edge` is
 * partial on `state = 'active'` (0535, the contract step of 0495).
 */
export async function insertLinks(
  tx: LinkExecutor,
  inputs: readonly LinkInsert[],
  actor: LinkActor
): Promise<LinkWrite> {
  for (const input of inputs.filter(isPlaybookAutomationEdge)) {
    await writePlaybookAutomation(tx, input);
  }
  const edges = inputs.filter((input) => !isPlaybookAutomationEdge(input));
  if (edges.length === 0) return NOTHING;
  const created = (await tx
    .insert(links)
    .values(
      edges.map((input) => ({
        workspaceId: input.workspaceId,
        fromType: input.fromType,
        fromId: input.fromId,
        toType: input.toType,
        toId: input.toId,
        linkType: input.linkType,
        metadata: input.metadata ?? {},
        createdBy:
          input.createdBy === undefined ? actor.userId : input.createdBy,
        // Said, not left to the column default: the door writes the state it
        // means (and a release or a delete reads it back).
        state: "active" as const,
      }))
    )
    .onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)
    .returning()) as Link[];
  return oweLinkFacts(tx, "create", created, actor);
}

/**
 * Release links: the relationship held and was let go. A compare-and-set on
 * `state = 'active'`: a row already released, voided or gone is left alone
 * and owes nothing, so two racing releases record one. `as: 'voided'` says
 * it was never true (a link made by mistake): kept, but no reader counts it.
 * `replacedBy` names the link that takes its place (plan P2).
 */
export async function releaseLinks(
  tx: LinkTransaction,
  selector: LinkSelector,
  opts: {
    actor: LinkActor;
    reason: string;
    as?: "released" | "voided";
    replacedBy?: string | null;
    /** The move that caused this release (a reaction, a Wait). */
    cause?: TransitionCause | null;
  }
): Promise<LinkWrite> {
  const reason = opts.reason.trim();
  if (!reason) throw new Error("releaseLinks: a release needs a reason");
  const where = selectorWhere(selector);
  if (!where) return NOTHING;
  const state = opts.as ?? "released";
  const by = opts.actor.agentUserId ?? opts.actor.userId;
  const released = (await tx
    .update(links)
    .set({
      state,
      releasedAt: new Date(),
      releasedBy: by,
      releaseReason: reason,
      updatedAt: new Date(),
      ...(opts.replacedBy ? { replacedByLinkId: opts.replacedBy } : {}),
    })
    .where(and(where, eq(links.state, "active")))
    .returning()) as Link[];
  // THE SEVENTH SUBJECT (links plan L3, decision F2): a release or a void of
  // a type reactions use owes its transition in this same transaction,
  // through the one transition outbox, so the log and the reactions see it
  // like any status move.
  const transitions = released
    .filter((row) => isTransitioningLinkType(row.linkType))
    .map((row) =>
      linkTransitionOf(row, {
        to: state,
        actor: opts.actor,
        reason,
        cause: opts.cause ?? null,
      })
    );
  await insertTransitionOutbox(
    tx as unknown as Parameters<typeof insertTransitionOutbox>[0],
    transitions
  );
  const write = await oweLinkFacts(
    tx,
    state === "voided" ? "void" : "release",
    released,
    opts.actor,
    () => ({
      reason,
      releasedBy: by,
      ...(opts.replacedBy ? { replacedBy: opts.replacedBy } : {}),
    })
  );
  if (transitions.length === 0) return write;
  // Delivered once committed, right after the release's own fact, as every
  // status writer does (move-status, lifecycle-move, hold-resume): never left
  // to the minute sweeper, which only retries what this delivery leaves owed.
  return {
    ...write,
    afterCommit: async () => {
      await write.afterCommit();
      for (const t of transitions) {
        await dispatchLifecycleTransition(t.transitionId);
      }
    },
  };
}

/**
 * A link's transition (`link.transition.completed`): from `active` to its new
 * state, categories from `LINK_STATUS_DECLARATION`, the edge named. Pure.
 */
export function linkTransitionOf(
  row: Pick<
    Link,
    | "id"
    | "linkType"
    | "fromType"
    | "fromId"
    | "toType"
    | "toId"
    | "workspaceId"
    | "replacedByLinkId"
  >,
  move: {
    to: "released" | "voided";
    actor: LinkActor;
    reason: string;
    cause?: TransitionCause | null;
  }
): LinkTransitionPayload {
  return {
    ...transitionBaseOf({
      subjectId: row.id,
      from: "active",
      to: move.to,
      fromCategory: LINK_STATUS_DECLARATION.active.category,
      category: LINK_STATUS_DECLARATION[move.to].category,
      actor: workUnitActorOf(move.actor.userId, move.actor.agentUserId),
      ownerUserId: move.actor.userId,
      sessionId: move.actor.sessionId ?? null,
      reason: move.reason,
      proposalId: move.actor.proposalId ?? null,
      workspaceId: row.workspaceId,
      cause: move.cause ?? null,
    }),
    property: "state",
    subjectType: "link",
    linkType: row.linkType,
    fromType: row.fromType,
    fromId: row.fromId,
    toType: row.toType,
    toId: row.toId,
    replacedBy: row.replacedByLinkId ?? null,
  };
}

/**
 * Delete links, for a reason in {@link LINK_DELETE_REASONS} only. Owes
 * `link.delete.completed` per row removed, with the reason.
 *
 * HISTORY IS KEPT: a delete by `edge` or `where` removes only ACTIVE rows. A
 * released or voided row of the same pair is the record of what the link
 * was (decision 0180ee35), and an undo, a revert, a mistake or a change has
 * no business erasing it. Only {@link HISTORY_ERASING_REASONS} (purge, merge,
 * uninstall: the thing itself is going) remove history rows too. A delete by
 * `ids` follows the same rule: naming a released row is no reason to erase it.
 */
/** The delete reasons that may remove released and voided rows too. */
export const HISTORY_ERASING_REASONS: ReadonlySet<LinkDeleteReason> = new Set([
  "purge",
  "merge",
  "uninstall",
]);

export async function deleteLinks(
  tx: LinkExecutor,
  selector: LinkSelector,
  opts: { actor: LinkActor; reason: LinkDeleteReason }
): Promise<LinkWrite> {
  if (!(LINK_DELETE_REASONS as readonly string[]).includes(opts.reason)) {
    throw new Error(
      `deleteLinks: "${opts.reason}" is not a delete reason; release the link instead`
    );
  }
  const selected = selectorWhere(selector);
  if (!selected) return NOTHING;
  const where = HISTORY_ERASING_REASONS.has(opts.reason)
    ? selected
    : and(selected, eq(links.state, "active"));
  const removed = (await tx.delete(links).where(where).returning()) as Link[];
  return oweLinkFacts(tx, "delete", removed, opts.actor, () => ({
    reason: opts.reason,
  }));
}

/**
 * Run door writes in ONE transaction of their own, then their after-commit.
 * For a caller with no transaction open.
 */
export async function commitLinkWrite(
  write: (tx: LinkTransaction) => Promise<LinkWrite>,
  database: Pick<typeof db, "transaction"> = db
): Promise<LinkWrite> {
  const done = await database.transaction((tx) => write(tx));
  await done.afterCommit();
  return done;
}

/**
 * What a link write runs on: the pod db, or a caller's open TRANSACTION (so an
 * edge replace — delete then create — commits or rolls back as one).
 */
export type LinkWriter = Pick<Awaited<ReturnType<typeof getDb>>, "insert">;

/**
 * ONE LINK PER RELATION (0425): `automation --member_of--> playbook` is no
 * longer a `links` row. A playbook's automations live in `playbook_automations`
 * only (`services/playbooks/playbook-automation-links.ts`), which every backend
 * reader reads. A link write of that shape (the generic link doors still accept
 * `member_of`) lands as the join row and writes NO `links` row: until 0425 it
 * was dual-written, and the two stores could disagree. Rows written before
 * 0425 stay (backfilled into the join table, no reader; dropped in W5).
 */
export function isPlaybookAutomationEdge(
  input: Pick<LinkInput, "fromType" | "toType" | "linkType">
): boolean {
  return (
    input.fromType === "automation" &&
    input.toType === "playbook" &&
    input.linkType === "member_of"
  );
}

async function writePlaybookAutomation(
  db: LinkWriter,
  input: Pick<LinkInput, "fromId" | "toId">
): Promise<void> {
  await db
    .insert(playbookAutomations)
    .values({ playbookId: input.toId, automationId: input.fromId })
    .onConflictDoNothing({
      target: [
        playbookAutomations.playbookId,
        playbookAutomations.automationId,
      ],
    });
}

/**
 * Create a single link edge. Idempotent on the unique edge
 * (from_type, from_id, to_type, to_id, link_type) — a duplicate insert is a
 * no-op and returns the existing row (or undefined if a concurrent racer won
 * and the conflict skipped the RETURNING row).
 */
// Single-edge writes: used by the project SUBJECT bind (`project --targets-->
// entity`) and the project MEMBERSHIP enrol (`automation --member_of-->
// project`) in `utils/project-subject.ts`, alongside the batch `createLinks`.
/** @deprecated No actor, no event: use {@link insertLinks}. Converted per link type (L5–L8). */
export async function createLink(
  input: LinkInput,
  writer?: LinkWriter
): Promise<Link | undefined> {
  const db = writer ?? (await getDb());
  if (isPlaybookAutomationEdge(input)) {
    await writePlaybookAutomation(db, input);
    return undefined;
  }
  const [created] = await db
    .insert(links)
    .values({
      workspaceId: input.workspaceId,
      fromType: input.fromType,
      fromId: input.fromId,
      toType: input.toType,
      toId: input.toId,
      linkType: input.linkType,
      metadata: input.metadata ?? {},
      // Written, never left to the column default: what is live is what
      // `liveLinkWhere` reads (links plan L4).
      state: "active" as const,
    })
    .onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)
    .returning();

  return created as Link | undefined;
}

/**
 * Create many link edges in one statement. Idempotent on the unique edge —
 * pre-existing edges are skipped. Returns only the rows actually inserted.
 */
/** @deprecated No actor, no event: use {@link insertLinks}. Converted per link type (L5–L8). */
export async function createLinks(inputs: LinkInput[]): Promise<Link[]> {
  if (inputs.length === 0) return [];
  const db = await getDb();
  for (const input of inputs.filter(isPlaybookAutomationEdge)) {
    await writePlaybookAutomation(db, input);
  }
  const edges = inputs.filter((input) => !isPlaybookAutomationEdge(input));
  if (edges.length === 0) return [];
  const created = await db
    .insert(links)
    .values(
      edges.map((input) => ({
        workspaceId: input.workspaceId,
        fromType: input.fromType,
        fromId: input.fromId,
        toType: input.toType,
        toId: input.toId,
        linkType: input.linkType,
        metadata: input.metadata ?? {},
        state: "active" as const,
      }))
    )
    .onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)
    .returning();

  return created as Link[];
}

/**
 * Leave out each sub-project → parent edge (`project --serves--> project`)
 * unless the reader sees BOTH projects: the edge carries no space, so the
 * space floor alone would name a project the reader cannot open. Every other
 * edge passes as is, with no read.
 */
export async function dropHiddenProjectEnds<
  T extends Pick<Link, "fromType" | "fromId" | "toType" | "toId">,
>(userId: string, rows: T[]): Promise<T[]> {
  const hidden = await hiddenProjectEnds(db, userId, rows);
  if (hidden.size === 0) return rows;
  return rows.filter(
    (r) => !isParentEdge(r) || !(hidden.has(r.fromId) || hidden.has(r.toId))
  );
}

const isParentEdge = (r: Pick<Link, "fromType" | "toType">) =>
  r.fromType === "project" && r.toType === "project";

/**
 * The projects these rows' sub-project → parent edges name that the reader
 * cannot see. No such edge: no read.
 */
async function hiddenProjectEnds(
  reader: Pick<LinkExecutor, "select">,
  userId: string,
  rows: readonly Pick<Link, "fromType" | "fromId" | "toType" | "toId">[]
): Promise<Set<string>> {
  const ids = rows.filter(isParentEdge).flatMap((r) => [r.fromId, r.toId]);
  if (ids.length === 0) return new Set();
  // Loaded here: this door is imported by ~40 modules whose tests mock
  // `@synap/database` whole.
  const { readVisibleProjectRefs } =
    await import("../projects/project-parent.js");
  const visible = await readVisibleProjectRefs(ids, userId, reader);
  return new Set(ids.filter((id) => !visible.has(id)));
}

/**
 * Return EVERY edge touching (type, id) on either end — the one query that
 * powers a detail page's related panel + the capability graph:
 *   WHERE (from_type, from_id) = (type, id) OR (to_type, to_id) = (type, id)
 *
 * LIVE only (`liveLinkWhere`, links plan L4): a released or voided link is
 * not related any more; its history is `readEdgeViews({ history: true })`.
 *
 * SCOPED: results are restricted to edges the user may see —
 * `userVisibleWhere(links.workspaceId, userId)` = pod-wide (workspaceId NULL)
 * OR a workspace the user belongs to. Without this, any authenticated user could
 * read the link graph of workspaces they're not a member of.
 */
export async function getLinksFor(
  userId: string,
  type: LinkEndpointType,
  id: string,
  workspaceId?: string | null
): Promise<Link[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(links)
    .where(
      and(
        workspaceLensWhere(links.workspaceId, userId, workspaceId),
        or(
          and(eq(links.fromType, type), eq(links.fromId, id)),
          and(eq(links.toType, type), eq(links.toId, id))
        ),
        // What is linked NOW (links plan L4): a released or voided link is
        // history, read through `readEdgeViews({ history: true })`.
        liveLinkWhere()
      )
    );

  // A sub-project's edge names its parent: only a reader of both sees it.
  return dropUnreadableRecordEnds(
    userId,
    id,
    await dropHiddenProjectEnds(userId, rows as Link[])
  );
}

/** An edge whose other end is someone's own record is not on this list. */
async function dropUnreadableRecordEnds(
  userId: string,
  focusId: string,
  rows: Link[]
): Promise<Link[]> {
  const otherRecords = (r: Link) =>
    [
      r.fromType === "entity" ? r.fromId : null,
      r.toType === "entity" ? r.toId : null,
    ].filter((end): end is string => end !== null && end !== focusId);
  const ids = rows.flatMap(otherRecords).filter((id) => isLikelyUUID(id));
  if (ids.length === 0) return rows;
  // Loaded here for the same reason as `dropHiddenProjectEnds`.
  const { readUnreadablePersonalRecordIds } =
    await import("../../access/personal-record-end.js");
  const hidden = await readUnreadablePersonalRecordIds(userId, ids);
  return rows.filter((r) => !otherRecords(r).some((end) => hidden.has(end)));
}

/** Delete a single link edge by id. */
// NOTE: links-service is CALLER-GATED — this performs no authorization of its
// own. Callers today: the project SUBJECT rebind (clears the previous
// `targets`→entity edge) and the project MEMBERSHIP withdraw, both in
// `utils/project-subject.ts`, which gate on the project and the automation
// before calling. Any new caller owes the same check.
/** @deprecated No actor, no reason, no event: use {@link deleteLinks} or {@link releaseLinks}. */
export async function deleteLink(
  id: string,
  /** The caller's transaction, when the delete commits with its other writes. */
  writer?: Pick<Awaited<ReturnType<typeof getDb>>, "delete">
): Promise<void> {
  const db = writer ?? (await getDb());
  await db.delete(links).where(eq(links.id, id));
}

/**
 * Extract capability refs from a set of links. Shared helper used by
 * playbook-lifecycle (promoteSessionToPlaybook) and run-playbook (runPlaybook)
 * to convert link edges into typed CapabilityRef arrays, filtering to the
 * grantable kinds (tool, skill, command).
 *
 * The grant edge's JSONB `metadata` is threaded through (optional, additive) so a
 * capability-execution gate can read the per-grant `execMode` recorded on the
 * `grants` link. Existing callers that ignore `metadata` are unaffected.
 */
export function extractCapabilities(
  links: {
    linkType: string;
    fromType: string;
    toType: string;
    toId: string;
    metadata?: unknown;
  }[],
  opts: { linkType: string; fromType: string }
): {
  kind: "tool" | "skill" | "command";
  id: string;
  metadata?: Record<string, unknown>;
}[] {
  return links
    .filter((l) => l.linkType === opts.linkType && l.fromType === opts.fromType)
    .map((l) => ({
      kind: l.toType as "tool" | "skill" | "command",
      id: l.toId,
      metadata:
        l.metadata &&
        typeof l.metadata === "object" &&
        !Array.isArray(l.metadata)
          ? (l.metadata as Record<string, unknown>)
          : undefined,
    }))
    .filter(
      (c) => c.kind === "tool" || c.kind === "skill" || c.kind === "command"
    );
}

/**
 * Resolve a capability CONTAINER's runnable member parts via the `member_of`
 * graph (`tool|skill|command --member_of--> capability`). The shared expansion
 * used by BOTH grant resolution (run-playbook) and grant issuance (session
 * grantCapability). Returns each part's kind + id + the capability it belongs to
 * (so callers can attribute per-capability metadata / grant scope).
 */
export async function getCapabilityMemberParts(
  capabilityIds: string[]
): Promise<
  { kind: "tool" | "skill" | "command"; id: string; capabilityId: string }[]
> {
  if (capabilityIds.length === 0) return [];
  const db = await getDb();
  const rows = await db
    .select({
      fromType: links.fromType,
      fromId: links.fromId,
      toId: links.toId,
    })
    .from(links)
    .where(
      and(
        eq(links.toType, "capability"),
        inArray(links.toId, capabilityIds),
        eq(links.linkType, "member_of"),
        // A part that left the container is not one of its parts now.
        liveLinkWhere()
      )
    );
  // Dedup by kind+id so a part shared by two granted containers (or a duplicate
  // member_of edge) yields ONE part — callers issuing per-part rows must not
  // double-insert. First occurrence wins its capabilityId (for metadata attrib).
  const seen = new Set<string>();
  return rows
    .filter(
      (m) =>
        m.fromType === "tool" ||
        m.fromType === "skill" ||
        m.fromType === "command"
    )
    .map((m) => ({
      kind: m.fromType as "tool" | "skill" | "command",
      id: m.fromId,
      capabilityId: m.toId,
    }))
    .filter((p) => {
      const key = `${p.kind}:${p.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * Capability-aware grant resolution. Same as `extractCapabilities` for direct
 * `tool|skill|command` grant edges, but ADDITIONALLY fans out grant edges that
 * target a capability CONTAINER (`toType === "capability"`) into that container's
 * member parts.
 *
 * This is the ONE seam that makes a Capability the grantable unit: granting a
 * capability to a playbook/session grants all its parts, while the gate stays
 * per-(kind,id) and unchanged. The capability grant edge's `metadata` (e.g. the
 * recorded `execMode`) is inherited by each expanded member. Direct part grants
 * win over inherited ones on a kind+id collision.
 */
export async function resolveGrantedCapabilities(
  edges: {
    linkType: string;
    fromType: string;
    toType: string;
    toId: string;
    metadata?: unknown;
  }[],
  opts: { linkType: string; fromType: string }
): Promise<
  {
    kind: "tool" | "skill" | "command";
    id: string;
    metadata?: Record<string, unknown>;
  }[]
> {
  const direct = extractCapabilities(edges, opts);

  const capEdges = edges.filter(
    (l) =>
      l.linkType === opts.linkType &&
      l.fromType === opts.fromType &&
      l.toType === "capability"
  );
  if (capEdges.length === 0) return direct;

  const asMeta = (m: unknown): Record<string, unknown> | undefined =>
    m && typeof m === "object" && !Array.isArray(m)
      ? (m as Record<string, unknown>)
      : undefined;
  const metaByCap = new Map<string, Record<string, unknown> | undefined>();
  for (const e of capEdges) metaByCap.set(e.toId, asMeta(e.metadata));

  const members = await getCapabilityMemberParts([
    ...new Set(capEdges.map((e) => e.toId)),
  ]);

  const seen = new Set(direct.map((c) => `${c.kind}:${c.id}`));
  const merged = [...direct];
  for (const m of members) {
    const key = `${m.kind}:${m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({
      kind: m.kind,
      id: m.id,
      metadata: metaByCap.get(m.capabilityId),
    });
  }
  return merged;
}
